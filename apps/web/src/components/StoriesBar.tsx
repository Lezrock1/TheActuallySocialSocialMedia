import ViewerReplyField from "./ViewerReplyField.js";
import { useSystemClose } from "../lib/useSystemClose.js";
import ReportButton from "./ReportButton.js";
import { recordQualityRetry } from "../lib/quality.js";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { useSearchParams } from "react-router-dom";
import type { FormEvent } from "react";
import { STORY_REACTIONS } from "@app/shared";
import type { MomentFeed, MomentPostItem, StoryGroup, StoryMeetup, StoryViewer } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { useViewerDrag } from "../lib/viewerDrag.js";
import { getTimeZone } from "../lib/theme.js";
import { mediaPosterUrl, mediaPreviewUrl, mediaUrl, preloadMediaKeys, preloadMediaUrl } from "../lib/upload.js";
import Avatar from "./Avatar.js";
import DecodedImage from "./DecodedImage.js";
import PlaybackProgress from "./PlaybackProgress.js";
import LiveRoomsBar from "./LiveRoomsBar.js";
import RadioRoomsBar from "./music/RadioRoomsBar.js";
import ExternalStoryChips from "./ExternalStoryChips.js";
import StoryComposer from "./StoryComposer.js";
import AudioPlayer from "./AudioPlayer.js";
import MeetupCard from "./chat/MeetupCard.js";
import MeetupSheet, { meetupToDraft } from "./MeetupFields.js";
import type { MeetupDraft } from "./MeetupFields.js";
import AppDialog from "./AppDialog.js";
import { useAuth } from "../auth/AuthContext.js";
import { clearLocalMeetupReminder, getLocalMeetupReminderMinutes, setLocalMeetupReminder } from "../lib/localMeetupReminders.js";
import { useMoment } from "../lib/useMoment.js";
import { useCamera } from "./camera/CameraProvider.js";
import MomentReactions from "./MomentReactions.js";
import { encryptMessage, type PublicEncryptionKey } from "../lib/encryption.js";
import { registerDeviceEncryptionKey } from "../lib/encryptionRegistration.js";
import { useStoryViews } from "../lib/storyViews.js";
import { getSocket } from "../lib/socket.js";

async function fetchStoryGroups(): Promise<StoryGroup[]> {
  const res = await apiFetch<{ groups: StoryGroup[] }>("/stories");
  return res.groups;
}

interface NetworkInformationLike extends EventTarget {
  effectiveType?: string;
  downlink?: number;
  saveData?: boolean;
}

interface StoryLoadingPolicy {
  preloadCount: number;
}

function getStoryLoadingPolicy(): StoryLoadingPolicy {
  const connection = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (!connection) return { preloadCount: 2 };
  if (
    connection.saveData
    || connection.effectiveType === "slow-2g"
    || connection.effectiveType === "2g"
    || (connection.downlink !== undefined && connection.downlink < 0.8)
  ) {
    return { preloadCount: 1 };
  }
  if (
    connection.effectiveType === "3g"
    || (connection.downlink !== undefined && connection.downlink <= 2)
  ) {
    return { preloadCount: 2 };
  }
  return { preloadCount: 4 };
}

function StoryVideo({ src, poster, paused, onReady, onWaiting, onEnd }: {
  src: string; poster: string; paused: boolean;
  onReady: (durationMs: number) => void; onWaiting: () => void; onEnd: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(false);
  const [ready, setReady] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let cancelled = false;
    const update = () => {
      if (paused || document.hidden) { video.pause(); return; }
      void video.play().catch(() => {
        if (cancelled || paused || document.hidden) return;
        video.muted = true;
        setMuted(true);
        void video.play().catch(() => undefined);
      });
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", update); };
  }, [src, paused]);

  return (
    <>
      <video
        ref={ref}
        src={src}
        aria-label="Story video"
        poster={poster}
        autoPlay
        playsInline
        muted={muted}
        preload="auto"
        onLoadedData={(event) => { setReady(true); setWaiting(false); setFailed(false); onReady(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration * 1000 : 7000); }}
        onPlaying={(event) => { setWaiting(false); onReady(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration * 1000 : 7000); }}
        onWaiting={() => { setWaiting(true); onWaiting(); }}
        onEnded={onEnd}
        onError={() => { setFailed(true); onWaiting(); }}
        className={`h-full w-full object-contain transition-opacity duration-300 ${ready && !failed ? "opacity-100" : "opacity-0"}`}
      />
      {(!ready || waiting) && !failed && (
        <>
          <img src={poster} alt="" aria-hidden="true" fetchPriority="high" decoding="async" className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
          <span role="status" aria-label="Loading Story video" className="absolute inset-0 flex items-center justify-center bg-black/10">
            <span aria-hidden="true" className="h-10 w-10 animate-spin rounded-full border-[3px] border-white/30 border-t-white shadow-lg motion-reduce:animate-none" />
          </span>
        </>
      )}
      {failed && <button type="button" data-viewer-controls aria-label="Retry Story video" onClick={() => { recordQualityRetry("media"); setFailed(false); ref.current?.load(); }} className="absolute z-20 rounded bg-black/70 px-4 py-2 text-sm text-white">Retry video</button>}
      <button
        type="button"
        onClick={() => setMuted((value) => !value)}
        aria-label={muted ? "Turn sound on" : "Turn sound off"}
        data-viewer-controls
        className="absolute right-3 top-3 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md transition-transform active:scale-90"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4Z" />
          {muted ? <path d="m16 9.5 5 5m0-5-5 5" /> : <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />}
        </svg>
      </button>
    </>
  );
}

function StoryImage({ imageKey, alt, onReady }: { imageKey: string; alt: string; onReady: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = attempt ? `${mediaUrl(imageKey)}?retry=${attempt}` : mediaUrl(imageKey);
  return (
    <div className="relative h-full w-full overflow-hidden bg-neutral-950">
      {!previewFailed && (
        <img
          src={mediaPreviewUrl(imageKey)}
          alt=""
          aria-hidden="true"
          fetchPriority="high"
          decoding="async"
          onError={() => setPreviewFailed(true)}
          className={`pointer-events-none absolute inset-0 h-full w-full scale-105 object-contain blur-xl transition-opacity duration-500 ${loaded ? "opacity-0" : "opacity-60"}`}
        />
      )}
      {!failed && (
        <img
          src={url}
          alt={loaded ? alt : ""}
          aria-hidden={!loaded}
          fetchPriority="high"
          decoding="async"
          onLoad={() => { setLoaded(true); setFailed(false); onReady(); }}
          onError={() => setFailed(true)}
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-300 ease-out ${loaded ? "opacity-100" : "opacity-0"}`}
        />
      )}
      {!loaded && !failed && (
        <span role="status" aria-label={`Loading ${alt}`} className="absolute inset-0 flex items-center justify-center bg-black/10">
          <span aria-hidden="true" className="h-10 w-10 animate-spin rounded-full border-[3px] border-white/30 border-t-white shadow-lg motion-reduce:animate-none" />
        </span>
      )}
      {failed && (
        <button type="button" data-viewer-controls aria-label={`Retry ${alt}`} onClick={() => { recordQualityRetry("media"); setLoaded(false); setFailed(false); setAttempt((value) => value + 1); }} className="absolute inset-0 z-20 m-auto h-fit rounded bg-black/70 px-4 py-2 text-sm text-white">
          Retry
        </button>
      )}
    </div>
  );
}

function StoryThumbnail({ imageKey, username }: { imageKey: string; username: string }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  return (
    <span className="friends-story-thumb relative block bg-gray-100">
      {!loaded && (
        <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center bg-gray-100 text-sm font-semibold text-gray-400">
          {username.slice(0, 1).toUpperCase()}
        </span>
      )}
      {!previewFailed && (
        <img
          src={mediaPreviewUrl(imageKey)}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          onError={() => setPreviewFailed(true)}
          className={`absolute inset-0 h-full w-full scale-110 object-cover blur-sm transition-opacity duration-300 ${loaded ? "opacity-0" : "opacity-100"}`}
        />
      )}
      {!failed && (
        <img
          src={mediaUrl(imageKey)}
          alt={username}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ease-out ${loaded ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </span>
  );
}

function lateLabel(post: MomentPostItem): string | null {
  if (!post.late) return null;
  const minutes = Math.max(1, Math.round(post.lateBySeconds / 60));
  return minutes >= 60 ? `${Math.round(minutes / 60)}h late` : `${minutes} min late`;
}

function MomentViewer({ posts, startId, previous = false, onClose }: { posts: MomentPostItem[]; startId: string; previous?: boolean; onClose: () => void }) {
  const [selectedId, setSelectedId] = useState(startId);
  const index = posts.findIndex((item) => item.id === selectedId);
  const post = posts[index];
  function advance(direction: -1 | 1) {
    const next = posts[index + direction];
    if (next) setSelectedId(next.id);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowRight") advance(1);
      if (event.key === "ArrowLeft") advance(-1);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, posts, index]);

  if (!post) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={previous ? "Previous Moment" : "Today's Moment"}
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-black"
      onClick={onClose}
    >
      <div className="absolute inset-x-4 top-[max(0.5rem,env(safe-area-inset-top))] z-20 flex gap-1" aria-hidden="true">
        {posts.map((item, itemIndex) => (
          <span key={item.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/25">
            {itemIndex <= index && <span className="block h-full w-full bg-white" />}
          </span>
        ))}
      </div>
      <div
        className="absolute inset-x-0 top-0 z-10 flex items-center justify-between bg-gradient-to-b from-black/70 via-black/30 to-transparent px-4 pb-6 pt-[max(1.25rem,env(safe-area-inset-top))] text-white"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="flex items-center gap-2 text-sm font-medium">
          <Avatar avatarKey={post.user.avatarKey} username={post.user.username} size={30} />
          <span>@{post.user.username}</span>
          {previous && <span className="rounded-full bg-white/20 px-2 py-0.5 text-[11px] font-semibold">Previous Moment</span>}
          {lateLabel(post) && <span className="rounded-full bg-white/20 px-2 py-0.5 text-[11px] font-semibold">{lateLabel(post)}</span>}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Moment"
          className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-xl leading-none hover:bg-white/25"
        >
          ×
        </button>
      </div>

      {post.mediaType === "video" ? (
        <video
          key={`${post.id}:${post.imageKey}`}
          src={mediaUrl(post.imageKey)}
          poster={mediaPosterUrl(post.imageKey)}
          autoPlay
          muted
          playsInline
          controls
          loop
          onClick={(event) => event.stopPropagation()}
          className="max-h-screen max-w-full object-contain"
        />
      ) : (
        <DecodedImage
          key={`${post.id}:${post.imageKey}`}
          src={mediaUrl(post.imageKey)}
          alt={`Moment from @${post.user.username}`}
          className="h-full w-full"
        />
      )}

      {index > 0 && (
        <button
          type="button"
          aria-label="Previous Moment"
          onClick={(event) => { event.stopPropagation(); advance(-1); }}
          className="absolute inset-y-24 left-0 z-10 w-1/4"
        />
      )}
      {index < posts.length - 1 && (
        <button
          type="button"
          aria-label="Next Moment"
          onClick={(event) => { event.stopPropagation(); advance(1); }}
          className="absolute inset-y-24 right-0 z-10 w-1/4"
        />
      )}

      {post.caption && (
        <div className="absolute inset-x-0 bottom-36 z-10 px-4" onClick={(event) => event.stopPropagation()}>
          <p className="mx-auto max-w-[90vw] rounded-full bg-black/55 px-4 py-2 text-center text-sm text-white backdrop-blur-md">
            {post.caption}
          </p>
        </div>
      )}
      <MomentReactions key={post.id} postId={post.id} />
    </div>, document.body
  );
}

export default function StoriesBar({ showShorts = true }: { showShorts?: boolean }) {
  const queryClient = useQueryClient();
  const camera = useCamera();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const { summary: momentSummary, status: momentStatus } = useMoment();
  const [composerOpen, setComposerOpen] = useState(false);
  const [meetupBusy, setMeetupBusy] = useState(false);
  const [editingMeetup, setEditingMeetup] = useState<{ id: string; draft: MeetupDraft } | null>(null);
  const [cancelMeetupId, setCancelMeetupId] = useState<string | null>(null);
  const [reminderVersion, setReminderVersion] = useState(0);
  const [viewing, setViewing] = useState<StoryGroup | null>(null);
  const [momentViewer, setMomentViewer] = useState<{ posts: MomentPostItem[]; startId: string; momentId?: string | null; previous: boolean } | null>(null);
  const [storyIndex, setStoryIndex] = useState(0);
  const [replyText, setReplyText] = useState("");
  const [replySending, setReplySending] = useState(false);
  const [reactionError, setReactionError] = useState<string | null>(null);
  const [storyReadyId, setStoryReadyId] = useState<string | null>(null);
  const [storyHeld, setStoryHeld] = useState(false);
  const [replyFocused, setReplyFocused] = useState(false);
  const [viewersOpen, setViewersOpen] = useState(false);
  const storyMotion = useViewerDrag(!!viewing);
  useSystemClose(!!viewing, () => {
    if (viewersOpen) setViewersOpen(false);
    else dismissStory();
  });
  const [storyClosing, setStoryClosing] = useState(false);
  const storyCloseTimer = useRef<number | null>(null);
  const [videoDurationMs, setVideoDurationMs] = useState(7000);
  const { completed: seenStories, complete: saveCompletedView } = useStoryViews(user?.id);
  const storyOrderRef = useRef<StoryGroup[]>([]);
  const storyGestureRef = useRef<{ pointerId: number; x: number; y: number; startedAt: number; axis: "x" | "y" | null } | null>(null);
  const suppressStoryTapRef = useRef(false);
  const [loadingPolicy, setLoadingPolicy] = useState(getStoryLoadingPolicy);

  const { data: storyGroups = [], isLoading: storiesLoading } = useQuery({
    queryKey: ["stories"],
    queryFn: fetchStoryGroups,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 0,
  });
  useEffect(() => {
    const socket = getSocket();
    const refresh = () => { void queryClient.invalidateQueries({ queryKey: ["stories"] }); };
    socket.on("stories:changed", refresh);
    socket.on("connect", refresh);
    return () => { socket.off("stories:changed", refresh); socket.off("connect", refresh); };
  }, [queryClient]);
  const isSeen = (story: StoryGroup["stories"][number]) => !!story.viewedAt || seenStories.has(story.id);
  const groups = [...storyGroups].sort((first, second) => Number(first.stories.every(isSeen)) - Number(second.stories.every(isSeen)));
  const momentStarted = momentStatus === "open" || momentStatus === "late";
  const { data: momentFeed } = useQuery({
    queryKey: ["moment", "stories-bar-feed", momentSummary?.momentId ?? "current", momentSummary?.myPost?.id ?? "none"],
    queryFn: () => apiFetch<MomentFeed>("/moments/today/feed"),
    enabled: momentStarted || !!momentSummary?.previousMoment,
    refetchInterval: 30_000,
  });
  const myMoment = momentSummary?.myPost ?? null;
  const momentPosts = momentFeed?.posts ?? (myMoment ? [myMoment] : []);
  useEffect(() => {
    if (momentViewer?.momentId && momentSummary?.momentId && momentViewer.momentId !== momentSummary.momentId) setMomentViewer(null);
  }, [momentSummary?.momentId, momentViewer]);

  const requestedStoryId = searchParams.get("story");
  useEffect(() => () => {
    if (storyCloseTimer.current !== null) window.clearTimeout(storyCloseTimer.current);
  }, []);
  useEffect(() => {
    if (!requestedStoryId) return;
    const group = groups.find((candidate) => candidate.stories.some((story) => story.id === requestedStoryId));
    if (!group) return;
    cancelStoryDismiss();
    const index = group.stories.findIndex((story) => story.id === requestedStoryId);
    storyOrderRef.current = [...groups];
    setViewing(group);
    setStoryIndex(index);
    setSearchParams({}, { replace: true });
  }, [groups, requestedStoryId, setSearchParams]);

  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
    const updatePolicy = () => setLoadingPolicy(getStoryLoadingPolicy());
    connection?.addEventListener("change", updatePolicy);
    return () => connection?.removeEventListener("change", updatePolicy);
  }, []);

  const viewingGroupIndex = viewing
    ? groups.findIndex((group) => group.author.id === viewing.author.id)
    : -1;
  const [reportingStory, setReportingStory] = useState(false);
  const activeStory = viewing?.stories[storyIndex];
  useEffect(() => setReportingStory(false), [activeStory?.id]);
  const isOwnStory = !!viewing && viewing.author.id === user?.id;
  const storyPaused = reportingStory || storyClosing || storyHeld || replyFocused || !!replyText.trim() || replySending || meetupBusy || !!editingMeetup || !!cancelMeetupId || viewersOpen;
  useEffect(() => { setViewersOpen(false); }, [viewing?.author.id, storyIndex]);
  const { data: viewerList, isLoading: viewersLoading } = useQuery({
    queryKey: ["story-viewers", activeStory?.id],
    queryFn: () => apiFetch<{ count: number; viewers: StoryViewer[] }>(`/stories/${activeStory!.id}/viewers`),
    enabled: viewersOpen && isOwnStory && !!activeStory,
    refetchInterval: 15_000,
  });
  function storyLoaded(durationMs?: number) {
    if (!activeStory) return;
    setStoryReadyId(activeStory.id);
    if (durationMs) setVideoDurationMs(durationMs);
    if (!isSeen(activeStory)) saveCompletedView(activeStory);
  }
  function completeStory() {
    advanceStory(1);
  }

  function cancelStoryDismiss() {
    if (storyCloseTimer.current !== null) window.clearTimeout(storyCloseTimer.current);
    storyCloseTimer.current = null;
    storyGestureRef.current = null;
    storyMotion.resetDrag();
    setStoryClosing(false);
  }

  function dismissStory() {
    if (reportingStory) return;
    if (storyCloseTimer.current !== null) return;
    storyGestureRef.current = null;
    setStoryHeld(false);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      cancelStoryDismiss();
      setViewing(null);
      return;
    }
    setStoryClosing(true);
    storyCloseTimer.current = window.setTimeout(() => {
      cancelStoryDismiss();
      setViewing(null);
    }, 175);
  }

  useEffect(() => {
    if (!viewing) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (viewersOpen) setViewersOpen(false);
        else if (!storyMotion.blurReply()) dismissStory();
      }
      if ((event.target as HTMLElement)?.closest("input, textarea, [contenteditable]")) return;
      if (event.key === "ArrowRight") advanceStory(1);
      if (event.key === "ArrowLeft") advanceStory(-1);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewing, storyIndex, groups, viewersOpen]);

  useEffect(() => {
    const storyKeysToWarm = groups.slice(0, loadingPolicy.preloadCount).map((group) => group.stories[0]?.imageKey ?? null);
    const keysToWarm: Array<string | null> = [];
    const adjacentStoryPreviews: string[] = [];

    if (viewing) {
      const currentStory = viewing.stories[storyIndex];
      keysToWarm.push(currentStory?.imageKey ?? null, currentStory?.videoKey ?? null, viewing.author.avatarKey);
      const previousStory = viewing.stories[storyIndex - 1];
      const nextStory = viewing.stories[storyIndex + 1];
      if (previousStory) adjacentStoryPreviews.push(previousStory.imageKey);
      if (nextStory) adjacentStoryPreviews.push(nextStory.imageKey);
      const nextGroupImage = groups[viewingGroupIndex + 1]?.stories[0]?.imageKey;
      if (nextGroupImage) adjacentStoryPreviews.push(nextGroupImage);
    }

    if (myMoment) {
      keysToWarm.push(myMoment.imageKey, myMoment.user.avatarKey);
    }
    if (momentViewer) {
      keysToWarm.push(...momentViewer.posts.slice(0, loadingPolicy.preloadCount).map((post) => post.mediaType === "video" ? null : post.imageKey));
    }

    storyKeysToWarm.forEach((key) => { if (key) preloadMediaUrl(mediaPreviewUrl(key), { priority: "high" }); });
    adjacentStoryPreviews.forEach((key) => preloadMediaUrl(mediaPreviewUrl(key), { priority: "low" }));
    preloadMediaKeys(keysToWarm, { priority: viewing ? "high" : "low" });
  }, [groups, loadingPolicy.preloadCount, momentViewer, myMoment, storyIndex, viewing]);

  function openMomentCircle() {
    if (!momentSummary || (!momentStarted && !momentSummary.previousMoment)) return;
    if (!myMoment) {
      if (momentStarted) camera.openMoment();
      return;
    }
    const posts = momentPosts.some((post) => post.id === myMoment.id) ? momentPosts : [myMoment, ...momentPosts];
    setMomentViewer({ posts: [...posts], startId: myMoment.id, momentId: momentSummary.momentId, previous: !!momentSummary.previousMoment });
  }

  function advanceStory(direction: -1 | 1) {
    if (!viewing || storyCloseTimer.current !== null) return;
    setStoryReadyId(null);
    setStoryHeld(false);
    setReplyText("");
    setReactionError(null);
    const nextStoryIndex = storyIndex + direction;
    if (nextStoryIndex >= 0 && nextStoryIndex < viewing.stories.length) {
      setStoryIndex(nextStoryIndex);
      return;
    }

    const order = storyOrderRef.current.length ? storyOrderRef.current : groups;
    const groupIndex = order.findIndex((group) => group.author.id === viewing.author.id);
    const nextGroup = order[groupIndex + direction];
    if (!nextGroup) {
      dismissStory();
      return;
    }
    setViewing(nextGroup);
    setStoryIndex(direction > 0 ? 0 : nextGroup.stories.length - 1);
  }

  function openStoryGroup(group: StoryGroup) {
    cancelStoryDismiss();
    storyOrderRef.current = [...groups];
    setStoryReadyId(null);
    setStoryHeld(false);
    setReplyFocused(false);
    setViewing(group);
    const firstUnseen = group.stories.findIndex((story) => !isSeen(story));
    setStoryIndex(firstUnseen >= 0 ? firstUnseen : 0);
    setReplyText("");
    setReactionError(null);
  }

  async function reactToStory(emoji: (typeof STORY_REACTIONS)[number]) {
    if (!viewing) return;
    const storyId = viewing.stories[storyIndex].id;
    setReactionError(null);
    try {
      const reaction = await apiFetch<{
        reactionCounts: { emoji: string; count: number }[];
        myReaction: string | null;
      }>(`/stories/${storyId}/reactions`, {
        method: "POST",
        body: JSON.stringify({ emoji }),
      });
      setViewing((current) => current
        ? {
            ...current,
            stories: current.stories.map((story) =>
              story.id === storyId ? { ...story, ...reaction } : story
            ),
          }
        : current);
      await queryClient.invalidateQueries({ queryKey: ["stories"] });
    } catch {
      setReactionError("Could not send this reaction.");
    }
  }

  async function replyToStory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = replyText.trim();
    if (!viewing || !message || replySending) return;
    const story = viewing.stories[storyIndex];
    setReplySending(true);
    setReactionError(null);
    try {
      const result = await apiFetch<{ conversationId: string }>("/conversations", {
        method: "POST",
        body: JSON.stringify({ username: viewing.author.username }),
      });
      if (!user) throw new Error("Please sign in to reply");
      await registerDeviceEncryptionKey(user.id);
      const { keys } = await apiFetch<{ keys: PublicEncryptionKey[] }>(`/conversations/${result.conversationId}/encryption-keys`);
      if (!keys.some((key) => key.userId === viewing.author.id)) throw new Error("Your friend needs to open Messages once to enable encrypted replies.");
      const encryptedPayload = await encryptMessage(JSON.stringify({ type: "story_reply", text: message, story: {
        storyId: story.id, imageKey: story.imageKey, authorUsername: viewing.author.username, createdAt: story.createdAt,
      } }), keys, user.id);
      await apiFetch(`/conversations/${result.conversationId}/messages`, { method: "POST", body: JSON.stringify({ encryptedPayload, storyId: story.id }) });
      await queryClient.invalidateQueries({ queryKey: ["messages", result.conversationId] });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      setViewing(null);
      setReplyText("");
      navigate(`/dms?conversation=${result.conversationId}`);
    } catch (error) {
      setReactionError(error instanceof Error ? error.message : "Could not send a private reply.");
    } finally {
      setReplySending(false);
    }
  }

  async function toggleMeetup(meetupId: string) {
    if (meetupBusy) return;
    setMeetupBusy(true);
    setReactionError(null);
    try {
      const result = await apiFetch<{ meetup: StoryMeetup | null }>(`/meetups/${meetupId}/going`, { method: "POST" });
      setViewing((current) => current
        ? {
            ...current,
            stories: current.stories.map((story, index) =>
              index === storyIndex ? { ...story, meetup: result.meetup } : story
            ),
          }
        : current);
      await queryClient.invalidateQueries({ queryKey: ["stories"] });
    } catch {
      setReactionError("Could not update your answer.");
    } finally {
      setMeetupBusy(false);
    }
  }

  async function updateStoryMeetup(draft: MeetupDraft) {
    if (!editingMeetup) return;
    const result = await apiFetch<{ meetup: StoryMeetup | null }>(`/meetups/${editingMeetup.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
        startsAt: new Date(draft.when).toISOString(),
        place: draft.place.trim(),
      }),
    });
    setViewing((current) => current ? {
      ...current,
      stories: current.stories.map((story, index) => index === storyIndex ? { ...story, meetup: result.meetup } : story),
    } : current);
    if (user && result.meetup) {
      const minutes = getLocalMeetupReminderMinutes(user.id, result.meetup.id);
      if (minutes !== null) {
        await setLocalMeetupReminder(
          user.id,
          result.meetup.id,
          result.meetup.startsAt,
          minutes,
          `/?story=${encodeURIComponent(viewing?.stories[storyIndex]?.id ?? "")}`,
          viewing?.stories[storyIndex]?.id
        );
        setReminderVersion((version) => version + 1);
      }
    }
    await queryClient.invalidateQueries({ queryKey: ["stories"] });
    setEditingMeetup(null);
  }

  async function cancelStoryMeetup() {
    if (!cancelMeetupId) return;
    setMeetupBusy(true);
    setReactionError(null);
    try {
      await apiFetch(`/meetups/${cancelMeetupId}/cancel`, { method: "POST" });
      setViewing((current) => current ? {
        ...current,
        stories: current.stories.map((story, index) => index === storyIndex && story.meetup
          ? { ...story, meetup: { ...story.meetup, isCancelled: true } }
          : story),
      } : current);
      if (user) clearLocalMeetupReminder(user.id, cancelMeetupId);
      setReminderVersion((version) => version + 1);
      setCancelMeetupId(null);
      await queryClient.invalidateQueries({ queryKey: ["stories"] });
    } catch {
      setReactionError("Could not cancel this meetup.");
    } finally {
      setMeetupBusy(false);
    }
  }

  async function setStoryReminder(meetupId: string, startsAt: string, minutes: number | null) {
    if (!user || !viewing) return;
    const error = await setLocalMeetupReminder(
      user.id,
      meetupId,
      startsAt,
      minutes,
      `/?story=${encodeURIComponent(viewing.stories[storyIndex].id)}`,
      viewing.stories[storyIndex].id
    );
    if (error) setReactionError(error);
    else {
      setReactionError(null);
      setReminderVersion((version) => version + 1);
    }
  }

  return (
    <div className="min-w-0">
      <div role="region" aria-label="Stories and moments" className="friends-story-rail flex overflow-x-auto">
        <button
          type="button"
          onClick={() => setComposerOpen(true)}
          aria-label="Create a story"
          className="pressable flex shrink-0 flex-col items-center gap-1"
        >
          <span className="friends-story-tile friends-story-create">
            {user && <Avatar username={user.username} avatarKey={user.avatarKey} size={62} />}
            <span className="friends-story-plus">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" width="17" height="17">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </span>
          </span>
          <span className="friends-story-name font-medium text-gray-600">Add story</span>
        </button>
        {storiesLoading && [0, 1, 2, 3].map((index) => (
          <span key={index} aria-hidden="true" className="flex shrink-0 flex-col items-center gap-1">
            <span className="friends-story-tile skeleton" />
            <span className="skeleton block h-2.5 w-10" />
          </span>
        ))}
        {momentSummary && (momentStatus !== "none" || momentSummary.previousMoment) && (
          <button
            type="button"
            onClick={openMomentCircle}
            aria-label={myMoment ? momentSummary.previousMoment ? "Open Previous Moment" : "Open Today's Moment" : momentStarted ? "Create Today's Moment" : "Today's Moment is waiting"}
            disabled={!momentStarted && !myMoment}
            className="relative flex shrink-0 flex-col items-center gap-1"
          >
            {myMoment ? (
              <span className="friends-story-tile">
                <span className="friends-story-thumb block">
                  <DecodedImage
                    key={myMoment.imageKey}
                    src={myMoment.mediaType === "video" ? mediaPosterUrl(myMoment.imageKey) : mediaUrl(myMoment.imageKey)}
                    alt=""
                    className="h-full w-full"
                    imageClassName="object-cover"
                  />
                </span>
              </span>
            ) : (
              <span className={`friends-story-tile friends-story-create ${momentStarted ? "text-[color:var(--glass-accent-text)]" : "text-gray-500"}`}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-6 w-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="8.5" />
                  <path d="M12 7.5V12l3 2" />
                </svg>
              </span>
            )}
            <span className={`friends-story-name truncate font-medium ${momentStarted || myMoment ? "text-[color:var(--glass-accent-text)]" : "text-gray-500"}`}>Moment</span>
            {!myMoment && momentFeed?.locked && momentFeed.friendPostCount > 0 && (
              <span className="absolute -right-1 top-0 rounded-full bg-cyan-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                {momentFeed.friendPostCount}
              </span>
            )}
          </button>
        )}
        {groups.map((group) => {
          const unseenCount = group.stories.filter((story) => !isSeen(story)).length;
          return (
            <button
              key={group.author.id}
              aria-label={`Stories from @${group.author.username}${unseenCount ? " · Unseen stories" : " · All seen"}`}
              data-unseen-count={unseenCount}
              onClick={() => openStoryGroup(group)}
              className="pressable flex shrink-0 flex-col items-center gap-1"
            >
              <span data-unseen={unseenCount > 0} className="friends-story-tile">
                <StoryThumbnail key={group.stories[0].imageKey} imageKey={group.stories[0].imageKey} username={group.author.username} />
              </span>
              <span className="friends-story-name truncate font-medium" title={group.author.displayName || group.author.username}>
                {group.author.displayName?.trim().split(/\s+/)[0] || group.author.username}
              </span>
            </button>
          );
        })}
        <LiveRoomsBar compact />
        <RadioRoomsBar compact />
        <ExternalStoryChips showShorts={showShorts} />
      </div>
      {viewing && activeStory && createPortal(
        <div
          ref={storyMotion.surfaceRef}
          className={`media-viewer-surface fixed inset-0 z-[60] flex items-center justify-center sm:px-3 ${storyClosing ? "story-viewer-exit" : "story-viewer-enter"}`}
          role="dialog"
          aria-modal="true"
          aria-label={`Stories from @${viewing.author.username}`}
          onClick={dismissStory}
        >
          <div
            className="media-viewer-panel flex h-[100dvh] w-full max-w-md flex-col overflow-hidden bg-black sm:h-[min(100dvh,900px)] sm:rounded-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex shrink-0 gap-1 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]" aria-label={`Story ${storyIndex + 1} of ${viewing.stories.length}`}>
              {viewing.stories.map((story, index) => (
                <span key={story.id} className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/35">
                  {index < storyIndex && <span className="block h-full bg-white" />}
                  {index === storyIndex && <PlaybackProgress key={story.id} label="Story progress" durationMs={activeStory.videoKey ? videoDurationMs : activeStory.audioDurationMs || 7000} paused={storyPaused} ready={storyReadyId === activeStory.id} onComplete={() => { if (!activeStory.videoKey) completeStory(); }} />}
                </span>
              ))}
            </div>
            <div className="story-viewer-header flex shrink-0 items-center justify-between px-3 py-3 text-sm font-medium text-white">
              <Link
                to={`/u/${viewing.author.username}`}
                onClick={() => setViewing(null)}
                aria-label={`Open profile of @${viewing.author.username}`}
                className="-ml-1 flex min-h-11 min-w-0 items-center gap-2 rounded-full py-0.5 pl-1 pr-3 transition-colors hover:bg-white/10 active:bg-white/15"
              >
                <Avatar avatarKey={viewing.author.avatarKey} username={viewing.author.username} size={30} />
                <span className="truncate">@{viewing.author.username}</span>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-3.5 w-3.5 shrink-0 text-white/55" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
              </Link>
              {!isOwnStory && (
                <ReportButton type="story" id={activeStory.id} key={activeStory.id}
                  className="ml-auto min-h-11 shrink-0 rounded-full px-3 text-xs hover:bg-white/10"
                  onOpenChange={setReportingStory} />
              )}
              <button
                type="button"
                onClick={dismissStory}
                aria-label="Close stories"
                className="glass-media-control pressable flex h-11 w-11 items-center justify-center rounded-full text-xl"
              >
                ×
              </button>
            </div>
            <div className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden bg-black"
              onPointerDown={(event) => {
                if (storyClosing || event.button !== 0 || storyGestureRef.current || (event.target as HTMLElement).closest("[data-viewer-controls]")) return;
                suppressStoryTapRef.current = storyMotion.blurReply();
                if (suppressStoryTapRef.current) return;
                storyGestureRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, startedAt: performance.now(), axis: null };
                setStoryHeld(true);
              }}
              onPointerMove={(event) => {
                const gesture = storyGestureRef.current;
                if (!gesture || gesture.pointerId !== event.pointerId) return;
                const deltaX = event.clientX - gesture.x;
                const deltaY = event.clientY - gesture.y;
                if (!gesture.axis && Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= 12) {
                  gesture.axis = Math.abs(deltaX) > Math.abs(deltaY) ? "x" : "y";
                  if (event.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
                }
                if (gesture.axis === "y") storyMotion.updateDrag(0, Math.max(0, deltaY));
              }}
              onPointerUp={(event) => {
                const gesture = storyGestureRef.current;
                if (!gesture || gesture.pointerId !== event.pointerId) return;
                storyGestureRef.current = null;
                setStoryHeld(false);
                const deltaX = event.clientX - gesture.x;
                const deltaY = event.clientY - gesture.y;
                const axis = gesture.axis ?? (Math.abs(deltaX) > Math.abs(deltaY) ? "x" : "y");
                if (axis === "y" && deltaY > 80) {
                  suppressStoryTapRef.current = true;
                  dismissStory();
                  return;
                }
                storyMotion.resetDrag();
                if (axis === "x" && Math.abs(deltaX) > 60) {
                  suppressStoryTapRef.current = true;
                  advanceStory(deltaX < 0 ? 1 : -1);
                } else if (gesture.axis || performance.now() - gesture.startedAt > 220) suppressStoryTapRef.current = true;
              }}
              onPointerCancel={(event) => {
                if (storyGestureRef.current?.pointerId !== event.pointerId) return;
                storyGestureRef.current = null;
                setStoryHeld(false);
                storyMotion.resetDrag();
                suppressStoryTapRef.current = true;
              }}>
              {viewing.stories[storyIndex].videoKey ? (
                <StoryVideo
                  key={viewing.stories[storyIndex].id}
                  src={mediaUrl(viewing.stories[storyIndex].videoKey!)}
                  poster={mediaUrl(viewing.stories[storyIndex].imageKey)}
                  paused={storyPaused}
                  onReady={storyLoaded}
                  onWaiting={() => setStoryReadyId(null)}
                  onEnd={completeStory}
                />
              ) : (
              <StoryImage
                key={activeStory.id}
                imageKey={activeStory.imageKey}
                alt={`Story ${storyIndex + 1} from @${viewing.author.username}`}
                onReady={() => storyLoaded()}
              />
              )}
              <button
                type="button"
                onClick={() => { if (!suppressStoryTapRef.current) advanceStory(-1); }}
                aria-label="Previous story"
                className="absolute inset-y-0 left-0 w-[35%] touch-none"
              />
              <button
                type="button"
                onClick={() => { if (!suppressStoryTapRef.current) advanceStory(1); }}
                aria-label="Next story"
                className="absolute inset-y-0 right-0 w-[65%] touch-none"
              />
              <div
                data-viewer-controls
                className="viewer-reply-bar absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/80 to-transparent px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-12"
                onClick={(event) => event.stopPropagation()}
              >
                {viewing.stories[storyIndex].audioKey && (
                  <div className="mb-3 flex justify-center rounded-2xl bg-black/40 px-3 py-2 backdrop-blur">
                    <AudioPlayer
                      key={viewing.stories[storyIndex].id}
                      src={mediaUrl(viewing.stories[storyIndex].audioKey!)}
                      durationMs={viewing.stories[storyIndex].audioDurationMs ?? 0}
                      peaks={[]}
                      tone="dark"
                      autoPlay
                      paused={storyPaused}
                    />
                  </div>
                )}
                {viewing.stories[storyIndex].meetup && (
                  <div className="mb-3 flex justify-center">
                    <MeetupCard
                      tone="dark"
                      title={viewing.stories[storyIndex].meetup!.title ?? ""}
                      startsAt={viewing.stories[storyIndex].meetup!.startsAt}
                      place={viewing.stories[storyIndex].meetup!.place}
                      attendees={viewing.stories[storyIndex].meetup!.attendees}
                      attendeeCount={viewing.stories[storyIndex].meetup!.attendeeCount}
                      isGoing={viewing.stories[storyIndex].meetup!.isGoing}
                      isCancelled={viewing.stories[storyIndex].meetup!.isCancelled}
                      busy={meetupBusy}
                      onToggle={() => void toggleMeetup(viewing.stories[storyIndex].meetup!.id)}
                      canManage={viewing.author.id === user?.id}
                      onEdit={() => setEditingMeetup({
                        id: viewing.stories[storyIndex].meetup!.id,
                        draft: meetupToDraft({
                          title: viewing.stories[storyIndex].meetup!.title ?? "",
                          startsAt: viewing.stories[storyIndex].meetup!.startsAt,
                          place: viewing.stories[storyIndex].meetup!.place,
                          note: "",
                        }),
                      })}
                      onCancel={() => setCancelMeetupId(viewing.stories[storyIndex].meetup!.id)}
                      reminderMinutes={user ? getLocalMeetupReminderMinutes(user.id, viewing.stories[storyIndex].meetup!.id) : null}
                      onReminderChange={(minutes) => void setStoryReminder(viewing.stories[storyIndex].meetup!.id, viewing.stories[storyIndex].meetup!.startsAt, minutes)}
                      key={`${viewing.stories[storyIndex].meetup!.id}:${reminderVersion}`}
                    />
                  </div>
                )}
                {viewing.stories[storyIndex].text && (
                  <p className="story-caption mb-3 text-center text-base font-semibold text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                    {viewing.stories[storyIndex].text}
                  </p>
                )}
                {viewing.stories[storyIndex].reactionCounts.length > 0 && (
                  <div className="mb-2 flex gap-2 text-xs text-white/90">
                    {viewing.stories[storyIndex].reactionCounts.map((reaction) => (
                      <span key={reaction.emoji}>{reaction.emoji} {reaction.count}</span>
                    ))}
                  </div>
                )}
                {isOwnStory ? (
                  <button
                    type="button"
                    onClick={() => setViewersOpen(true)}
                    aria-label={`Seen by ${activeStory.viewCount ?? 0}`}
                    className="mb-1 flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-white/30 bg-black/30 px-4 text-sm font-medium text-white transition-colors hover:bg-white/15"
                  >
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
                    Seen by {activeStory.viewCount ?? 0}
                  </button>
                ) : (<>
                <div className="viewer-reply-options mb-1 flex items-center justify-between">
                  {STORY_REACTIONS.map((emoji) => {
                    const selected = viewing.stories[storyIndex].myReaction === emoji;
                    return (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => void reactToStory(emoji)}
                        aria-label={`React ${emoji}`}
                        aria-pressed={selected}
                        className={`flex h-11 w-11 items-center justify-center rounded-full text-xl transition ${selected ? "bg-white/30 ring-2 ring-white" : "hover:bg-white/15"}`}
                      >
                        {emoji}
                      </button>
                    );
                  })}
                </div>
                <form onSubmit={(event) => void replyToStory(event)} className="flex items-center gap-2">
                  <ViewerReplyField
                    label={`Reply to @${viewing.author.username}`}
                    placeholder={`Reply to @${viewing.author.username}...`}
                    value={replyText}
                    busy={replySending}
                    onChange={setReplyText}
                    onFocusChange={setReplyFocused}
                  />
                </form>
                </>)}
                {reactionError && <p role="alert" className="mt-2 text-xs text-white">{reactionError}</p>}
              </div>
              {viewersOpen && isOwnStory && (
                <div
                  data-viewer-controls
                  role="region"
                  aria-label="Story viewers"
                  className="absolute inset-x-0 bottom-0 z-20 flex max-h-[70%] flex-col rounded-t-2xl bg-neutral-900/95 pb-[max(1rem,env(safe-area-inset-bottom))] text-white shadow-2xl backdrop-blur"
                  onClick={(event) => event.stopPropagation()}
                >
                  <div className="flex shrink-0 items-center justify-between px-4 py-3">
                    <h3 className="text-sm font-semibold">Seen by {viewerList?.count ?? activeStory.viewCount ?? 0}</h3>
                    <button type="button" onClick={() => setViewersOpen(false)} aria-label="Close viewers" className="flex h-8 w-8 items-center justify-center rounded-full text-lg text-white/80 hover:bg-white/10">×</button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto px-4">
                    {viewersLoading && <p role="status" className="py-4 text-center text-sm text-white/60">Loading...</p>}
                    {viewerList && viewerList.viewers.length === 0 && <p className="py-4 text-center text-sm text-white/60">No one has seen this story yet.</p>}
                    <ul className="flex flex-col">
                      {viewerList?.viewers.map((viewer) => (
                        <li key={viewer.user.id}>
                          <Link
                            to={`/u/${viewer.user.username}`}
                            onClick={() => setViewing(null)}
                            className="flex items-center gap-3 rounded-xl py-2 transition-colors hover:bg-white/10"
                          >
                            <Avatar avatarKey={viewer.user.avatarKey} username={viewer.user.username} size={36} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">@{viewer.user.username}</span>
                              {viewer.user.displayName && <span className="block truncate text-xs text-white/60">{viewer.user.displayName}</span>}
                            </span>
                            <time dateTime={viewer.viewedAt} className="shrink-0 text-xs text-white/60">
                              {new Date(viewer.viewedAt).toLocaleString("en-US", { timeZone: getTimeZone(), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                            </time>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>, document.body
      )}
      {momentViewer && (
        <MomentViewer
          posts={momentViewer.posts}
          startId={momentViewer.startId}
          previous={momentViewer.previous}
          onClose={() => setMomentViewer(null)}
        />
      )}
      <StoryComposer open={composerOpen} onClose={() => setComposerOpen(false)} />
      <MeetupSheet
        open={!!editingMeetup}
        onClose={() => setEditingMeetup(null)}
        onSubmit={updateStoryMeetup}
        initialDraft={editingMeetup?.draft}
        mode="edit"
      />
      <AppDialog
        open={!!cancelMeetupId}
        title="Cancel this meetup?"
        description="Everyone who said they’re going will be notified. The meetup will remain visible as cancelled until the story expires."
        confirmLabel="Cancel meetup"
        cancelLabel="Keep meetup"
        danger
        pending={meetupBusy}
        onClose={() => setCancelMeetupId(null)}
        onConfirm={() => void cancelStoryMeetup()}
      />
    </div>
  );
}
