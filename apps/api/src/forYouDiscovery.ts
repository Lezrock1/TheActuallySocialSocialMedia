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

// A vertical feed may have hundreds of posts from this morning and only
// a handful of travel videos from the past fortnight. Reserve one in three
// positions per platform for strong matches. The other positions keep
// the normal recency order with explicit boosts and negative feedback.
function mixInterests(indices: number[], priority: (index: number) => number, neutral: (index: number) => boolean) {
  const preferred = indices.filter(index => priority(index) > 0).sort((a, b) => priority(b) - priority(a));
  if (!preferred.length) return indices;
  const fresh = indices.filter(neutral);
  const mixed: number[] = [];
  const used = new Set<number>();
  let regular = 0, match = 0, explore = 0;
  while (mixed.length < indices.length) {
    while (used.has(indices[regular])) regular++;
    while (used.has(preferred[match])) match++;
    while (used.has(fresh[explore])) explore++;
    // One rating streak should not fill the whole screen. When available,
    // offer a fresh post without a positive or negative signal every sixth slot.
    let index: number;
    if (mixed.length % 3 === 0 && match < preferred.length) index = preferred[match++];
    else if (mixed.length % 6 === 5 && explore < fresh.length) index = fresh[explore++];
    else index = indices[regular++];
    mixed.push(index);
    used.add(index);
  }
  return mixed;
}

function interestPriority(hours: number, publishedAt: string, video: boolean, now: number) {
  if (hours < 8) return 0;
  // Time continues to matter. A video can remain useful longer than
  // a fast-moving status update. One weak word match cannot earn a slot.
  const age = Math.max(0, now - Date.parse(publishedAt)) / 3_600_000;
  const scale = video ? 8 : 24;
  return hours - scale * Math.log1p(age / scale);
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
  const priority = new Map<string, number>();
  const rated = new Set<string>();
  const neutral = new Set<string>();
  const rounds: ForYouDiscovery["posts"][] = [];
  for (const candidate of rankSuggestionCandidates(items, options.feedback, options.viewerId, options.mode)) {
    if (candidate.item.type !== "external" || seen.has(candidate.item.id)) continue;
    seen.add(candidate.item.id);
    if (candidate.rated) rated.add(candidate.item.id);
    if (!candidate.vote && candidate.learnedHours === 0) neutral.add(candidate.item.id);
    // Keep repeated posts by one author in their assigned later rounds.
    const count = sourceCounts.get(candidate.source) ?? 0;
    sourceCounts.set(candidate.source, count + 1);
    const round = Math.floor(count / 2);
    if (!count && candidate.personalized && !candidate.rated) {
      priority.set(candidate.item.id, interestPriority(candidate.learnedHours, candidate.item.createdAt,
        candidate.item.external.platform === "youtube", now));
    }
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
  for (const [platform, indices] of queues) {
    const fresh = indices.filter(i => !rated.has(sorted[i].item.id));
    const known = indices.filter(i => rated.has(sorted[i].item.id));
    const mixed = mixInterests(fresh, i => priority.get(sorted[i].item.id) ?? 0, i => neutral.has(sorted[i].item.id));
    queues.set(platform, [...mixed, ...known]);
  }
  const result: typeof sorted = [];
  // Compare only the head of each platform. Sorting a whole block here
  // would undo the interest and discovery slots inside a single source.
  for (let offset = 0; result.length < sorted.length; offset++) {
    const block: number[] = [];
    for (const indices of queues.values()) {
      if (offset < indices.length) block.push(indices[offset]);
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
