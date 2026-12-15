import { describe, expect, it } from "vitest";
import type { ExternalFeedPost, FeedMode } from "@app/shared";
import { selectForYouDiscovery } from "./forYouDiscovery.js";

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
});
