import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import TrainSuggestions, { type PreferenceChange } from "./TrainSuggestions.js";
import { FOR_YOU_DISCOVERY_PLATFORMS, rankSuggestionCandidates, selectSuggestions, trainingKey } from "@app/shared";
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
  personalized?: boolean;
  vote: SuggestionFeedback["vote"] | undefined;
};
function SuggestionRow({ suggestion, discover, pending, onVote, mode, priority, userId }: {
  userId: string;
  suggestion: Suggestion;
  discover?: boolean;
  pending: boolean;
  onVote: (change: PreferenceChange) => void;
  mode: FeedPreferences["feedMode"];
  priority?: boolean;
}) {
  const { item, key, context, vote, matchesMode } = suggestion;
  const more = vote === "more";
  const reason = more ? "You chose" : suggestion.personalized ? "From training" : discover ? "Discover"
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
        ? <PostCard post={item.post} currentUserId={userId} compact mediaPriority={priority} />
        : <ExternalPostCard item={item.external} compact discovery={discover} mediaPriority={priority} />}
    </li>
  );
}

function SuggestionsTimeline({ userId, preferences, sessionId, onOpenSettings, paused, minutes }: {
  userId: string;
  preferences: FeedPreferences;
  sessionId: string;
  onOpenSettings: () => void;
  paused: boolean;
  minutes: number;
}) {
  const client = useQueryClient();
  const preferenceKey = ["feed-preferences", userId];
  const discoveryMarker = useRef<HTMLButtonElement>(null);
  const [training, setTraining] = useState(false);
  const [visibleCount, setVisibleCount] = useState(DISCOVERY_BATCH);
  const [generation, setGeneration] = useState(0);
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

  const platforms = preferences.forYouDiscoveryPlatforms;
  const canDiscover = platforms.length > 0;
  const includeAll = useMutation({
    scope: { id: "feed-preferences-" + userId },
    mutationFn: () => apiFetch("/feed/preferences", {
      method: "PATCH", body: JSON.stringify({ forYouDiscoveryPlatforms: FOR_YOU_DISCOVERY_PLATFORMS }),
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: preferenceKey }),
  });
  const discover = useInfiniteQuery({
    queryKey: ["feed", "discovery", userId, sessionId, platforms.join(), preferences.feedMode,
      preferences.filterFeedByMode, preferences.showShorts, generation],
    initialPageParam: 0,
    queryFn: ({ signal, pageParam }) => apiFetch<ForYouDiscovery>(
      `/feed/suggestions/discover?session=${sessionId}&page=${pageParam}`, { signal }),
    getNextPageParam: page => page.nextPage ?? undefined,
    enabled: canDiscover && !paused,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  // More changes the order on the next visit. Less is immediate. The
  // training sheet keeps its own queue so matching behind it can update.
  const [initialFeedback] = useState(preferences.suggestionFeedback);
  const votes = useMemo(() => new Map(preferences.suggestionFeedback.map(({ key, vote }) => [key, vote])),
    [preferences.suggestionFeedback]);
  const ranking = useMemo(() => preferences.suggestionFeedback.filter(row =>
    row.signals || row.vote === "less" || initialFeedback.some(old => old.key === row.key && old.vote === row.vote)
  ), [preferences.suggestionFeedback, initialFeedback]);
  const forumItems = candidates.data?.items;
  const suggestions = useMemo(() =>
    selectSuggestions(forumItems ?? [], ranking, userId, preferences.feedMode)
      .map(post => ({ ...post, vote: votes.get(post.key) })),
    [forumItems, ranking, votes, userId, preferences.feedMode]);
  const recommended = useMemo(() => {
    const seen = new Set(forumItems?.flatMap(item => item.type === "external" ? [trainingKey(item)] : []) ?? []);
    return (discover.data?.pages ?? []).flatMap(page => page.posts.flatMap(post => {
      const currentVote = votes.get(post.key);
      const id = trainingKey(post.item);
      if (currentVote === "less" || votes.get(id) === "less" || seen.has(id)) return [];
      seen.add(id);
      return [{ ...post, vote: currentVote }];
    }));
  }, [discover.data, forumItems, votes]);

  const vote = useMutation({
    scope: { id: "feedback-" + userId },
    mutationFn: (feedback: PreferenceChange) => apiFetch<Pick<FeedPreferences, "suggestionFeedback" | "suggestionRevision">>(
      "/feed/suggestions/feedback", {
        method: "PUT",
        body: JSON.stringify({ ...feedback, revision: preferences.suggestionRevision }),
      },
    ),
    onSuccess: async (updated, change) => {
      await client.cancelQueries({ queryKey: preferenceKey });
      client.setQueryData<FeedPreferences>(preferenceKey, existing => {
        if (!existing || existing.suggestionRevision >= updated.suggestionRevision) return existing;
        return { ...existing, ...updated };
      });
      const hidden = change.vote === "less" && [...suggestions, ...recommended].find(item => item.key === change.key);
      setUndo(hidden ? { context: hidden.context, change: { key: hidden.key, vote: hidden.vote ?? "clear" } } : null);
    },
    onError: () => { void client.invalidateQueries({ queryKey: preferenceKey }); },
  });
  const trainingItems = useMemo(() => {
    if (!training) return [];
    const followed = rankSuggestionCandidates(forumItems ?? [], ranking, userId, preferences.feedMode);
    const cards: Suggestion["item"][] = [];
    const seen = new Set(votes.keys());
    for (let i = 0; i < Math.max(followed.length, recommended.length); i++) {
      for (const item of [followed[i]?.item, recommended[i]?.item]) {
        if (!item || (item.type === "post" && !item.post.text?.trim() && !item.post.imageKey)) continue;
        const id = trainingKey(item);
        if (seen.has(id)) continue;
        seen.add(id);
        cards.push(item);
      }
    }
    return cards;
  }, [forumItems, ranking, userId, preferences.feedMode, recommended, votes, training]);
  const startRevision = useRef(0);
  function closeTraining() {
    setTraining(false);
    vote.reset();
    if (preferences.suggestionRevision !== startRevision.current) {
      // Re-rank the entire public pool, including pages not yet requested.
      setVisibleCount(DISCOVERY_BATCH);
      setGeneration(value => value + 1);
    }
  }

  const loadPage = useCallback(() => {
    if (discover.isFetchNextPageError || discover.hasNextPage) void discover.fetchNextPage({ cancelRefetch: false });
    else if (discover.isError) void discover.refetch();
    if (candidates.isError) void candidates.refetch();
  }, [discover.hasNextPage, discover.isFetchNextPageError, discover.isError, discover.fetchNextPage,
    discover.refetch, candidates.isError, candidates.refetch]);

  const advance = useCallback(() => {
    if (visibleCount >= recommended.length) loadPage();
    else setVisibleCount(previous => Math.min(previous + DISCOVERY_BATCH, recommended.length));
  }, [visibleCount, recommended.length, loadPage]);
  const mayAdvance = !paused && !training && canDiscover && !discover.isError && !discover.isFetching &&
    (visibleCount < recommended.length || discover.hasNextPage);
  useEffect(() => {
    const button = discoveryMarker.current;
    if (!button || !mayAdvance || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      advance();
    }, { rootMargin: "0px 0px 320px" });
    observer.observe(button);
    return () => observer.disconnect();
  }, [advance, mayAdvance]);

  const unavailable = discover.data?.pages[0]?.unavailable ?? [];
  const renderPick = (suggestion: Suggestion, discover = false, priority = false) => (
    <SuggestionRow key={(discover ? "public:" : "forum:") + suggestion.item.id} userId={userId} suggestion={suggestion}
      discover={discover} priority={priority} mode={preferences.feedMode} pending={vote.isPending}
      onVote={feedback => vote.mutate(feedback)} />
  );
  const first = canDiscover && !discover.isError ? 2 : suggestions.length;
  const overflow = suggestions.slice(first);
  const publicRows = recommended.slice(0, visibleCount).map((suggestion, i) => renderPick(suggestion, true, i === 0 && !suggestions.length));
  overflow.forEach((post, index) => publicRows.splice(3 + 4 * index, 0, renderPick(post)));

  return <>
    <div className="for-you-timer">
      <details>
        <summary>How picks work</summary>
        <div className="pick-explainer">
          <p>Up to six posts from Forum, plus public posts from your chosen sources. Forum stays chronological.</p>
          <p>Train with a swipe. Similar topics, words and creators move up or down. Your viewing time never affects your picks.</p>
          <p>More promotes a hashtag or account. Less hides it here. Reset in Train or Feed settings to start fresh.</p>
          {preferences.feedMode !== "classic" && <p>{preferences.feedMode === "reading"
            ? "Reading gives text posts a head start." : "Entertainment gives photos and videos a head start."}</p>}
        </div>
      </details>
      <div className="picks-tools">
        <button type="button" className="train-open pressable" aria-haspopup="dialog" disabled={vote.isPending}
          onClick={() => { startRevision.current = preferences.suggestionRevision; setTraining(true); setUndo(null); }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
            <rect x="7.5" y="4.25" width="12" height="16" rx="3" transform="rotate(12 13.5 12.25)" />
            <path d="m5 5.2-.7.1a2.8 2.8 0 0 0-2 3.4l2.4 9.5M11 12l1.5 1.8 3.8-3.1" />
          </svg>
          Train
        </button>
        <time role="timer" aria-label="Daily time remaining">{minutes} min left</time>
      </div>
    </div>
    {training && <TrainSuggestions userId={userId} items={trainingItems} minutes={minutes}
      loading={candidates.isFetching || discover.isFetching} canLoad={canDiscover && discover.hasNextPage} loadMore={loadPage}
      failed={candidates.isError || discover.isError} onSave={change => vote.mutateAsync(change)}
      onClose={closeTraining} hasFeedback={preferences.suggestionFeedback.length > 0}
      onSources={() => { closeTraining(); onOpenSettings(); }} />}
    {!canDiscover && (
      <div className="pick-invite">
        <p>Include public posts from YouTube, Bluesky and Mastodon?</p>
        <button type="button" className="feed-card-action pressable" disabled={includeAll.isPending}
          onClick={() => includeAll.mutate()}>{includeAll.isPending ? "Adding…" : "Add all three"}</button>
        <button type="button" className="feed-card-action pressable" onClick={onOpenSettings}>Choose sources</button>
        {includeAll.isError && <p role="alert">Couldn’t update your sources. Try again.</p>}
      </div>
    )}
    {candidates.isPending && <p role="status" className="py-2 text-sm text-gray-500">Finding suggestions…</p>}
    {candidates.isError && <button type="button" className="feed-card-action" onClick={() => void candidates.refetch()}>Could not load suggestions. Retry</button>}
    {candidates.isSuccess && suggestions.length === 0 && !canDiscover && (
      <div className="py-4 text-sm text-gray-500">
        <p>No suggestions right now. Follow more accounts or adjust your feed filters.</p>
        <Link to="/people" className="feed-card-action pressable mt-1 underline underline-offset-2">Find accounts</Link>
      </div>
    )}
    {!training && vote.isError && <p role="alert" className="mb-2 text-sm text-red-600">Could not save your feedback. Try again.</p>}
    <p className="sr-only" role="status">{vote.isSuccess ? "Feedback saved." : ""}</p>
    {undo && <div className="pick-undo" role="status">
      <span className="min-w-0 truncate">Hidden · {undo.context}</span>
      <button type="button" className="pressable" disabled={vote.isPending} onClick={() => vote.mutate(undo.change)}>Undo</button>
    </div>}
    {suggestions.length > 0 && <ul aria-label="From Forum" className="pick-list">
      {suggestions.slice(0, first).map((suggestion, i) => renderPick(suggestion, false, i === 0))}
    </ul>}
    {canDiscover && (
      <section aria-label="Public discovery" className="pick-discovery">
        {publicRows.length > 0 && <ul className="pick-list">{publicRows}</ul>}
        {discover.isFetching && <p role="status" className="py-3 text-sm text-gray-500">Finding public posts…</p>}
        {discover.isError && (
          <button type="button" className="feed-card-action pressable" onClick={loadPage}>Could not load public posts. Retry</button>
        )}
        {discover.isSuccess && !discover.isFetching && !mayAdvance && !training && (
          <p className="py-3 text-sm text-gray-500">
            {recommended.length === 0 ? "No public posts match your settings right now." : "You’ve reached the end of these public posts."}
          </p>
        )}
        {unavailable.length > 0 && <p className="py-1 text-xs text-gray-500">
          No posts available from {unavailable.map(platform => PLATFORM_META[platform].label).join(", ")} right now.
        </p>}
        {mayAdvance && <button ref={discoveryMarker} type="button" onClick={advance} className="feed-card-action pressable my-2">
          Load more public posts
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
  const minutes = Math.ceil(session.remainingMs / 60_000);
  const resetTime = session.resetsAt ? new Date(session.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  if (session.state === "active" && session.sessionId) {
    return <SuggestionsTimeline key={session.sessionId} userId={userId} preferences={preferences}
      minutes={minutes} sessionId={session.sessionId} onOpenSettings={onOpenSettings} paused={paused} />;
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
