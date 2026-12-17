import type { ExternalFeedPost, ForYouDiscoveryPlatform } from "@app/shared";
import {
  bskyFeedToPosts, mastodonAccountToProfile, mastodonStatusesToPosts, parseYouTubeRss, stripHtml, youtubeDiscoveryShort,
} from "./external.js";
import type { BskyActor, BskyFeedItem, MastodonAccount, MastodonStatus } from "./external.js";

// Every request below has a fixed origin and is shared by all readers. No
// usernames, swipes, device identifiers or personal searches go upstream.
const blueskyFeeds = [
  "z72i7hdynmk6r22z27h6tvur/whats-hot",
  "z72i7hdynmk6r22z27h6tvur/hot-classic",
  "jfhpnnst6flqway4eaeqzj2a/for-science",
  "y7crv2yh74s7qhmtx3mvbgv5/art-new",
  "kkf4naxqmweop7dv4l2iqqf5/verified-news",
  "jcoy7v3a2t4rcfdh6i4kza25/astro",
  "4jrld6fwpnwqehtce56qshzv/game-dev",
  "ffkgesg3jsv2j7aagkzrtcvt/aaagllxbcbsje",
];
const tags = ["photography", "science", "food", "tech", "books", "sports", "gaming", "art", "nature", "reisen", "deutschland", "music"];
const channels = [
  ["UCsXVk37bltHxD1rDPwtNM8Q", "Kurzgesagt"],
  ["UCwRH985XgMYXQ6NxXDo8npw", "Dinge Erklärt – Kurzgesagt"],
  ["UCY1kMZp36IQSyNx_9h4mpCg", "Mark Rober"],
  ["UCHnyfMqiRRG1u-2MsSQLbXA", "Veritasium"],
  ["UCBJycsmduvYEL83R_U4JriQ", "Marques Brownlee"],
  ["UCdC0An4ZPNr_YiFiYoVbwaw", "Daily Dose of Internet"],
  ["UCsooa4yRKGN_zEE8iknghZA", "TED-Ed"],
  ["UC6nSFpj9HTCZ5t-N3Rm3-HA", "Vsauce"],
  ["UCBa659QWEk1AI4Tg--mrJ2A", "Tom Scott"],
  ["UCsT0YIqwnpJCM-mx7-gSA4Q", "TEDx Talks"],
  ["UCsAegdhiYLEoaFGuJFVrqFQ", "MotorTrend"],
  ["UC_x5XG1OV2P6uZZ5FSM9Ttw", "Google Developers"],
];

type Job = (signal: AbortSignal) => Promise<ExternalFeedPost[]>;
async function read(url: string, signal: AbortSignal, headers?: Record<string, string>) {
  const response = await fetch(url, {
    redirect: "error", headers: { "user-agent": "InTouch/1.0", ...headers },
    signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Public feed unavailable");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > 2_000_000) {
      await reader.cancel();
      throw new Error("Public feed too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

function https(raw?: string | null, hosts?: string[]) {
  if (!raw || raw.length > 2000) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password || (hosts && !hosts.includes(url.hostname))) return null;
    return url.href;
  } catch {
    return null;
  }
}

type Label = { val: string; neg?: boolean };
type BlueskyPost = NonNullable<BskyFeedItem["post"]> & {
  author?: BskyActor & { labels?: Label[] };
  record?: { reply?: unknown };
};
const excludeLabels = new Set(["!hide", "!warn", "!no-unauthenticated", "porn", "sexual", "nudity", "graphic-media", "gore", "adult"]);
const restricted = (labels?: Label[]) => labels?.some(({ val, neg }) => !neg && excludeLabels.has(val));
const bskyMedia = (url?: string | null) => https(url, ["cdn.bsky.app", "video.bsky.app"]);

export function fromBluesky(post: BlueskyPost): ExternalFeedPost[] {
  const author = post.author;
  if (!author?.did || !/^[a-z0-9._-]+$/i.test(author.handle) || author.handle === "handle.invalid" ||
    !post.uri?.startsWith("at://" + author.did + "/app.bsky.feed.post/") || !/\/[\w-]+$/.test(post.uri) ||
    post.record?.reply || restricted(post.labels) || restricted(author.labels) ||
    !(post.record?.createdAt || post.indexedAt)) return [];
  const [item] = bskyFeedToPosts(author.handle, [{ post }]);
  if (!item) return [];
  const mediaUrl = bskyMedia(item.mediaUrl);
  const thumbnailUrl = bskyMedia(item.thumbnailUrl ?? post.embed?.thumbnail);
  if (!item.text?.trim() && !mediaUrl && !thumbnailUrl) return [];
  return [{ ...item, mediaUrl, thumbnailUrl, authorName: author.displayName ?? null, authorAvatarUrl: bskyMedia(author.avatar) }];
}

function blueskyFeed(path: string): Job {
  return async signal => {
    const feed = "at://did:plc:" + path.replace("/", "/app.bsky.feed.generator/");
    const data: { feed: { post?: BlueskyPost; reply?: unknown; reason?: unknown }[] } = JSON.parse(await read(
      "https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed?limit=50&feed=" + encodeURIComponent(feed), signal,
    ));
    return data.feed.slice(0, 50).flatMap(row => row.post && !row.reply && !row.reason ? fromBluesky(row.post) : []);
  };
}

type Instance = "mastodon.social" | "mastodon.online";
type Status = MastodonStatus & {
  account: MastodonAccount & { suspended?: boolean };
  reblog?: unknown;
  in_reply_to_id?: string | null;
  card?: { type?: string; title?: string; author_name?: string; author_url?: string; provider_name?: string; url?: string };
};

function publicPost(status: Status) {
  return status.visibility === "public" && !status.sensitive && !status.spoiler_text?.trim() &&
    !status.reblog && !status.in_reply_to_id && status.account && !status.account.suspended && https(status.url);
}

export function fromMastodon(status: Status, instance: Instance): ExternalFeedPost[] {
  if (!publicPost(status) || !status.account.acct || !/^\d+$/.test(status.id)) return [];
  const profile = mastodonAccountToProfile(status.account, instance);
  if (!https(profile.profileUrl)) return [];
  const [item] = mastodonStatusesToPosts(profile, [status]);
  const hosts = ["files." + instance, instance];
  const attachment = status.media_attachments?.[0];
  const mediaUrl = attachment?.type === "image" ? https(attachment.url, hosts) : null;
  const thumbnailUrl = https(attachment?.preview_url, hosts);
  if (!item.text?.trim() && !mediaUrl && !thumbnailUrl) return [];
  return [{ ...item, mediaUrl, thumbnailUrl, authorAvatarUrl: https(profile.avatarUrl, hosts) }];
}

// Public link cards reach channels outside the RSS selection without a
// developer key. Record when a link was shared, never invent a video date.
// Ignore third-party embed HTML, tracking parameters and thumbnail URLs.
export function fromVideoLink(status: Status): ExternalFeedPost[] {
  const card = status.card;
  if (!publicPost(status) || card?.type !== "video" || card.provider_name !== "YouTube" ||
    !card.title?.trim() || !card.author_name?.trim()) return [];
  const hosts = ["www.youtube.com", "youtube.com", "m.youtube.com"];
  const channel = https(card.author_url, hosts);
  const url = https(card.url, [...hosts, "youtu.be"]);
  if (!url || !channel || !/^\/(@[^/]+|(c|channel|user)\/[^/]+)\/?$/.test(new URL(channel).pathname)) return [];
  const video = new URL(url);
  const id = video.hostname === "youtu.be" ? video.pathname.slice(1) : video.pathname === "/watch"
    ? video.searchParams.get("v") : video.pathname.match(/^\/shorts\/([\w-]+)$/)?.[1];
  if (!id || !/^[\w-]{11}$/.test(id)) return [];
  return [{
    platform: "youtube", externalId: id, text: card.title.slice(0, 250), authorName: card.author_name.slice(0, 128),
    authorHandle: card.author_name.slice(0, 128), authorAvatarUrl: null, profileUrl: new URL(channel).origin + new URL(channel).pathname,
    url: "https://www.youtube.com/watch?v=" + id, publishedAt: status.created_at, sharedAtSource: true, mediaUrl: null,
    isShort: video.pathname.startsWith("/shorts/") ? true : youtubeDiscoveryShort(undefined, card.title),
    thumbnailUrl: "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg",
  }];
}

function mastodonFeed(instance: Instance, path: string, video = false): Job {
  return async signal => {
    const data: Status[] = JSON.parse(await read("https://" + instance + "/api/v1/" + path + "?limit=40", signal));
    return data.slice(0, 40).flatMap(status => video ? fromVideoLink(status) : fromMastodon(status, instance));
  };
}

interface Video {
  id: string;
  status?: { privacyStatus?: string; uploadStatus?: string };
  snippet?: { title: string; publishedAt: string; channelId: string; channelTitle: string; liveBroadcastContent?: string };
  contentDetails?: { duration?: string; contentRating?: { ytRating?: string } };
}

export function fromYouTube({ id, snippet, status, contentDetails }: Video): ExternalFeedPost[] {
  if (!snippet?.title || !/^[\w-]{11}$/.test(id) || !/^UC[\w-]{22}$/.test(snippet.channelId) ||
    !snippet.channelTitle || status?.privacyStatus !== "public" || status.uploadStatus !== "processed" ||
    snippet.liveBroadcastContent === "upcoming" || contentDetails?.contentRating?.ytRating === "ytAgeRestricted") return [];
  return [{
    platform: "youtube", externalId: id, text: snippet.title, authorName: snippet.channelTitle,
    authorHandle: snippet.channelTitle, authorAvatarUrl: null, profileUrl: "https://www.youtube.com/channel/" + snippet.channelId,
    url: "https://www.youtube.com/watch?v=" + id, publishedAt: snippet.publishedAt, mediaUrl: null,
    isShort: youtubeDiscoveryShort(contentDetails?.duration, snippet.title),
    thumbnailUrl: "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg",
  }];
}

async function youtubeVideos(key: string, filter: Record<string, string>, signal: AbortSignal) {
  const query = new URLSearchParams({
    ...filter, part: "snippet,status,contentDetails",
    fields: "items(id,snippet(title,publishedAt,channelId,channelTitle,liveBroadcastContent),status(privacyStatus,uploadStatus),contentDetails(duration,contentRating))",
  });
  const data: { items: Video[] } = JSON.parse(await read("https://www.googleapis.com/youtube/v3/videos?" + query,
    signal, { "x-goog-api-key": key }));
  return data.items.slice(0, 50).flatMap(fromYouTube);
}

function popularVideos(key: string, regionCode: string, videoCategoryId: string): Job {
  return signal => youtubeVideos(key, { chart: "mostPopular", maxResults: "50", regionCode, videoCategoryId }, signal);
}

function youtubeChannel([externalId, handle]: string[]): Job {
  return async signal => {
    const xml = await read("https://www.youtube.com/feeds/videos.xml?channel_id=" + externalId, signal);
    const posts = parseYouTubeRss(xml, {
      handle, externalId, profileUrl: "https://www.youtube.com/channel/" + externalId, avatarUrl: null, displayName: handle,
    });
    return posts.filter(post => /^[\w-]{11}$/.test(post.externalId)).map(post => ({
      ...post, text: post.text ? stripHtml(post.text) : null, isShort: youtubeDiscoveryShort(undefined, post.text ?? ""),
    }));
  };
}

function jobsFor(platform: ForYouDiscoveryPlatform): Job[] {
  if (platform === "bluesky") return blueskyFeeds.map(blueskyFeed);
  if (platform === "mastodon") return [
    mastodonFeed("mastodon.social", "trends/statuses"),
    mastodonFeed("mastodon.online", "trends/statuses"),
    ...tags.map((tag, i) => mastodonFeed(i % 2 ? "mastodon.online" : "mastodon.social", "timelines/tag/" + tag)),
  ];
  const key = process.env.YOUTUBE_API_KEY;
  const charts = key ? ["DE", "US"].flatMap(region =>
    ["0", "17", "20", "27", "28"].map(category => popularVideos(key, region, category))) : [];
  return [
    ...charts.slice(0, 2),
    ...["youtube", "video", "gaming", "music"].map(tag => mastodonFeed("mastodon.social", "timelines/tag/" + tag, true)),
    ...channels.slice(0, 2).map(youtubeChannel),
    ...charts.slice(2),
    ...channels.slice(2).map(youtubeChannel),
  ];
}

export async function collectPublicPosts(platform: ForYouDiscoveryPlatform) {
  const jobs = jobsFor(platform);
  const deadline = AbortSignal.timeout(6000);
  const rows: ExternalFeedPost[][] = [];
  let cursor = 0;
  // A slow origin must not block other feeds. Keep the order independent
  // of completion time, so chart metadata wins over a later shared link.
  async function worker() {
    while (cursor < jobs.length && !deadline.aborted) {
      const i = cursor++;
      rows[i] = await jobs[i](deadline).catch(() => []);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  const distinct = new Map<string, ExternalFeedPost>();
  for (const post of rows.flat()) {
    const id = post.platform === "mastodon" ? post.url : post.externalId;
    if (!distinct.has(id) || (distinct.get(id)?.sharedAtSource && !post.sharedAtSource)) distinct.set(id, post);
  }
  const key = process.env.YOUTUBE_API_KEY;
  if (platform === "youtube" && key && !deadline.aborted) {
    // Look up public video IDs in batches, never individual readers' interests.
    // Successful responses also remove unavailable or age-restricted videos.
    // A provider outage leaves the public feed metadata as a fallback.
    const ids = [...distinct.values()].filter(post => post.sharedAtSource || post.isShort === undefined)
      .map(post => post.externalId);
    const batches = Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => ids.slice(i * 50, (i + 1) * 50));
    await Promise.all(batches.map(async group => {
      const confirmed = await youtubeVideos(key, { id: group.join(",") }, deadline).catch(() => null);
      if (!confirmed) return;
      const available = new Map(confirmed.map(post => [post.externalId, post]));
      for (const id of group) {
        const video = available.get(id);
        if (video) distinct.set(id, video);
        else distinct.delete(id);
      }
    }));
  }
  return [...distinct.values()];
}
