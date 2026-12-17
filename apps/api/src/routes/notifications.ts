import type { FastifyInstance } from "fastify";
import type { NotificationPreferences, NotificationsPage, UserNotification } from "@app/shared";
import { XWING_PUBLIC_KEY_BYTES } from "@app/shared";
import { z } from "zod";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";
import { toPublicUser } from "../serializers.js";
import { env } from "../env.js";
import { isValidTimeZone } from "../quietHours.js";
import { completeUserNotifications } from "../notifications.js";

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const FEED_NOTIFICATION_TYPES = ["post", "close_friend_post", "circle_post"];
const pushSubscriptionSchema = z.object({
  pushPublicKey: z.base64().length(Math.ceil(XWING_PUBLIC_KEY_BYTES / 3) * 4)
    .refine((value) => Buffer.from(value, "base64").length === XWING_PUBLIC_KEY_BYTES &&
      Buffer.from(value, "base64").toString("base64") === value).optional(),
  ownerId: z.string().max(128).optional(),
  endpoint: z.string().url().max(2048).refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && (
      url.hostname === "fcm.googleapis.com" ||
      url.hostname.endsWith(".push.services.mozilla.com") ||
      url.hostname.endsWith(".push.apple.com") ||
      url.hostname.endsWith(".notify.windows.com")
    );
  }, "Unsupported push endpoint"),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(256),
  }),
});
const pushEndpointSchema = z.object({ endpoint: pushSubscriptionSchema.shape.endpoint });
const notificationPreferencesSchema = z.object({
  postsFromFollowing: z.boolean().optional(),
  postsFromCloseFriends: z.boolean().optional(),
  snaps: z.boolean().optional(),
  messages: z.boolean().optional(),
  liveRooms: z.boolean().optional(),
  follows: z.boolean().optional(),
  comments: z.boolean().optional(),
  commentReplies: z.boolean().optional(),
  commentLikes: z.boolean().optional(),
  storyReactions: z.boolean().optional(),
  mentions: z.boolean().optional(),
  closeFriends: z.boolean().optional(),
  postsFromCircles: z.boolean().optional(),
  circles: z.boolean().optional(),
  meetupResponses: z.boolean().optional(),
  meetupUpdates: z.boolean().optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietStartMinute: z.number().int().min(0).max(1439).optional(),
  quietEndMinute: z.number().int().min(0).max(1439).optional(),
  timezone: z.string().max(64).refine(isValidTimeZone, "Unknown timezone").optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Choose at least one setting");

function toNotificationPreferences(value: NotificationPreferences): NotificationPreferences {
  return {
    postsFromFollowing: value.postsFromFollowing,
    postsFromCloseFriends: value.postsFromCloseFriends,
    snaps: value.snaps,
    messages: value.messages,
    liveRooms: value.liveRooms,
    follows: value.follows,
    comments: value.comments,
    commentReplies: value.commentReplies,
    commentLikes: value.commentLikes,
    storyReactions: value.storyReactions,
    mentions: value.mentions,
    closeFriends: value.closeFriends,
    postsFromCircles: value.postsFromCircles,
    circles: value.circles,
    meetupResponses: value.meetupResponses,
    meetupUpdates: value.meetupUpdates,
    quietHoursEnabled: value.quietHoursEnabled,
    quietStartMinute: value.quietStartMinute,
    quietEndMinute: value.quietEndMinute,
    timezone: value.timezone,
  };
}

export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  app.get("/notifications/preferences", { preHandler: requireAuth }, async (request, reply) => {
    const preferences = await prisma.notificationPreference.upsert({
      where: { userId: request.userId! },
      create: { userId: request.userId! },
      update: {},
    });
    return reply.send({ preferences: toNotificationPreferences(preferences) });
  });

  app.patch("/notifications/preferences", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = notificationPreferencesSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const quietFieldsChanged = ["quietHoursEnabled", "quietStartMinute", "quietEndMinute", "timezone"]
      .some((key) => key in parsed.data);
    const changes = {
      ...parsed.data,
      // Only windows that start after this save may produce a digest.
      ...(quietFieldsChanged ? { quietDigestSentAt: new Date() } : {}),
    };
    const preferences = await prisma.notificationPreference.upsert({
      where: { userId: request.userId! },
      create: { userId: request.userId!, ...changes },
      update: changes,
    });
    return reply.send({ preferences: toNotificationPreferences(preferences) });
  });

  app.get("/notifications/push/config", { preHandler: requireAuth }, async (request, reply) => {
    return reply.header("Cache-Control", "no-store").send({
      ownerId: request.userId!,
      enabled: Boolean(env.webPushPublicKey && env.webPushPrivateKey),
      publicKey: env.webPushPublicKey ?? null,
    });
  });

  app.put("/notifications/push/subscription", { preHandler: requireAuth }, async (request, reply) => {
    if (!env.webPushPublicKey || !env.webPushPrivateKey) {
      return reply.code(503).send({ error: "Push notifications are not configured" });
    }
    const parsed = pushSubscriptionSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if ((parsed.data.pushPublicKey || parsed.data.ownerId) && parsed.data.ownerId !== request.userId) {
      return reply.code(409).send({ error: "Account changed. Re-enable notifications." });
    }
    await prisma.webPushSubscription.upsert({
      where: { endpoint: parsed.data.endpoint },
      create: {
        userId: request.userId!,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        pushPublicKey: parsed.data.pushPublicKey ?? null,
      },
      update: {
        userId: request.userId!,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        pushPublicKey: parsed.data.pushPublicKey ?? null,
      },
    });
    return reply.code(204).send();
  });

  app.delete("/notifications/push/subscription", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = pushEndpointSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    await prisma.webPushSubscription.deleteMany({
      where: { endpoint: parsed.data.endpoint, userId: request.userId! },
    });
    return reply.code(204).send();
  });

  app.get(
    "/notifications/unread-count",
    { preHandler: requireAuth },
    async (request, reply) => {
      const [unreadCount, messageUnreadCount, feedUnreadCount] = await Promise.all([
        prisma.notification.count({
          where: {
            recipientId: request.userId!,
            readAt: null,
            type: { notIn: ["message", "snap", ...FEED_NOTIFICATION_TYPES] },
          },
        }),
        prisma.notification.count({
          where: { recipientId: request.userId!, readAt: null, type: "message" },
        }),
        prisma.notification.count({
          where: { recipientId: request.userId!, readAt: null, type: { in: FEED_NOTIFICATION_TYPES } },
        }),
      ]);
      return reply.send({ unreadCount, messageUnreadCount, feedUnreadCount });
    }
  );

  app.get("/notifications/push/active", { preHandler: requireAuth }, async (request, reply) => {
    const notifications = await prisma.notification.findMany({ where: { recipientId: request.userId!, readAt: null, dismissedAt: null }, select: { id: true } });
    return reply.header("Cache-Control", "no-store").send({ tags: notifications.map((notification) => notification.id) });
  });

  app.get<{ Querystring: { cursor?: string; limit?: string } }>(
    "/notifications",
    { preHandler: requireAuth },
    async (request, reply) => {
      const limit = Math.min(Math.max(Number(request.query.limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
      const [rows, unreadCount] = await Promise.all([
        prisma.notification.findMany({
          where: { recipientId: request.userId!, dismissedAt: null, type: { notIn: ["message", "snap", ...FEED_NOTIFICATION_TYPES] } },
          include: { actor: true, comment: { select: { text: true } } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit + 1,
          ...(request.query.cursor
            ? { cursor: { id: request.query.cursor }, skip: 1 }
            : {}),
        }),
        prisma.notification.count({
          where: {
            recipientId: request.userId!,
            readAt: null,
            type: { notIn: ["message", "snap", ...FEED_NOTIFICATION_TYPES] },
          },
        }),
      ]);
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const notifications: UserNotification[] = page.map((row) => ({
        id: row.id,
        type: row.type as UserNotification["type"],
        actor: toPublicUser(row.actor),
        postId: row.postId,
        commentId: row.commentId,
        conversationId: row.conversationId,
        snapId: row.snapId,
        commentText: row.comment?.text ?? null,
        storyId: row.storyId,
        reactionEmoji: row.reactionEmoji,
        dismissedAt: row.dismissedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        readAt: row.readAt?.toISOString() ?? null,
      }));
      const response: NotificationsPage = {
        notifications,
        unreadCount,
        nextCursor: hasMore ? page[page.length - 1].id : null,
      };
      return reply.send(response);
    }
  );

  app.post<{ Params: { id: string } }>(
    "/notifications/:id/read",
    { preHandler: requireAuth },
    async (request, reply) => {
      await completeUserNotifications(request.server.io, request.userId!, { id: request.params.id });
      return reply.code(204).send();
    }
  );

  app.post(
    "/notifications/feed/read",
    { preHandler: requireAuth },
    async (request, reply) => {
      const updated = await completeUserNotifications(request.server.io, request.userId!, { readAt: null, type: { in: FEED_NOTIFICATION_TYPES } });
      return reply.send({ updated });
    }
  );

  app.post(
    "/notifications/read-all",
    { preHandler: requireAuth },
    async (request, reply) => {
      const updated = await completeUserNotifications(request.server.io, request.userId!, { readAt: null, type: { notIn: ["message", "snap", ...FEED_NOTIFICATION_TYPES] } }, false);
      return reply.send({ updated });
    }
  );
}