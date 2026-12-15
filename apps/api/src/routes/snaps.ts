import type { FastifyInstance } from "fastify";
import {
  createSnapSchema,
  encryptedSnapPayloadSchema,
  snapEncryptionKeysSchema,
} from "@app/shared";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";
import { toPublicUser } from "../serializers.js";
import { ownsMedia } from "../mediaAccess.js";
import { isBlocked } from "../visibility.js";
import { completeUserNotifications, createUserNotification } from "../notifications.js";
import { recordSnapInStreak } from "../snapStreak.js";
import { emitToUsers } from "../realtime.js";
import { checkEncryptedAudience, findPostQuantumKeys } from "../deviceEncryptionKeys.js";

const SNAP_LIFETIME_MS = 24 * 60 * 60 * 1000;

export async function snapRoutes(app: FastifyInstance): Promise<void> {
  app.get("/snaps/unread-count", { preHandler: requireAuth }, async (request, reply) => {
    const unreadCount = await prisma.snapRecipient.count({
      where: {
        userId: request.userId!,
        viewedAt: null,
        snap: { expiresAt: { gt: new Date() } },
      },
    });
    return reply.send({ unreadCount });
  });

  app.post("/snaps/encryption-keys", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = snapEncryptionKeysSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const recipients = await prisma.user.findMany({
      where: {
        username: { in: parsed.data.recipientUsernames },
        id: { not: request.userId! },
      },
      select: { id: true, username: true },
    });
    if (recipients.length !== new Set(parsed.data.recipientUsernames).size) {
      return reply.code(400).send({ error: "One or more recipients are invalid" });
    }
    const followed = await prisma.follow.count({
      where: {
        followerId: request.userId!,
        followeeId: { in: recipients.map((recipient) => recipient.id) },
      },
    });
    if (followed !== recipients.length) {
      return reply.code(403).send({ error: "Snaps can only be sent to followed accounts" });
    }
    if (
      await Promise.all(recipients.map((recipient) => isBlocked(request.userId!, recipient.id))).then(
        (blocked) => blocked.some(Boolean)
      )
    ) {
      return reply.code(403).send({ error: "A recipient is unavailable" });
    }

    const keys = await findPostQuantumKeys([request.userId!, ...recipients.map((recipient) => recipient.id)]);
    return reply.send({ keys });
  });

  app.post("/snaps", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = createSnapSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Sending a Snap requires the updated InTouch client and post-quantum encryption." });
    }
    const senderId = request.userId!;
    const { clientRequestId } = parsed.data;
    const requestKey = clientRequestId ? { senderId_clientRequestId: { senderId, clientRequestId } } : null;
    const findPrevious = () => requestKey && prisma.snap.findUnique({ where: requestKey, select: { id: true } });
    const previous = await findPrevious();
    if (previous) return reply.send({ snapId: previous.id });
    if (!(await ownsMedia(senderId, parsed.data.imageKey))) {
      return reply.code(403).send({ error: "You can only attach your own uploads" });
    }

    const recipients = await prisma.user.findMany({
      where: {
        username: { in: parsed.data.recipientUsernames },
        id: { not: request.userId! },
      },
      select: { id: true },
    });
    if (recipients.length !== new Set(parsed.data.recipientUsernames).size) {
      return reply.code(400).send({ error: "One or more recipients are invalid" });
    }
    const followed = await prisma.follow.count({
      where: { followerId: request.userId!, followeeId: { in: recipients.map(({ id }) => id) } },
    });
    if (followed !== recipients.length) {
      return reply.code(403).send({ error: "Snaps can only be sent to followed accounts" });
    }
    if (
      await Promise.all(recipients.map((recipient) => isBlocked(request.userId!, recipient.id))).then(
        (blocked) => blocked.some(Boolean)
      )
    ) {
      return reply.code(403).send({ error: "A recipient is unavailable" });
    }

    const userIds = [request.userId!, ...recipients.map((recipient) => recipient.id)];
    if (!await checkEncryptedAudience(reply, userIds, parsed.data.encryptedPayload.wrappedKeys)) return;

    const sentAt = new Date();
    const result = await prisma.$transaction(async (transaction) => {
      const createdSnap = await transaction.snap.create({
        data: {
          senderId,
          clientRequestId,
          imageKey: parsed.data.imageKey,
          text: JSON.stringify(parsed.data.encryptedPayload),
          isEncrypted: true,
          createdAt: sentAt,
          expiresAt: new Date(sentAt.getTime() + SNAP_LIFETIME_MS),
          recipients: {
            create: recipients.map((recipient) => ({ userId: recipient.id })),
          },
        },
      });

      for (const recipient of recipients) {
        const [userAId, userBId] = [request.userId!, recipient.id].sort();
        const streak = await transaction.snapStreak.upsert({
          where: { userAId_userBId: { userAId, userBId } },
          create: { userAId, userBId },
          update: {},
        });
        await transaction.snapStreak.update({
          where: { id: streak.id },
          data: recordSnapInStreak(streak, request.userId === userAId, sentAt),
        });
      }

      return { snap: createdSnap, created: true };
    }).catch(async (error: unknown) => {
      if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
      const snap = await findPrevious();
      if (!snap) throw error;
      return { snap, created: false };
    });
    const { snap } = result;
    if (!result.created) return reply.send({ snapId: snap.id });
    await Promise.all(
      recipients.map((recipient) =>
        createUserNotification({
          recipientId: recipient.id,
          actorId: request.userId!,
          type: "snap",
          dedupeKey: `snap:${snap.id}:${recipient.id}`,
          snapId: snap.id,
        }).catch((error) => request.log.error(error, "Snap notification creation failed"))
      )
    );
    emitToUsers(app.io, [request.userId!, ...recipients.map((recipient) => recipient.id)], "snaps:changed", {});
    return reply.code(201).send({ snapId: snap.id });
  });

  app.get("/snaps/streaks", { preHandler: requireAuth }, async (request, reply) => {
    const streaks = await prisma.snapStreak.findMany({
      where: {
        OR: [{ userAId: request.userId! }, { userBId: request.userId! }],
      },
      include: { userA: true, userB: true },
      orderBy: [{ currentStreak: "desc" }, { bestStreak: "desc" }],
    });
    const now = Date.now();

    return reply.send({
      streaks: streaks.map((streak) => {
        const isUserA = streak.userAId === request.userId;
        const mySnapAt = isUserA ? streak.pendingUserAAt : streak.pendingUserBAt;
        const theirSnapAt = isUserA ? streak.pendingUserBAt : streak.pendingUserAAt;
        const mostRecentSnapAt = [streak.lastExchangeAt, streak.pendingUserAAt, streak.pendingUserBAt]
          .filter((sentAt): sentAt is Date => sentAt !== null)
          .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
        const isExpired = !streak.lastExchangeAt ||
          now - streak.lastExchangeAt.getTime() > 48 * 60 * 60 * 1000;
        const isPendingFresh = (sentAt: Date | null) =>
          !!sentAt && now - sentAt.getTime() <= 24 * 60 * 60 * 1000;
        // Between 24h and 48h after the last exchange the streak is at risk:
        // it can still be saved, but the hourglass is shown next to the flame.
        const isAtRisk = !isExpired &&
          now - streak.lastExchangeAt!.getTime() > 24 * 60 * 60 * 1000;
        return {
          friend: toPublicUser(isUserA ? streak.userB : streak.userA),
          currentStreak: isExpired ? 0 : streak.currentStreak,
          bestStreak: streak.bestStreak,
          lastExchangeAt: mostRecentSnapAt?.toISOString() ?? null,
          waitingForYou: isPendingFresh(theirSnapAt) && !isPendingFresh(mySnapAt),
          waitingForThem: isPendingFresh(mySnapAt) && !isPendingFresh(theirSnapAt),
          atRisk: isAtRisk,
        };
      }),
    });
  });

  app.get("/snaps/sent", { preHandler: requireAuth }, async (request, reply) => {
    const sentSnaps = await prisma.snap.findMany({
      where: { senderId: request.userId!, expiresAt: { gt: new Date() } },
      include: { recipients: { include: { user: true } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return reply.send({ snaps: sentSnaps.flatMap((snap) => snap.recipients.map((recipient) => ({
      id: snap.id,
      recipient: toPublicUser(recipient.user),
      createdAt: snap.createdAt.toISOString(),
      viewedAt: recipient.viewedAt?.toISOString() ?? null,
    }))) });
  });

  // Snaps sent to the current user that haven't been viewed or expired yet -
  // true view-once: once opened, a snap disappears from the inbox for good.
  app.get("/snaps/inbox", { preHandler: requireAuth }, async (request, reply) => {
    const now = new Date();
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const recipientRows = await prisma.snapRecipient.findMany({
      where: {
        userId: request.userId!,
        viewedAt: null,
        snap: { expiresAt: { gt: now } },
      },
      include: { snap: { include: { sender: true } } },
      orderBy: { snap: { createdAt: "desc" } },
    });

    const recentViewedRows = await prisma.snapRecipient.findMany({
      where: {
        userId: request.userId!,
        viewedAt: { gte: dayStart },
        snap: { expiresAt: { gt: now } },
      },
      include: { snap: { include: { sender: true } } },
      orderBy: { viewedAt: "desc" },
      take: 40,
    });

    return reply.send({
      snaps: recipientRows.map((r) => ({
        id: r.snap.id,
        sender: toPublicUser(r.snap.sender),
        imageKey: r.snap.imageKey,
        text: r.snap.isEncrypted ? null : r.snap.text,
        isEncrypted: r.snap.isEncrypted,
        encryptedPayload: r.snap.isEncrypted && r.snap.text
          ? encryptedSnapPayloadSchema.parse(JSON.parse(r.snap.text))
          : null,
        createdAt: r.snap.createdAt.toISOString(),
        viewedAt: r.viewedAt?.toISOString() ?? null,
      })),
      recentlyViewed: recentViewedRows.map((r) => ({
        id: r.snap.id,
        sender: toPublicUser(r.snap.sender),
        imageKey: r.snap.imageKey,
        text: r.snap.isEncrypted ? null : r.snap.text,
        isEncrypted: r.snap.isEncrypted,
        encryptedPayload: r.snap.isEncrypted && r.snap.text
          ? encryptedSnapPayloadSchema.parse(JSON.parse(r.snap.text))
          : null,
        createdAt: r.snap.createdAt.toISOString(),
        viewedAt: r.viewedAt?.toISOString() ?? null,
      })),
    });
  });

  app.post<{ Params: { id: string } }>(
    "/snaps/:id/view",
    { preHandler: requireAuth },
    async (request, reply) => {
      const recipient = await prisma.snapRecipient.findUnique({
        where: {
          snapId_userId: {
            snapId: request.params.id,
            userId: request.userId!,
          },
        },
      });
      if (!recipient) {
        return reply.code(404).send({ error: "Snap not found" });
      }
      const snap = await prisma.snap.findUnique({
        where: { id: request.params.id },
      });
      if (!snap || snap.expiresAt <= new Date()) {
        return reply.code(404).send({ error: "Snap not found" });
      }
      await completeUserNotifications(request.server.io, request.userId!, { snapId: snap.id, type: "snap" });
      if (!recipient.viewedAt) {
        await prisma.snapRecipient.update({
          where: { id: recipient.id },
          data: { viewedAt: new Date() },
        });
        emitToUsers(app.io, [request.userId!, snap.senderId], "snaps:changed", {});
      }
      return reply.code(204).send();
    }
  );
}
