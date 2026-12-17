import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { FEED_MODES, FOR_YOU_DISCOVERY_PLATFORMS, FOR_YOU_MAX_MINUTES, FOR_YOU_MIN_MINUTES, SIGNAL_LIMIT, TRAINING_LIMIT } from "@app/shared";
import type { FeedPreferences } from "@app/shared";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";
import { advanceForYouSession, canReadForYouDiscovery } from "../forYouBudget.js";
import { getForYouDiscovery } from "../forYouDiscovery.js";

const platformsSchema = z.array(z.enum(FOR_YOU_DISCOVERY_PLATFORMS)).max(FOR_YOU_DISCOVERY_PLATFORMS.length)
  .refine((platforms) => new Set(platforms).size === platforms.length);
const sessionIdSchema = z.uuid();
const sessionPatch = z.strictObject({
  sessionId: sessionIdSchema,
  action: z.enum(["start", "refresh", "pause"]),
});

const preferencesPatch = z.object({
  feedMode: z.enum(FEED_MODES).optional(),
  filterFeedByMode: z.boolean().optional(),
  showShorts: z.boolean().optional(),
  suggestionsEnabled: z.boolean().optional(),
  forYouDiscoveryPlatforms: platformsSchema.optional(),
  forYouDailyMinutes: z.number().int().min(FOR_YOU_MIN_MINUTES).max(FOR_YOU_MAX_MINUTES).optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

const directLimit = 80;
const directKey = z.string().min(3).max(1000).regex(/^(topic|person|source):[^\r\n]+$/u);
const trainingKey = z.string().regex(/^train:[a-f0-9]{16}$/);
const vote = z.enum(["more", "less"]);
const signals = z.array(z.string().regex(/^(author|tag|word|group):[a-f0-9]{16}$/))
  .min(1).max(SIGNAL_LIMIT).refine(values => new Set(values).size === values.length);
const directEntry = z.strictObject({ key: directKey, vote });
const trainingEntry = z.strictObject({ key: trainingKey, vote, signals });
const revision = z.number().int().nonnegative();
const feedbackPatch = z.union([
  directEntry.extend({ revision }),
  trainingEntry.extend({ revision }),
  z.strictObject({ key: z.union([directKey, trainingKey]), vote: z.literal("clear"), revision }),
]);
const storedFeedback = z.array(z.union([directEntry, trainingEntry])).max(directLimit + TRAINING_LIMIT);

export const feedPreferencesSelect = {
  feedMode: true,
  filterFeedByMode: true,
  showShorts: true,
  suggestionsEnabled: true,
  forYouDiscoveryPlatforms: true,
  forYouDailyMinutes: true,
  suggestionRevision: true,
  suggestionFeedback: true,
} as const;

export async function feedPreferenceRoutes(app: FastifyInstance): Promise<void> {
  app.get("/feed/preferences", { preHandler: requireAuth }, async (request, reply) => {
    const data = await prisma.user.findUniqueOrThrow({ where: { id: request.userId! }, select: feedPreferencesSelect });
    const parsed = storedFeedback.safeParse(data.suggestionFeedback);
    const platforms = platformsSchema.safeParse(data.forYouDiscoveryPlatforms);
    const response: FeedPreferences = {
      ...data,
      forYouDiscoveryPlatforms: platforms.success ? platforms.data : [],
      suggestionFeedback: parsed.success ? parsed.data : [],
    };
    return reply.send(response);
  });

  app.patch("/feed/preferences", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = preferencesPatch.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid feed preferences" });
    await prisma.user.update({
      where: { id: request.userId! },
      data: {
        ...parsed.data,
        ...(parsed.data.suggestionsEnabled === false ? { suggestionRevision: { increment: 1 } } : {}),
      },
    });
    return reply.code(204).send();
  });

  app.post("/feed/suggestions/session", { preHandler: requireAuth }, async (request, reply) => {
    const input = sessionPatch.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: "Invalid For You session" });
    const userId = request.userId!;
    const result = await prisma.$transaction(async (transaction) => {
      // Serialize the budget with other devices and preference updates for this account.
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const user = await transaction.user.findUniqueOrThrow({
        where: { id: userId }, select: { forYouDailyMinutes: true, suggestionsEnabled: true, forYouUsage: true },
      });
      const { snapshot, update } = advanceForYouSession(
        user.forYouUsage, new Date(), user.forYouDailyMinutes, user.suggestionsEnabled,
        input.data.sessionId, input.data.action,
      );
      if (update) {
        await transaction.forYouUsage.upsert({ where: { userId }, create: { userId, ...update }, update });
      }
      return snapshot;
    }, { isolationLevel: "ReadCommitted" });
    return reply.header("Cache-Control", "no-store").send(result);
  });

  app.get<{ Querystring: { session?: string; page?: string } }>("/feed/suggestions/discover", { preHandler: requireAuth }, async (request, reply) => {
    const page = z.string().regex(/^\d{1,3}$/).transform(Number).safeParse(request.query.page ?? "0");
    if (!page.success) return reply.code(400).send({ error: "Invalid discovery page" });
    const sessionId = sessionIdSchema.safeParse(request.query.session);
    if (!sessionId.success) return reply.code(400).send({ error: "Invalid For You session" });
    const userId = request.userId!;
    const readSettings = () => prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        ...feedPreferencesSelect, forYouUsage: true, hiddenExternalPlatforms: true,
        externalFollows: { where: { platform: "bluesky", newsOnly: true }, select: { handle: true } },
      },
    });
    const canDiscover = (user: Awaited<ReturnType<typeof readSettings>>) =>
      user.suggestionsEnabled && canReadForYouDiscovery(user.forYouUsage, new Date(), sessionId.data, user.forYouDailyMinutes);
    const settings = await readSettings();
    if (!canDiscover(settings)) return reply.code(409).send({ error: "Open For You to discover more posts." });

    const selected = platformsSchema.safeParse(settings.forYouDiscoveryPlatforms);
    const platforms = selected.success ? selected.data.filter((platform) => !settings.hiddenExternalPlatforms.includes(platform)) : [];
    if (!platforms.length) return reply.header("Cache-Control", "no-store").send({ posts: [], unavailable: [] });
    const feedback = storedFeedback.safeParse(settings.suggestionFeedback);
    const result = await getForYouDiscovery(platforms, {
      viewerId: userId, mode: settings.feedMode, showShorts: settings.showShorts,
      filterByMode: settings.filterFeedByMode, page: page.data,
      feedback: feedback.success ? feedback.data : [],
      newsOnlyHandles: settings.externalFollows.map(({ handle }) => handle),
    });
    const current = await readSettings();
    if (!canDiscover(current) || current.suggestionRevision !== settings.suggestionRevision ||
      current.filterFeedByMode !== settings.filterFeedByMode ||
      current.externalFollows.map(f => f.handle).sort().join() !== settings.externalFollows.map(f => f.handle).sort().join() ||
      current.feedMode !== settings.feedMode || current.showShorts !== settings.showShorts ||
      current.forYouDiscoveryPlatforms.join() !== settings.forYouDiscoveryPlatforms.join() ||
      current.hiddenExternalPlatforms.join() !== settings.hiddenExternalPlatforms.join()) {
      return reply.code(409).send({ error: "Your For You session or settings changed. Try again." });
    }
    return reply.header("Cache-Control", "no-store").send(result);
  });

  app.put("/feed/suggestions/feedback", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = feedbackPatch.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid suggestion feedback" });
    const { key, vote, revision } = parsed.data;
    const userId = request.userId!;
    const preferences = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { suggestionFeedback: true, suggestionsEnabled: true, suggestionRevision: true },
    });
    if (!preferences.suggestionsEnabled || preferences.suggestionRevision !== revision) {
      return reply.code(409).send({ error: "Suggestions changed. Try again." });
    }
    const previous = storedFeedback.safeParse(preferences.suggestionFeedback);
    const others = previous.success ? previous.data.filter((entry) => entry.key !== key) : [];
    const entry = "signals" in parsed.data ? { key, vote, signals: parsed.data.signals } : { key, vote };
    const combined = vote === "clear" ? others : [entry, ...others];
    // Swipes roll off independently of explicit topic and account choices.
    let direct = 0, training = 0;
    const next = combined.filter(row => "signals" in row ? ++training <= TRAINING_LIMIT : ++direct <= directLimit);
    const update = await prisma.user.updateMany({
      where: { id: userId, suggestionsEnabled: true, suggestionRevision: revision },
      data: { suggestionFeedback: next, suggestionRevision: { increment: 1 } },
    });
    if (update.count === 0) return reply.code(409).send({ error: "Suggestions changed. Try again." });
    return reply.send({ suggestionFeedback: next, suggestionRevision: revision + 1 });
  });

  app.delete("/feed/suggestions/feedback", { preHandler: requireAuth }, async (request, reply) => {
    await prisma.user.update({
      where: { id: request.userId! },
      data: { suggestionFeedback: [], suggestionRevision: { increment: 1 } },
    });
    return reply.code(204).send();
  });
}
