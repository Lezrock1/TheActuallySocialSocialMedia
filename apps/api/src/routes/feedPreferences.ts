import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { FEED_MODES } from "@app/shared";
import type { FeedPreferences } from "@app/shared";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";

const preferencesPatch = z.object({
  feedMode: z.enum(FEED_MODES).optional(),
  filterFeedByMode: z.boolean().optional(),
  showShorts: z.boolean().optional(),
  suggestionsEnabled: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

const feedbackEntry = z.object({
  key: z.string().min(3).max(1000).regex(/^(topic|person|source):[^\r\n]+$/u),
  vote: z.enum(["more", "less"]),
}).strict();

const feedbackPatch = feedbackEntry.extend({ revision: z.number().int().nonnegative() });
const storedFeedback = z.array(feedbackEntry).max(80);

export const feedPreferencesSelect = {
  feedMode: true,
  filterFeedByMode: true,
  showShorts: true,
  suggestionsEnabled: true,
  suggestionRevision: true,
  suggestionFeedback: true,
} as const;

export async function feedPreferenceRoutes(app: FastifyInstance): Promise<void> {
  app.get("/feed/preferences", { preHandler: requireAuth }, async (request, reply) => {
    const data = await prisma.user.findUniqueOrThrow({ where: { id: request.userId! }, select: feedPreferencesSelect });
    const parsed = storedFeedback.safeParse(data.suggestionFeedback);
    const response: FeedPreferences = { ...data, suggestionFeedback: parsed.success ? parsed.data : [] };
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
    const next = [
      { key, vote },
      ...(previous.success ? previous.data.filter((entry) => entry.key !== key) : []),
    ].slice(0, 80);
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
