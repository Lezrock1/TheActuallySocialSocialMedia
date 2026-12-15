import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { createReportSchema, REPORT_TARGET_TYPES, reviewReportSchema } from "@app/shared";
import type { ReportTargetType } from "@app/shared";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";
import { toPublicUser } from "../serializers.js";
import { canViewContent, isBlocked } from "../visibility.js";
import { getMedia } from "../storage.js";
import { byUser, createRateLimiter, rateLimitBy } from "../rateLimit.js";

const reportLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 12 });

const summaryFields = {
  id: true,
  targetType: true,
  decision: true,
  decisionReason: true,
  reviewedAt: true,
  createdAt: true,
} as const;

async function isModerator(userId: string): Promise<boolean> {
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { isModerator: true } });
  return account?.isModerator === true;
}

async function requireModerator(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!await isModerator(request.userId!)) reply.code(404).send();
}

async function reportTarget(viewerId: string, type: ReportTargetType, id: string) {
  switch (type) {
    case "user": {
      const account = await prisma.user.findUnique({ where: { id }, select: { id: true, displayName: true, bio: true } });
      if (!account) return null;
      return { subjectId: account.id, text: account.bio || account.displayName, imageKey: null };
    }
    case "post": {
      const post = await prisma.post.findUnique({
        where: { id },
        select: { authorId: true, visibility: true, circleId: true, text: true, imageKey: true },
      });
      if (!post || !await canViewContent(viewerId, post)) return null;
      return { subjectId: post.authorId, text: post.text, imageKey: post.imageKey };
    }
    case "comment": {
      const comment = await prisma.comment.findUnique({
        where: { id },
        select: {
          authorId: true, text: true, imageKey: true,
          post: { select: { authorId: true, visibility: true, circleId: true } },
          repost: { select: { userId: true } },
        },
      });
      if (!comment) return null;
      if (comment.post) {
        if (!await canViewContent(viewerId, comment.post)) return null;
      } else if (comment.repost?.userId !== viewerId) {
        const ownerId = comment.repost?.userId;
        if (!ownerId || await isBlocked(viewerId, ownerId)) return null;
        const follow = await prisma.follow.findUnique({
          where: { followerId_followeeId: { followerId: viewerId, followeeId: ownerId } },
          select: { id: true },
        });
        if (!follow) return null;
      }
      if (await isBlocked(viewerId, comment.authorId)) return null;
      return { subjectId: comment.authorId, text: comment.text, imageKey: comment.imageKey };
    }
    case "story": {
      const story = await prisma.story.findUnique({
        where: { id },
        select: { authorId: true, visibility: true, circleId: true, text: true, imageKey: true, expiresAt: true },
      });
      if (!story || story.expiresAt <= new Date() || !await canViewContent(viewerId, story)) return null;
      return { subjectId: story.authorId, text: story.text, imageKey: story.imageKey };
    }
  }
}

async function removeReportedContent(tx: Prisma.TransactionClient, type: Exclude<ReportTargetType, "user">, id: string) {
  const media: Array<string | null> = [];
  if (type === "post") {
    const post = await tx.post.findUnique({
      where: { id },
      select: { imageKey: true, comments: { select: { imageKey: true } } },
    });
    if (post) media.push(post.imageKey, ...post.comments.map((comment) => comment.imageKey));
    await tx.post.deleteMany({ where: { id } });
  } else if (type === "comment") {
    const comment = await tx.comment.findUnique({ where: { id }, select: { imageKey: true } });
    if (comment) media.push(comment.imageKey);
    await tx.comment.deleteMany({ where: { id } });
  } else {
    const story = await tx.story.findUnique({
      where: { id }, select: { imageKey: true, videoKey: true, audioKey: true },
    });
    if (story) media.push(story.imageKey, story.videoKey, story.audioKey);
    await tx.story.deleteMany({ where: { id } });
  }
  const keys = media.filter((key): key is string => key !== null);
  if (keys.length) {
    await tx.mediaDeletion.createMany({ data: keys.map((key) => ({ key })), skipDuplicates: true });
  }
}

export async function moderationRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { username: string } }>(
    "/users/:username/block",
    { preHandler: requireAuth },
    async (request, reply) => {
      const target = await prisma.user.findUnique({
        where: { username: request.params.username },
      });
      if (!target) {
        return reply.code(404).send({ error: "User not found" });
      }
      if (target.id === request.userId) {
        return reply.code(400).send({ error: "Cannot block yourself" });
      }
      await prisma.$transaction([
        prisma.blockedUser.upsert({
          where: {
            blockerId_blockedId: {
              blockerId: request.userId!,
              blockedId: target.id,
            },
          },
          create: { blockerId: request.userId!, blockedId: target.id },
          update: {},
        }),
        // blocking severs any existing follow relationship in both directions
        prisma.follow.deleteMany({
          where: {
            OR: [
              { followerId: request.userId!, followeeId: target.id },
              { followerId: target.id, followeeId: request.userId! },
            ],
          },
        }),
      ]);
      return reply.code(204).send();
    }
  );

  app.delete<{ Params: { username: string } }>(
    "/users/:username/block",
    { preHandler: requireAuth },
    async (request, reply) => {
      const target = await prisma.user.findUnique({
        where: { username: request.params.username },
      });
      if (!target) {
        return reply.code(404).send({ error: "User not found" });
      }
      await prisma.blockedUser.deleteMany({
        where: { blockerId: request.userId!, blockedId: target.id },
      });
      return reply.code(204).send();
    }
  );

  app.get("/users/me/blocked", { preHandler: requireAuth }, async (request, reply) => {
    const rows = await prisma.blockedUser.findMany({
      where: { blockerId: request.userId! },
      include: { blocked: true },
      orderBy: { createdAt: "desc" },
    });
    return reply.send({ users: rows.map((r) => toPublicUser(r.blocked)) });
  });

  app.post("/reports", { preHandler: [requireAuth, rateLimitBy(reportLimiter, byUser)] }, async (request, reply) => {
    const parsed = createReportSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const reporterId = request.userId!;
    const { targetType, targetId, reason } = parsed.data;
    const target = await reportTarget(reporterId, targetType, targetId);
    if (!target || target.subjectId === reporterId) return reply.code(404).send({ error: "Content unavailable for reporting" });
    const report = await prisma.report.create({
      data: { reporterId, subjectId: target.subjectId, targetType, targetId, reason },
      select: summaryFields,
    });
    return reply.code(201).send({ ok: true, report });
  });

  app.get("/reports/mine", { preHandler: requireAuth }, async (request, reply) => {
    const userId = request.userId!;
    const [submitted, aboutYourContent] = await Promise.all([
      prisma.report.findMany({
        where: { reporterId: userId },
        select: summaryFields,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 50,
      }),
      prisma.report.findMany({
        where: { subjectId: userId, decision: { in: ["removed", "warned"] } },
        select: summaryFields,
        orderBy: [{ reviewedAt: "desc" }, { id: "desc" }],
        take: 50,
      }),
    ]);
    return reply.header("Cache-Control", "no-store").send({ submitted, aboutYourContent });
  });

  app.get("/moderation/access", { preHandler: requireAuth }, async (request, reply) => {
    return reply.header("Cache-Control", "no-store").send({ allowed: await isModerator(request.userId!) });
  });

  app.get("/moderation/reports", { preHandler: [requireAuth, requireModerator] }, async (request, reply) => {
    const reports = await prisma.report.findMany({
      where: {
        reviewedAt: null,
        reporterId: { not: request.userId! },
        OR: [{ subjectId: null }, { subjectId: { not: request.userId! } }],
      },
      select: {
        ...summaryFields,
        reporterId: true,
        targetId: true,
        reason: true,
        reporter: { select: { username: true } },
        subject: { select: { username: true } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 25,
    });
    const queue = await Promise.all(reports.map(async ({ reporterId, ...report }) => {
      const type = REPORT_TARGET_TYPES.find((value) => value === report.targetType);
      const target = type ? await reportTarget(reporterId, type, report.targetId) : null;
      return { ...report, content: target ? { text: target.text, hasImage: !!target.imageKey } : null };
    }));
    return reply.header("Cache-Control", "no-store").send({ reports: queue });
  });

  app.get<{ Params: { id: string } }>("/moderation/reports/:id/image", { preHandler: [requireAuth, requireModerator] }, async (request, reply) => {
    const report = await prisma.report.findUnique({
      where: { id: request.params.id },
      select: { reviewedAt: true, reporterId: true, subjectId: true, targetType: true, targetId: true },
    });
    if (!report || report.reviewedAt || report.reporterId === request.userId || report.subjectId === request.userId) {
      return reply.code(404).send();
    }
    const type = REPORT_TARGET_TYPES.find((value) => value === report.targetType);
    const target = type ? await reportTarget(report.reporterId, type, report.targetId) : null;
    const media = target?.imageKey ? await getMedia(target.imageKey) : null;
    if (!media || !/^image\/(?:png|jpeg|gif|webp|avif)$/.test(media.contentType)) return reply.code(404).send();
    return reply
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .type(media.contentType)
      .send(media.body);
  });

  app.post<{ Params: { id: string } }>("/moderation/reports/:id/decision", { preHandler: [requireAuth, requireModerator] }, async (request, reply) => {
    const input = reviewReportSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: input.error.flatten() });
    const moderatorId = request.userId!;
    const report = await prisma.report.findUnique({ where: { id: request.params.id } });
    if (!report || report.reporterId === moderatorId || report.subjectId === moderatorId) return reply.code(404).send();
    const { decision, reason } = input.data;
    if (report.reviewedAt) {
      if (report.reviewerId === moderatorId && report.decision === decision && report.decisionReason === reason) {
        return reply.code(204).send();
      }
      return reply.code(409).send({ error: "This report has already been reviewed." });
    }

    const type = REPORT_TARGET_TYPES.find((value) => value === report.targetType);
    const target = type && decision !== "dismissed" ? await reportTarget(report.reporterId, type, report.targetId) : null;
    if (decision !== "dismissed" && (!type || !target || target.subjectId !== report.subjectId)) {
      return reply.code(409).send({ error: "The reported content is unavailable. You can close the report with a reason." });
    }
    if (decision === "removed" && (!type || type === "user")) {
      return reply.code(400).send({ error: "Choose an outcome for the account report." });
    }

    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.report.updateMany({
        where: { id: report.id, reviewedAt: null },
        data: { reviewerId: moderatorId, decision, decisionReason: reason, reviewedAt: new Date() },
      });
      if (result.count !== 1) return false;
      if (decision === "removed" && type && type !== "user") {
        await removeReportedContent(transaction, type, report.targetId);
      }
      return true;
    });
    if (!updated) return reply.code(409).send({ error: "This report has already been reviewed." });
    return reply.code(204).send();
  });
}
