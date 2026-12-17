import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { externalSuggestionKey, selectSuggestions } from "@app/shared";
import type { FeedItem, FeedPreferences, ForYouDiscovery, SuggestionFeedback } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { fetchFriendsFeed } from "../lib/prefetch.js";
import { mediaPosterUrl, mediaUrl } from "../lib/upload.js";
import { PLATFORM_META } from "../lib/platforms.js";
import ExternalPhoto, { externalPhotoUrl } from "./ExternalPhoto.js";
import { useForYouSession } from "../lib/useForYouSession.js";

const DISCOVERY_BATCH = 8;
type Suggestion = {
  item: Exclude<FeedItem, { type: "follow" }>;
  key: string;
  context: string;
  vote: SuggestionFeedback["vote"] | undefined;
};

function SuggestionRow({ suggestion, discover, pending, onVote }: {
  suggestion: Suggestion;
  discover?: boolean;
  pending: boolean;
  onVote: (feedback: SuggestionFeedback) => void;
}) {
  const { item, key, context, vote } = suggestion;
  const native = item.type === "post" ? item.post : null;
  const external = item.type === "external" ? item.external : null;
  const name = native ? `@${native.author.username}` : external?.authorName ?? external?.authorHandle;
  const text = native?.text ?? external?.text;
  const image = native?.imageKey ? (native.mediaType === "video" ? mediaPosterUrl(native.imageKey) : mediaUrl(native.imageKey))
    : external?.thumbnailUrl ?? external?.mediaUrl;
  const platform = external ? PLATFORM_META[external.platform] : null;
  const photo = external && externalPhotoUrl(external);
  const content = (
    <div className="min-w-0 flex-1">
      {discover && platform && (
        <span className={`mb-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${platform.badgeClass}`}>{platform.label}</span>
      )}
      <p className="truncate text-sm font-semibold text-gray-900">{name}</p>
      <p className={`mt-1 break-words text-sm text-gray-700 ${discover ? "line-clamp-3" : "line-clamp-2"}`}>
        {text || (native?.mediaType === "video" || external?.platform === "youtube" ? "Video" : "Photo")}
      </p>
    </div>
  );
  const imageClassName = `shrink-0 rounded-lg bg-gray-100 object-cover ${discover ? "h-16 w-24" : "h-14 w-14"}`;
  const preview = image && <img referrerPolicy={external ? "no-referrer" : undefined} draggable={false} loading="lazy"
    decoding="async" src={image} alt="" width={discover ? 96 : 56} height={discover ? 64 : 56}
    className={imageClassName} />;
  return <li className="py-3">
    {native
      ? <Link to={`/post/${native.id}`} className="flex items-center gap-3 rounded-xl">{content}{preview}</Link>
      : external && <div className="flex items-center gap-3">
        <a href={external.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name} on ${platform?.label}`}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl">{content}{!photo && preview}</a>
        {photo && <ExternalPhoto key={photo} src={photo} thumbnail={external.thumbnailUrl} author={external.authorHandle}
          small className="shrink-0 rounded-lg" imageClassName={imageClassName} />}
      </div>}
    {(!discover || vote === "more") && (
      <p className="mt-2 truncate text-xs text-gray-500">
        {vote === "more" ? `More like ${context}, as requested` : "Recent from your follows"}
      </p>
    )}
    <div className="mt-0.5 flex flex-wrap items-center gap-1">
      <button type="button" className="feed-card-action pressable" aria-pressed={vote === "more"} disabled={pending}
        onClick={() => { if (vote !== "more") onVote({ key, vote: "more" }); }}>More like this</button>
      <button type="button" className="feed-card-action pressable" disabled={pending}
        onClick={() => onVote({ key, vote: "less" })}>Less like this</button>
    </div>
  </li>;
}

function SuggestionsTimeline({ userId, preferences, sessionId }: {
  userId: string;
  preferences: FeedPreferences;
  sessionId: string;
}) {
  const client = useQueryClient();
  const preferenceKey = ["feed-preferences", userId];
  const discoveryMarker = useRef<HTMLButtonElement>(null);
  const [discoveryRequested, setDiscoveryRequested] = useState(false);
  const [visibleCount, setVisibleCount] = useState(DISCOVERY_BATCH);
  const candidates = useQuery({
    queryKey: ["feed", "suggestions", userId],
    queryFn: ({ signal }) => fetchFriendsFeed(null, signal, 48),
  });
  const vote = useMutation({
    mutationFn: (feedback: SuggestionFeedback) => apiFetch<Pick<FeedPreferences, "suggestionFeedback" | "suggestionRevision">>(
      "/feed/suggestions/feedback", {
        method: "PUT",
        body: JSON.stringify({ ...feedback, revision: preferences.suggestionRevision }),
      },
    ),
    onSuccess: (updated) => client.setQueryData<FeedPreferences>(preferenceKey, (existing) => {
      if (!existing || existing.suggestionRevision >= updated.suggestionRevision) return existing;
      return { ...existing, ...updated };
    }),
    onError: () => { void client.invalidateQueries({ queryKey: preferenceKey }); },
  });
  const suggestions = useMemo(() => selectSuggestions(candidates.data?.items ?? [], preferences.suggestionFeedback, userId),
    [candidates.data, preferences.suggestionFeedback, userId]);
  const followedExternal = useMemo(() => new Set(
    candidates.data?.items.flatMap((item) => item.type === "external" ? [externalSuggestionKey(item.external)] : []) ?? []
  ), [candidates.data]);
  const platforms = preferences.forYouDiscoveryPlatforms ?? [];
  const canDiscover = platforms.length > 0;
  const discover = useQuery({
    queryKey: ["feed", "discovery", userId, sessionId, platforms.join(), preferences.feedMode, preferences.showShorts, preferences.suggestionRevision],
    queryFn: ({ signal }) => apiFetch<ForYouDiscovery>(`/feed/suggestions/discover?session=${sessionId}`, { signal }),
    enabled: canDiscover && discoveryRequested,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const recommended = useMemo(() => {
    const feedback = new Map(preferences.suggestionFeedback.map(({ key, vote }) => [key, vote]));
    return (discover.data?.posts ?? []).flatMap((post) => {
      const currentVote = feedback.get(post.key);
      if (currentVote === "less" || followedExternal.has(externalSuggestionKey(post.item.external))) return [];
      return [{ ...post, vote: currentVote }];
    });
  }, [discover.data, followedExternal, preferences.suggestionFeedback]);

  const advance = useCallback(() => {
    if (!discoveryRequested) setDiscoveryRequested(true);
    else setVisibleCount((previous) => Math.min(previous + DISCOVERY_BATCH, recommended.length));
  }, [discoveryRequested, recommended.length]);
  const mayAdvance = canDiscover && !candidates.isPending && !discover.isError &&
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
    {suggestions.length > 0 && <ul aria-label="From Forum" className="divide-y divide-gray-100">
      {suggestions.map((suggestion) => <SuggestionRow key={suggestion.item.id} suggestion={suggestion} pending={vote.isPending}
        onVote={(feedback) => vote.mutate(feedback)} />)}
    </ul>}
    {canDiscover && !candidates.isPending && (
      <section aria-label="Public discovery" className="border-t border-gray-100 pt-4">
        <h3 className="text-sm font-semibold text-gray-900">Discover beyond Forum</h3>
        {discoveryRequested && discover.isPending && <p role="status" className="py-3 text-sm text-gray-500">Finding public posts…</p>}
        {discover.isError && (
          <button type="button" className="feed-card-action pressable" onClick={() => void discover.refetch()}>
            Could not load public posts. Retry
          </button>
        )}
        {recommended.length > 0 && <ul className="divide-y divide-gray-100">
          {recommended.slice(0, visibleCount).map((suggestion) => <SuggestionRow key={suggestion.item.id} suggestion={suggestion}
            discover pending={vote.isPending} onVote={(feedback) => vote.mutate(feedback)} />)}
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

export default function FeedSuggestions({ userId, preferences, onOpenSettings }: {
  userId: string;
  preferences: FeedPreferences;
  onOpenSettings: () => void;
}) {
  const session = useForYouSession();
  const seconds = Math.ceil(session.remainingMs / 1000);
  const resetTime = session.resetsAt ? new Date(session.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  if (session.state === "active" && session.sessionId) {
    return <>
      <div className="for-you-timer sticky top-0 z-10 flex min-h-10 items-center justify-between gap-2 text-xs">
        <span>Daily time remaining</span>
        <time role="timer" className="font-semibold tabular-nums text-gray-900">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </time>
      </div>
      <SuggestionsTimeline userId={userId} preferences={preferences} sessionId={session.sessionId} />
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
