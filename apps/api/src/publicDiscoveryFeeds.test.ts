import { afterEach, describe, expect, it, vi } from "vitest";
import { collectPublicPosts, fromBluesky, fromMastodon, fromVideoLink, fromYouTube } from "./publicDiscoveryFeeds.js";

const when = "2026-12-15T12:34:56Z";
const status = {
  id: "123", content: "<p>Public post</p>", created_at: when, visibility: "public", sensitive: false,
  account: { id: "5", acct: "sample@other.test", username: "sample", url: "https://other.test/@sample" },
  url: "https://other.test/@sample/123",
  media_attachments: [{ type: "image", url: "https://files.mastodon.social/test.jpg" }],
  card: { type: "video", provider_name: "YouTube", title: "Test", author_name: "Creator",
    url: "https://youtu.be/123456789ab?tracking=removed", author_url: "https://www.youtube.com/@creator" },
};
const id = "123456789ab";
const video = {
  id, status: { privacyStatus: "public", uploadStatus: "processed" },
  snippet: { title: "Astronomy", channelId: "UC" + "1".repeat(22), channelTitle: "Creator", publishedAt: when },
  contentDetails: { duration: "PT3M12S" },
};

describe("public discovery sources", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("only includes original, publicly visible Bluesky posts, including creator labels", () => {
    const author = { handle: "sample.test", did: "did:plc:abc" };
    const item = { uri: "at://did:plc:abc/app.bsky.feed.post/123", author,
      record: { text: "Space", createdAt: when }, embed: { thumbnail: "https://video.bsky.app/thumb.jpg" } };
    expect(fromBluesky(item)[0]).toMatchObject({
      authorHandle: author.handle, text: "Space", thumbnailUrl: item.embed.thumbnail,
    });
    expect(fromBluesky({ ...item, author: { ...author, did: "did:plc:other" } })).toEqual([]);
    expect(fromBluesky({ ...item, record: { ...item.record, reply: {} } })).toEqual([]);
    expect(fromBluesky({ ...item, author: { ...author, labels: [{ val: "!no-unauthenticated" }] } })).toEqual([]);
    expect(fromBluesky({ ...item, labels: [{ val: "nudity" }] })).toEqual([]);
    expect(fromBluesky({ ...item, embed: { thumbnail: "https://external.test/untrusted.jpg" } })[0].thumbnailUrl).toBeNull();
  });

  it("respects Mastodon visibility and content warnings, including on shared video cards", () => {
    expect(fromMastodon(status, "mastodon.social")[0]).toMatchObject({
      authorHandle: "sample@other.test", mediaUrl: status.media_attachments[0].url, text: "Public post",
    });
    for (const change of [{ sensitive: true }, { spoiler_text: "warning" }, { visibility: "private" },
      { visibility: "unlisted" }, { reblog: {} }, { in_reply_to_id: "1" }, { url: "javascript:alert(1)" }]) {
      expect(fromMastodon({ ...status, ...change }, "mastodon.social")).toEqual([]);
      expect(fromVideoLink({ ...status, ...change })).toEqual([]);
    }
    const media_attachments = [{ type: "image", url: "https://external.test/file.jpg" }];
    expect(fromMastodon({ ...status, media_attachments }, "mastodon.social")[0].mediaUrl).toBeNull();
  });

  it("links YouTube directly, separates share time, rejects arbitrary domains and sensitive videos", () => {
    expect(fromVideoLink(status)[0]).toMatchObject({
      url: "https://www.youtube.com/watch?v=" + id, sharedAtSource: true, publishedAt: when,
    });
    for (const url of ["https://youtube.com.example.test/watch?v=" + id, "https://evil.test@youtube.com/watch?v=" + id,
      "https://youtu.be/not-valid", "https://www.youtube.com/redirect?q=bad"]) {
      expect(fromVideoLink({ ...status, card: { ...status.card, url } })).toEqual([]);
    }
    expect(fromYouTube(video)[0]).toMatchObject({ isShort: false, text: "Astronomy", externalId: id });
    expect(fromYouTube({ ...video, contentDetails: { duration: "PT2M" } })[0].isShort).toBe(true);
    expect(fromYouTube({ ...video, status: { ...video.status, privacyStatus: "unlisted" } })).toEqual([]);
    expect(fromYouTube({ ...video, contentDetails: { contentRating: { ytRating: "ytAgeRestricted" } } })).toEqual([]);
  });

  it("keeps the developer key on Google requests, tolerates provider errors and deduplicates videos", async () => {
    const marker = "server-only-test-marker";
    vi.stubEnv("YOUTUBE_API_KEY", marker);
    const calls: { url: string; key: string | null; redirect?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const key = new Headers(init.headers).get("x-goog-api-key");
      calls.push({ url, key, redirect: init.redirect });
      if (url.startsWith("https://www.googleapis.com/")) return Response.json({ items: [video] });
      if (url.startsWith("https://mastodon.social/")) return Response.json([status]);
      return new Response(null, { status: 503 });
    });
    const results = await collectPublicPosts("youtube");
    expect(results).toHaveLength(1);
    expect(results[0].text).toBe(video.snippet.title);
    expect(calls.some(({ key }) => key === marker)).toBe(true);
    for (const call of calls) {
      expect(call.redirect).toBe("error");
      expect(call.url).not.toContain(marker);
      expect(call.key).toBe(new URL(call.url).host === "www.googleapis.com" ? marker : null);
    }
    calls.length = 0;
    vi.stubEnv("YOUTUBE_API_KEY", "");
    expect((await collectPublicPosts("youtube"))[0]).toMatchObject({ externalId: id, sharedAtSource: true });
    expect(calls.some(({ key }) => key !== null)).toBe(false);
  });
});
