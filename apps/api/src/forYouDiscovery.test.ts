import { describe, expect, it, vi } from "vitest";
import type { ExternalFeedPost, FeedMode } from "@app/shared";
import * as feeds from "./publicDiscoveryFeeds.js";
import { trainingExample } from "@app/shared";
import { selectForYouDiscovery, getForYouDiscovery, discoveryText } from "./forYouDiscovery.js";

const now = Date.parse("2026-12-15T14:00:00Z");

function post(externalId: string, fields: Partial<ExternalFeedPost> = {}): ExternalFeedPost {
  return {
    platform: "bluesky", externalId, authorHandle: "someone", authorName: null, authorAvatarUrl: null,
    profileUrl: "https://bsky.app/profile/someone", text: "A public post", mediaUrl: null, thumbnailUrl: null,
    url: `https://bsky.app/profile/someone/post/${externalId}`, publishedAt: new Date(now).toISOString(),
    ...fields,
  };
}

const defaults = { mode: "classic" as FeedMode, viewerId: "reader", showShorts: true, newsOnlyHandles: [], feedback: [] };

describe("public For You suggestions", () => {
  it("respects the selected format, Shorts settings and news editions", () => {
    const media = { thumbnailUrl: "https://example.com/image.jpg" };
    const candidates = [
      post("text"),
      post("short", { platform: "youtube", isShort: true, ...media }),
      post("unknown-duration", { platform: "youtube", ...media }),
      post("long", { platform: "youtube", isShort: false, ...media }),
      post("news", { authorHandle: "publisher.example", ...media }),
      post("art", media),
    ];
    const entertainment = selectForYouDiscovery(candidates, {
      ...defaults, mode: "entertainment", showShorts: false, newsOnlyHandles: ["PUBLISHER.example"],
    }, now);
    expect(entertainment.map(({ item }) => item.external.externalId)).toEqual(["long", "art"]);
    const reading = selectForYouDiscovery(candidates, { ...defaults, mode: "reading" }, now);
    expect(reading.map(({ item }) => item.external.externalId)).toEqual(["text", "news", "art"]);
  });

  it("ranks explicit feedback, makes room for other sources and omits duplicates", () => {
    const recent = post("recent");
    const older = post("older", { text: "#architecture", publishedAt: new Date(now - 24 * 3600_000).toISOString() });
    const other = post("other", { authorHandle: "other", profileUrl: "https://bsky.app/profile/other" });
    const muted = post("less", { text: "#muted" });
    const extra = post("extra", { thumbnailUrl: "https://example.com/thumb.jpg" });
    const alias = post("recent", { url: "https://bsky.app/profile/alias/post/recent" });
    const result = selectForYouDiscovery([recent, older, extra, other, muted, alias], {
      ...defaults, feedback: [{ key: "topic:architecture", vote: "more" }, { key: "topic:muted", vote: "less" }],
    }, now);
    expect(result.map(({ item }) => item.external.externalId)).toEqual(["older", "recent", "other", "extra"]);
  });

  it("uses the chosen presentation as a soft preference unless filtering is on", () => {
    const media = post("photo", { mediaUrl: "https://example.test/one.jpg" });
    const text = post("text", { profileUrl: "https://example.test/another" });
    const mixed = selectForYouDiscovery([text, media], { ...defaults, mode: "entertainment", filterByMode: false }, now);
    expect(mixed.map(row => row.item.external.externalId)).toEqual(["photo", "text"]);
    const filtered = selectForYouDiscovery([text, media], { ...defaults, mode: "entertainment", filterByMode: true }, now);
    expect(filtered.map(row => row.item.external.externalId)).toEqual(["photo"]);
  });

  it("learns across platforms and keeps space for a less frequent network", () => {
    const items = Array.from({ length: 60 }, (_, i) => post("id-" + i, { profileUrl: "https://example.test/user-" + i }));
    const older = new Date(now - 12 * 3600_000).toISOString();
    const astronomy = post("sky", { text: "#space Moon", publishedAt: older });
    const youtube = post("yt", { platform: "youtube", profileUrl: "https://www.youtube.com/@space", text: "Astronomie", publishedAt: older });
    const mastodon = post("fedi", { platform: "mastodon", profileUrl: "https://mastodon.social/@user", publishedAt: older });
    const feedback = [trainingExample({ type: "external", id: "training", createdAt: older, external: youtube }, "more")];
    const results = selectForYouDiscovery([...items, youtube, mastodon, astronomy], { ...defaults, feedback }, now);
    expect(results.slice(0, 3).map(row => row.item.external.externalId).sort()).toEqual(["fedi", "sky", "yt"]);
    expect(results.find(row => row.item.external.externalId === "sky")?.personalized).toBe(true);
  });

  it("loads once across readers and pages past the old 96-post cap without leaking votes", async () => {
    // Give each item a stable publication order, even when building the
    // fixture crosses a millisecond boundary on a slower runner.
    const latest = Date.now();
    const rows = Array.from({ length: 129 }, (_, i) => post("many-" + i, {
      text: "#topic" + i, profileUrl: "https://example.test/u/" + i, publishedAt: new Date(latest - i * 1000).toISOString(),
    }));
    const reader = vi.spyOn(feeds, "collectPublicPosts").mockResolvedValue(rows);
    try {
      const [personal, first] = await Promise.all([
        getForYouDiscovery(["bluesky"], { ...defaults, feedback: [{ key: "topic:topic0", vote: "less" }] }),
        getForYouDiscovery(["bluesky"], { ...defaults, viewerId: "other" }),
      ]);
      expect(personal.posts[0].item.external.externalId).toBe("many-1");
      expect(first.posts[0].item.external.externalId).toBe("many-0");
      expect(first.posts).toHaveLength(24);
      const all = [...first.posts];
      let next = first.nextPage;
      while (next && next < 10) {
        const batch = await getForYouDiscovery(["bluesky"], { ...defaults, viewerId: "other", page: next });
        next = batch.nextPage;
        all.push(...batch.posts);
      }
      expect(next).toBeNull();
      expect(new Set(all.map(({ item }) => item.id)).size).toBe(rows.length);
      expect(reader).toHaveBeenCalledTimes(1);
      const reference = { platform: "bluesky" as const, externalId: rows[0].externalId, url: rows[0].url };
      expect(discoveryText(reference)).toBe(rows[0].text);
      expect(discoveryText({ ...reference, url: "https://example.test/mismatch" })).toBeNull();
    } finally {
      reader.mockRestore();
    }
  });
});
