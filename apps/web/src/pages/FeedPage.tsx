import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import type { VirtualItem } from "@tanstack/react-virtual";
import type { FeedItem, FeedPage as FeedPageType, FeedPost } from "@app/shared";
import PostComposer from "../components/PostComposer.js";
import { apiFetch } from "../lib/api.js";
import { EmptyState } from "../components/StateMessage.js";
import { btnPrimary, btnSecondary } from "../lib/ui.js";
import { useAuth } from "../auth/AuthContext.js";
import PageHeader from "../components/PageHeader.js";
import FeedViews, { useFeedSwipe } from "../components/FeedViews.js";
import { fetchFriendsFeed } from "../lib/prefetch.js";
import { getTimeZone } from "../lib/theme.js";
import StoriesBar from "../components/StoriesBar.js";
import PostCard from "../components/PostCard.js";
import ExternalPostCard from "../components/ExternalPostCard.js";
import { useFeedSourcePreferences } from "../components/FeedSourceSettings.js";
import FeedControls from "../components/FeedControls.js";
import FeedSuggestions from "../components/FeedSuggestions.js";
import { useFeedPreferences } from "../lib/feedPreferences.js";
import Avatar from "../components/Avatar.js";
import PullToRefresh from "../components/PullToRefresh.js";
import { CardListSkeleton } from "../components/LoadingSkeleton.js";
import MusicControls, { MusicIcon } from "../components/music/MusicControls.js";
import Sheet from "../components/Sheet.js";

function FollowActivityCard({ item }: { item: Extract<FeedItem, { type: "follow" }> }) {
  return (
    <article className="px-1 py-1.5">
      <div className="flex items-center gap-2.5 border-l-2 border-gray-200 pl-3">
        <Avatar avatarKey={item.follower.avatarKey} username={item.follower.username} size={28} />
        <p className="min-w-0 flex-1 text-xs leading-5 text-gray-500">
          <Link to={`/u/${item.follower.username}`} className="font-semibold text-gray-700 hover:underline">
            @{item.follower.username}
          </Link>{" "}
          followed{" "}
          <Link to={`/u/${item.followee.username}`} className="font-semibold text-gray-700 hover:underline">
            @{item.followee.username}
          </Link>
        </p>
        <time className="shrink-0 text-[10px] text-gray-400">
          {new Date(item.createdAt).toLocaleDateString("en-US", { timeZone: getTimeZone(), month: "short", day: "numeric" })}
        </time>
      </div>
    </article>
  );
}

type FeedRow =
  | {
      key: string;
      kind: "boundary";
    }
  | {
      key: string;
      kind: "post";
      item: Extract<FeedItem, { type: "post" }>;
    }
  | {
      key: string;
      kind: "follow";
      item: Extract<FeedItem, { type: "follow" }>;
    }
  | {
      key: string;
      kind: "external";
      item: Extract<FeedItem, { type: "external" }>;
    };

function FeedCaughtUp({ hasEarlierPosts = false }: { hasEarlierPosts?: boolean }) {
  return (
    <section aria-label="You're all caught up" className="flex flex-col items-center px-5 py-9 text-center">
      <span aria-hidden="true" className="mb-3 grid h-10 w-10 place-items-center rounded-full text-[color:var(--glass-accent-text)]">
        <svg viewBox="0 0 24 24" fill="none" className="h-6 w-6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 4.5 4.5L19 7" /></svg>
      </span>
      <h2 className="text-lg font-semibold text-gray-900">You're all caught up</h2>
      <p className="mt-1.5 max-w-xs text-sm leading-6 text-gray-500">You’ve seen the latest posts from people you follow.</p>
      {hasEarlierPosts && <div className="mt-7 flex w-full items-center gap-3 text-xs text-gray-400"><span className="h-px flex-1 bg-gray-200" /><span>Earlier posts</span><span className="h-px flex-1 bg-gray-200" /></div>}
    </section>
  );
}

// Lets browser Back return to the same spot in the feed instead of the top.
const SNAPSHOT_MAX_AGE_MS = 30 * 60_000;
let feedSnapshot: { userId: string; pages: FeedPageType[]; scrollY: number; measurements: VirtualItem[]; savedAt: number } | null = null;

export default function FeedPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const scrollYRef = useRef(0);
  const trackScroll = () => { scrollYRef.current = window.scrollY; };
  const feedSwipe = useFeedSwipe(trackScroll);
  const navigationType = useNavigationType();
  const { state } = useLocation();
  const restoreRef = useRef(
    (navigationType === "POP" || state?.preserveFeedPosition === true) && feedSnapshot?.userId === user?.id &&
    feedSnapshot && Date.now() - feedSnapshot.savedAt < SNAPSHOT_MAX_AGE_MS ? feedSnapshot : null
  );
  const initialMeasurementsRef = useRef(restoreRef.current?.measurements);
  const [pages, setPages] = useState<FeedPageType[]>(() => restoreRef.current?.pages ?? []);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const [musicOpen, setMusicOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [postSuccess, setPostSuccess] = useState(false);
  const postSuccessTimeoutRef = useRef<number | null>(null);
  const feedListRef = useRef<HTMLDivElement>(null);
  const introRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef<AbortController | null>(null);
  const [virtualScrollMargin, setVirtualScrollMargin] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const { data: sourcePreferences } = useFeedSourcePreferences();
  const { data: feedPreferences } = useFeedPreferences(user?.id);
  const mode = feedPreferences?.feedMode ?? "classic";
  const formatFiltered = mode !== "classic" && !!feedPreferences?.filterFeedByMode;
  const sourcesFiltered = formatFiltered || feedPreferences?.showShorts === false ||
    (sourcePreferences?.hiddenPlatforms.length ?? 0) > 0;

  useEffect(() => () => {
    if (postSuccessTimeoutRef.current !== null) {
      window.clearTimeout(postSuccessTimeoutRef.current);
    }
  }, []);

  const firstPageQuery = useQuery({
    queryKey: ["feed", "first"],
    queryFn: ({ signal }) => fetchFriendsFeed(null, signal),
  });

  const allPages = useMemo(() => firstPageQuery.data ? [firstPageQuery.data, ...pages] : pages, [firstPageQuery.data, pages]);
  const lastPage = allPages[allPages.length - 1];
  const hasNewFeedItems = !!allPages[0]?.items.length && allPages[0]?.boundaryIndex !== 0;

  const loadMore = useCallback(async (cursor: string) => {
    if (loadingMoreRef.current) return;
    const request = new AbortController();
    loadingMoreRef.current = request;
    setLoadingMore(true);
    setLoadMoreError(false);
    try {
      const next = await fetchFriendsFeed(cursor, request.signal);
      if (!request.signal.aborted) setPages((current) => [...current, next]);
    } catch {
      if (!request.signal.aborted) setLoadMoreError(true);
    } finally {
      loadingMoreRef.current = null;
      setLoadingMore(false);
    }
  }, []);

  const feedRows = useMemo<FeedRow[]>(() => {
    const rows: FeedRow[] = [];
    // A background refresh can overlap an already loaded page.
    const seenKeys = new Set<string>();
    let boundaryShown = false;
    allPages.forEach((page, pageIndex) => {
      page.items.forEach((item, itemIndex) => {
        const key = item.type === "post" ? `post:${item.id}` : item.type === "follow" ? `follow:${item.id}` : item.id;
        if (seenKeys.has(key)) return;
        seenKeys.add(key);
        const showBoundary = hasNewFeedItems && rows.length > 0 && page.boundaryIndex === itemIndex && !boundaryShown;
        if (showBoundary) {
          rows.push({ key: `boundary:${pageIndex}:${itemIndex}`, kind: "boundary" });
          boundaryShown = true;
        }
        if (item.type === "post") {
          rows.push({ key, kind: "post", item });
        } else if (item.type === "follow") {
          rows.push({ key, kind: "follow", item });
        } else {
          rows.push({ key, kind: "external", item });
        }
      });
    });
    return rows;
  }, [allPages, hasNewFeedItems]);

  useEffect(() => {
    function updateScrollMargin() {
      if (!feedListRef.current) return;
      // Measure layout positions, independent of temporary pull and route transforms.
      let top = 0;
      for (let node: HTMLElement | null = feedListRef.current; node; node = node.offsetParent as HTMLElement | null) {
        top += node.offsetTop;
      }
      setVirtualScrollMargin(top);
    }
    updateScrollMargin();
    window.addEventListener("resize", updateScrollMargin);
    window.addEventListener("orientationchange", updateScrollMargin);
    // Only the content above the list changes its offset. Observing the whole
    // page would feed the virtualizer's row height updates back into this observer.
    const observer = new ResizeObserver(updateScrollMargin);
    if (introRef.current) observer.observe(introRef.current);
    return () => {
      window.removeEventListener("resize", updateScrollMargin);
      window.removeEventListener("orientationchange", updateScrollMargin);
      observer.disconnect();
    };
  }, []);

  const rowVirtualizer = useWindowVirtualizer({
    count: feedRows.length,
    estimateSize: (index) => (feedRows[index]?.kind === "boundary" ? 260 : feedRows[index]?.kind === "follow" ? 56 : 360),
    getItemKey: (index) => feedRows[index]?.key ?? index,
    overscan: 4,
    scrollMargin: virtualScrollMargin,
    initialMeasurementsCache: initialMeasurementsRef.current,
  });
  const rowVirtualizerRef = useRef(rowVirtualizer);
  rowVirtualizerRef.current = rowVirtualizer;

  useEffect(() => {
    window.addEventListener("scroll", trackScroll, { passive: true });
    return () => window.removeEventListener("scroll", trackScroll);
  }, []);
  useLayoutEffect(() => () => {
    if (!user?.id) return;
    feedSnapshot = {
      userId: user.id,
      pages: pagesRef.current,
      scrollY: scrollYRef.current,
      measurements: [...rowVirtualizerRef.current.measurementsCache],
      savedAt: Date.now(),
    };
  }, [user?.id]);
  useLayoutEffect(() => {
    const snapshot = restoreRef.current;
    if (!snapshot || feedRows.length === 0 || virtualScrollMargin === 0) return;
    restoreRef.current = null;
    function restoreScroll() {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const top = Math.min(snapshot!.scrollY, max);
      window.scrollTo({ top, behavior: "instant" });
      trackScroll();
    }
    restoreScroll();
    // Safari can finalize the incoming route's scroll range after its first layout.
    const frame = requestAnimationFrame(() => {
      if (Math.abs(window.scrollY - snapshot.scrollY) > 16) restoreScroll();
    });
    return () => cancelAnimationFrame(frame);
  }, [feedRows.length, virtualScrollMargin]);
  const virtualRows = rowVirtualizer.getVirtualItems();
  const firstMediaIndex = feedRows.findIndex((row) =>
    (row.kind === "post" && row.item.post.imageKey) ||
    (row.kind === "external" && (row.item.external.mediaUrl || row.item.external.thumbnailUrl))
  );

  useEffect(() => {
    const cursor = lastPage?.nextCursor;
    const lastVirtual = virtualRows[virtualRows.length - 1];
    if (!cursor || !lastVirtual || firstPageQuery.isFetching || loadingMore || loadMoreError) return;
    if (lastVirtual.index >= feedRows.length - 1) {
      void loadMore(cursor);
    }
  }, [feedRows.length, firstPageQuery.isFetching, lastPage?.nextCursor, loadMore, loadMoreError, loadingMore, virtualRows]);

  function onPublished(post: FeedPost) {
    const postMatchesView = !formatFiltered ||
      (mode === "reading" ? !!post.text && !post.imageKey : !!post.imageKey);
    if (postMatchesView) {
      queryClient.setQueryData<FeedPageType>(["feed", "first"], (current) => current && {
        ...current,
        items: [{ type: "post", id: post.id, createdAt: post.createdAt, post }, ...current.items.filter((item) => !(item.type === "post" && item.id === post.id))],
        boundaryIndex: current.boundaryIndex ? current.boundaryIndex + 1 : current.boundaryIndex,
      });
    }
    if (postSuccessTimeoutRef.current !== null) window.clearTimeout(postSuccessTimeoutRef.current);
    setPostSuccess(true);
    postSuccessTimeoutRef.current = window.setTimeout(() => {
      setPostSuccess(false);
      postSuccessTimeoutRef.current = null;
    }, 2000);
    setPages([]);
    void queryClient.invalidateQueries({ queryKey: ["feed", "first"] });
  }

  // Advance the seen marker to the newest item shown in the feed.
  async function markCaughtUp() {
    const newestItem = allPages[0]?.items[0];
    if (newestItem) {
      await apiFetch("/feed/mark-seen", {
        method: "POST",
        body: JSON.stringify({ itemId: newestItem.id, itemType: newestItem.type }),
      });
    }
    await apiFetch("/notifications/feed/read", { method: "POST" });
    void queryClient.invalidateQueries({ queryKey: ["notifications", "unread-count"] });
  }

  const newestItemKey = allPages[0]?.items[0]
    ? `${allPages[0].items[0].type}:${allPages[0].items[0].id}`
    : null;
  useEffect(() => {
    if (newestItemKey) void markCaughtUp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newestItemKey]);

  const onPostDeleted = useCallback((_postId: string) => {
    setPages([]);
    void queryClient.invalidateQueries({ queryKey: ["feed", "first"] });
  }, [queryClient]);

  function onFeedChanged() {
    loadingMoreRef.current?.abort();
    setPages([]);
    setLoadMoreError(false);
  }

  return (
    <div {...feedSwipe} data-feed-mode={mode} className="app-content app-page min-w-0">
      <PullToRefresh onRefresh={async () => {
        onFeedChanged();
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["feed", "first"] }),
          queryClient.invalidateQueries({ queryKey: ["stories"] }),
        ]);
      }} />
      <div ref={introRef} className="flow-root">
        <PageHeader title="Forum" leading={<FeedViews onLeaveForum={trackScroll}>
          {feedPreferences?.suggestionsEnabled && (
            <button type="button" className="feed-view-link pressable" aria-haspopup="dialog"
              aria-expanded={suggestionsOpen} onClick={() => setSuggestionsOpen(true)}>For You</button>
          )}
        </FeedViews>} onMusic={() => setMusicOpen(true)} tools={(
          <div className="feed-tools">
            <button type="button" aria-label="Open music" title="Music" aria-haspopup="dialog" aria-expanded={musicOpen}
              onClick={() => setMusicOpen(true)} className="desktop-music friends-quick-tool pressable">
              <MusicIcon />
            </button>
            <button type="button" aria-label="Feed settings" title="Feed settings" aria-haspopup="dialog" aria-expanded={sourcesOpen}
              onClick={() => setSourcesOpen(true)} data-marked={sourcesFiltered} className="friends-quick-tool pressable">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="22" height="22" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="M3 7h3m6 0h9M3 17h9m6 0h3" />
                <circle cx="9" cy="7" r="2.8" /><circle cx="15" cy="17" r="2.8" />
              </svg>
            </button>
            <PostComposer onPublished={onPublished} musicOpen={musicOpen} onMusic={() => setMusicOpen(true)} />
          </div>
        )} />
        <StoriesBar showShorts={feedPreferences?.showShorts ?? true} />
        {postSuccess && <p role="status" className="post-published">Post published</p>}

        {user && <Sheet open={musicOpen} title="Music" onClose={() => setMusicOpen(false)} tall>
          <MusicControls username={user.username} isOwnProfile showFriendActivity />
        </Sheet>}
        {user && <Sheet open={sourcesOpen} title="Feed settings" className="feed-settings-sheet" tall onClose={() => setSourcesOpen(false)}>
          <FeedControls userId={user.id} hiddenCount={sourcePreferences?.hiddenPlatforms.length} onFeedChanged={onFeedChanged} />
        </Sheet>}
        {user && feedPreferences?.suggestionsEnabled && (
          <Sheet open={suggestionsOpen} title="For You" onClose={() => setSuggestionsOpen(false)} tall>
            <FeedSuggestions userId={user.id} preferences={feedPreferences} onOpenSettings={() => {
              setSuggestionsOpen(false);
              setSourcesOpen(true);
            }} />
          </Sheet>
        )}

        {firstPageQuery.isLoading && <CardListSkeleton rows={3} compact />}
        {firstPageQuery.isError && (
          <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            Could not load Forum. Pull to refresh or try again.
          </p>
        )}
      </div>

      <div ref={feedListRef} className="relative" style={{ height: `${rowVirtualizer.getTotalSize()}px` }}>
        {virtualRows.map((virtualRow) => {
          const row = feedRows[virtualRow.index];
          if (!row) return null;
          return (
            <div
              key={row.key}
              ref={rowVirtualizer.measureElement}
              data-index={virtualRow.index}
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(${virtualRow.start - virtualScrollMargin}px)` }}
            >
              {row.kind === "boundary" ? (
                <FeedCaughtUp hasEarlierPosts />
              ) : row.kind === "post" ? (
                <PostCard
                  post={row.item.post}
                  currentUserId={user?.id}
                  onDeleted={onPostDeleted}
                  mediaPriority={virtualRow.index === firstMediaIndex}
                  compact
                />
              ) : row.kind === "external" ? (
                <ExternalPostCard item={row.item.external} onRepostChanged={() => setPages([])}
                  mediaPriority={virtualRow.index === firstMediaIndex} compact />
              ) : (
                <div className="pb-3">
                  <FollowActivityCard item={row.item} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {lastPage?.nextCursor && (
        <div className="flex min-h-12 items-center justify-center py-3">
          {loadingMore && <div className="w-full"><CardListSkeleton rows={1} compact /><p role="status" className="sr-only">Loading more posts...</p></div>}
          {loadMoreError && (
            <button
              type="button"
              onClick={() => void loadMore(lastPage.nextCursor!)}
              className={`${btnSecondary} text-xs`}
            >
              Retry loading posts
            </button>
          )}
        </div>
      )}

      {!lastPage?.nextCursor && allPages.length > 0 && feedRows.length === 0 && (
        <EmptyState icon={formatFiltered ? "posts" : "people"}
          hint={formatFiltered ? "Try another view to see more posts." : "Posts from people you follow will appear here."}
          action={formatFiltered
            ? <button type="button" className={btnSecondary} onClick={() => setSourcesOpen(true)}>Change filters</button>
            : <Link to="/people" className={`${btnPrimary} inline-flex items-center`}>Find friends</Link>}>
          {formatFiltered ? "No posts match this view right now." : "Start with a friend"}
        </EmptyState>
      )}
      {!lastPage?.nextCursor && feedRows.length > 0 && (
        !hasNewFeedItems || feedRows.some((row) => row.kind === "boundary")
          ? <p className="py-8 text-center text-xs text-gray-400">No more posts.</p>
          : <FeedCaughtUp />
      )}
    </div>
  );
}
