import { externalSuggestionKey, rankSuggestionCandidates } from "@app/shared";
import type { ExternalFeedPost, ExternalProfile, FeedMode, ForYouDiscovery, ForYouDiscoveryPlatform, SuggestionFeedback } from "@app/shared";
import { fetchPublicDiscoveryPosts, resolveProfile } from "./external.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const FRESH_FOR_MS = 10 * 60 * 1000;
const RETRY_AFTER_MS = 45_000;
const STALE_FOR_MS = 60 * 60 * 1000;
const MAX_POSTS = 96;

// Discovery uses known public accounts, independent of anyone's follows or login at the provider.
const authors = {
  bluesky: ["weratedogs.com", "hankgreen.bsky.social", "georgetakei.com", "ign.com", "theverge.com", "nasa.gov", "tagesschau.de", "theguardian.com"],
  mastodon: ["eff@mastodon.social", "feditips@mstdn.social", "molly0xfff@hachyderm.io", "curator@mastodon.art", "gutjahr@social.tchncs.de"],
};
const channels = [
  ["UCsXVk37bltHxD1rDPwtNM8Q", "Kurzgesagt"],
  ["UCwRH985XgMYXQ6NxXDo8npw", "Dinge Erklärt – Kurzgesagt"],
  ["UCY1kMZp36IQSyNx_9h4mpCg", "Mark Rober"],
  ["UCHnyfMqiRRG1u-2MsSQLbXA", "Veritasium"],
  ["UCBJycsmduvYEL83R_U4JriQ", "Marques Brownlee"],
  ["UCdC0An4ZPNr_YiFiYoVbwaw", "Daily Dose of Internet"],
];

function channelProfile([externalId, handle]: string[]): ExternalProfile {
  return {
    platform: "youtube", externalId, handle, displayName: handle, avatarUrl: null,
    profileUrl: `https://www.youtube.com/channel/${externalId}`,
  };
}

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

  const sources = platform === "youtube"
    ? channels.map(async (channel) => fetchPublicDiscoveryPosts(channelProfile(channel)))
    : authors[platform].map(async (handle) => {
        const profile = await resolveProfile(platform, handle);
        return profile ? fetchPublicDiscoveryPosts(profile) : [];
      });
  const request = Promise.allSettled(sources).then((results) => {
    const now = Date.now();
    const posts = results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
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

interface DiscoveryOptions {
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
      if (options.mode === "reading") return post.platform !== "youtube" && !!post.text && !post.mediaUrl;
      if (options.mode === "entertainment") return post.platform === "youtube" || !!post.mediaUrl || !!post.thumbnailUrl;
      return true;
    })
    .map((post) => ({ type: "external" as const, id: externalSuggestionKey(post), createdAt: post.publishedAt, external: post }));

  const seen = new Set<string>();
  const sourceCounts = new Map<string, number>();
  const rounds: ForYouDiscovery["posts"][] = [];
  for (const candidate of rankSuggestionCandidates(items, options.feedback, options.viewerId)) {
    if (candidate.item.type !== "external" || seen.has(candidate.item.id)) continue;
    seen.add(candidate.item.id);
    const count = sourceCounts.get(candidate.source) ?? 0;
    sourceCounts.set(candidate.source, count + 1);
    const round = Math.floor(count / 2);
    (rounds[round] ??= []).push({ item: candidate.item, key: candidate.key, context: candidate.context, vote: candidate.vote });
  }
  return rounds.flat().slice(0, MAX_POSTS);
}

export async function getForYouDiscovery(platforms: ForYouDiscoveryPlatform[], options: DiscoveryOptions): Promise<ForYouDiscovery> {
  const results = await Promise.all(platforms.map(async (platform) => ({ platform, posts: await readCatalog(platform) })));
  return {
    posts: selectForYouDiscovery(results.flatMap(({ posts }) => posts), options),
    unavailable: results.filter(({ posts }) => posts.length === 0).map(({ platform }) => platform),
  };
}
