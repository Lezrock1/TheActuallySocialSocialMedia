import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import type { VirtualItem } from "@tanstack/react-virtual";
import type { FeedItem, FeedPage as FeedPageType, FeedPost } from "@app/shared";
import { audienceBody, PUBLIC_AUDIENCE } from "../lib/circles.js";
import type { Audience } from "../lib/circles.js";
import AudiencePicker from "../components/AudiencePicker.js";
import { apiFetch } from "../lib/api.js";
import { mediaUrl, uploadMediaWithInfo } from "../lib/upload.js";
import { input, btnPrimary, btnSecondary } from "../lib/ui.js";
import { useAuth } from "../auth/AuthContext.js";
import NavBar from "../components/NavBar.js";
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
import MentionTextarea from "../components/MentionTextarea.js";
import MusicControls, { MusicIcon } from "../components/music/MusicControls.js";
import Sheet from "../components/Sheet.js";

const MAX_VIDEO_UPLOAD_BYTES = 50 * 1024 * 1024;

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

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
  const [text, setText] = useState("");
  const [imageKey, setImageKey] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<"image" | "video">("image");
  const [mediaUploading, setMediaUploading] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [audience, setAudience] = useState<Audience>(PUBLIC_AUDIENCE);
  const [posting, setPosting] = useState(false);
  const [musicOpen, setMusicOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [postSuccess, setPostSuccess] = useState(false);
  const [pollEnabled, setPollEnabled] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState(["", ""]);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [postSendError, setPostSendError] = useState<string | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const postSuccessTimeoutRef = useRef<number | null>(null);
  const feedListRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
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
      const rect = feedListRef.current.getBoundingClientRect();
      setVirtualScrollMargin(Math.round(rect.top + window.scrollY));
    }
    updateScrollMargin();
    window.addEventListener("resize", updateScrollMargin);
    window.addEventListener("orientationchange", updateScrollMargin);
    // Composer, banners and stories above the list change its offset.
    const observer = new ResizeObserver(updateScrollMargin);
    observer.observe(pageRef.current ?? document.body);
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
  const firstMediaIndex = feedRows.findIndex((row) => row.kind === "post" && row.item.post.imageKey !== null);

  useEffect(() => {
    const cursor = lastPage?.nextCursor;
    const lastVirtual = virtualRows[virtualRows.length - 1];
    if (!cursor || !lastVirtual || firstPageQuery.isFetching || loadingMore || loadMoreError) return;
    if (lastVirtual.index >= feedRows.length - 1) {
      void loadMore(cursor);
    }
  }, [feedRows.length, firstPageQuery.isFetching, lastPage?.nextCursor, loadMore, loadMoreError, loadingMore, virtualRows]);

  async function submitPostDraft() {
    if (!text.trim() && !imageKey && !pollEnabled) return;
    const normalizedOptions = pollOptions.map((option) => option.trim()).filter(Boolean);
    if (pollEnabled && (!pollQuestion.trim() || normalizedOptions.length < 2)) {
      setComposerError("Add a poll question and at least two answers.");
      return;
    }
    if (pollEnabled && new Set(normalizedOptions.map((option) => option.toLocaleLowerCase())).size !== normalizedOptions.length) {
      setComposerError("Poll answers must be different.");
      return;
    }
    setComposerError(null);
    setPostSendError(null);
    if (postSuccessTimeoutRef.current !== null) {
      window.clearTimeout(postSuccessTimeoutRef.current);
      postSuccessTimeoutRef.current = null;
    }
    setPostSuccess(false);
    setPosting(true);
    try {
      const created = await apiFetch<{ post: FeedPost }>("/posts", {
        method: "POST",
        body: JSON.stringify({
          text: text || undefined,
          imageKey: imageKey ?? undefined,
          mediaType: imageKey ? mediaType : undefined,
          ...audienceBody(audience),
          poll: pollEnabled ? { question: pollQuestion.trim(), options: normalizedOptions } : undefined,
        }),
      });
      const postMatchesView = !formatFiltered ||
        (mode === "reading" ? !!created?.post.text && !created.post.imageKey : !!created?.post.imageKey);
      if (created?.post && postMatchesView) {
        queryClient.setQueryData<FeedPageType>(["feed", "first"], (current) => current && {
          ...current,
          items: [{ type: "post", id: created.post.id, createdAt: created.post.createdAt, post: created.post }, ...current.items.filter((item) => !(item.type === "post" && item.id === created.post.id))],
          boundaryIndex: current.boundaryIndex ? current.boundaryIndex + 1 : current.boundaryIndex,
        });
      }
      setPostSuccess(true);
      postSuccessTimeoutRef.current = window.setTimeout(() => {
        setPostSuccess(false);
        postSuccessTimeoutRef.current = null;
      }, 2000);
      setText("");
      setImageKey(null);
      setMediaType("image");
      setMediaNotice(null);
      setAudience(PUBLIC_AUDIENCE);
      setPollEnabled(false);
      setPollQuestion("");
      setPollOptions(["", ""]);
      setPostSendError(null);
      setPages([]);
      await queryClient.invalidateQueries({ queryKey: ["feed", "first"] });
    } catch (error) {
      setPostSendError(error instanceof Error
        ? `${error.message} · Try again.`
        : "Could not send your post. Try again.");
    } finally {
      setPosting(false);
    }
  }

  const canPost = !!text.trim() || !!imageKey || pollEnabled;
  const composerOpen = composerFocused || canPost || posting || postSuccess;

  // Collapse only on an outside tap, so native pickers inside the form never dismiss it.
  useEffect(() => {
    if (!composerFocused) return;
    function onPointerDown(event: PointerEvent) {
      if (!formRef.current?.contains(event.target as Node)) setComposerFocused(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [composerFocused]);

  useEffect(() => {
    if (!text && textareaRef.current) textareaRef.current.style.height = "";
  }, [text]);

  async function onPost(e: FormEvent) {
    e.preventDefault();
    await submitPostDraft();
  }

  async function onSelectImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setComposerError(null);
    setMediaUploading(true);
    setMediaNotice(file.type.startsWith("video/") && file.size > MAX_VIDEO_UPLOAD_BYTES
      ? `Compressing ${formatMegabytes(file.size)} video for upload…`
      : null);
    try {
      const upload = await uploadMediaWithInfo(file);
      setImageKey(upload.key);
      setMediaType(file.type.startsWith("video/") ? "video" : "image");
      setMediaNotice(upload.compressed
        ? `Video reduced from ${formatMegabytes(upload.originalSize)} to ${formatMegabytes(upload.storedSize)} to fit the 50 MB limit.`
        : null);
    } catch (error) {
      setComposerError(error instanceof Error ? error.message : "Media upload failed.");
      setMediaNotice(null);
    } finally {
      setMediaUploading(false);
    }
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
    <div ref={pageRef} {...feedSwipe} data-feed-mode={mode} className="app-content app-page min-w-0">
      <PullToRefresh onRefresh={async () => {
        setPages([]);
        setLoadMoreError(false);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["feed", "first"] }),
          queryClient.invalidateQueries({ queryKey: ["stories"] }),
        ]);
      }} />
      <PageHeader title="Friends" leading={<FeedViews onLeaveFriends={trackScroll} />} />
      <NavBar />
      <StoriesBar showShorts={feedPreferences?.showShorts ?? true} />

      <form ref={formRef} onSubmit={onPost} className="friends-compose mb-2 flex flex-col">
        <div className="flex min-h-11 items-start gap-1">
          <span aria-hidden="true" className="friends-compose-pencil">
            <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4.5 19.5 5.7 14 15.9 3.8l4.3 4.3L10 18.3l-5.5 1.2Zm9.7-14 4.3 4.3M14 20h6" />
            </svg>
          </span>
          <MentionTextarea
            ref={textareaRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
            }}
            onFocus={() => setComposerFocused(true)}
            placeholder="Write a post…"
            aria-label="Write a post"
            className="friends-compose-input min-h-11 min-w-0 flex-1 resize-none border-0 bg-transparent px-0 py-2.5 text-[15px] leading-6 focus:outline-none"
            rows={1}
          />
          <div className="flex shrink-0 items-center gap-0.5">
            {!composerOpen && <button type="button" aria-label="Open music" title="Music" aria-haspopup="dialog" aria-expanded={musicOpen}
              onClick={() => setMusicOpen(true)} className="friends-quick-tool pressable">
              <MusicIcon />
            </button>}
            <button type="button" aria-label="Feed settings" title="Feed settings" aria-haspopup="dialog" aria-expanded={sourcesOpen}
              onClick={() => setSourcesOpen(true)} data-filtered={sourcesFiltered} className="friends-quick-tool pressable relative gap-1.5">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px] shrink-0" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="M4 7h16M7 12h10M10 17h4" />
              </svg>
              <span className="hidden text-xs font-semibold min-[360px]:inline">Feed</span>
              {sourcesFiltered && <span aria-hidden="true" className="friends-filter-dot absolute right-1 top-2 h-1.5 w-1.5 rounded-full" />}
            </button>
          </div>
        </div>
        {imageKey && (mediaType === "video" ? (
          <video src={mediaUrl(imageKey)} controls playsInline preload="metadata" className="max-h-64 w-full rounded-lg bg-black" />
        ) : (
          <img src={mediaUrl(imageKey)} alt="" className="max-h-48 rounded-lg object-cover" />
        ))}
        {mediaNotice && <p role="status" className="text-xs text-blue-700">{mediaNotice}</p>}
        {pollEnabled && (
          <div className="flex flex-col gap-2 rounded-lg border border-gray-200 p-3">
            <input
              value={pollQuestion}
              onChange={(event) => setPollQuestion(event.target.value)}
              placeholder="Ask a question..."
              maxLength={180}
              className={input}
            />
            {pollOptions.map((option, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  value={option}
                  onChange={(event) => setPollOptions((current) => current.map((value, optionIndex) => optionIndex === index ? event.target.value : value))}
                  placeholder={`Answer ${index + 1}`}
                  maxLength={80}
                  className={`${input} min-w-0 flex-1`}
                />
                {pollOptions.length > 2 && (
                  <button
                    type="button"
                    onClick={() => setPollOptions((current) => current.filter((_, optionIndex) => optionIndex !== index))}
                    aria-label={`Remove answer ${index + 1}`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-lg text-gray-500 hover:bg-gray-100"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            {pollOptions.length < 4 && (
              <button
                type="button"
                onClick={() => setPollOptions((current) => [...current, ""])}
                className="self-start text-xs font-semibold text-blue-700 hover:underline"
              >
                + Add answer
              </button>
            )}
          </div>
        )}
        {composerError && <p role="alert" className="text-xs text-red-600">{composerError}</p>}
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out ${composerOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
          aria-hidden={!composerOpen}
          ref={(element) => { if (element) element.inert = !composerOpen; }}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="flex items-center gap-1.5 border-t border-gray-100 pb-5 pt-2.5">
              <AudiencePicker value={audience} onChange={setAudience} showHint={false} stacked className="min-w-0" />
              <button
                type="button"
                onClick={() => {
                  setPollEnabled((enabled) => !enabled);
                  setComposerError(null);
                }}
                aria-pressed={pollEnabled}
                aria-label={pollEnabled ? "Remove poll" : "Add poll"}
                title={pollEnabled ? "Remove poll" : "Add poll"}
                className={`flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold transition-[background-color,color,transform] active:scale-95 ${pollEnabled ? "border-blue-500 bg-blue-50 text-blue-700" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 20V10M12 20V4M19 20v-7" />
                </svg>
                <span className="hidden min-[420px]:inline">{pollEnabled ? "Remove poll" : "Add poll"}</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={mediaUploading}
                aria-label={imageKey ? "Change photo or video" : "Add photo or video"}
                title={imageKey ? "Change photo or video" : "Add photo or video"}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-[background-color,color,transform] active:scale-90 disabled:opacity-50 ${imageKey ? "border-fuchsia-300 bg-fuchsia-50 text-fuchsia-700" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}
              >
                {mediaUploading ? (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                ) : (
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" />
                    <circle cx="9" cy="10" r="1.6" />
                    <path d="m4 17 5-4.5 3.5 3L15.5 13 20 17" />
                  </svg>
                )}
              </button>
              <button type="button" aria-label="Open music" title="Music" aria-haspopup="dialog" aria-expanded={musicOpen} onClick={() => setMusicOpen(true)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-gray-200 text-gray-600 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
                <MusicIcon />
              </button>
              <button
                type="submit"
                disabled={posting || mediaUploading || (!canPost && !postSuccess)}
                aria-label={postSuccess ? "Post published" : "Post"}
                className={`${btnPrimary} relative ml-auto h-9 w-[4.25rem] shrink-0 overflow-hidden rounded-full px-0 text-sm font-semibold transition-[background-color,opacity] duration-300 ease-in-out focus-visible:ring-2 focus-visible:ring-offset-2 ${postSuccess ? "bg-green-600 hover:bg-green-700 focus-visible:ring-green-600" : "bg-black hover:bg-gray-800 focus-visible:ring-black"} ${!canPost && !postSuccess ? "opacity-40" : ""}`}
              >
                <span aria-hidden="true" className={`absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-300 ease-out ${postSuccess ? "scale-90 opacity-0" : "scale-100 opacity-100"}`}>
                  Post
                </span>
                <span aria-hidden="true" className={`absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-300 ease-out ${postSuccess ? "scale-100 opacity-100" : "scale-75 opacity-0"}`}>
                  <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m5 12 4.5 4.5L19 7" />
                  </svg>
                </span>
              </button>
            </div>
          </div>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/mp4,video/webm,video/quicktime"
          disabled={mediaUploading}
          className="hidden"
          onChange={(e) => void onSelectImage(e)}
        />
      </form>

      {user && <Sheet open={musicOpen} title="Music" onClose={() => setMusicOpen(false)} tall>
        <MusicControls username={user.username} isOwnProfile showFriendActivity />
      </Sheet>}
      {user && <Sheet open={sourcesOpen} title="Feed settings" onClose={() => setSourcesOpen(false)} className="feed-panel">
        <FeedControls userId={user.id} onFeedChanged={onFeedChanged} />
      </Sheet>}
      {user && feedPreferences?.suggestionsEnabled && (
        <>
          <button type="button" className="feed-discover pressable mb-1 ml-auto flex w-fit items-center gap-2 rounded-lg px-2 text-left"
            aria-haspopup="dialog" aria-expanded={suggestionsOpen} onClick={() => setSuggestionsOpen(true)}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]">
              <path d="M12 3 14.4 9.6 21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z" />
            </svg>
            <span className="text-sm font-semibold">For You</span>
            <span aria-hidden="true" className="text-sm">›</span>
          </button>
          <Sheet open={suggestionsOpen} title="For You" onClose={() => setSuggestionsOpen(false)} tall className="feed-panel">
            <FeedSuggestions userId={user.id} preferences={feedPreferences} onOpenSettings={() => {
              setSuggestionsOpen(false);
              setSourcesOpen(true);
            }} />
          </Sheet>
        </>
      )}

      {postSendError && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          <span className="min-w-0 flex-1">{postSendError}</span>
          <button
            type="button"
            onClick={() => void submitPostDraft()}
            disabled={posting || mediaUploading}
            className="shrink-0 rounded-lg border border-red-300 bg-white px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
          >
            Retry
          </button>
        </div>
      )}

      {firstPageQuery.isLoading && <CardListSkeleton rows={3} compact />}
      {firstPageQuery.isError && (
        <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          Could not load Friends. Pull to refresh or try again.
        </p>
      )}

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
                <ExternalPostCard item={row.item.external} onRepostChanged={() => setPages([])} compact />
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
        <div className="py-12 text-center">
          <p className="text-sm text-gray-500">{formatFiltered ? "No posts match this view right now." : "Posts from people you follow will appear here."}</p>
          <Link to="/people" className={`${btnSecondary} mt-3 inline-flex items-center text-sm`}>Find friends</Link>
        </div>
      )}
      {!lastPage?.nextCursor && feedRows.length > 0 && (
        !hasNewFeedItems || feedRows.some((row) => row.kind === "boundary")
          ? <p className="py-8 text-center text-xs text-gray-400">No more posts.</p>
          : <FeedCaughtUp />
      )}
    </div>
  );
}
