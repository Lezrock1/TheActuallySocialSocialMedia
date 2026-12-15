import { extractHashtags } from "./hashtags.js";
import type { FeedItem, SuggestionFeedback } from "./index.js";

const HOUR_MS = 60 * 60 * 1000;

export function selectSuggestions(items: FeedItem[], feedback: SuggestionFeedback[], viewerId: string) {
  const votes = new Map(feedback.map(({ key, vote }) => [key, vote]));
  const candidates = items.flatMap((item) => {
    if (item.type === "follow" || (item.type === "post" && item.post.author.id === viewerId)) return [];
    if (item.type === "external" && !/^https?:\/\//i.test(item.external.url)) return [];

    const source = item.type === "post"
      ? `person:${item.post.author.id}`
      : `source:${item.external.platform}:${item.external.profileUrl.slice(0, 900)}`;
    const text = item.type === "post" ? item.post.text : item.external.text;
    const topic = extractHashtags(text ?? "")[0];
    const key = topic ? `topic:${topic}` : source;
    const vote = votes.get(key);
    if (vote === "less") return [];
    return [{
      item,
      source,
      key,
      context: topic ? `#${topic}` : item.type === "post"
        ? `@${item.post.author.username}` : item.external.authorName ?? item.external.authorHandle,
      vote,
      score: Date.parse(item.createdAt) + (vote === "more" ? 36 * HOUR_MS : 0),
    }];
  }).sort((a, b) => b.score - a.score);

  const sources = new Map<string, number>();
  const seen = new Set<string>();
  const results: typeof candidates = [];
  for (const candidate of candidates) {
    const item = candidate.item;
    const content = item.type === "post"
      ? item.id
      : JSON.stringify([item.external.platform, item.external.externalId, item.external.url]);
    const count = sources.get(candidate.source) ?? 0;
    if (count >= 2 || seen.has(content)) continue;
    results.push(candidate);
    seen.add(content);
    sources.set(candidate.source, count + 1);
    if (results.length === 6) break;
  }
  return results;
}
