import type { Server as HttpServer } from "node:http";
import { Server as SocketIOServer } from "socket.io";
import { env } from "./env.js";
import { sessionRoom, verifyAuthToken } from "./auth/token.js";
import { prisma } from "./db.js";
import { toPublicUser } from "./serializers.js";
import { getBlockedUserIds, isBlocked } from "./visibility.js";
import { callSignalSchema, LIVE_ROOM_AUDIENCES, MAX_LIVE_ROOM_PARTICIPANTS } from "@app/shared";
import type { CallParticipant, LiveRoomAudience, RadioMessage, RadioRoom } from "@app/shared";
import { callDevice, type ConnectedDevice } from "./callEncryption.js";
import { createUserNotification } from "./notifications.js";
import { createRateLimiter } from "./rateLimit.js";

const socketConnectLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30 });
const SOCKET_EVENT_WINDOW_MS = 10 * 1000;
const SOCKET_EVENT_MAX = 150;

function clientAddress(handshake: { address: string; headers: Record<string, string | string[] | undefined> }): string {
  const forwarded = handshake.headers["x-forwarded-for"];
  const header = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
  // The last entry is the one appended by the trusted reverse proxy.
  const last = header?.split(",").pop()?.trim();
  return last || handshake.address;
}

interface ActiveCall {
  devices: Map<string, ConnectedDevice>;
  conversationId: string;
  hostUserId: string;
  participantIds: Set<string>;
  memberIds: string[];
  isRoom: boolean;
  audience: LiveRoomAudience;
  callType: "audio" | "video";
  answeredAt?: number;
  ringingTimer?: ReturnType<typeof setTimeout>;
}

interface ActiveRadio {
  radioId: string;
  conversationId: string;
  hostUserId: string;
  participantIds: Set<string>;
  memberIds: string[];
  audience: LiveRoomAudience;
  mixId: string;
  durationMs: number;
  title: string;
  positionMs: number;
  isPlaying: boolean;
  syncedAt: number;
  messages: RadioMessage[];
}

const MAX_CALL_PARTICIPANTS = MAX_LIVE_ROOM_PARTICIPANTS;

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    result[key] = decodeURIComponent(value);
  }
  return result;
}

type RoomAudience = Pick<ActiveCall, "memberIds" | "hostUserId" | "audience">;

const liveSessionRemovals = new WeakMap<SocketIOServer, (conversationId: string, userId: string) => void>();

export function dropMemberFromLiveSessions(io: SocketIOServer, conversationId: string, userId: string): void {
  liveSessionRemovals.get(io)?.(conversationId, userId);
}

async function canViewLiveRoom(userId: string, call: RoomAudience & { isRoom: boolean }): Promise<boolean> {
  if (call.memberIds.includes(userId)) return true;
  if (!call.isRoom || await isBlocked(call.hostUserId, userId)) return false;
  if (call.audience === "everyone") return true;
  if (call.audience === "close_friends") {
    return !!(await prisma.closeFriend.findUnique({
      where: { ownerId_friendId: { ownerId: call.hostUserId, friendId: userId } },
      select: { id: true },
    }));
  }
  if (call.audience === "friends") {
    return !!(await prisma.follow.findFirst({
      where: {
        OR: [
          { followerId: call.hostUserId, followeeId: userId },
          { followerId: userId, followeeId: call.hostUserId },
        ],
      },
      select: { id: true },
    }));
  }
  return false;
}

async function getLiveRoomAudienceUserIds(call: RoomAudience): Promise<string[]> {
  const userIds = new Set(call.memberIds);
  if (call.audience === "close_friends") {
    const friends = await prisma.closeFriend.findMany({
      where: { ownerId: call.hostUserId },
      select: { friendId: true },
    });
    for (const friend of friends) userIds.add(friend.friendId);
  } else if (call.audience === "friends") {
    const follows = await prisma.follow.findMany({
      where: {
        OR: [{ followerId: call.hostUserId }, { followeeId: call.hostUserId }],
      },
      select: { followerId: true, followeeId: true },
    });
    for (const follow of follows) {
      userIds.add(follow.followerId === call.hostUserId ? follow.followeeId : follow.followerId);
    }
  }
  return [...userIds];
}

async function notifyLiveRoomAudienceChanged(io: SocketIOServer, call: ActiveCall): Promise<void> {
  if (call.audience === "everyone") {
    io.emit("live-rooms:changed", {});
    return;
  }
  emitToUsers(io, await getLiveRoomAudienceUserIds(call), "live-rooms:changed", {});
}

async function notifyLiveRoomStarted(callId: string, call: ActiveCall): Promise<void> {
  const audienceIds = call.audience === "everyone"
    ? call.memberIds
    : await getLiveRoomAudienceUserIds(call);
  const blockedIds = new Set(await getBlockedUserIds(call.hostUserId));
  const recipients = [...new Set(audienceIds)]
    .filter((recipientId) => recipientId !== call.hostUserId && !blockedIds.has(recipientId));
  await Promise.all(recipients.map((recipientId) => createUserNotification({
    recipientId,
    actorId: call.hostUserId,
    type: "live_room",
    dedupeKey: `live-room:${callId}:${recipientId}`,
  })));
}

async function canViewRadio(userId: string, radio: ActiveRadio): Promise<boolean> {
  return canViewLiveRoom(userId, { ...radio, isRoom: true });
}

async function notifyRadioListChanged(io: SocketIOServer, radio: ActiveRadio): Promise<void> {
  if (radio.audience === "everyone") io.emit("radio:rooms:changed", {});
  else emitToUsers(io, await getLiveRoomAudienceUserIds(radio), "radio:rooms:changed", {});
}

export function createRealtimeServer(httpServer: HttpServer): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: { origin: env.corsOrigin, credentials: true },
    maxHttpBufferSize: 100_000,
  });

  io.use(async (socket, next) => {
    if (!socketConnectLimiter.hit(clientAddress(socket.handshake)).allowed) {
      next(new Error("Too many connection attempts"));
      return;
    }
    const cookies = parseCookies(socket.handshake.headers.cookie);
    const token = cookies.auth_token;
    if (!token) {
      next(new Error("Not authenticated"));
      return;
    }
    try {
      const payload = verifyAuthToken(token);
      const account = await prisma.user.findUnique({
        where: { id: payload.userId }, select: { authVersion: true },
      });
      if (!account || (payload.authVersion ?? 0) !== account.authVersion) {
        next(new Error("Session no longer valid"));
        return;
      }
      socket.data.expiresAt = payload.exp * 1000;
      socket.data.sessionRoom = sessionRoom(token);
      socket.data.userId = payload.userId;
      next();
    } catch {
      next(new Error("Invalid or expired session"));
    }
  });

  const activeCalls = new Map<string, ActiveCall>();
  const activeRadios = new Map<string, ActiveRadio>();
  const onlineSocketCounts = new Map<string, number>();

  async function saveCallEvent(callId: string, call: ActiveCall, status: "ringing" | "ongoing" | "completed" | "missed" | "declined") {
    if (call.isRoom) return;
    const durationSeconds = call.answeredAt ? Math.max(0, Math.floor((Date.now() - call.answeredAt) / 1000)) : 0;
    const text = JSON.stringify({ type: "call", callType: call.callType, status, durationSeconds });
    const message = await prisma.message.upsert({
      where: { callId },
      create: { callId, conversationId: call.conversationId, senderId: call.hostUserId, text },
      update: { text },
    });
    emitToUsers(io, call.memberIds, "message:new", {
      conversationId: call.conversationId,
      message: { id: message.id, callId, senderId: message.senderId, text, isEncrypted: false, encryptedPayload: null, createdAt: message.createdAt.toISOString() },
    });
    emitToUsers(io, call.memberIds, "message:updated", { conversationId: call.conversationId });
  }

  function finishDirectCall(callId: string, status?: "declined") {
    const call = activeCalls.get(callId);
    if (!call || call.isRoom) return;
    activeCalls.delete(callId);
    if (call.ringingTimer) clearTimeout(call.ringingTimer);
    emitToUsers(io, call.memberIds, "call:ended", { callId });
    void saveCallEvent(callId, call, status ?? (call.answeredAt ? "completed" : "missed")).catch(console.error);
  }

  function leaveRadio(leavingUserId: string, radioId: string): void {
    const radio = activeRadios.get(radioId);
    if (!radio || !radio.participantIds.has(leavingUserId)) return;
    radio.participantIds.delete(leavingUserId);
    const participantIds = [...radio.participantIds];
    if (leavingUserId === radio.hostUserId || participantIds.length === 0) {
      activeRadios.delete(radioId);
      emitToUsers(io, participantIds, "radio:ended", { radioId });
      void notifyRadioListChanged(io, radio).catch(() => undefined);
      return;
    }
    emitToUsers(io, participantIds, "radio:participants", { radioId, participantIds });
    void notifyRadioListChanged(io, radio).catch(() => undefined);
  }

  // A person who is removed from a group must not stay in its running call or radio.
  liveSessionRemovals.set(io, (conversationId, removedUserId) => {
    for (const [callId, call] of activeCalls) {
      if (call.conversationId !== conversationId || !call.memberIds.includes(removedUserId)) continue;
      if (!call.isRoom && call.participantIds.has(removedUserId)) {
        // The summary message and the ending notice go to everyone who is still a member.
        call.memberIds = call.memberIds.filter((id) => id !== removedUserId);
        emitToUsers(io, [removedUserId], "call:ended", { callId });
        finishDirectCall(callId);
        continue;
      }
      emitToUsers(io, [removedUserId], "call:ended", { callId });
      call.memberIds = call.memberIds.filter((id) => id !== removedUserId);
      if (call.isRoom) emitToUsers(io, [removedUserId], "live-rooms:changed", {});
      if (!call.participantIds.has(removedUserId)) continue;
      call.devices.delete(removedUserId);
      call.participantIds.delete(removedUserId);
      for (const peer of call.devices.values()) io.to(peer.socketId).emit("call:participant-left", { callId, userId: removedUserId });
      if (call.participantIds.size === 0) activeCalls.delete(callId);
      void notifyLiveRoomAudienceChanged(io, call).catch(() => undefined);
    }
    for (const [radioId, radio] of activeRadios) {
      if (radio.conversationId !== conversationId || !radio.memberIds.includes(removedUserId)) continue;
      const wasListening = radio.participantIds.has(removedUserId);
      radio.memberIds = radio.memberIds.filter((id) => id !== removedUserId);
      leaveRadio(removedUserId, radioId);
      emitToUsers(io, [removedUserId], wasListening ? "radio:ended" : "radio:rooms:changed", wasListening ? { radioId } : {});
    }
  });

  async function emitContactPresence(userId: string, isOnline: boolean): Promise<void> {
    const memberships = await prisma.conversationMember.findMany({
      where: { userId },
      select: { conversation: { select: { members: { select: { userId: true } } } } },
    });
    const contactIds = new Set(memberships.flatMap((membership) =>
      membership.conversation.members.map((member) => member.userId)
    ));
    contactIds.delete(userId);
    const blockedIds = new Set(await getBlockedUserIds(userId));
    for (const contactId of blockedIds) contactIds.delete(contactId);
    emitToUsers(io, [...contactIds], "presence:update", { userId, isOnline });
  }

  io.on("connection", (socket) => {
    const userId = socket.data.userId as string;
    socket.join([`user:${userId}`, socket.data.sessionRoom]);
    // A long-running tab can outlive its cookie. Use bounded timers because
    // a 30-day session is longer than a single Node timer can represent.
    let expiry: ReturnType<typeof setTimeout>;
    function scheduleExpiry() {
      const remaining = socket.data.expiresAt - Date.now();
      if (remaining <= 0) socket.disconnect(true);
      else expiry = setTimeout(scheduleExpiry, Math.min(remaining, 24 * 60 * 60_000));
    }
    socket.once("disconnect", () => clearTimeout(expiry));
    scheduleExpiry();
    if (!socket.connected) return;
    const activeSocketCount = onlineSocketCounts.get(userId) ?? 0;
    onlineSocketCounts.set(userId, activeSocketCount + 1);
    if (activeSocketCount === 0) {
      void emitContactPresence(userId, true).catch(() => undefined);
    }

    let windowStart = Date.now();
    let eventCount = 0;
    socket.use((_packet, next) => {
      const current = Date.now();
      if (current - windowStart > SOCKET_EVENT_WINDOW_MS) {
        windowStart = current;
        eventCount = 0;
      }
      eventCount += 1;
      if (eventCount > SOCKET_EVENT_MAX) {
        if (eventCount === SOCKET_EVENT_MAX + 1) socket.disconnect(true);
        return;
      }
      next();
    });

    socket.on("presence:check", (requestedUserIds: unknown, acknowledge: (onlineUserIds: string[]) => void) => {
      if (!Array.isArray(requestedUserIds) || typeof acknowledge !== "function") return;
      const targetUserIds = [...new Set(requestedUserIds
        .filter((value): value is string => typeof value === "string" && value.length > 0)
        .filter((targetId) => targetId !== userId))].slice(0, 100);
      if (targetUserIds.length === 0) {
        acknowledge([]);
        return;
      }

      void (async () => {
        const ownMemberships = await prisma.conversationMember.findMany({
          where: { userId },
          select: { conversationId: true },
        });
        if (ownMemberships.length === 0) {
          acknowledge([]);
          return;
        }
        const sharedMembers = await prisma.conversationMember.findMany({
          where: {
            conversationId: { in: ownMemberships.map((membership) => membership.conversationId) },
            userId: { in: targetUserIds },
          },
          select: { userId: true },
        });
        const blockedIds = new Set(await getBlockedUserIds(userId));
        acknowledge([...new Set(sharedMembers.map((member) => member.userId))]
          .filter((contactId) => !blockedIds.has(contactId) && (onlineSocketCounts.get(contactId) ?? 0) > 0));
      })().catch(() => acknowledge([]));
    });

    // Member lists are cached briefly so a typing burst does not hit the database on every event.
    const typingAudience = new Map<string, { recipientIds: string[]; memberIds: string[]; at: number }>();
    socket.on("typing", (payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      const { conversationId, isTyping } = payload as { conversationId?: unknown; isTyping?: unknown };
      if (typeof conversationId !== "string" || typeof isTyping !== "boolean") return;
      void (async () => {
        let audience = typingAudience.get(conversationId);
        if (!audience || Date.now() - audience.at > 60_000) {
          const members = await prisma.conversationMember.findMany({
            where: { conversationId },
            select: { userId: true },
          });
          const memberIds = members.map((member) => member.userId);
          const blockedIds = new Set(await getBlockedUserIds(userId));
          audience = {
            memberIds,
            recipientIds: memberIds.filter((id) => id !== userId && !blockedIds.has(id)),
            at: Date.now(),
          };
          if (typingAudience.size >= 50) typingAudience.clear();
          typingAudience.set(conversationId, audience);
        }
        if (!audience.memberIds.includes(userId)) return;
        emitToUsers(io, audience.recipientIds, "typing:update", { conversationId, userId, isTyping });
      })().catch(() => undefined);
    });

    socket.on("radio:start", (payload: {
      radioId: string;
      conversationId: string;
      mixId: string;
      audience?: LiveRoomAudience;
      title?: string;
    }, acknowledge: (result: { ok: boolean; error?: string }) => void) => {
      void (async () => {
        if (!payload || typeof payload.radioId !== "string" || typeof payload.mixId !== "string" ||
          typeof payload.conversationId !== "string" ||
          !LIVE_ROOM_AUDIENCES.includes(payload.audience ?? "invited") || payload.audience === "invited") {
          acknowledge({ ok: false, error: "Choose a valid mix and audience" });
          return;
        }
        if (activeCalls.has(payload.radioId) || activeRadios.has(payload.radioId) ||
          [...activeCalls.values()].some((call) => call.participantIds.has(userId)) ||
          [...activeRadios.values()].some((radio) => radio.participantIds.has(userId))) {
          acknowledge({ ok: false, error: "Leave your current call or radio first" });
          return;
        }
        const [mix, members] = await Promise.all([
          prisma.musicMix.findUnique({ where: { id: payload.mixId } }),
          prisma.conversationMember.findMany({
            where: { conversationId: payload.conversationId },
            select: { userId: true },
          }),
        ]);
        if (!mix || mix.ownerId !== userId) {
          acknowledge({ ok: false, error: "Choose one of your own mixes to host" });
          return;
        }
        if (!members.some((member) => member.userId === userId)) {
          acknowledge({ ok: false, error: "Radio room not found" });
          return;
        }
        const radio: ActiveRadio = {
          radioId: payload.radioId,
          conversationId: payload.conversationId,
          hostUserId: userId,
          participantIds: new Set([userId]),
          memberIds: members.map((member) => member.userId),
          audience: payload.audience ?? "invited",
          mixId: mix.id,
          durationMs: mix.durationMs,
          title: payload.title?.trim().slice(0, 80) || mix.title,
          positionMs: 0,
          isPlaying: false,
          syncedAt: Date.now(),
          messages: [],
        };
        activeRadios.set(radio.radioId, radio);
        void notifyRadioListChanged(io, radio).catch(() => undefined);
        acknowledge({ ok: true });
      })().catch(() => acknowledge({ ok: false, error: "Could not start radio" }));
    });

    socket.on("radio:rooms:list", (acknowledge: (rooms: RadioRoom[]) => void) => {
      void (async () => {
        const visibleRadios = (await Promise.all([...activeRadios.values()].map(async (radio) =>
          await canViewRadio(userId, radio) ? radio : null
        ))).filter((radio): radio is ActiveRadio => radio !== null);
        if (visibleRadios.length === 0) {
          acknowledge([]);
          return;
        }
        const [mixes, participants] = await Promise.all([
          prisma.musicMix.findMany({
            where: { id: { in: visibleRadios.map((radio) => radio.mixId) } },
            include: { owner: true, _count: { select: { comments: true } } },
          }),
          prisma.user.findMany({
            where: { id: { in: visibleRadios.flatMap((radio) => [...radio.participantIds]) } },
          }),
        ]);
        const mixesById = new Map(mixes.map((mix) => [mix.id, mix]));
        const usersById = new Map(participants.map((participant) => [participant.id, participant]));
        acknowledge(visibleRadios.flatMap((radio) => {
          const mix = mixesById.get(radio.mixId);
          if (!mix) return [];
          const mixData: RadioRoom["mix"] = {
            id: mix.id,
            title: mix.title,
            description: mix.description,
            audioKey: mix.audioKey,
            durationMs: mix.durationMs,
            waveform: Array.isArray(mix.waveform) ? mix.waveform.filter((peak): peak is number => typeof peak === "number") : [],
            tracklist: Array.isArray(mix.tracklist) ? mix.tracklist as RadioRoom["mix"]["tracklist"] : [],
            createdAt: mix.createdAt.toISOString(),
            owner: toPublicUser(mix.owner),
            commentCount: mix._count.comments,
          };
          return [{
            radioId: radio.radioId,
            mixId: radio.mixId,
            mix: mixData,
            title: radio.title,
            hostUserId: radio.hostUserId,
            audience: radio.audience,
            participantIds: [...radio.participantIds],
            members: [...radio.participantIds].flatMap((participantId) => {
              const participant = usersById.get(participantId);
              return participant ? [toPublicUser(participant)] : [];
            }),
            isPlaying: radio.isPlaying,
            positionMs: Math.min(radio.durationMs, radio.positionMs + (radio.isPlaying ? Date.now() - radio.syncedAt : 0)),
            syncedAt: new Date(radio.syncedAt).toISOString(),
          } satisfies RadioRoom];
        }));
      })().catch(() => acknowledge([]));
    });

    socket.on("radio:join", (payload: { radioId: string }, acknowledge: (result: {
      ok: boolean;
      error?: string;
      positionMs?: number;
      isPlaying?: boolean;
      syncedAt?: string;
      participantIds?: string[];
      messages?: RadioMessage[];
    }) => void) => {
      void (async () => {
        const radio = activeRadios.get(payload.radioId);
        if (!radio || [...activeCalls.values()].some((call) => call.participantIds.has(userId)) ||
          [...activeRadios.values()].some((active) => active.radioId !== radio.radioId && active.participantIds.has(userId)) ||
          !(await canViewRadio(userId, radio))) {
          acknowledge({ ok: false, error: "This radio is no longer available" });
          return;
        }
        if (!radio.participantIds.has(userId) && radio.participantIds.size >= MAX_CALL_PARTICIPANTS) {
          acknowledge({ ok: false, error: "This radio is full" });
          return;
        }
        radio.participantIds.add(userId);
        const currentPosition = Math.min(radio.durationMs, radio.positionMs + (radio.isPlaying ? Date.now() - radio.syncedAt : 0));
        const result = {
          ok: true,
          positionMs: currentPosition,
          isPlaying: radio.isPlaying,
          syncedAt: new Date(radio.syncedAt).toISOString(),
          participantIds: [...radio.participantIds],
          messages: radio.messages.slice(-50),
        };
        emitToUsers(io, [...radio.participantIds], "radio:participants", { radioId: radio.radioId, participantIds: result.participantIds });
        void notifyRadioListChanged(io, radio).catch(() => undefined);
        acknowledge(result);
      })().catch(() => acknowledge({ ok: false, error: "Could not join radio" }));
    });

    socket.on("radio:leave", (payload: { radioId: string }) => {
      leaveRadio(userId, payload.radioId);
    });

    socket.on("radio:playback", (payload: { radioId: string; positionMs: number; isPlaying: boolean }) => {
      const radio = activeRadios.get(payload.radioId);
      if (!radio || radio.hostUserId !== userId || !radio.participantIds.has(userId)) return;
      if (!Number.isFinite(payload.positionMs) || payload.positionMs < 0 || typeof payload.isPlaying !== "boolean") return;
      radio.positionMs = Math.min(radio.durationMs, Math.floor(payload.positionMs));
      radio.isPlaying = payload.isPlaying;
      radio.syncedAt = Date.now();
      emitToUsers(io, [...radio.participantIds], "radio:playback", {
        radioId: radio.radioId,
        positionMs: radio.positionMs,
        isPlaying: radio.isPlaying,
        syncedAt: new Date(radio.syncedAt).toISOString(),
      });
    });

    socket.on("radio:message", (payload: { radioId: string; kind: "text" | "emoji"; content: string }) => {
      if (!payload || typeof payload.radioId !== "string" || typeof payload.content !== "string") return;
      const radio = activeRadios.get(payload.radioId);
      if (!radio || !radio.participantIds.has(userId)) return;
      const content = payload.content.trim();
      if (payload.kind === "text" ? content.length === 0 || content.length > 400 :
        payload.kind === "emoji" ? content.length === 0 || content.length > 32 : true) return;
      void prisma.user.findUnique({ where: { id: userId } }).then((author) => {
        if (!author || !radio.participantIds.has(userId)) return;
        const message: RadioMessage = {
          id: crypto.randomUUID(),
          radioId: radio.radioId,
          user: toPublicUser(author),
          kind: payload.kind,
          content,
          createdAt: new Date().toISOString(),
        };
        radio.messages.push(message);
        if (radio.messages.length > 100) radio.messages.splice(0, radio.messages.length - 100);
        emitToUsers(io, [...radio.participantIds], "radio:message", message);
      }).catch(() => undefined);
    });

    socket.on("call:start", (payload: {
      hello: unknown;
      callId: string;
      conversationId: string;
      callType: "audio" | "video";
      isRoom?: boolean;
      audience?: LiveRoomAudience;
    }, acknowledge: (result: { ok: boolean; error?: string }) => void) => {
      void (async () => {
        const userId = socket.data.userId as string;
        if (typeof payload?.callId !== "string" || payload.callId.length < 1 || payload.callId.length > 128 ||
            typeof payload.conversationId !== "string") {
          acknowledge({ ok: false, error: "Invalid call" });
          return;
        }
        const members = await prisma.conversationMember.findMany({
          where: { conversationId: payload.conversationId },
          select: { userId: true },
        });
        if (!members.some((member) => member.userId === userId)) {
          acknowledge({ ok: false, error: "Conversation not found" });
          return;
        }
        if (payload.callType !== "audio" && payload.callType !== "video") {
          acknowledge({ ok: false, error: "Invalid call type" });
          return;
        }
        if ((await Promise.all(members.filter((member) => member.userId !== userId)
          .map((member) => isBlocked(userId, member.userId)))).some(Boolean)) {
          acknowledge({ ok: false, error: "Participant unavailable" });
          return;
        }
        if (payload.isRoom && payload.callType !== "video") {
          acknowledge({ ok: false, error: "Live rooms require video" });
          return;
        }
        if (payload.isRoom && !LIVE_ROOM_AUDIENCES.includes(payload.audience ?? "invited")) {
          acknowledge({ ok: false, error: "Choose a valid room audience" });
          return;
        }
        const minimumParticipants = payload.isRoom && payload.audience !== "invited" ? 1 : 2;
        if (members.length < minimumParticipants || members.length > MAX_CALL_PARTICIPANTS) {
          acknowledge({ ok: false, error: `Calls support ${minimumParticipants}–${MAX_CALL_PARTICIPANTS} participants` });
          return;
        }
        const savedCall = await prisma.message.findUnique({ where: { callId: payload.callId }, select: { id: true } });
        if (savedCall) {
          acknowledge({ ok: false, error: "Call ID has already been used" });
          return;
        }
        const device = await callDevice(userId, socket.id, payload.hello);
        if (!device || !socket.connected) {
          acknowledge({ ok: false, error: "Update InTouch to make encrypted calls." });
          return;
        }
        if (activeCalls.has(payload.callId) ||
          [...activeCalls.values()].some((call) => call.participantIds.has(userId)) ||
          [...activeRadios.values()].some((radio) => radio.participantIds.has(userId))) {
          acknowledge({ ok: false, error: "You are already in a call" });
          return;
        }

        activeCalls.set(payload.callId, {
          devices: new Map([[userId, device]]),
          conversationId: payload.conversationId,
          hostUserId: userId,
          participantIds: new Set([userId]),
          memberIds: members.map((member) => member.userId),
          isRoom: payload.isRoom === true,
          audience: payload.isRoom ? payload.audience ?? "invited" : "invited",
          callType: payload.callType,
        });
        if (payload.isRoom) {
          const call = activeCalls.get(payload.callId)!;
          void notifyLiveRoomAudienceChanged(io, call).catch(() => undefined);
          void notifyLiveRoomStarted(payload.callId, call).catch(() => undefined);
        } else {
          const call = activeCalls.get(payload.callId)!;
          try {
            await saveCallEvent(payload.callId, call, "ringing");
          } catch (error) {
            if (activeCalls.get(payload.callId) === call) activeCalls.delete(payload.callId);
            throw error;
          }
          if (activeCalls.get(payload.callId) !== call || !socket.connected) return;
          call.ringingTimer = setTimeout(() => finishDirectCall(payload.callId), 45_000);
          void Promise.all(call.memberIds.filter((memberId) => memberId !== userId).map((recipientId) =>
            createUserNotification({ recipientId, actorId: userId, type: "call", conversationId: call.conversationId,
              dedupeKey: `call:${payload.callId}:${recipientId}` })
          )).catch(console.error);
          emitToUsers(
            io,
            members.map((member) => member.userId).filter((memberId) => memberId !== userId),
            "call:incoming",
            {
              callId: payload.callId,
              conversationId: payload.conversationId,
              callType: payload.callType,
              callerId: userId,
            }
          );
        }
        acknowledge({ ok: true });
      })().catch(() => acknowledge({ ok: false, error: "Could not start the call" }));
    });

    socket.on("call:pending", (acknowledge: (call: unknown) => void) => {
      if (typeof acknowledge !== "function") return;
      const entry = [...activeCalls.entries()].find(([, call]) => !call.isRoom && !call.answeredAt &&
        call.hostUserId !== userId && call.memberIds.includes(userId));
      acknowledge(entry ? { callId: entry[0], conversationId: entry[1].conversationId,
        callType: entry[1].callType, callerId: entry[1].hostUserId } : null);
    });

    socket.on("live-rooms:list", (acknowledge: (rooms: import("@app/shared").LiveRoom[]) => void) => {
      void (async () => {
        const userId = socket.data.userId as string;
        const candidates = [...activeCalls.entries()].filter(([, call]) => call.isRoom);
        const activeRooms = (await Promise.all(candidates.map(async (entry) =>
          await canViewLiveRoom(userId, entry[1]) ? entry : null
        ))).filter((entry): entry is [string, ActiveCall] => entry !== null);
        if (activeRooms.length === 0) {
          acknowledge([]);
          return;
        }
        const conversations = await prisma.conversation.findMany({
          where: { id: { in: activeRooms.map(([, call]) => call.conversationId) } },
        });
        const participants = await prisma.user.findMany({
          where: { id: { in: activeRooms.flatMap(([, call]) => [...call.participantIds]) } },
        });
        const conversationsById = new Map(conversations.map((conversation) => [conversation.id, conversation]));
        const participantsById = new Map(participants.map((participant) => [participant.id, participant]));
        acknowledge(activeRooms.flatMap(([callId, call]) => {
          const conversation = conversationsById.get(call.conversationId);
          if (!conversation) return [];
          return [{
            callId,
            conversationId: call.conversationId,
            title: conversation.name ?? "Live room",
            hostUserId: call.participantIds.has(call.hostUserId) ? call.hostUserId : [...call.participantIds][0],
            audience: call.audience,
            participantIds: [...call.participantIds],
            members: [...call.participantIds].flatMap((participantId) => {
              const participant = participantsById.get(participantId);
              return participant ? [toPublicUser(participant)] : [];
            }),
          }];
        }));
      })().catch(() => acknowledge([]));
    });

    socket.on("call:join", (payload: {
      hello: unknown;
      callId: string;
      conversationId: string;
    }, acknowledge: (result: { ok: boolean; error?: string; peers?: CallParticipant[] }) => void) => {
      void (async () => {
        const userId = socket.data.userId as string;
        const call = activeCalls.get(payload.callId);
        if (!call || call.conversationId !== payload.conversationId) {
          acknowledge({ ok: false, error: "This call is no longer available" });
          return;
        }
        const membership = await prisma.conversationMember.findUnique({
          where: {
            conversationId_userId: {
              conversationId: payload.conversationId,
              userId,
            },
          },
        });
        // A removed member must not be able to rejoin using the original
        // invitation list. Public room audiences are checked on every join.
        const invited = call.memberIds.includes(userId);
        if ((invited && !membership) || (!invited && !(await canViewLiveRoom(userId, call))) ||
            await isBlocked(call.hostUserId, userId)) {
          acknowledge({ ok: false, error: "This call is no longer available" });
          return;
        }
        const device = await callDevice(userId, socket.id, payload.hello);
        if (!device || !socket.connected) {
          acknowledge({ ok: false, error: "Update InTouch to join encrypted calls." });
          return;
        }
        if (activeCalls.get(payload.callId) !== call || call.devices.has(userId)) {
          acknowledge({ ok: false, error: "This call ended or is already open on another device." });
          return;
        }
        if ([...activeCalls.values()].some((current) => current.participantIds.has(userId)) ||
            [...activeRadios.values()].some((radio) => radio.participantIds.has(userId))) {
          acknowledge({ ok: false, error: "You are already in a call" });
          return;
        }
        if (call.participantIds.size >= MAX_CALL_PARTICIPANTS) {
          acknowledge({ ok: false, error: "This call is full" });
          return;
        }

        const peers = [...call.devices.values()];
        call.devices.set(userId, device);
        call.participantIds.add(userId);
        if (!call.isRoom && userId !== call.hostUserId && !call.answeredAt) {
          call.answeredAt = Date.now();
          if (call.ringingTimer) clearTimeout(call.ringingTimer);
          try {
            await saveCallEvent(payload.callId, call, "ongoing");
          } catch (error) {
            if (activeCalls.get(payload.callId) === call) finishDirectCall(payload.callId);
            throw error;
          }
        }
        if (activeCalls.get(payload.callId) !== call || !socket.connected) return;
        // Stop ringing on the recipient's other tabs without giving them a
        // session key or letting a delayed decline end the accepted call.
        if (!call.isRoom) socket.to(`user:${userId}`).emit("call:ended", { callId: payload.callId });
        // Deliver peer credentials and subsequent encrypted signaling only
        // to the socket that actually joined, never to other logged-in tabs.
        acknowledge({ ok: true, peers: peers.map((peer) => peer.participant) });
        for (const peer of peers) {
          io.to(peer.socketId).emit("call:participant-joined", {
            callId: payload.callId, userId, participant: device.participant,
          });
        }
        if (call.isRoom) void notifyLiveRoomAudienceChanged(io, call).catch(() => undefined);
      })().catch(() => acknowledge({ ok: false, error: "Could not join the call" }));
    });

    socket.on("call:signal", (payload: unknown) => {
      const parsed = callSignalSchema.safeParse(payload);
      if (!parsed.success) return;
      const { callId, targetUserId, sealed } = parsed.data;
      const userId = socket.data.userId as string;
      const call = activeCalls.get(callId);
      if (!call || call.devices.get(userId)?.socketId !== socket.id || userId === targetUserId) return;
      const target = call.devices.get(targetUserId);
      if (target) io.to(target.socketId).emit("call:signal", { callId, fromUserId: userId, sealed });
    });

    socket.on("call:decline", (payload: { callId: string }) => {
      const userId = socket.data.userId as string;
      const call = activeCalls.get(payload.callId);
      if (!call || call.isRoom || call.answeredAt || call.participantIds.has(userId)) return;
      void prisma.conversationMember.findUnique({
        where: { conversationId_userId: { conversationId: call.conversationId, userId } },
        select: { userId: true },
      }).then((membership) => {
        if (membership && activeCalls.get(payload.callId) === call && !call.answeredAt && !call.devices.has(userId)) {
          finishDirectCall(payload.callId, "declined");
        }
      }).catch(() => undefined);
    });

    socket.on("call:media-state", (payload: { callId: string; microphoneMuted?: boolean; cameraEnabled?: boolean }) => {
      const userId = socket.data.userId as string;
      const call = activeCalls.get(payload?.callId);
      if (!call || call.devices.get(userId)?.socketId !== socket.id) return;
      const state: { microphoneMuted?: boolean; cameraEnabled?: boolean } = {};
      if (typeof payload.microphoneMuted === "boolean") state.microphoneMuted = payload.microphoneMuted;
      if (typeof payload.cameraEnabled === "boolean") state.cameraEnabled = payload.cameraEnabled;
      if (Object.keys(state).length === 0) return;
      for (const [id, device] of call.devices) {
        if (id !== userId) io.to(device.socketId).emit("call:media-state", { callId: payload.callId, userId, ...state });
      }
    });

    socket.on("call:leave", (payload: { callId: string }) => {
      leaveCall(socket.data.userId as string, payload.callId);
    });

    socket.on("disconnect", () => {
      const remainingSockets = (onlineSocketCounts.get(userId) ?? 1) - 1;
      if (remainingSockets <= 0) {
        onlineSocketCounts.delete(userId);
        void emitContactPresence(userId, false).catch(() => undefined);
      } else {
        onlineSocketCounts.set(userId, remainingSockets);
      }
      for (const callId of activeCalls.keys()) leaveCall(userId, callId);
      for (const radioId of activeRadios.keys()) leaveRadio(userId, radioId);
    });

    function leaveCall(userId: string, callId: string) {
      const call = activeCalls.get(callId);
      if (!call || call.devices.get(userId)?.socketId !== socket.id) return;
      if (!call.isRoom) {
        finishDirectCall(callId);
        return;
      }
      call.devices.delete(userId);
      call.participantIds.delete(userId);
      const otherParticipants = [...call.participantIds];
      for (const peer of call.devices.values()) io.to(peer.socketId).emit("call:participant-left", { callId, userId });
      if (call.isRoom) void notifyLiveRoomAudienceChanged(io, call).catch(() => undefined);
      if (otherParticipants.length === 0) {
        activeCalls.delete(callId);
        if (call.isRoom && call.memberIds.length === 1) {
          void prisma.conversation.delete({ where: { id: call.conversationId } }).catch(() => undefined);
        }
      }
    }
  });

  return io;
}

export function emitToUsers(
  io: SocketIOServer,
  userIds: string[],
  event: string,
  payload: unknown
): void {
  for (const userId of userIds) {
    io.to(`user:${userId}`).emit(event, payload);
  }
}
