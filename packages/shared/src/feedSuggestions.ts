import { suggestionSource, trainingKey, trainRanker } from "./feedTraining.js";
import { extractHashtags } from "./hashtags.js";
import type { ExternalFeedPost, FeedItem, FeedMode, SuggestionFeedback } from "./index.js";

const HOUR_MS = 60 * 60 * 1000;

export function externalSuggestionKey(post: ExternalFeedPost): string {
  return JSON.stringify([post.platform, post.externalId, post.platform === "mastodon" ? post.url : null]);
}

export function rankSuggestionCandidates(items: FeedItem[], feedback: SuggestionFeedback[], viewerId: string, mode: FeedMode = "classic") {
  const votes = new Map(feedback.map(({ key, vote }) => [key, vote]));
  const scoreTraining = trainRanker(feedback);
  return items.flatMap((item) => {
    if (item.type === "follow" || (item.type === "post" && item.post.author.id === viewerId)) return [];
    if (item.type === "external" && !/^https?:\/\//i.test(item.external.url)) return [];

    const source = suggestionSource(item);
    const text = item.type === "post" ? item.post.text : item.external.text;
    const topic = extractHashtags(text ?? "")[0];
    const key = topic ? `topic:${topic}` : source;
    const vote = votes.get(key);
    const rating = votes.get(trainingKey(item));
    if (vote === "less" || rating === "less") return [];
    const learned = scoreTraining(item);
    const media = item.type === "post" ? !!item.post.imageKey
      : !!item.external.mediaUrl || !!item.external.thumbnailUrl || item.external.platform === "youtube";
    const matchesMode = mode === "reading" ? !!text?.trim() && !media : mode === "entertainment" && media;
    return [{
      item,
      source,
      key,
      context: topic ? `#${topic}` : item.type === "post"
        ? `@${item.post.author.username}` : item.external.authorName ?? item.external.authorHandle,
      vote,
      matchesMode,
      personalized: learned > 0,
      learnedHours: learned,
      rated: rating === "more",
      score: Date.parse(item.createdAt) + (learned + (vote === "more" ? 36 : 0) + (matchesMode ? 12 : 0)) * HOUR_MS,
    }];
  }).sort((a, b) => b.score - a.score);
}

export function selectSuggestions(items: FeedItem[], feedback: SuggestionFeedback[], viewerId: string, mode: FeedMode = "classic") {
  const candidates = rankSuggestionCandidates(items, feedback, viewerId, mode);
  const seen = new Set<string>();
  const sources = new Set<string>();
  const first: typeof candidates = [];
  const seconds: typeof candidates = [];
  const repeated = new Set<string>();
  // Give each source a turn before filling empty places with a second post.
  for (const candidate of candidates) {
    const { item, source } = candidate;
    const id = item.type === "post" ? `post:${item.id}` : externalSuggestionKey(item.external);
    if (seen.has(id)) continue;
    seen.add(id);
    if (!sources.has(source)) {
      sources.add(source);
      first.push(candidate);
      if (first.length === 6) break;
    } else if (!repeated.has(source)) {
      repeated.add(source);
      seconds.push(candidate);
    }
  }
  return [...first, ...seconds].slice(0, 6);
}
