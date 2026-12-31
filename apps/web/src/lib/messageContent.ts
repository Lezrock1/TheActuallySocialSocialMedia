// Structured chat payloads travel inside the (end-to-end encrypted) message text as JSON.
export interface StoryReplyContext {
  storyId: string;
  imageKey: string;
  authorUsername: string;
  createdAt: string;
}

export interface SnapReplyContext {
  snapId: string;
  authorUsername: string;
  createdAt: string;
  key: string;
  iv: string;
}

export interface VoiceContent {
  mediaKey: string;
  // base64 AES-GCM key and IV for the uploaded ciphertext
  key: string;
  iv: string;
  durationMs: number;
  peaks: number[];
}

export interface ImageContent {
  mediaKey: string;
  key: string;
  iv: string;
  mimeType: string;
  caption: string;
  replyTo?: { senderUsername: string; text: string };
}

export interface MeetupContent {
  id: string;
  title: string;
  startsAt: string;
  place: string;
  note: string;
}

export type ParsedMessage =
  | { kind: "call"; callType: "audio" | "video"; status: string; durationSeconds: number }
  | { kind: "text"; text: string; storyReply?: StoryReplyContext; snapReply?: SnapReplyContext }
  | { kind: "voice"; voice: VoiceContent }
  | { kind: "image"; image: ImageContent }
  | { kind: "meetup"; meetup: MeetupContent; event: "created" | "updated" }
  | { kind: "meetup_cancel"; meetupId: string }
  | { kind: "rsvp"; meetupId: string; going: boolean }
  | { kind: "member_joined"; username?: string }
  | { kind: "member_left"; username: string }
  | { kind: "member_removed"; username: string; by?: string };

// Only the server writes these lines, so they are never trusted when they arrive encrypted.
export function isSystemLine(
  parsed: ParsedMessage | undefined,
): parsed is Extract<ParsedMessage, { kind: "member_joined" | "member_left" | "member_removed" }> {
  return parsed?.kind === "member_joined" || parsed?.kind === "member_left" || parsed?.kind === "member_removed";
}

// `actor` is "You" or "@name" for whoever the line is attributed to, when known.
export function systemLineText(parsed: ParsedMessage, actor: string | null): string | null {
  if (parsed.kind === "member_joined") return `${actor ?? (parsed.username ? `@${parsed.username}` : "Someone")} joined`;
  if (parsed.kind === "member_left") return `@${parsed.username} left`;
  if (parsed.kind === "member_removed") {
    const by = actor ?? (parsed.by ? `@${parsed.by}` : null);
    return by ? `${by} removed @${parsed.username}` : `@${parsed.username} was removed`;
  }
  return null;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function parseMessageContent(content: string): ParsedMessage {
  if (!content.startsWith("{")) return { kind: "text", text: content };
  try {
    const value = JSON.parse(content) as Record<string, unknown>;
    if (value.type === "call" && (value.callType === "audio" || value.callType === "video") &&
      typeof value.status === "string" && typeof value.durationSeconds === "number") {
      return { kind: "call", callType: value.callType, status: value.status, durationSeconds: value.durationSeconds };
    }
    if (value.type === "story_reply" && isString(value.text)) {
      const story = value.story as Partial<StoryReplyContext> | undefined;
      if (isString(story?.storyId) && isString(story.imageKey) && isString(story.authorUsername)) {
        return {
          kind: "text",
          text: value.text,
          storyReply: {
            storyId: story.storyId,
            imageKey: story.imageKey,
            authorUsername: story.authorUsername,
            createdAt: isString(story.createdAt) ? story.createdAt : "",
          },
        };
      }
    }
    if (value.type === "snap_reply" && isString(value.text)) {
      const snap = value.snap as Partial<SnapReplyContext> | undefined;
      if (isString(snap?.snapId) && isString(snap.authorUsername) && isString(snap.createdAt) && isString(snap.key) && isString(snap.iv)) {
        return {
          kind: "text",
          text: value.text,
          snapReply: {
            snapId: snap.snapId,
            authorUsername: snap.authorUsername,
            createdAt: snap.createdAt,
            key: snap.key,
            iv: snap.iv,
          },
        };
      }
    }
    if (value.type === "voice") {
      const voice = value.voice as Partial<VoiceContent> | undefined;
      if (
        isString(voice?.mediaKey) && isString(voice.key) && isString(voice.iv) &&
        typeof voice.durationMs === "number" && Array.isArray(voice.peaks)
      ) {
        return {
          kind: "voice",
          voice: {
            mediaKey: voice.mediaKey,
            key: voice.key,
            iv: voice.iv,
            durationMs: voice.durationMs,
            peaks: voice.peaks.filter((peak): peak is number => typeof peak === "number").slice(0, 80),
          },
        };
      }
    }
    if (value.type === "image") {
      const image = value.image as Partial<ImageContent> | undefined;
      const replyTo = image?.replyTo as Partial<NonNullable<ImageContent["replyTo"]>> | undefined;
      if (isString(image?.mediaKey) && isString(image.key) && isString(image.iv) &&
        isString(image.mimeType) && image.mimeType.startsWith("image/")) {
        return {
          kind: "image",
          image: {
            mediaKey: image.mediaKey,
            key: image.key,
            iv: image.iv,
            mimeType: image.mimeType,
            caption: isString(image.caption) ? image.caption : "",
            ...(isString(replyTo?.senderUsername) && isString(replyTo.text)
              ? { replyTo: { senderUsername: replyTo.senderUsername, text: replyTo.text } }
              : {}),
          },
        };
      }
    }
    if (value.type === "meetup" || value.type === "meetup_update") {
      const meetup = value.meetup as Partial<MeetupContent> | undefined;
      if (isString(meetup?.id) && isString(meetup.startsAt) && isString(meetup.place)) {
        return {
          kind: "meetup",
          event: value.type === "meetup_update" ? "updated" : "created",
          meetup: {
            id: meetup.id,
            title: isString(meetup.title) ? meetup.title : "",
            startsAt: meetup.startsAt,
            place: meetup.place,
            note: isString(meetup.note) ? meetup.note : "",
          },
        };
      }
    }
    if (value.type === "member_joined") {
      return { kind: "member_joined", username: isString(value.username) && value.username.length <= 64 ? value.username : undefined };
    }
    if (value.type === "member_left" && isString(value.username) && value.username.length <= 64) {
      return { kind: "member_left", username: value.username };
    }
    if (value.type === "member_removed" && isString(value.username) && value.username.length <= 64) {
      return { kind: "member_removed", username: value.username, by: isString(value.by) && value.by.length <= 64 ? value.by : undefined };
    }
    if (value.type === "meetup_cancel" && isString(value.meetupId)) {
      return { kind: "meetup_cancel", meetupId: value.meetupId };
    }
    if (value.type === "meetup_rsvp" && isString(value.meetupId) && typeof value.going === "boolean") {
      return { kind: "rsvp", meetupId: value.meetupId, going: value.going };
    }
  } catch {
    // Ordinary messages are plain text rather than structured JSON.
  }
  return { kind: "text", text: content };
}

export const buildVoiceContent = (voice: VoiceContent) => JSON.stringify({ type: "voice", voice });
export const buildImageContent = (image: ImageContent) => JSON.stringify({ type: "image", image });
export const buildMeetupContent = (meetup: MeetupContent) => JSON.stringify({ type: "meetup", meetup });
export const buildMeetupUpdateContent = (meetup: MeetupContent) => JSON.stringify({ type: "meetup_update", meetup });
export const buildMeetupCancelContent = (meetupId: string) => JSON.stringify({ type: "meetup_cancel", meetupId });
export const buildRsvpContent = (meetupId: string, going: boolean) =>
  JSON.stringify({ type: "meetup_rsvp", meetupId, going });

export interface MeetupState {
  meetup: MeetupContent;
  status: "active" | "cancelled";
  proposerId: string;
  updated: boolean;
  sourceMessageId: string;
}

export function computeMeetupStates(
  entries: { id: string; senderId: string; parsed: ParsedMessage }[]
): Map<string, MeetupState> {
  const states = new Map<string, MeetupState>();
  for (const { id, senderId, parsed } of entries) {
    if (parsed.kind === "meetup") {
      const existing = states.get(parsed.meetup.id);
      if (!existing) {
        states.set(parsed.meetup.id, {
          meetup: parsed.meetup,
          status: "active",
          proposerId: senderId,
          updated: parsed.event === "updated",
          sourceMessageId: id,
        });
      } else if (parsed.event === "updated" && existing.proposerId === senderId && existing.status === "active") {
        states.set(parsed.meetup.id, { ...existing, meetup: parsed.meetup, updated: true });
      }
    } else if (parsed.kind === "meetup_cancel") {
      const existing = states.get(parsed.meetupId);
      if (existing?.proposerId === senderId && existing.status !== "cancelled") {
        states.set(parsed.meetupId, { ...existing, status: "cancelled" });
      }
    }
  }
  return states;
}

export interface MeetupAttendance {
  // sender ids that are currently "I'm in"
  goingUserIds: string[];
}

// The latest RSVP of each sender wins; messages must be in chronological order.
export function computeMeetupAttendance(
  entries: { senderId: string; parsed: ParsedMessage }[]
): Map<string, MeetupAttendance> {
  const latest = new Map<string, Map<string, boolean>>();
  for (const { senderId, parsed } of entries) {
    if (parsed.kind !== "rsvp") continue;
    const bySender = latest.get(parsed.meetupId) ?? new Map<string, boolean>();
    bySender.set(senderId, parsed.going);
    latest.set(parsed.meetupId, bySender);
  }
  const result = new Map<string, MeetupAttendance>();
  for (const [meetupId, bySender] of latest) {
    result.set(meetupId, {
      goingUserIds: [...bySender].filter(([, going]) => going).map(([senderId]) => senderId),
    });
  }
  return result;
}
