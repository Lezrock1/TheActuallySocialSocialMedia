import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { externalSuggestionKey, selectSuggestions } from "@app/shared";
import type { FeedItem, FeedPreferences, ForYouDiscovery, SuggestionFeedback } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { fetchFriendsFeed } from "../lib/prefetch.js";
import { PLATFORM_META } from "../lib/platforms.js";
import { useForYouSession } from "../lib/useForYouSession.js";
import PostCard from "./PostCard.js";
import ExternalPostCard from "./ExternalPostCard.js";

const DISCOVERY_BATCH = 8;
type Suggestion = {
  item: Exclude<FeedItem, { type: "follow" }>;
  key: string;
  context: string;
  matchesMode?: boolean;
  vote: SuggestionFeedback["vote"] | undefined;
};
type PreferenceChange = { key: string; vote: SuggestionFeedback["vote"] | "clear" };

function SuggestionRow({ suggestion, discover, pending, onVote, mode, priority }: {
  suggestion: Suggestion;
  discover?: boolean;
  pending: boolean;
  onVote: (change: PreferenceChange) => void;
  mode: FeedPreferences["feedMode"];
  priority?: boolean;
}) {
  const { item, key, context, vote, matchesMode } = suggestion;
  const more = vote === "more";
  const reason = more ? "You chose" : discover ? "Discover"
    : matchesMode ? mode === "reading" ? "Reading" : "Entertainment" : "From Forum";
  return (
    <li className="pick">
      <div className="pick-controls">
        <p className="min-w-0 truncate" title={context}>
          {reason} <span aria-hidden="true">·</span> <strong>{context}</strong>
        </p>
        <button type="button" className="pressable" aria-pressed={more} disabled={pending}
          aria-label={more ? `Undo more like ${context}` : `More like ${context}`}
          onClick={() => onVote({ key, vote: more ? "clear" : "more" })}>
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={more ? "m3.5 10 4 4L16.5 5" : "M3 10h14M10 3v14"} />
          </svg>
          More
        </button>
        <button type="button" className="pressable" disabled={pending}
          aria-label={`Less like ${context}`} onClick={() => onVote({ key, vote: "less" })}>
          <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M3 10h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          Less
        </button>
      </div>
      {item.type === "post"
        ? <PostCard post={item.post} compact mediaPriority={priority} />
        : <ExternalPostCard item={item.external} compact discovery={discover} mediaPriority={priority} />}
    </li>
  );
}

function SuggestionsTimeline({ userId, preferences, sessionId, onOpenSettings, paused }: {
  userId: string;
  preferences: FeedPreferences;
  sessionId: string;
  onOpenSettings: () => void;
  paused: boolean;
}) {
  const client = useQueryClient();
  const preferenceKey = ["feed-preferences", userId];
  const discoveryMarker = useRef<HTMLButtonElement>(null);
  const [discoveryRequested, setDiscoveryRequested] = useState(false);
  const [visibleCount, setVisibleCount] = useState(DISCOVERY_BATCH);
  const candidates = useQuery({
    queryKey: ["feed", "suggestions", userId, preferences.filterFeedByMode ? preferences.feedMode : "classic", preferences.showShorts],
    queryFn: ({ signal }) => fetchFriendsFeed(null, signal, 48),
  });
  const [undo, setUndo] = useState<{ context: string; change: PreferenceChange } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timeout = window.setTimeout(() => setUndo(null), 6500);
    return () => window.clearTimeout(timeout);
  }, [undo]);

  const vote = useMutation({
    mutationFn: (feedback: PreferenceChange) => apiFetch<Pick<FeedPreferences, "suggestionFeedback" | "suggestionRevision">>(
      "/feed/suggestions/feedback", {
        method: "PUT",
        body: JSON.stringify({ ...feedback, revision: preferences.suggestionRevision }),
      },
    ),
    onSuccess: (updated, change) => {
      client.setQueryData<FeedPreferences>(preferenceKey, (existing) => {
        if (!existing || existing.suggestionRevision >= updated.suggestionRevision) return existing;
        return { ...existing, ...updated };
      });
      const hidden = change.vote === "less" && [...suggestions, ...recommended].find((item) => item.key === change.key);
      setUndo(hidden ? { context: hidden.context, change: { key: hidden.key, vote: hidden.vote ?? "clear" } } : null);
    },
    onError: () => { void client.invalidateQueries({ queryKey: preferenceKey }); },
  });
  // Apply new boosts on the next visit. Marking a post must not move it under
  // the reader's finger. Hiding a topic and undoing it take effect right away.
  const [initialFeedback] = useState(preferences.suggestionFeedback);
  const votes = useMemo(() => new Map(preferences.suggestionFeedback.map(({ key, vote }) => [key, vote])),
    [preferences.suggestionFeedback]);
  const suggestions = useMemo(() => {
    const ranking = initialFeedback.filter(({ key, vote }) => vote === "more" && votes.get(key) === vote);
    for (const [key, vote] of votes) if (vote === "less") ranking.push({ key, vote });
    return selectSuggestions(candidates.data?.items ?? [], ranking, userId, preferences.feedMode)
      .map((post) => ({ ...post, vote: votes.get(post.key) }));
  }, [candidates.data, initialFeedback, votes, userId, preferences.feedMode]);
  const followedExternal = useMemo(() => new Set(
    candidates.data?.items.flatMap((item) => item.type === "external" ? [externalSuggestionKey(item.external)] : []) ?? []
  ), [candidates.data]);
  const platforms = preferences.forYouDiscoveryPlatforms ?? [];
  const canDiscover = platforms.length > 0;
  const discover = useQuery({
    queryKey: ["feed", "discovery", userId, sessionId, platforms.join(), preferences.feedMode, preferences.showShorts],
    queryFn: ({ signal }) => apiFetch<ForYouDiscovery>(`/feed/suggestions/discover?session=${sessionId}`, { signal }),
    enabled: canDiscover && discoveryRequested && !paused,
    staleTime: 60_000,
    retry: false,
  });
  const recommended = useMemo(() => {
    return (discover.data?.posts ?? []).flatMap((post) => {
      const currentVote = votes.get(post.key);
      if (currentVote === "less" || followedExternal.has(externalSuggestionKey(post.item.external))) return [];
      return [{ ...post, vote: currentVote }];
    });
  }, [discover.data, followedExternal, votes]);

  const advance = useCallback(() => {
    if (!discoveryRequested) setDiscoveryRequested(true);
    else setVisibleCount((previous) => Math.min(previous + DISCOVERY_BATCH, recommended.length));
  }, [discoveryRequested, recommended.length]);
  const mayAdvance = !paused && canDiscover && !candidates.isPending && !discover.isError &&
    (!discoveryRequested || (!discover.isFetching && visibleCount < recommended.length));

  useEffect(() => {
    const button = discoveryMarker.current;
    if (!button || !mayAdvance || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      advance();
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [advance, mayAdvance, visibleCount]);

  return <>
    {candidates.isPending && <p role="status" className="py-2 text-sm text-gray-500">Finding suggestions…</p>}
    {candidates.isError && <button type="button" className="feed-card-action" onClick={() => void candidates.refetch()}>Could not load suggestions. Retry</button>}
    {candidates.isSuccess && suggestions.length === 0 && !canDiscover && (
      <div className="py-4 text-sm text-gray-500">
        <p>No suggestions right now. Follow more accounts or adjust your feed filters.</p>
        <Link to="/people" className="feed-card-action pressable mt-1 underline underline-offset-2">Find accounts</Link>
      </div>
    )}
    {vote.isError && <p role="alert" className="mb-2 text-sm text-red-600">Could not save your feedback. Try again.</p>}
    <p className="sr-only" role="status">{vote.isSuccess ? "Feedback saved." : ""}</p>
    {undo && <div className="pick-undo" role="status">
      <span className="min-w-0 truncate">Hidden · {undo.context}</span>
      <button type="button" className="pressable" disabled={vote.isPending} onClick={() => vote.mutate(undo.change)}>Undo</button>
    </div>}
    {suggestions.length > 0 && <ul aria-label="From Forum" className="pick-list">
      {suggestions.map((suggestion, index) => <SuggestionRow mode={preferences.feedMode} priority={index === 0} key={suggestion.item.id} suggestion={suggestion} pending={vote.isPending}
        onVote={(feedback) => vote.mutate(feedback)} />)}
    </ul>}
    {!canDiscover && candidates.isSuccess && (
      <div className="pick-invite">
        <h2>{suggestions.length > 0 ? "That’s your selection for now." : "Discover beyond Forum"}</h2>
        <p>Want more? Add public posts from YouTube, Bluesky or Mastodon.</p>
        <button type="button" className="feed-card-action pressable" onClick={onOpenSettings}>Choose sources</button>
      </div>
    )}
    {canDiscover && !candidates.isPending && (
      <section aria-label="Public discovery" className="pick-discovery">
        <div className="pick-discovery-header">
          <h2>Discover beyond Forum</h2>
          <button type="button" className="feed-card-action pressable" onClick={onOpenSettings}>Sources</button>
        </div>
        {discoveryRequested && discover.isPending && <p role="status" className="py-3 text-sm text-gray-500">Finding public posts…</p>}
        {discover.isError && (
          <button type="button" className="feed-card-action pressable" onClick={() => void discover.refetch()}>
            Could not load public posts. Retry
          </button>
        )}
        {recommended.length > 0 && <ul className="pick-list">
          {recommended.slice(0, visibleCount).map((suggestion) => <SuggestionRow key={suggestion.item.id} suggestion={suggestion}
            discover mode={preferences.feedMode} pending={vote.isPending} onVote={(feedback) => vote.mutate(feedback)} />)}
        </ul>}
        {discover.isSuccess && !discover.isFetching && !mayAdvance && (
          <p className="py-3 text-sm text-gray-500">
            {recommended.length === 0 ? "No public posts match your settings right now." : "You’ve reached the end of these public posts."}
          </p>
        )}
        {discover.data?.unavailable.length ? (
          <p className="py-1 text-xs text-gray-500">
            No posts available from {discover.data.unavailable.map((platform) => PLATFORM_META[platform].label).join(", ")} right now.
          </p>
        ) : null}
        {mayAdvance && <button ref={discoveryMarker} type="button" onClick={advance} className="feed-card-action pressable my-2">
          {discoveryRequested ? "Load more public posts" : "Show public posts"}
        </button>}
      </section>
    )}
  </>;
}

export default function FeedSuggestions({ userId, preferences, onOpenSettings, paused }: {
  userId: string;
  preferences: FeedPreferences;
  onOpenSettings: () => void;
  paused: boolean;
}) {
  const session = useForYouSession(paused);
  const seconds = Math.ceil(session.remainingMs / 1000);
  const resetTime = session.resetsAt ? new Date(session.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  if (session.state === "active" && session.sessionId) {
    return <>
      <div className="for-you-timer">
        <details>
          <summary>How picks work</summary>
          <div className="pick-explainer">
            <p>Up to six recent posts from people you follow. We show different accounts before repeating one.</p>
            <p>Choose More to see this hashtag or account higher next time. Less hides it here. Forum stays chronological.</p>
            {preferences.feedMode !== "classic" && <p>{preferences.feedMode === "reading"
              ? "Reading gives text posts a head start." : "Entertainment gives photos and videos a head start."}</p>}
          </div>
        </details>
        <time role="timer" aria-label="Daily time remaining">
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="10" cy="10" r="8" opacity=".18" />
            <circle cx="10" cy="10" r="8" pathLength="1" strokeDasharray="1" strokeLinecap="round" transform="rotate(-90 10 10)"
              strokeDashoffset={1 - Math.min(1, seconds / (preferences.forYouDailyMinutes * 60))} />
          </svg>
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} left
        </time>
      </div>
      <SuggestionsTimeline userId={userId} preferences={preferences} sessionId={session.sessionId}
        onOpenSettings={onOpenSettings} paused={paused} />
    </>;
  }
  if (session.state === "limit") return (
    <div className="space-y-2 py-3 text-sm">
      <p role="status" className="font-semibold">You’ve reached your For You limit.</p>
      {resetTime && <p className="text-gray-500">Resets at {resetTime}.</p>}
      <button type="button" className="feed-card-action pressable" onClick={onOpenSettings}>Feed settings</button>
    </div>
  );
  if (session.state === "busy" || session.state === "error") return (
    <div className="space-y-2 py-3 text-sm">
      <p role="status">{session.state === "busy" ? "For You is open in another tab or device." : "Could not check your For You time."}</p>
      <button type="button" className="feed-card-action pressable" onClick={session.retry}>Try again</button>
    </div>
  );
  if (session.state === "disabled") return <p role="status" className="py-3 text-sm">For You is turned off.</p>;
  return <p role="status" className="py-3 text-sm text-gray-500">Opening For You…</p>;
}
