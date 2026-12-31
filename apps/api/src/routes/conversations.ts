import type { FastifyInstance } from "fastify";
import {
  createGroupConversationSchema,
  encryptedMessagePayloadSchema,
  sendMessageSchema,
  startConversationSchema,
} from "@app/shared";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";
import { toPublicUser } from "../serializers.js";
import { completeUserNotifications, createUserNotification } from "../notifications.js";
import { dropMemberFromLiveSessions, emitToUsers } from "../realtime.js";
import { isBlocked, canViewContent } from "../visibility.js";
import { ownsMedia } from "../mediaAccess.js";
import { checkEncryptedAudience, findPostQuantumKeys } from "../deviceEncryptionKeys.js";
import { announceMembersChanged, departureMessage, isGroupConversation, lockGroup, settleGroupAfterDeparture } from "../groupInvites.js";
import { purgeQueuedMediaDeletions } from "../storage.js";

const DEFAULT_MESSAGES_LIMIT = 40;
const MAX_MESSAGES_LIMIT = 100;

function receiptFromDedupeKey(dedupeKey: string): { messageId: string; userId: string } | null {
  if (!dedupeKey.startsWith("message:")) return null;
  const parts = dedupeKey.split(":");
  return parts.length >= 3 ? { messageId: parts[1], userId: parts[2] } : null;
}

export async function conversationRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/conversations",
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = startConversationSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }
      const other = await prisma.user.findUnique({
        where: { username: parsed.data.username },
      });
      if (!other || other.id === request.userId) {
        return reply.code(400).send({ error: "Invalid recipient" });
      }
      if (await isBlocked(request.userId!, other.id)) {
        return reply.code(403).send({ error: "Not available" });
      }

      const memberIds = [request.userId!, other.id].sort();
      const result = await prisma.$transaction(async (transaction) => {
        // A direct chat can be opened from either account, including concurrently.
        const pair = `direct:${JSON.stringify(memberIds)}`;
        await transaction.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${pair}, 0))`;
        const existing = await transaction.conversation.findFirst({
          where: {
            name: null,
            members: { every: { userId: { in: memberIds } } },
            AND: memberIds.map((userId) => ({ members: { some: { userId } } })),
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true },
        });
        if (existing) return { id: existing.id, created: false };

        const conversation = await transaction.conversation.create({
          data: { members: { create: memberIds.map((userId) => ({ userId })) } },
          select: { id: true },
        });
        return { id: conversation.id, created: true };
      }, { isolationLevel: "ReadCommitted" });
      return reply.code(result.created ? 201 : 200).send({ conversationId: result.id });
    }
  );

  // Group chat: 3+ members (or 2, with an optional name). NOTE: messages are
  // stored as plaintext server-side - no end-to-end encryption yet, see README.
  app.post(
    "/conversations/group",
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = createGroupConversationSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }
      const otherUsers = await prisma.user.findMany({
        where: { username: { in: parsed.data.usernames } },
        select: { id: true },
      });
      const memberIds = [
        request.userId!,
        ...otherUsers.map((u) => u.id).filter((id) => id !== request.userId),
      ];
      if (memberIds.length < 2 && !parsed.data.allowEmpty) {
        return reply.code(400).send({ error: "Need at least one other member" });
      }

      const conversation = await prisma.conversation.create({
        data: {
          name: parsed.data.name,
          members: { create: memberIds.map((userId) => ({ userId, isAdmin: userId === request.userId })) },
        },
      });
      return reply.code(201).send({ conversationId: conversation.id });
    }
  );

  app.get("/conversations", { preHandler: requireAuth }, async (request, reply) => {
    const memberships = await prisma.conversationMember.findMany({
      where: { userId: request.userId! },
      include: {
        conversation: {
          include: {
            members: { include: { user: true } },
            messages: { orderBy: { createdAt: "desc" }, take: 1 },
          },
        },
      },
    });
    const unreadMessages = memberships.length
      ? await prisma.notification.groupBy({
          by: ["conversationId"],
          where: {
            recipientId: request.userId!,
            type: "message",
            conversationId: { in: memberships.map((membership) => membership.conversationId) },
            readAt: null,
          },
          _count: { _all: true },
        })
      : [];
    const unreadCountByConversation = new Map<string, number>();
    for (const unread of unreadMessages) {
      if (unread.conversationId) {
        unreadCountByConversation.set(unread.conversationId, unread._count._all);
      }
    }

    const summaries = memberships.flatMap((m) => {
      if (m.conversation.members.length === 1 && m.conversation.messages.length === 0) return [];
      const isGroup = m.conversation.members.length > 2 || !!m.conversation.name;
      const otherMember = m.conversation.members.find(
        (mem) => mem.userId !== request.userId
      );
      // Members who joined later never see what was said before they arrived.
      const newest = m.conversation.messages[0];
      const last = newest && newest.createdAt >= m.joinedAt ? newest : undefined;
      return [{
        id: m.conversation.id,
        name: m.conversation.name,
        isGroup,
        members: m.conversation.members.map((mem) => toPublicUser(mem.user)),
        adminIds: isGroup ? m.conversation.members.filter((mem) => mem.isAdmin).map((mem) => mem.userId) : [],
        otherMember: !isGroup && otherMember ? toPublicUser(otherMember.user) : null,
        unreadCount: unreadCountByConversation.get(m.conversation.id) ?? 0,
        lastMessage: last
          ? {
              text: last.isEncrypted ? null : last.text,
              isEncrypted: last.isEncrypted,
              createdAt: last.createdAt.toISOString(),
              senderId: last.senderId,
            }
          : null,
      }];
    });
    summaries.sort((a, b) => {
      if (!a.lastMessage) return b.lastMessage ? 1 : 0;
      if (!b.lastMessage) return -1;
      return Date.parse(b.lastMessage.createdAt) - Date.parse(a.lastMessage.createdAt);
    });
    return reply.send({ conversations: summaries });
  });

  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>(
    "/conversations/:id/messages",
    { preHandler: requireAuth },
    async (request, reply) => {
      const membership = await prisma.conversationMember.findUnique({
        where: {
          conversationId_userId: {
            conversationId: request.params.id,
            userId: request.userId!,
          },
        },
      });
      if (!membership) {
        return reply.code(404).send({ error: "Conversation not found" });
      }

      const limit = Math.min(
        Math.max(Number(request.query.limit) || DEFAULT_MESSAGES_LIMIT, 1),
        MAX_MESSAGES_LIMIT
      );
      const rows = await prisma.message.findMany({
        where: { conversationId: request.params.id, createdAt: { gte: membership.joinedAt } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        ...(request.query.cursor
          ? { cursor: { id: request.query.cursor }, skip: 1 }
          : {}),
      });

      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? pageRows[pageRows.length - 1]?.id ?? null : null;
      const messages = [...pageRows].reverse();

      const members = await prisma.conversationMember.findMany({
        where: { conversationId: request.params.id },
        select: { userId: true, joinedAt: true },
      });
      const joinedAtByUser = new Map(members.map((member) => [member.userId, member.joinedAt]));
      const messageById = new Map(messages.map((message) => [message.id, message]));
      const messageIds = messages.map((message) => message.id);
      const receipts = messageIds.length
        ? await prisma.notification.findMany({
            where: {
              conversationId: request.params.id,
              type: "message",
              OR: messageIds.map((id) => ({ dedupeKey: { startsWith: `message:${id}:` } })),
            },
            select: { dedupeKey: true, readAt: true },
          })
        : [];
      // Only people who were in the group when a message was sent count towards its ticks,
      // so joining or leaving never turns an old "read" back into "sent".
      const receiptByMessage = new Map<string, { delivered: number; read: number }>();
      for (const receipt of receipts) {
        const parsed = receiptFromDedupeKey(receipt.dedupeKey);
        const message = parsed && messageById.get(parsed.messageId);
        const joinedAt = parsed && joinedAtByUser.get(parsed.userId);
        if (!parsed || !message || !joinedAt || joinedAt > message.createdAt || parsed.userId === message.senderId) continue;
        const state = receiptByMessage.get(parsed.messageId) ?? { delivered: 0, read: 0 };
        state.delivered += 1;
        if (receipt.readAt) state.read += 1;
        receiptByMessage.set(parsed.messageId, state);
      }

      return reply.send({
        messages: messages.map((m) => ({
          id: m.id,
          callId: m.callId,
          senderId: m.senderId,
          text: m.isEncrypted ? null : m.text,
          isEncrypted: m.isEncrypted,
          encryptedPayload: m.isEncrypted
            ? encryptedMessagePayloadSchema.parse(JSON.parse(m.text))
            : null,
          createdAt: m.createdAt.toISOString(),
          mediaKey: m.mediaKey,
          deliveryState: (() => {
            const recipientCount = members.filter((member) => member.userId !== m.senderId && member.joinedAt <= m.createdAt).length;
            if (recipientCount <= 0) return "sent" as const;
            const receipt = receiptByMessage.get(m.id);
            if (receipt?.read === recipientCount) return "read" as const;
            if (receipt?.delivered === recipientCount) return "delivered" as const;
            return "sent" as const;
          })(),
        })),
        nextCursor,
      });
    }
  );

  app.delete<{ Params: { id: string } }>(
    "/conversations/:id/membership",
    { preHandler: requireAuth },
    async (request, reply) => {
      const conversation = await prisma.conversation.findFirst({
        where: { id: request.params.id, members: { some: { userId: request.userId! } } },
        select: { name: true, _count: { select: { members: true } } },
      });
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      if (!isGroupConversation({ name: conversation.name, memberCount: conversation._count.members })) {
        return reply.code(400).send({ error: "Only group chats can be left." });
      }

      const deleted = await prisma.$transaction(async (tx) => {
        await lockGroup(tx, request.params.id);
        const leaver = await tx.user.findUniqueOrThrow({ where: { id: request.userId! }, select: { username: true } });
        await tx.conversationMember.delete({
          where: { conversationId_userId: { conversationId: request.params.id, userId: request.userId! } },
        });
        const remaining = await tx.conversationMember.findMany({
          where: { conversationId: request.params.id },
          orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
          select: { id: true },
        });
        if (remaining.length > 0) {
          await settleGroupAfterDeparture(tx, request.params.id);
          await tx.message.create(departureMessage(request.params.id, request.userId!, { type: "member_left", username: leaver.username }));
          return false;
        }
        const media = await tx.message.findMany({
          where: { conversationId: request.params.id, mediaKey: { not: null } },
          select: { mediaKey: true },
        });
        const keys = [...new Set(media.map((message) => message.mediaKey).filter((key): key is string => Boolean(key)))];
        if (keys.length) await tx.mediaDeletion.createMany({ data: keys.map((key) => ({ key })), skipDuplicates: true });
        await tx.conversation.delete({ where: { id: request.params.id } });
        return true;
      });

      await completeUserNotifications(request.server.io, request.userId!, { conversationId: request.params.id, type: "message" });
      emitToUsers(request.server.io, [request.userId!], "conversation:members-changed", { conversationId: request.params.id });
      dropMemberFromLiveSessions(request.server.io, request.params.id, request.userId!);
      if (deleted) {
        await purgeQueuedMediaDeletions().catch(() => request.log.error("Group media purge will be retried by the cleanup job"));
      } else {
        await announceMembersChanged(request.server.io, request.params.id)
          .catch(() => request.log.error({ route: "/conversations/:id/membership" }, "Member change announcement failed"));
      }
      return reply.code(204).send();
    }
  );

  app.delete<{ Params: { id: string; userId: string } }>(
    "/conversations/:id/members/:userId",
    { preHandler: requireAuth },
    async (request, reply) => {
      const { id: conversationId, userId: targetId } = request.params;
      if (targetId === request.userId) return reply.code(400).send({ error: "Use Leave group to leave a group." });
      const conversation = await prisma.conversation.findFirst({
        where: { id: conversationId, members: { some: { userId: request.userId! } } },
        select: { name: true, members: { select: { userId: true, isAdmin: true } } },
      });
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      if (!isGroupConversation({ name: conversation.name, memberCount: conversation.members.length })) {
        return reply.code(400).send({ error: "Members can only be removed from group chats." });
      }
      if (!conversation.members.some((member) => member.userId === request.userId && member.isAdmin)) {
        return reply.code(403).send({ error: "Only group admins can remove members." });
      }
      const target = conversation.members.find((member) => member.userId === targetId);
      if (!target) return reply.code(404).send({ error: "Member not found" });
      if (target.isAdmin) return reply.code(403).send({ error: "Group admins cannot be removed." });

      const people = await prisma.user.findMany({ where: { id: { in: [targetId, request.userId!] } }, select: { id: true, username: true } });
      const removed = people.find((person) => person.id === targetId);
      const admin = people.find((person) => person.id === request.userId);
      if (!removed || !admin) return reply.code(404).send({ error: "Member not found" });
      // Links the removed person may still hold would let them straight back in.
      await prisma.$transaction([
        prisma.conversationMember.delete({ where: { conversationId_userId: { conversationId, userId: targetId } } }),
        prisma.invitation.deleteMany({ where: { conversationId } }),
        prisma.message.create(departureMessage(conversationId, request.userId!, { type: "member_removed", username: removed.username, by: admin.username })),
      ]);
      await completeUserNotifications(request.server.io, targetId, { conversationId, type: "message" })
        .catch(() => request.log.error({ route: "/conversations/:id/members/:userId" }, "Removed member notification cleanup failed"));
      emitToUsers(request.server.io, [targetId], "conversation:members-changed", { conversationId });
      dropMemberFromLiveSessions(request.server.io, conversationId, targetId);
      await announceMembersChanged(request.server.io, conversationId)
        .catch(() => request.log.error({ route: "/conversations/:id/members/:userId" }, "Member change announcement failed"));
      return reply.code(204).send();
    }
  );

  app.post<{ Params: { id: string } }>(
    "/conversations/:id/read",
    { preHandler: requireAuth },
    async (request, reply) => {
      const membership = await prisma.conversationMember.findUnique({
        where: {
          conversationId_userId: {
            conversationId: request.params.id,
            userId: request.userId!,
          },
        },
      });
      if (!membership) {
        return reply.code(404).send({ error: "Conversation not found" });
      }
      const read = await completeUserNotifications(request.server.io, request.userId!, { conversationId: request.params.id, type: "message" });
      if (read > 0) {
        const members = await prisma.conversationMember.findMany({ where: { conversationId: request.params.id }, select: { userId: true } });
        emitToUsers(request.server.io, members.map((member) => member.userId), "message:updated", { conversationId: request.params.id });
      }
      return reply.code(204).send();
    }
  );

  app.get<{ Params: { id: string } }>(
    "/conversations/:id/encryption-keys",
    { preHandler: requireAuth },
    async (request, reply) => {
      const membership = await prisma.conversationMember.findUnique({
        where: {
          conversationId_userId: {
            conversationId: request.params.id,
            userId: request.userId!,
          },
        },
      });
      if (!membership) {
        return reply.code(404).send({ error: "Conversation not found" });
      }

      const members = await prisma.conversationMember.findMany({
        where: { conversationId: request.params.id },
        select: { userId: true },
      });
      const keys = await findPostQuantumKeys(members.map(({ userId }) => userId));
      return reply.send({ keys });
    }
  );

  app.post<{ Params: { id: string } }>(
    "/conversations/:id/messages",
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = sendMessageSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Sending requires the updated InTouch client and post-quantum encryption." });
      }
      const membership = await prisma.conversationMember.findUnique({
        where: {
          conversationId_userId: {
            conversationId: request.params.id,
            userId: request.userId!,
          },
        },
      });
      if (!membership) {
        return reply.code(404).send({ error: "Conversation not found" });
      }
      const { encryptedPayload, storyId } = parsed.data;
      const members = await prisma.conversationMember.findMany({
        where: { conversationId: request.params.id },
        select: { userId: true },
      });
      if (!await checkEncryptedAudience(reply, members.map(({ userId }) => userId), encryptedPayload.wrappedKeys)) return;
      let mediaKey = parsed.data.mediaKey ?? null;
      if (mediaKey && !(await ownsMedia(request.userId!, mediaKey))) {
        return reply.code(403).send({ error: "You can only attach your own uploads" });
      }
      if (storyId) {
        const story = await prisma.story.findUnique({ where: { id: storyId } });
        if (!story || story.expiresAt <= new Date() || !(await canViewContent(request.userId!, story))) {
          return reply.code(404).send({ error: "Story is no longer available" });
        }
        mediaKey = story.imageKey;
      }
      const message = await prisma.message.create({
        data: {
          conversationId: request.params.id,
          senderId: request.userId!,
          text: JSON.stringify(encryptedPayload),
          isEncrypted: true,
          mediaKey,
        },
      });
      const messageDto = {
        id: message.id,
        senderId: message.senderId,
        text: null,
        isEncrypted: true,
        encryptedPayload,
        createdAt: message.createdAt.toISOString(),
        mediaKey,
        deliveryState: "sent" as const,
      };

      // Deliver the message first; notifications (push) must not delay it.
      emitToUsers(
        request.server.io,
        members.map((m) => m.userId),
        "message:new",
        { conversationId: request.params.id, message: messageDto }
      );
      await Promise.all(
        members
          .filter((member) => member.userId !== request.userId)
          .map((member) =>
            createUserNotification({
              recipientId: member.userId,
              actorId: request.userId!,
              type: "message",
              dedupeKey: `message:${message.id}:${member.userId}`,
              conversationId: request.params.id,
            }).catch((error) => request.log.error(error, "Message notification creation failed"))
          )
      );

      return reply.code(201).send({ message: messageDto });
    }
  );
}
