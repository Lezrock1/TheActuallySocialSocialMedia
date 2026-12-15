import { timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { qualityBatchSchema, qualityReleaseSchema } from "@app/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { env } from "../env.js";
import { byIp, createRateLimiter, rateLimitBy } from "../rateLimit.js";

const ingestLimiter = createRateLimiter({ windowMs: 60_000, max: 30 });
const querySchema = z.object({
  release: qualityReleaseSchema,
  days: z.coerce.number().int().min(1).max(30).default(7),
});
const milliseconds = [50, 100, 200, 300, 500, 1000, 1500, 2500, 4000, 6000, 10000, 30000, 120000];
const clsThousandths = [10, 25, 50, 100, 150, 250, 500, 1000, 2000, 10000, 120000000];

function matchesToken(authorization: string | undefined, token: string | undefined): boolean {
  if (!token || !authorization?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export async function qualityRoutes(app: FastifyInstance): Promise<void> {
  app.post("/system/quality", { bodyLimit: 8192, preHandler: rateLimitBy(ingestLimiter, byIp) }, async (request, reply) => {
    // A small text/plain request is compatible with a final, cross-origin keepalive flush.
    let body: unknown = request.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        return reply.code(400).send({ error: "Invalid quality measurements" });
      }
    }
    const result = qualityBatchSchema.safeParse(body);
    if (!result.success) return reply.code(400).send({ error: "Invalid quality measurements" });
    const { release, events } = result.data;
    const day = new Date();
    day.setUTCHours(0, 0, 0, 0);
    const aggregates = new Map<string, { route: string; metric: string; outcome: string; bucket: number; count: number; total: number }>();
    for (const { route, metric, outcome, value } of events) {
      const limits = metric === "cls" ? clsThousandths : milliseconds;
      const scaled = metric === "cls" ? Math.ceil(value * 1000) : Math.ceil(value);
      const bucket = scaled === 0 ? 0 : (limits.find((limit) => scaled <= limit) ?? limits[limits.length - 1]);
      const key = `${route}:${metric}:${outcome}:${bucket}`;
      const entry = aggregates.get(key);
      if (entry) {
        entry.count += 1;
        entry.total += value;
      } else {
        aggregates.set(key, { route, metric, outcome, bucket, count: 1, total: value });
      }
    }
    // Sort common keys to give concurrent writers a consistent row-lock order.
    const values = [...aggregates.keys()].sort().map((key) => {
      const entry = aggregates.get(key)!;
      return Prisma.sql`(${day}::date, ${release}, ${entry.route}, ${entry.metric}, ${entry.outcome}, ${entry.bucket}, ${entry.count}, ${entry.total})`;
    });
    await prisma.$executeRaw`
      INSERT INTO "QualityMetricBucket" ("day", "release", "route", "metric", "outcome", "bucket", "count", "total")
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("day", "release", "route", "metric", "outcome", "bucket")
      DO UPDATE SET "count" = "QualityMetricBucket"."count" + EXCLUDED."count", "total" = "QualityMetricBucket"."total" + EXCLUDED."total"
    `;
    return reply.code(204).send();
  });

  app.get("/system/quality", async (request, reply) => {
    if (!matchesToken(request.headers.authorization, env.qualityMetricsToken)) return reply.code(404).send();
    const query = querySchema.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "Provide a build release and up to 30 days" });
    const day = new Date();
    day.setUTCHours(0, 0, 0, 0);
    day.setUTCDate(day.getUTCDate() - query.data.days + 1);
    const rows = await prisma.qualityMetricBucket.groupBy({
      by: ["route", "metric", "outcome", "bucket"],
      where: { release: query.data.release, day: { gte: day } },
      _sum: { count: true, total: true },
      orderBy: [{ route: "asc" }, { metric: "asc" }, { outcome: "asc" }, { bucket: "asc" }],
    });
    const routes: Record<string, Record<string, {
      outcomes: Record<string, number>;
      successCount: number;
      successTotal: number;
      p75: number | null;
    }>> = {};
    for (const row of rows) {
      const route = routes[row.route] ??= {};
      const metric = route[row.metric] ??= { outcomes: {}, successCount: 0, successTotal: 0, p75: null };
      const count = row._sum.count ?? 0;
      metric.outcomes[row.outcome] = (metric.outcomes[row.outcome] ?? 0) + count;
      if (row.outcome === "ok") {
        metric.successCount += count;
        metric.successTotal += row._sum.total ?? 0;
      }
    }
    const cumulative = new Map<string, number>();
    for (const row of rows) {
      if (row.outcome !== "ok") continue;
      const key = `${row.route}:${row.metric}`;
      const metric = routes[row.route][row.metric];
      const count = (cumulative.get(key) ?? 0) + (row._sum.count ?? 0);
      cumulative.set(key, count);
      if (metric.p75 === null && count >= Math.ceil(metric.successCount * 0.75)) {
        metric.p75 = row.metric === "cls" ? row.bucket / 1000 : row.bucket;
      }
    }
    const summary = Object.fromEntries(Object.entries(routes).map(([route, metrics]) => [
      route,
      Object.fromEntries(Object.entries(metrics).map(([name, metric]) => {
        const { outcomes, successCount, successTotal, p75 } = metric;
        const failures = (outcomes.http4xx ?? 0) + (outcomes.http5xx ?? 0) + (outcomes.network ?? 0) + (outcomes.error ?? 0);
        const attempts = successCount + failures;
        return [name, {
          outcomes,
          ...(attempts > 0 ? { failureRate: failures / attempts } : {}),
          ...(successCount > 0 ? { average: successTotal / successCount, p75UpperBound: p75 } : {}),
        }];
      })),
    ]));
    return reply.header("Cache-Control", "no-store").send({ ...query.data, routes: summary });
  });
}
