import { describe, expect, it } from "vitest";
import { rankSuggestionCandidates, selectSuggestions, SIGNAL_LIMIT, trainingExample, trainingKey } from "@app/shared";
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

describe("explicit training", () => {
  function card(id: string, authorId: string, text: string, hours = 0) {
    const item = post(id, authorId, text, hours);
    if (item.type !== "post") throw new Error("Missing test post");
    return item;
  }
  const voted = card("original", "vera", "Wandern im Sommer #Alpen #trail");
  const similar = card("mountains", "toby", "Hiking in the mountains", 10);
  const recent = card("today", "lisa", "An evening at the cinema");
  const posts = [recent, similar];

  it("transfers interest across languages and accounts without storing captions or direct identifiers", () => {
    const vote = trainingExample(voted, "more");
    expect(vote.key).toMatch(/^train:[a-f0-9]{16}$/);
    expect(JSON.stringify(vote)).not.toMatch(/Sommer|Alpen|Wandern|vera|original/i);
    const picks = selectSuggestions(posts, [vote], "reader");
    expect(picks.map(p => p.item.id)).toEqual(["mountains", "today"]);
    expect(picks[0].personalized).toBe(true);
    expect(selectSuggestions(posts, [], "reader")[0].item.id).toBe("today");
  });

  it("learns non-leading tags and new vocabulary beyond the built-in groups", () => {
    const other = card("other", "noa", "#fieldnotes #trail", 15);
    const hobby = card("ceramic", "noa", "Experiments with porcelain");
    const more = card("pottery", "bob", "Throwing porcelain bowls", 4);
    expect(selectSuggestions([recent, other], [trainingExample(voted, "more")], "reader")[0].item.id).toBe("other");
    expect(selectSuggestions([recent, more], [trainingExample(hobby, "more")], "reader")[0].item.id).toBe("pottery");
  });

  it("ignores distribution tags in training and keeps the first four relevant tags", () => {
    const sample = card("one", "sample", "#Shorts #YouTubeShorts #FYP #trending #pottery");
    const plain = card("one", "sample", "#pottery");
    expect(trainingExample(sample, "more")).toEqual(trainingExample(plain, "more"));
    const noTopic = card("plain", "other", "#shorts #viral");
    const relevant = card("seen", "person", "#pottery", 12);
    const ranked = rankSuggestionCandidates([noTopic, relevant], [trainingExample(sample, "more")], "reader");
    expect(ranked.map(p => p.item.id)).toEqual(["seen", "plain"]);
    expect(ranked[1].learnedHours).toBe(0);
  });

  it("one swipe contributes only its strongest shared feature, even for the same creator", () => {
    const example = card("sample", "hero", "#funny #comedy #satire");
    const followup = card("joke", "hero", "#funny #comedy #satire");
    const positive = trainingExample(example, "more");
    const negative = trainingExample(example, "less");
    expect(rankSuggestionCandidates([followup], [positive], "reader")[0].learnedHours).toBe(24);
    expect(rankSuggestionCandidates([followup], [negative], "reader")[0].learnedHours).toBe(-24);
  });

  it("a left swipe hides just this post and demotes related work without blocking an author", () => {
    const feedback = [trainingExample(voted, "less")];
    const other = card("diff", "vera", "Film premiere");
    const ordered = selectSuggestions([voted, similar, other], feedback, "reader");
    expect(ordered.map(p => p.item.id)).toEqual(["diff", "mountains"]);
    expect(selectSuggestions([voted], [], "reader")).toHaveLength(1);
  });

  it("gives new choices more weight, respects explicit exclusions and caps learned boosts", () => {
    const newer = card("new", "eve", "Hiking");
    const preference = trainingExample(voted, "more");
    const changed = trainingExample(newer, "less");
    const tied = [recent, card("equal", "pete", "Nature")];
    expect(selectSuggestions(tied, [changed, preference], "reader")[0].item.id).toBe("today");
    expect(selectSuggestions(tied, [preference, changed], "reader")[0].item.id).toBe("equal");
    expect(selectSuggestions(posts, [preference, { key: "person:toby", vote: "less" }], "reader")).toHaveLength(1);
    const many = Array.from({ length: 60 }, (_, i) => trainingExample(card(String(i), "toby", "Hiking in the mountains"), "more"));
    expect(selectSuggestions([recent, card("old", "toby", "Hiking in the mountains", 100)], many, "reader")[0].item.id).toBe("today");
  });

  it("keeps a stable identity across page wrappers, is bounded, and ignores untrusted link text", () => {
    expect(trainingKey({ ...voted, id: "in-another-page" })).toBe(trainingKey(voted));
    const links = card("tiny", "v", "https://example.test/architecture/#alpen @somebody");
    expect(trainingExample(links, "more").signals).toHaveLength(1);
    const busy = card("busy", "v", "#abc #def #ghi #jkl #mno art science music nature design technology travel books games");
    expect(trainingExample(busy, "more").signals!.length).toBeLessThanOrEqual(SIGNAL_LIMIT);
  });
});
