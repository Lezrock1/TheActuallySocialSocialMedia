import { useDeferredValue, useEffect, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { EXTERNAL_SUGGESTION_TOPICS } from "@app/shared";
import type { ExternalFollowSummary, ExternalPlatform, ExternalProfile, ExternalSuggestionTopic, PublicUser } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import Avatar from "../components/Avatar.js";
import InvitationBadge from "../components/InvitationBadge.js";
import NavBar from "../components/NavBar.js";
import PageHeader from "../components/PageHeader.js";
import PullToRefresh from "../components/PullToRefresh.js";
import { PersonRowsSkeleton } from "../components/LoadingSkeleton.js";
import { EmptyState, ErrorState } from "../components/StateMessage.js";
import ExternalProfileRow from "../components/ExternalProfileRow.js";
import { activityList, activityRow, btnSecondary, input } from "../lib/ui.js";
import { PLATFORM_META } from "../lib/platforms.js";

type SearchScope = "intouch" | ExternalPlatform;

interface UserDirectoryPage {
  users: PublicUser[];
  nextCursor: string | null;
}

interface SuggestedUser extends PublicUser {
  mutualCount: number;
}

async function fetchDirectory(query: string, cursor: string | null): Promise<UserDirectoryPage> {
  const params = new URLSearchParams({ q: query });
  if (cursor) params.set("cursor", cursor);
  return apiFetch<UserDirectoryPage>(`/users?${params.toString()}`);
}

async function fetchSuggestions(): Promise<SuggestedUser[]> {
  const res = await apiFetch<{ users: SuggestedUser[] }>("/users/suggestions");
  return res.users;
}

export default function PeopleSearchPage() {
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const fromNews = params.get("source") === "bluesky";
  const following = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>(fromNews ? "bluesky" : "intouch");
  const [topic, setTopic] = useState<ExternalSuggestionTopic>(fromNews ? "news" : "trending");
  const deferredQuery = useDeferredValue(query.trim().replace(/^@/, ""));

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const suggestionsQuery = useQuery({
    queryKey: ["people-suggestions"],
    queryFn: fetchSuggestions,
    enabled: !deferredQuery,
    staleTime: 60_000,
  });
  const searchQuery = useInfiniteQuery({
    queryKey: ["people-search", deferredQuery],
    queryFn: ({ pageParam }) => fetchDirectory(deferredQuery, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: !!deferredQuery,
    staleTime: 30_000,
    // Results stay on screen while the next keystroke loads, instead of flashing placeholders.
    placeholderData: keepPreviousData,
  });

  const users: Array<PublicUser & { mutualCount?: number }> = deferredQuery
    ? searchQuery.data?.pages.flatMap((page) => page.users) ?? []
    : suggestionsQuery.data ?? [];
  const quickPicks = (suggestionsQuery.data ?? []).slice(0, 4);
  const isLoading = deferredQuery ? searchQuery.isLoading : suggestionsQuery.isLoading;
  const isError = deferredQuery ? searchQuery.isError : suggestionsQuery.isError;
  const followMutation = useMutation({
    mutationFn: (person: PublicUser) => apiFetch(`/users/${person.username}/follow`, { method: "POST" }),
    // The followed person leaves the suggestions right away; a failure puts them back.
    onMutate: async (person) => {
      await queryClient.cancelQueries({ queryKey: ["people-suggestions"] });
      const previous = queryClient.getQueryData<PublicUser[]>(["people-suggestions"]);
      queryClient.setQueryData<PublicUser[]>(["people-suggestions"], (current) => current?.filter((candidate) => candidate.id !== person.id));
      return { previous };
    },
    onError: (_error, _person, context) => {
      if (context?.previous) queryClient.setQueryData(["people-suggestions"], context.previous);
    },
    onSettled: () => { following.current = false; },
    onSuccess: async (_data, person) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["people-suggestions"] }),
        queryClient.invalidateQueries({ queryKey: ["profile", person.username] }),
      ]);
    },
  });

  const externalFollowsQuery = useQuery({
    queryKey: ["external-follows"],
    queryFn: async () => (await apiFetch<{ follows: ExternalFollowSummary[] }>("/external/follows")).follows,
    staleTime: 30_000,
  });
  const externalSearchQuery = useQuery({
    queryKey: ["external-search", scope, deferredQuery],
    queryFn: async () =>
      (await apiFetch<{ profiles: ExternalProfile[] }>(
        `/external/search?platform=${scope}&q=${encodeURIComponent(deferredQuery)}`
      )).profiles,
    enabled: scope !== "intouch" && !!deferredQuery,
    staleTime: 30_000,
  });
  const externalFollowMutation = useMutation({
    mutationFn: (profile: ExternalProfile) =>
      apiFetch<{ followId: string }>("/external/follows", {
        method: "POST",
        body: JSON.stringify({ platform: profile.platform, handle: profile.handle }),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["external-follows"] }),
        queryClient.invalidateQueries({ queryKey: ["external-story-items"] }),
      ]);
    },
  });
  const externalUnfollowMutation = useMutation({
    mutationFn: (followId: string) => apiFetch(`/external/follows/${followId}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["external-follows"] }),
  });
  const externalFollows = externalFollowsQuery.data ?? [];
  const externalResults = externalSearchQuery.data ?? [];
  const platformFollows = externalFollows.filter((follow) => follow.platform === scope);

  const externalSuggestionsQuery = useQuery({
    queryKey: ["external-suggestions", scope, topic],
    queryFn: async () =>
      (await apiFetch<{ profiles: ExternalProfile[] }>(
        `/external/suggestions?platform=${scope}&topic=${topic}`
      )).profiles,
    enabled: scope !== "intouch" && !deferredQuery,
    staleTime: 5 * 60_000,
  });
  const externalSuggestions = externalSuggestionsQuery.data ?? [];

  function toggleExternalFollow(profile: ExternalProfile) {
    const existing = externalFollows.find(
      (follow) => follow.platform === profile.platform && follow.externalId === profile.externalId
    );
    if (existing) externalUnfollowMutation.mutate(existing.followId);
    else externalFollowMutation.mutate(profile);
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-4 sm:py-8">
      <PullToRefresh onRefresh={() => (deferredQuery ? searchQuery.refetch() : suggestionsQuery.refetch())} />
      <PageHeader title="Find people" />
      <NavBar />
      {fromNews && <Link to="/news" className="mb-3 inline-flex min-h-10 items-center text-sm font-medium underline">Back to News</Link>}
      {fromNews && externalFollowMutation.isSuccess && externalFollowMutation.variables.platform === "bluesky" &&
        externalFollows.some((follow) => follow.followId === externalFollowMutation.data.followId) && (
        <Link to={`/news?schedule=${encodeURIComponent(externalFollowMutation.data.followId)}`}
          className="feed-discover pressable mb-3 flex items-center rounded-xl px-3 text-sm font-semibold">
          Set delivery times for {externalFollowMutation.variables.displayName || externalFollowMutation.variables.handle}
        </Link>
      )}

      <section className="mb-4 rounded-2xl border border-gray-200 bg-[linear-gradient(140deg,#f0f9ff_0%,#ffffff_55%,#eef2ff_100%)] p-4">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-700">Discover</p>
        <p className="mt-1 text-sm text-gray-700">Find people by name, username, or mutual network.</p>
        {!deferredQuery && quickPicks.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {quickPicks.map((person) => (
              <button
                key={person.id}
                type="button"
                onClick={() => setQuery(`@${person.username}`)}
                className="rounded-full border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-50"
              >
                @{person.username}
              </button>
            ))}
          </div>
        )}
      </section>

      <div className="mb-4 flex items-center gap-2">
        <label htmlFor="people-search" className="sr-only">Search people by name or username</label>
        <input
          ref={inputRef}
          id="people-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={scope === "intouch" ? "Search by name or @username" : `Search ${PLATFORM_META[scope].label}…`}
          className={`${input} min-w-0 flex-1`}
          autoComplete="off"
        />
        <label htmlFor="search-scope" className="sr-only">Choose which platform to search</label>
        <select
          id="search-scope"
          value={scope}
          onChange={(event) => setScope(event.target.value as SearchScope)}
          className="h-11 shrink-0 cursor-pointer rounded-full border border-gray-200 bg-white px-3 text-xs font-semibold text-gray-600 shadow-sm transition-colors hover:bg-gray-50 focus:border-emerald-500 focus:outline-none"
        >
          <option value="intouch">InTouch</option>
          <option value="bluesky">Bluesky</option>
          <option value="mastodon">Mastodon</option>
          <option value="youtube">YouTube</option>
          <option value="twitch">Twitch</option>
        </select>
      </div>

      {scope === "intouch" && (
      <section aria-label={deferredQuery ? "Search results" : "People you may know"}>
        <h2 className="mb-2 text-sm font-semibold text-gray-700">
          {deferredQuery ? "Search results" : "Suggested for you"}
        </h2>
        {isLoading ? (
          <PersonRowsSkeleton rows={5} />
        ) : isError ? (
          <ErrorState onRetry={() => void (deferredQuery ? searchQuery.refetch() : suggestionsQuery.refetch())}>Could not load people. Try again.</ErrorState>
        ) : users.length === 0 ? (
          <EmptyState icon="🔍">
            {deferredQuery ? "No matching profiles found." : "No more suggestions right now."}
          </EmptyState>
        ) : (
          <div className={`${activityList} content-enter`}>
            {users.map((person) => (
              <div
                key={person.id}
                className={`${activityRow} motion-safe:animate-[menu-enter_220ms_ease-out]`}
              >
                <Link to={`/u/${person.username}`} className="flex min-w-0 flex-1 items-center gap-3">
                <Avatar avatarKey={person.avatarKey} username={person.username} size={42} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 text-sm font-semibold text-gray-900">
                    <span className="truncate">{person.displayName || `@${person.username}`}</span>
                    {person.joinedByInvitation && <InvitationBadge />}
                  </span>
                  {person.displayName && (
                    <span className="block truncate text-xs text-gray-500">@{person.username}</span>
                  )}
                  {person.mutualCount !== undefined && (
                    <span className="mt-0.5 block text-xs text-gray-500">
                      {person.mutualCount} mutual {person.mutualCount === 1 ? "follow" : "follows"}
                    </span>
                  )}
                </span>
                {deferredQuery && <span className="text-xs font-medium text-gray-500">View profile</span>}
                </Link>
                {!deferredQuery && <button type="button" aria-label={`Follow @${person.username}`} disabled={followMutation.isPending} onClick={() => {
                  if (following.current) return;
                  following.current = true;
                  followMutation.mutate(person);
                }} className={`${btnSecondary} shrink-0 text-xs`}>
                  {followMutation.isPending && followMutation.variables?.id === person.id ? "Following..." : "Follow"}
                </button>}
              </div>
            ))}
          </div>
        )}
      </section>
      )}

      {scope !== "intouch" && (
        <section aria-label={`${PLATFORM_META[scope].label} profiles`}>
          {deferredQuery ? (
            <>
              <h2 className="mb-2 text-sm font-semibold text-gray-700">{PLATFORM_META[scope].label} results</h2>
              {externalSearchQuery.isLoading ? (
                <PersonRowsSkeleton rows={5} />
              ) : externalResults.length === 0 ? (
                <p className="py-4 text-sm text-gray-500">No matching profiles found.</p>
              ) : (
                <div className={activityList}>
                  {externalResults.map((profile) => (
                    <ExternalProfileRow
                      key={`${profile.platform}:${profile.externalId}`}
                      profile={profile}
                      followed={externalFollows.some(
                        (follow) => follow.platform === profile.platform && follow.externalId === profile.externalId
                      )}
                      pending={externalFollowMutation.isPending || externalUnfollowMutation.isPending}
                      onToggle={() => toggleExternalFollow(profile)}
                    />
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-gray-700">Suggested on {PLATFORM_META[scope].label}</h2>
                <label htmlFor="suggestion-topic" className="sr-only">Suggestion topic</label>
                <select
                  id="suggestion-topic"
                  value={topic}
                  onChange={(event) => setTopic(event.target.value as ExternalSuggestionTopic)}
                  className="h-9 shrink-0 cursor-pointer rounded-full border border-gray-200 bg-white px-3 text-xs font-semibold capitalize text-gray-600 shadow-sm transition-colors hover:bg-gray-50 focus:border-emerald-500 focus:outline-none"
                >
                  {EXTERNAL_SUGGESTION_TOPICS.map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </div>
              {externalSuggestionsQuery.isLoading ? (
                <PersonRowsSkeleton rows={5} />
              ) : externalSuggestions.length === 0 ? (
                <p className="py-4 text-sm text-gray-500">No suggestions here yet – try another topic.</p>
              ) : (
                <div className={activityList}>
                  {externalSuggestions.map((profile) => (
                    <ExternalProfileRow
                      key={`${profile.platform}:${profile.externalId}`}
                      profile={profile}
                      followed={externalFollows.some(
                        (follow) => follow.platform === profile.platform && follow.externalId === profile.externalId
                      )}
                      pending={externalFollowMutation.isPending || externalUnfollowMutation.isPending}
                      onToggle={() => toggleExternalFollow(profile)}
                    />
                  ))}
                </div>
              )}
              {platformFollows.length > 0 && (
                <>
                  <h3 className="mb-2 mt-5 text-sm font-semibold text-gray-700">Your {PLATFORM_META[scope].label} follows</h3>
                  <div className={activityList}>
                    {platformFollows.map((follow) => (
                      <ExternalProfileRow
                        key={follow.followId}
                        profile={follow}
                        followed
                        live={follow.isLive}
                        pending={externalUnfollowMutation.isPending}
                        onToggle={() => externalUnfollowMutation.mutate(follow.followId)}
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          )}
          {externalFollowMutation.isError && (
            <p role="alert" className="mt-3 text-sm text-red-600">
              {externalFollowMutation.error instanceof Error ? externalFollowMutation.error.message : "Could not follow this profile."}
            </p>
          )}
        </section>
      )}
      <p role="status" className="sr-only">
        {followMutation.isPending ? `Following @${followMutation.variables.username}…` : followMutation.isSuccess ? `Following @${followMutation.variables.username}` : ""}
      </p>
      {followMutation.isError && <p role="alert" className="mt-3 text-sm text-red-600">Could not follow @{followMutation.variables.username}. Try again.</p>}

      {scope === "intouch" && deferredQuery && searchQuery.hasNextPage && (
        <button
          type="button"
          onClick={() => void searchQuery.fetchNextPage()}
          disabled={searchQuery.isFetchingNextPage}
          className={`${btnSecondary} mt-4 w-full`}
        >
          {searchQuery.isFetchingNextPage ? "Loading more people..." : "Load more"}
        </button>
      )}
    </div>
  );
}
