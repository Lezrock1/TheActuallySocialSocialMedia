import { describe, expect, it } from "vitest";
import { selectSuggestions } from "@app/shared";
import type { FeedItem } from "@app/shared";

function post(id: string, authorId: string, text: string, hoursAgo: number): FeedItem {
  const createdAt = new Date(Date.UTC(2026, 11, 15, 12 - hoursAgo)).toISOString();
  return {
    type: "post", id, createdAt,
    post: {
      id, text, createdAt, imageKey: null, mediaType: "image", visibility: "public", circle: null,
      author: { id: authorId, username: authorId, displayName: null, avatarKey: null, createdAt, joinedByInvitation: false },
      parentPostId: null, pollId: null, replyCount: 0, commentCount: 0, factCheckCount: 0,
    },
  };
}

describe("For You", () => {
  const items = [
    post("fresh", "alex", "A new post", 0),
    post("second", "bea", "Something about #Architecture", 12),
    post("old", "cam", "An old post about #architecture", 120),
  ];

  it("uses explicit feedback with a bounded boost and restores recency after reset", () => {
    const ordered = selectSuggestions(items, [{ key: "topic:architecture", vote: "more" }], "viewer");
    expect(ordered.map(({ item }) => item.id)).toEqual(["second", "fresh", "old"]);
    expect(selectSuggestions(items, [], "viewer").map(({ item }) => item.id)).toEqual(["fresh", "second", "old"]);
  });

  it("prefers reading or media without dropping other formats or overriding explicit feedback", () => {
    const photo = post("photo", "dani", "A quiet view", 4);
    if (photo.type !== "post") throw new Error("Missing test post");
    photo.post.imageKey = "sample";
    const recent = [items[0], photo, post("story", "emma", "A longer read", 5)];
    const ids = (mode: "reading" | "entertainment" | "classic") =>
      selectSuggestions(recent, [], "viewer", mode).map(({ item }) => item.id);
    expect(ids("classic")).toEqual(["fresh", "photo", "story"]);
    expect(ids("reading")).toEqual(["fresh", "story", "photo"]);
    expect(ids("entertainment")).toEqual(["photo", "fresh", "story"]);
    const votes = [{ key: "person:dani", vote: "less" as const }];
    expect(selectSuggestions(recent, votes, "viewer", "entertainment").map(({ item }) => item.id)).toEqual(["fresh", "story"]);
  });

  it("shows a first post from every available author before repeating a source", () => {
    const recent = [items[0], items[0], post("another", "alex", "Another post", 1), items[1], items[2]];
    expect(selectSuggestions(recent, [], "viewer").map(({ item }) => item.id)).toEqual(["fresh", "second", "old", "another"]);
  });

  it("applies less feedback to matching topics across authors", () => {
    const ordered = selectSuggestions(items, [{ key: "topic:architecture", vote: "less" }], "viewer");
    expect(ordered.map(({ item }) => item.id)).toEqual(["fresh"]);
  });

  it("excludes the viewer's own posts and makes room for different authors", () => {
    const recent = [...items, post("mine", "viewer", "Own post", 0),
      post("second-alex", "alex", "Another post", 1), post("third-alex", "alex", "Third post", 2),
      ...Array.from({ length: 10 }, (_, index) => post(`other-${index}`, `author-${index}`, "Another author", index + 3)),
    ];
    const ordered = selectSuggestions(recent, [], "viewer");
    expect(ordered).toHaveLength(6);
    expect(ordered.map(({ item }) => item.id)).not.toContain("mine");
    expect(ordered.map(({ item }) => item.id)).not.toContain("third-alex");
  });
});
