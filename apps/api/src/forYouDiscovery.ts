import { externalSuggestionKey, rankSuggestionCandidates } from "@app/shared";
import type { ExternalFeedPost, FeedMode, ForYouDiscovery, ForYouDiscoveryPlatform, SuggestionFeedback } from "@app/shared";
import { collectPublicPosts } from "./publicDiscoveryFeeds.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const FRESH_FOR_MS = 10 * 60 * 1000;
const RETRY_AFTER_MS = 45_000;
const STALE_FOR_MS = 60 * 60 * 1000;
const PAGE_SIZE = 24;

interface CachedCatalog {
  posts: ExternalFeedPost[];
  fetchedAt: number;
  expiresAt: number;
}

const cache = new Map<ForYouDiscoveryPlatform, CachedCatalog>();
const loading = new Map<ForYouDiscoveryPlatform, Promise<ExternalFeedPost[]>>();

async function readCatalog(platform: ForYouDiscoveryPlatform): Promise<ExternalFeedPost[]> {
  const previous = cache.get(platform);
  if (previous && previous.expiresAt > Date.now()) return previous.posts;
  const pending = loading.get(platform);
  if (pending) return pending;

  const request = collectPublicPosts(platform).then((posts) => {
    const now = Date.now();
    if (posts.length > 0) {
      cache.set(platform, { posts, fetchedAt: now, expiresAt: now + FRESH_FOR_MS });
      return posts;
    }
    const stale = previous && now - previous.fetchedAt < STALE_FOR_MS ? previous.posts : [];
    cache.set(platform, { posts: stale, fetchedAt: previous?.fetchedAt ?? now, expiresAt: now + RETRY_AFTER_MS });
    return stale;
  }).finally(() => loading.delete(platform));
  loading.set(platform, request);
  return request;
}

// Translation is limited to the exact public card that InTouch indexed.
// Never fetch a client-supplied link or accept replacement text.
export function discoveryText(reference: { platform: ForYouDiscoveryPlatform; externalId: string; url?: string }) {
  const snapshot = cache.get(reference.platform);
  if (!reference.url || !snapshot || Date.now() - snapshot.fetchedAt >= STALE_FOR_MS) return null;
  return snapshot.posts.find(post => post.url === reference.url && post.externalId === reference.externalId)?.text ?? null;
}

interface DiscoveryOptions {
  page?: number;
  filterByMode?: boolean;
  mode: FeedMode;
  showShorts: boolean;
  newsOnlyHandles: string[];
  feedback: SuggestionFeedback[];
  viewerId: string;
}

export function selectForYouDiscovery(posts: ExternalFeedPost[], options: DiscoveryOptions, now = Date.now()): ForYouDiscovery["posts"] {
  const newsAccounts = new Set(options.newsOnlyHandles.map((handle) => handle.toLowerCase()));
  const items = posts
    .filter((post) => {
      const published = Date.parse(post.publishedAt);
      if (!Number.isFinite(published) || published < now - 60 * DAY_MS || published > now + DAY_MS) return false;
      if (!/^https:\/\//.test(post.url) || (post.platform === "bluesky" && newsAccounts.has(post.authorHandle.toLowerCase()))) return false;
      if (!options.showShorts && (post.isShort === true || (post.platform === "youtube" && post.isShort !== false))) return false;
      if (options.filterByMode === false) return true;
      if (options.mode === "reading") return post.platform !== "youtube" && !!post.text && !post.mediaUrl;
      if (options.mode === "entertainment") return post.platform === "youtube" || !!post.mediaUrl || !!post.thumbnailUrl;
      return true;
    })
    .map((post) => ({ type: "external" as const, id: externalSuggestionKey(post), createdAt: post.publishedAt, external: post }));

  const seen = new Set<string>();
  const sourceCounts = new Map<string, number>();
  const rounds: ForYouDiscovery["posts"][] = [];
  for (const candidate of rankSuggestionCandidates(items, options.feedback, options.viewerId, options.mode)) {
    if (candidate.item.type !== "external" || seen.has(candidate.item.id)) continue;
    seen.add(candidate.item.id);
    const count = sourceCounts.get(candidate.source) ?? 0;
    sourceCounts.set(candidate.source, count + 1);
    const round = Math.floor(count / 2);
    (rounds[round] ??= []).push({
      item: candidate.item, key: candidate.key, context: candidate.context,
      vote: candidate.vote, personalized: candidate.personalized,
    });
  }
  // Give every available platform a slot near the top. Then interleave
  // its highest ranked candidates without letting any one network flood
  // the page simply because its public timeline posts more frequently.
  const sorted = rounds.flat();
  const queues = new Map<string, number[]>();
  sorted.forEach(({ item }, index) => {
    const platform = item.external.platform;
    if (!queues.has(platform)) queues.set(platform, []);
    queues.get(platform)!.push(index);
  });
  const result: typeof sorted = [];
  const offsets = new Map<string, number>();
  while (result.length < sorted.length) {
    const block: number[] = [];
    for (const [platform, indices] of queues) {
      const start = offsets.get(platform) ?? 0;
      const take = result.length === 0 ? 1 : 3;
      block.push(...indices.slice(start, start + take));
      offsets.set(platform, start + take);
    }
    for (const index of block.sort((a, b) => a - b)) result.push(sorted[index]);
  }
  return result;
}

export async function getForYouDiscovery(platforms: ForYouDiscoveryPlatform[], options: DiscoveryOptions): Promise<ForYouDiscovery> {
  const results = await Promise.all(platforms.map(async (platform) => ({ platform, posts: await readCatalog(platform) })));
  const ranked = selectForYouDiscovery(results.flatMap(({ posts }) => posts), options);
  const page = options.page ?? 0;
  const start = page * PAGE_SIZE;
  return {
    posts: ranked.slice(start, start + PAGE_SIZE),
    nextPage: start + PAGE_SIZE < ranked.length ? page + 1 : null,
    unavailable: results.filter(({ posts }) => posts.length === 0).map(({ platform }) => platform),
  };
}
