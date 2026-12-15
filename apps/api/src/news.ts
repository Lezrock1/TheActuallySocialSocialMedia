import { prisma } from "./db.js";
import { syncNewsFollow } from "./external.js";
import { nextNewsDelivery } from "./newsSchedule.js";
import { sendNewsEditionPush } from "./pushNotifications.js";

const MINUTE = 60_000;
const PUSH_RETRY = 5 * MINUTE;
const PUSH_MAX_AGE = 24 * 60 * MINUTE;
const SOURCE_CONCURRENCY = 4;

function newsExcerpt(text: string | null): string | null {
  const excerpt = text?.replace(/\s+/gu, " ").trim();
  if (!excerpt) return null;
  const characters = Array.from(excerpt);
  if (characters.length <= 240) return excerpt;
  const head = characters.slice(0, 239).join("");
  const lastSpace = head.lastIndexOf(" ");
  return `${lastSpace > 195 ? head.slice(0, lastSpace) : head}…`;
}

async function buildEdition(userId: string, scheduledAt: Date, now: Date): Promise<void> {
  const sources = await prisma.externalFollow.findMany({
    where: { userId, platform: "bluesky", newsNextAt: scheduledAt, newsEnabledAt: { not: null } },
    orderBy: { id: "asc" },
  });
  // Cached posts are still available if a source is temporarily unreachable.
  for (let index = 0; index < sources.length; index += SOURCE_CONCURRENCY) {
    await Promise.allSettled(sources.slice(index, index + SOURCE_CONCURRENCY).map(syncNewsFollow));
  }

  await prisma.$transaction(async (transaction) => {
    const active: typeof sources = [];
    for (const source of sources) {
      const advance = await transaction.externalFollow.updateMany({
        where: {
          id: source.id, newsNextAt: scheduledAt, newsEnabledAt: source.newsEnabledAt,
          newsMinutes: { equals: source.newsMinutes }, newsTimeZone: source.newsTimeZone,
        },
        data: { newsNextAt: nextNewsDelivery(now, source.newsMinutes, source.newsTimeZone) },
      });
      if (advance.count) active.push(source);
    }
    if (!active.length) return;

    const posts = await transaction.externalPost.findMany({
      where: {
        newsItem: null,
        OR: active.map((source) => ({
          followId: source.id,
          externalId: { startsWith: `at://${source.externalId}/` },
          publishedAt: { gte: source.newsEnabledAt!, lte: now },
        })),
      },
      include: { follow: { select: { displayName: true, handle: true } } },
      orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    });
    if (!posts.length) return;

    const edition = await transaction.newsEdition.upsert({
      where: { userId_scheduledAt: { userId, scheduledAt } },
      create: { userId, scheduledAt, nextPushAt: now },
      update: {},
      select: { id: true },
    });
    await transaction.newsEditionItem.createMany({
      data: posts.map((post) => ({
        editionId: edition.id, externalPostId: post.id, source: post.follow.displayName || post.follow.handle,
        url: post.url, excerpt: newsExcerpt(post.text), publishedAt: post.publishedAt,
      })),
      skipDuplicates: true,
    });
  });
}

type NewsLogger = { error: (error: unknown, message: string) => void };

export async function runNewsJob(now: Date, logger: NewsLogger): Promise<void> {
  const slots = await prisma.externalFollow.groupBy({
    by: ["userId", "newsNextAt"],
    where: { newsNextAt: { lte: now }, platform: "bluesky", newsEnabledAt: { not: null } },
    orderBy: [{ newsNextAt: "asc" }, { userId: "asc" }],
    take: 16,
  });
  for (const { userId, newsNextAt } of slots) {
    if (!newsNextAt) continue;
    await buildEdition(userId, newsNextAt, now).catch((error) => logger.error(error, "Could not build News edition"));
  }

  const pending = await prisma.newsEdition.findMany({
    where: { nextPushAt: { lte: now } },
    orderBy: { nextPushAt: "asc" },
    include: { _count: { select: { items: true } } },
    take: 50,
  });
  for (const edition of pending) {
    const expired = now.getTime() - edition.createdAt.getTime() >= PUSH_MAX_AGE;
    const retryAt = new Date(now.getTime() + PUSH_RETRY);
    const claim = await prisma.newsEdition.updateMany({
      where: { id: edition.id, nextPushAt: edition.nextPushAt },
      data: { nextPushAt: expired ? null : retryAt },
    });
    if (!claim.count || expired) continue;
    try {
      if (await sendNewsEditionPush(edition.userId, edition.id, edition._count.items)) {
        await prisma.newsEdition.updateMany({
          where: { id: edition.id, nextPushAt: retryAt },
          data: { nextPushAt: null },
        });
      }
    } catch (error) {
      logger.error(error, "Could not send News push");
    }
  }
}

export function startNewsJob(logger: NewsLogger): void {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await runNewsJob(new Date(), logger);
    } catch (error) {
      logger.error(error, "News job failed");
    } finally {
      running = false;
    }
  }
  void tick();
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), MINUTE).unref();
  }, MINUTE - (Date.now() % MINUTE)).unref();
}
