import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { newsScheduleSchema, type NewsEdition, type NewsEditionPage, type NewsPreview, type NewsSource } from "@app/shared";
import { requireAuth } from "../auth/middleware.js";
import { prisma } from "../db.js";
import { nextNewsDelivery } from "../newsSchedule.js";
import { isValidTimeZone } from "../quietHours.js";

const sourceSelect = {
  id: true, handle: true, displayName: true, newsMinutes: true, newsTimeZone: true,
  newsOnly: true, newsNextAt: true, newsEnabledAt: true,
} satisfies Prisma.ExternalFollowSelect;
const editionInclude = {
  items: { orderBy: [{ publishedAt: "desc" }, { id: "desc" }] },
} satisfies Prisma.NewsEditionInclude;
const EDITIONS_PER_PAGE = 10;

function toSource(source: Prisma.ExternalFollowGetPayload<{ select: typeof sourceSelect }>): NewsSource {
  return {
    id: source.id, handle: source.handle, displayName: source.displayName,
    minutes: source.newsMinutes, timeZone: source.newsTimeZone, newsOnly: source.newsOnly,
    nextAt: source.newsNextAt?.toISOString() ?? null,
  };
}

function toEdition(edition: Prisma.NewsEditionGetPayload<{ include: typeof editionInclude }>): NewsEdition {
  return {
    id: edition.id,
    scheduledAt: edition.scheduledAt.toISOString(),
    items: edition.items.map(({ id, source, url, excerpt, publishedAt }) => ({
      id, source, url, excerpt, publishedAt: publishedAt.toISOString(),
    })),
  };
}

export async function newsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/news/sources", { preHandler: requireAuth }, async (request) => {
    const sources = await prisma.externalFollow.findMany({
      where: { userId: request.userId!, platform: "bluesky" },
      select: sourceSelect,
      orderBy: { handle: "asc" },
    });
    return { sources: sources.map(toSource) };
  });

  app.patch<{ Params: { id: string } }>("/news/sources/:id", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = newsScheduleSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { minutes, timeZone, newsOnly } = parsed.data;
    if (!isValidTimeZone(timeZone)) return reply.code(400).send({ error: "Unknown time zone" });

    const where = { id: request.params.id, userId: request.userId!, platform: "bluesky" };
    const source = await prisma.externalFollow.findUnique({ where, select: sourceSelect });
    if (!source) return reply.code(404).send({ error: "News source not found" });

    const orderedMinutes = [...minutes].sort((a, b) => a - b);
    const enabled = orderedMinutes.length > 0;
    const changed = timeZone !== source.newsTimeZone || orderedMinutes.join() !== source.newsMinutes.join();
    const now = new Date();
    const updated = await prisma.externalFollow.update({
      where,
      data: {
        newsMinutes: orderedMinutes,
        newsTimeZone: timeZone,
        newsOnly: enabled && newsOnly,
        newsEnabledAt: enabled ? (source.newsEnabledAt ?? now) : null,
        ...(changed ? { newsNextAt: nextNewsDelivery(now, orderedMinutes, timeZone) } : {}),
        ...(!enabled ? { newsSyncedAt: null } : {}),
      },
      select: sourceSelect,
    }).catch((error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2025") return null;
      throw error;
    });
    if (!updated) return reply.code(404).send({ error: "News source not found" });
    return { source: toSource(updated) };
  });

  app.get("/news/preview", { preHandler: requireAuth }, async (request): Promise<NewsPreview> => {
    const row = await prisma.newsEdition.findFirst({
      where: { userId: request.userId! },
      orderBy: { scheduledAt: "desc" },
      select: { id: true, scheduledAt: true, _count: { select: { items: true } } },
    });
    return { latest: row && {
      id: row.id, scheduledAt: row.scheduledAt.toISOString(), itemCount: row._count.items,
    } };
  });

  app.get<{ Querystring: { before?: string } }>("/news/editions", { preHandler: requireAuth }, async (request, reply) => {
    const before = request.query.before === undefined ? null : new Date(request.query.before);
    if (before && !Number.isFinite(before.getTime())) return reply.code(400).send({ error: "Invalid edition cursor" });
    const rows = await prisma.newsEdition.findMany({
      where: { userId: request.userId!, ...(before ? { scheduledAt: { lt: before } } : {}) },
      include: editionInclude,
      orderBy: { scheduledAt: "desc" },
      take: EDITIONS_PER_PAGE + 1,
    });
    const editions = rows.slice(0, EDITIONS_PER_PAGE).map(toEdition);
    const result: NewsEditionPage = {
      editions, nextCursor: rows.length > EDITIONS_PER_PAGE ? editions.at(-1)!.scheduledAt : null,
    };
    return result;
  });

  app.get<{ Params: { id: string } }>("/news/editions/:id", { preHandler: requireAuth }, async (request, reply) => {
    const edition = await prisma.newsEdition.findUnique({
      where: { id: request.params.id, userId: request.userId! },
      include: editionInclude,
    });
    if (!edition) return reply.code(404).send({ error: "News edition not found" });
    return { edition: toEdition(edition) };
  });
}
