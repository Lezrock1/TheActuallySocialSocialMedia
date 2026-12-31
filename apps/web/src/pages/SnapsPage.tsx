import { useSnapReplyDraft } from "../components/chat/useConversationDrafts.js";
import ViewerReplyField from "../components/ViewerReplyField.js";
import { useSystemClose } from "../lib/useSystemClose.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import SearchField from "../components/SearchField.js";
import { EmptyState } from "../components/StateMessage.js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { InboxSnap, PublicUser, SentSnapReceipt, SnapStreakSummary } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { flushSnapQueue, useOnline, useSnapQueue, useSnapQueueUnavailable } from "../lib/snapQueue.js";
import { markSnapViewed, withPendingViews, type SnapInboxData } from "../lib/snapViews.js";
import { downloadMediaBlob } from "../lib/upload.js";
import { decryptSnap, getDeviceEncryptionKeys } from "../lib/encryption.js";
import SnapOutboxSheet from "../components/SnapOutboxSheet.js";
import { useAuth } from "../auth/AuthContext.js";
import PageHeader from "../components/PageHeader.js";
import Avatar from "../components/Avatar.js";
import PullToRefresh from "../components/PullToRefresh.js";
import { ConversationRowsSkeleton } from "../components/LoadingSkeleton.js";
import EncryptionNotice from "../components/EncryptionNotice.js";
import DecodedImage from "../components/DecodedImage.js";
import PlaybackProgress from "../components/PlaybackProgress.js";
import { useCamera } from "../components/camera/CameraProvider.js";
import CameraIcon from "../components/CameraIcon.js";
import { card, formatActivityTime } from "../lib/ui.js";
import { useViewerDrag } from "../lib/viewerDrag.js";

async function fetchInbox({ signal }: { signal: AbortSignal }): Promise<SnapInboxData> {
  return apiFetch<SnapInboxData>("/snaps/inbox", { signal });
}

async function fetchSentSnaps(): Promise<SentSnapReceipt[]> {
  const result = await apiFetch<{ snaps: SentSnapReceipt[] }>("/snaps/sent");
  return result.snaps;
}

async function fetchFollowing(username: string): Promise<PublicUser[]> {
  const res = await apiFetch<{ users: PublicUser[] }>(`/users/${username}/following`);
  return res.users;
}

async function fetchStreaks(): Promise<SnapStreakSummary[]> {
  const res = await apiFetch<{ streaks: SnapStreakSummary[] }>("/snaps/streaks");
  return res.streaks;
}

type SnapActivity = {
  kind: "new" | "viewed" | "sent" | "opened" | "sending" | "failed";
  at: string;
  reason?: string;
  queueId?: string;
};

function latestActivity(snap?: InboxSnap, seen?: InboxSnap, sent?: SentSnapReceipt, local?: SnapActivity): SnapActivity | null {
  // Never hide an unopened Snap behind a more recent outgoing receipt.
  if (snap) return { kind: "new", at: snap.createdAt };
  if (local) return local;
  const seenAt = seen?.viewedAt ?? seen?.createdAt;
  const sentAt = sent?.viewedAt ?? sent?.createdAt;
  const candidates: SnapActivity[] = [
    ...(seenAt ? [{ kind: "viewed" as const, at: seenAt }] : []),
    ...(sentAt ? [{ kind: sent?.viewedAt ? "opened" as const : "sent" as const, at: sentAt }] : []),
  ];
  return candidates.reduce<SnapActivity | null>((latest, activity) =>
    !latest || activity.at > latest.at ? activity : latest, null);
}

function SnapStatus({ activity, count, online }: { activity: SnapActivity; count: number; online: boolean }) {
  const { kind, at } = activity;
  const incoming = kind === "new" || kind === "viewed";
  const filled = kind === "new" || kind === "sent" || kind === "sending";
  const label = kind === "new" ? `New Snap · ${count}`
    : kind === "sent" ? "Sent"
    : kind === "viewed" ? "Opened by you"
    : kind === "opened" ? "Opened"
    : kind === "sending" ? (online ? "Sending…" : "Sends when online")
    : "Not sent";
  return (
    <span className="snap-status" data-status={kind} title={activity.reason || undefined}>
      <span className="snap-status-main">
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20"
          stroke="currentColor" strokeLinejoin="round" strokeWidth="2"
          fill={filled ? "currentColor" : "none"}>
          {kind === "failed"
            ? <><circle cx="10" cy="10" r="8" /><path d="M10 5.5v5.5M10 14.2v.3" strokeLinecap="round" /></>
            : incoming
            ? <rect x="3" y="3" width="14" height="14" rx="4" />
            : <path d="M2 2.5 18 10 2 17.5 5 10Z" />}
        </svg>
        <span className="truncate">
          {label}
          {kind === "opened" && <span className="sr-only"> by recipient</span>}
        </span>
      </span>
      {kind === "failed" && <span className="snap-status-hint"> · Tap to resend</span>}
      {kind !== "sending" && kind !== "failed" && <time dateTime={at}>{formatActivityTime(at)}</time>}
    </span>
  );
}

export default function SnapsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const camera = useCamera();
  const prepareReply = useSnapReplyDraft();
  const queryClient = useQueryClient();
  const [viewing, setViewing] = useState<InboxSnap | null>(null);
  const [viewingImageUrl, setViewingImageUrl] = useState<string | null>(null);
  const [viewingImageBlob, setViewingImageBlob] = useState<Blob | null>(null);
  const [viewingText, setViewingText] = useState("");
  const [viewingIsVideo, setViewingIsVideo] = useState(false);
  const [viewerRevealed, setViewerRevealed] = useState(false);
  const [snapHeld, setSnapHeld] = useState(false);
  const [replyFocused, setReplyFocused] = useState(false);
  const [videoMuted, setVideoMuted] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const replyInputRef = useRef<HTMLInputElement>(null);
  const openingRequestRef = useRef(0);
  const markedSnapsRef = useRef(new Set<string>());
  const prefetchRef = useRef(new Map<string, { promise: Promise<Blob>; controller: AbortController; startedAt: number }>());
  const [snapClosing, setSnapClosing] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const [openingSnapId, setOpeningSnapId] = useState<string | null>(null);
  const viewerMotion = useViewerDrag(!!viewing);
  const dragRef = useRef<{ pointerId: number; startY: number; startX: number; startedAt: number; mode: "x" | "y" | null } | null>(null);
  const suppressClickRef = useRef(false);
  const [snapError, setSnapError] = useState<string | null>(null);
  const [quickReplyText, setQuickReplyText] = useState("");
  const [quickReplyBusy, setQuickReplyBusy] = useState(false);
  const playbackPaused = snapHeld || replyFocused || !!quickReplyText.trim() || quickReplyBusy;
  useSystemClose(!!viewing || !!openingSnapId, closeSnap);
  const [friendSearch, setFriendSearch] = useState("");
  const [listFilter, setListFilter] = useState<"all" | "unread" | "streaks">("all");
  const [openingChat, setOpeningChat] = useState<string | null>(null);
  const [restartKey, setRestartKey] = useState(0);

  const { data: received, isLoading: inboxLoading, isError: inboxFailed, refetch: retryInbox } = useQuery({
    queryKey: ["snaps-inbox"],
    queryFn: fetchInbox,
  });
  const inbox = useMemo(() => received && user ? withPendingViews(user.id, received) : received, [received, user]);
  const { data: sentSnaps = [], isError: sentFailed, refetch: retrySent } = useQuery({
    queryKey: ["snaps-sent"],
    queryFn: fetchSentSnaps,
  });
  const snaps = inbox?.snaps ?? [];
  useEffect(() => {
    const upcoming = (inbox?.snaps ?? []).filter((snap) => !markedSnapsRef.current.has(snap.id)).slice(0, 2);
    const keys = new Set(upcoming.map((snap) => snap.imageKey));
    for (const [key, pending] of prefetchRef.current) {
      if (!keys.has(key)) { pending.controller.abort(); prefetchRef.current.delete(key); }
    }
    for (const snap of upcoming) warmSnap(snap);
  }, [inbox]);

  // Starts downloading a Snap early (on touch-down, before the tap completes) so it opens instantly.
  function warmSnap(snap: InboxSnap) {
    if (prefetchRef.current.has(snap.imageKey)) return;
    const controller = new AbortController();
    const promise = downloadMediaBlob(snap.imageKey, controller.signal);
    prefetchRef.current.set(snap.imageKey, { promise, controller, startedAt: Date.now() });
    void promise.catch(() => {
      if (prefetchRef.current.get(snap.imageKey)?.controller === controller) prefetchRef.current.delete(snap.imageKey);
    });
  }
  const seenToday = inbox?.recentlyViewed ?? [];
  const { data: following = [], isLoading: followingLoading, isError: followingFailed, refetch: retryFollowing } = useQuery({
    queryKey: ["following", user?.username],
    queryFn: () => fetchFollowing(user!.username),
    enabled: !!user,
  });
  const { data: streaks = [] } = useQuery({
    queryKey: ["snap-streaks"],
    queryFn: fetchStreaks,
  });
  const sendQueue = useSnapQueue(user?.id);
  const queueUnavailable = useSnapQueueUnavailable(user?.id);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const reviewing = sendQueue.find((item) => item.id === reviewId);
  const online = useOnline();

  const streakByFriend = new Map(streaks.map((streak) => [streak.friend.id, streak]));
  const unreadByFriend = new Map<string, { snap: InboxSnap; count: number }>();
  for (const snap of snaps) {
    const unread = unreadByFriend.get(snap.sender.id);
    if (unread) unread.count++;
    else unreadByFriend.set(snap.sender.id, { snap, count: 1 });
  }
  const sentSnapByFriend = new Map<string, SentSnapReceipt>();
  for (const receipt of sentSnaps) {
    if (!sentSnapByFriend.has(receipt.recipient.id)) sentSnapByFriend.set(receipt.recipient.id, receipt);
  }
  const viewedByFriend = new Map<string, InboxSnap>();
  for (const seen of seenToday) {
    if (!viewedByFriend.has(seen.sender.id)) viewedByFriend.set(seen.sender.id, seen);
  }
  const localByUsername = new Map<string, SnapActivity>();
  for (const item of sendQueue) {
    const activity: SnapActivity = {
      kind: item.failure ? "failed" : "sending", at: item.failure?.at ?? item.queuedAt,
      queueId: item.id, reason: item.failure?.reason,
    };
    for (const name of item.recipientUsernames) {
      const current = localByUsername.get(name);
      if (!current || (activity.kind === "failed" && current.kind !== "failed")) localByUsername.set(name, activity);
    }
  }
  const snapFriends = [...new Map([
    ...following,
    ...snaps.map((snap) => snap.sender),
    ...seenToday.map((snap) => snap.sender),
    ...sentSnaps.map((receipt) => receipt.recipient),
  ].map((friend) => [friend.id, friend])).values()]
    .map((friend) => {
      const unread = unreadByFriend.get(friend.id);
      return {
        friend,
        snap: unread?.snap,
        count: unread?.count ?? 0,
        activity: latestActivity(unread?.snap, viewedByFriend.get(friend.id), sentSnapByFriend.get(friend.id), localByUsername.get(friend.username)),
        streak: streakByFriend.get(friend.id),
      };
    })
    .filter(({ friend, snap, streak }) =>
      `${friend.username} ${friend.displayName ?? ""}`.toLowerCase().includes(friendSearch.toLowerCase().replace(/^@/, "")) &&
      (listFilter !== "unread" || !!snap) &&
      (listFilter !== "streaks" || !!streak?.currentStreak)
    )
    .sort((first, second) => Number(!!second.snap) - Number(!!first.snap) ||
      (second.activity?.at ?? second.streak?.lastExchangeAt ?? "")
        .localeCompare(first.activity?.at ?? first.streak?.lastExchangeAt ?? "") ||
      first.friend.username.localeCompare(second.friend.username));

  async function openFriendChat(username: string) {
    if (openingChat) return;
    setOpeningChat(username);
    setSnapError(null);
    try {
      const result = await apiFetch<{ conversationId: string }>("/conversations", { method: "POST", body: JSON.stringify({ username }) });
      navigate(`/dms?conversation=${result.conversationId}`);
    } catch { setSnapError("Could not open this chat. Try again."); }
    finally { setOpeningChat(null); }
  }

  useEffect(() => {
    return () => {
      if (viewingImageUrl) URL.revokeObjectURL(viewingImageUrl);
    };
  }, [viewingImageUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const update = () => {
      if (playbackPaused || document.hidden) video.pause();
      else void video.play().catch(() => undefined);
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [playbackPaused, viewingImageUrl]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.defaultPrevented && event.key === "Escape" && viewing && !snapClosing) {
        event.preventDefault();
        if (!viewerMotion.blurReply()) closeSnap();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewing, snapClosing]);

  useEffect(() => () => {
    openingRequestRef.current += 1;
    for (const pending of prefetchRef.current.values()) pending.controller.abort();
    prefetchRef.current.clear();
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
  }, []);

  async function openSnap(snap: InboxSnap) {
    if (openingSnapId) return;
    const requestId = ++openingRequestRef.current;
    setOpeningSnapId(snap.id);
    setViewing(null);
    setViewingImageUrl(null);
    setViewingImageBlob(null);
    setSnapError(null);
    try {
      const prefetched = prefetchRef.current.get(snap.imageKey);
      let image = await (prefetched && Date.now() - prefetched.startedAt < 30_000 ? prefetched.promise : downloadMediaBlob(snap.imageKey));
      let caption = snap.text ?? "";
      if (snap.isEncrypted) {
        if (!snap.encryptedPayload || !user) {
          throw new Error("Encrypted Snap data is missing or unavailable on this device.");
        }
        const localKeys = await getDeviceEncryptionKeys(user.id);
        const decrypted = await decryptSnap(image, snap.encryptedPayload, localKeys);
        image = decrypted.image;
        caption = decrypted.text;
      }
      if (requestId !== openingRequestRef.current) return;
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      setViewingImageUrl(URL.createObjectURL(image));
      setViewingImageBlob(image);
      setViewingIsVideo(image.type.startsWith("video/"));
      setViewingText(caption);
      setViewerRevealed(false);
      setSnapClosing(false);
      dragRef.current = null;
      viewerMotion.resetDrag();
      setQuickReplyText("");
      setReplyFocused(false);
      setSnapHeld(false);
      setViewing(snap);
    } catch (error) {
      if (requestId === openingRequestRef.current) setSnapError(error instanceof Error ? error.message : "Could not load this Snap. Please try again.");
    } finally {
      if (requestId === openingRequestRef.current) setOpeningSnapId(null);
    }
  }

  function revealSnap() {
    if (!viewing || !user) return;
    setViewerRevealed(true);
    if (markedSnapsRef.current.has(viewing.id)) return;
    const snapId = viewing.id;
    markedSnapsRef.current.add(snapId);
    markSnapViewed(user.id, snapId, queryClient);
  }

  function restartSnap() {
    if (!viewing || snapClosing) return;
    if (videoRef.current) videoRef.current.currentTime = 0;
    setRestartKey((value) => value + 1);
  }

  function advanceSnap() {
    if (!viewing || snapClosing || quickReplyBusy) return;
    const remaining = snaps.filter((snap) => snap.id !== viewing.id && !markedSnapsRef.current.has(snap.id));
    const next = remaining.find((snap) => snap.sender.id === viewing.sender.id) ?? remaining[0];
    if (next) void openSnap(next);
    else closeSnap();
  }

  function closeSnap() {
    openingRequestRef.current += 1;
    if (openingSnapId) setOpeningSnapId(null);
    if (!viewing || snapClosing) return;
    setSnapClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      setViewingImageUrl(null);
      setViewingImageBlob(null);
      setViewingText("");
      setViewingIsVideo(false);
      setViewing(null);
      setViewerRevealed(false);
      setSnapClosing(false);
      dragRef.current = null;
      viewerMotion.resetDrag();
      setQuickReplyText("");
      closeTimerRef.current = null;
    }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 185);
  }

  async function quickReply(message: string) {
    if (!viewing || !viewingImageBlob || !message.trim() || quickReplyBusy) return;
    const requestId = openingRequestRef.current;
    setQuickReplyBusy(true);
    try {
      const result = await apiFetch<{ conversationId: string }>("/conversations", {
        method: "POST",
        body: JSON.stringify({ username: viewing.sender.username }),
      });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      if (requestId !== openingRequestRef.current) return;
      prepareReply(result.conversationId, message.trim(), {
        snapId: viewing.id,
        authorUsername: viewing.sender.username,
        createdAt: viewing.createdAt,
        image: viewingImageBlob,
      });
      closeSnap();
      navigate(`/dms?conversation=${result.conversationId}`);
    } catch {
      if (requestId === openingRequestRef.current) setSnapError("Could not open quick reply. Please try again.");
    } finally {
      setQuickReplyBusy(false);
    }
  }

  function onViewerPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (snapClosing || event.button !== 0 || dragRef.current || (event.target as HTMLElement).closest("[data-snap-controls]")) return;
    suppressClickRef.current = viewerMotion.blurReply();
    if (suppressClickRef.current) return;
    setSnapHeld(true);
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY, startX: event.clientX, startedAt: performance.now(), mode: null };
  }

  function onViewerPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaY = event.clientY - drag.startY;
    const deltaX = event.clientX - drag.startX;
    if (!drag.mode && Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= 10) {
      drag.mode = Math.abs(deltaX) > Math.abs(deltaY) ? "x" : "y";
      if (event.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (drag.mode === "x") {
      viewerMotion.updateDrag(Math.max(0, deltaX), 0);
    } else if (drag.mode === "y") {
      viewerMotion.updateDrag(0, Math.max(0, deltaY));
    }
  }

  function onViewerPointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setSnapHeld(false);
    if (performance.now() - drag.startedAt > 220) suppressClickRef.current = true;
    if (!drag.mode) return;
    suppressClickRef.current = true;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if ((drag.mode === "x" && dx > 95) || (drag.mode === "y" && dy < -80)) {
      viewerMotion.resetDrag();
      replyInputRef.current?.focus();
      return;
    }
    if (drag.mode === "y" && dy > 110) closeSnap();
    else viewerMotion.resetDrag();
  }

  function onViewerPointerCancel(event: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    suppressClickRef.current = true;
    setSnapHeld(false);
    viewerMotion.resetDrag();
  }
  const openingSnap = snaps.find((snap) => snap.id === openingSnapId);


  const loadingRows = inboxLoading || followingLoading;
  return (
    <main data-section="snaps" className="app-content app-page">
      <PullToRefresh enabled={!viewing} onRefresh={() => Promise.all([
        queryClient.invalidateQueries({ queryKey: ["snaps-inbox"] }),
        queryClient.invalidateQueries({ queryKey: ["snaps-sent"] }),
        queryClient.invalidateQueries({ queryKey: ["snap-streaks"] }),
        queryClient.invalidateQueries({ queryKey: ["snaps", "unread-count"] }),
      ])} />
      <PageHeader title="Snaps" />

      <div className="flex min-w-0 flex-col">
          <section aria-label="Snap filters" className="inbox-tools">
            <SearchField aria-label="Search Snap friends" placeholder="Search friends" value={friendSearch} onChange={(event) => setFriendSearch(event.target.value)} />
            <div role="tablist" aria-label="Snap list" className="list-filters">
              {([ ["all", "All"], ["unread", "New Snaps"], ["streaks", "Streaks"] ] as const).map(([value, label]) => <button key={value} role="tab" type="button" aria-selected={listFilter === value} onClick={() => setListFilter(value)} className="list-filter pressable">{label}{value === "unread" && snaps.length ? ` (${snaps.length})` : ""}</button>)}
            </div>
          </section>
          <section aria-label="Received Snaps">
            {queueUnavailable && user && (
              <div role="alert" className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-red-600">
                Could not sync saved Snaps. Check your account and device storage.
                <button type="button" className="min-h-11 shrink-0 px-2 font-semibold" onClick={() => void flushSnapQueue(user.id)}>Retry</button>
              </div>
            )}
            {listFilter === "all" && !friendSearch && sendQueue.filter((item) =>
              loadingRows || !snapFriends.some(({ activity }) => activity?.queueId === item.id)).map((item) => (
              <button key={item.id} type="button" className="flex min-h-11 w-full items-center gap-2 px-4 text-sm"
                onClick={() => setReviewId(item.id)}>
                <span className="truncate">{item.recipientUsernames.map((name) => `@${name}`).join(", ")}</span>
                <span className="shrink-0 font-semibold">{item.failure ? "Not sent · Review" : "Queued Snap"}</span>
              </button>
            ))}
            {snapError && <p role="alert" className="px-4 pt-3 text-sm text-red-600">{snapError}</p>}
            {loadingRows && <><p role="status" className="sr-only">Loading Snaps...</p><ConversationRowsSkeleton snaps /></>}
            {(inboxFailed || followingFailed || sentFailed) && (
              <div role="alert" className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-red-600">
                <span>{inboxFailed || followingFailed ? "Could not load all Snap friends." : "Could not load sent Snap statuses."}</span>
                <button type="button" className="min-h-11 shrink-0 px-2 font-semibold" onClick={() => {
                  if (inboxFailed) void retryInbox();
                  if (followingFailed) void retryFollowing();
                  if (sentFailed) void retrySent();
                }}>Retry</button>
              </div>
            )}
            <div>
              {!loadingRows && snapFriends.map(({ friend, snap, count, activity, streak }, rowIndex) => {
                const review = activity?.queueId;
                return (
                <div key={friend.id} className="conversation-row" data-incoming={!!snap}>
                <button
                  onClick={() => snap ? void openSnap(snap) : review ? setReviewId(review) : void openFriendChat(friend.username)}
                  onPointerDown={() => { if (snap) warmSnap(snap); }}
                  disabled={!!openingSnapId || !!openingChat}
                  aria-busy={!!snap && openingSnapId === snap.id}
                  className="pressable flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg text-left"
                >
                  <span className="inbox-avatar">
                    <Avatar avatarKey={friend.avatarKey} username={friend.username} size={52} lazy={rowIndex >= 12} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={`truncate text-base ${snap ? "font-bold" : "font-semibold"}`}>{friend.displayName || `@${friend.username}`}</span>
                      {!!streak?.currentStreak && (
                        <span
                          aria-label={streak.atRisk ? `${streak.currentStreak} day streak, expires soon` : `${streak.currentStreak} day streak`}
                          title={streak.atRisk ? "Streak expires soon – send a snap to keep it" : undefined}
                          className="shrink-0 whitespace-nowrap text-xs font-semibold tabular-nums"
                        >
                          🔥 {streak.currentStreak}{streak.atRisk && <span className="animate-pulse motion-reduce:animate-none"> ⌛</span>}
                        </span>
                      )}
                    </span>
                    {activity ? <SnapStatus activity={activity} count={count} online={online} /> : (
                      <span className="mt-0.5 block truncate text-sm text-gray-500">
                        {friend.displayName ? `@${friend.username}` : "Chat"}
                      </span>
                    )}
                    {snap?.isEncrypted && <span className="sr-only">End-to-end encrypted</span>}
                  </span>
                  {snap && openingSnapId === snap.id ? (
                    <span aria-label="Opening" className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-yellow-500 border-t-transparent" />
                  ) : (
                    <span className="sr-only">{snap ? "Unopened" : review ? "Review saved Snap" : "Open chat"}</span>
                  )}
                </button>
                {(snap || review) && <button type="button" aria-label={`Chat with @${friend.username}`} title={`Chat with @${friend.username}`} disabled={!!openingChat} onClick={() => void openFriendChat(friend.username)} className="list-icon-action"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-3 3V11.5A8.5 8.5 0 0 1 9.5 3h3A8.5 8.5 0 0 1 21 11.5Z" /></svg></button>}
                <button type="button" aria-label={`Send a Snap to @${friend.username}`} title={`Send a Snap to @${friend.username}`} onPointerDown={camera.prepare} onFocus={camera.prepare} onClick={() => camera.openSnap(friend.username)} className="list-icon-action snap-send pressable"><CameraIcon /></button>
                </div>
                );
              })}
              {!snapFriends.length && !loadingRows && !inboxFailed && !followingFailed && !sentFailed && (
                <EmptyState icon={friendSearch ? "search" : "snaps"}
                  action={!friendSearch && listFilter === "all" && <Link className="empty-action pressable" to="/people">Find friends</Link>}>
                  {friendSearch ? "No matching friends." : listFilter === "unread" ? "No unopened Snaps." : listFilter === "streaks" ? "No active streaks yet." : "Follow friends to start a conversation."}
                </EmptyState>
              )}

            </div>
          </section>

      </div>
      {reviewing && user && <SnapOutboxSheet key={reviewing.id} userId={user.id} item={reviewing} onClose={() => setReviewId(null)} />}
      <details className="snap-privacy mt-3 text-sm leading-5 text-gray-500">
        <summary className="mx-auto flex min-h-11 w-fit cursor-pointer list-none items-center gap-1.5 text-xs font-medium">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="15" height="15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          Snap privacy
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" width="15" height="15" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="m5 7 3 3 3-3" /></svg>
        </summary>
        <p className="mt-1.5 max-w-2xl">
          When all recipient devices have keys, Snap content is encrypted on your device before upload, so the server cannot read it. The server can still see the sender, recipients, and view times.
        </p>
      </details>

      {openingSnapId && createPortal(<div role="dialog" aria-modal="true" aria-label="Opening Snap" className="media-viewer-surface snap-viewer-enter fixed inset-0 z-[60] flex flex-col items-center justify-center gap-5 bg-black text-white">
        {openingSnap && (
          <span aria-hidden="true" className="relative flex h-20 w-20 items-center justify-center">
            <span className="absolute inset-0 animate-ping rounded-full bg-white/15" />
            <Avatar avatarKey={openingSnap.sender.avatarKey} username={openingSnap.sender.username} size={72} />
          </span>
        )}
        <span role="status" aria-label="Loading Snap" className="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white" />
        <button type="button" aria-label="Cancel opening Snap" onClick={closeSnap} className="absolute right-4 top-[max(1rem,env(safe-area-inset-top))] flex h-11 w-11 items-center justify-center text-2xl">×</button>
      </div>, document.body)}
      {viewing && createPortal(
        <div
          ref={viewerMotion.surfaceRef}
          className={`media-viewer-surface fixed inset-0 z-[60] flex select-none flex-col items-center justify-center ${snapClosing ? "snap-viewer-exit" : "snap-viewer-enter"}`}
          role="dialog"
          aria-modal="true"
          aria-label={`Snap from @${viewing.sender.username}`}
          onClick={(event) => {
            if (suppressClickRef.current) return;
            // Left edge replays the current Snap, the rest moves on (like Snapchat).
            if (event.clientX < window.innerWidth * 0.3) restartSnap();
            else advanceSnap();
          }}
          onPointerDown={onViewerPointerDown}
          onPointerMove={onViewerPointerMove}
          onPointerUp={onViewerPointerEnd}
          onPointerCancel={onViewerPointerCancel}
        >
          {!viewingIsVideo && !snapClosing && (
            <span key={`${viewing.id}:${restartKey}`} className="pointer-events-none absolute inset-x-4 top-[max(0.5rem,env(safe-area-inset-top))] z-20 h-[3px] overflow-hidden rounded-full">
              <PlaybackProgress label="Snap progress" durationMs={10_000} ready={viewerRevealed} paused={playbackPaused} onComplete={advanceSnap} />
            </span>
          )}
          <div data-snap-controls className="absolute left-0 right-0 top-0 z-10 flex items-center justify-between bg-gradient-to-b from-black/70 via-black/30 to-transparent px-4 pb-6 pt-[max(1rem,env(safe-area-inset-top))] text-white" onClick={(event) => event.stopPropagation()}>
            <span className="flex min-w-0 items-center gap-2 pr-2 text-sm font-medium">
              <Avatar avatarKey={viewing.sender.avatarKey} username={viewing.sender.username} size={28} />
              <span className="truncate">{viewing.sender.displayName || `@${viewing.sender.username}`}</span>
            </span>
            <button type="button" onClick={closeSnap} aria-label="Close Snap" className="glass-media-control pressable flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl leading-none">
              ×
            </button>
          </div>
          {!snapClosing && (
            <div aria-hidden="true" className="snap-swipe-hint glass-media-control pointer-events-none absolute right-4 top-1/2 z-20 -translate-y-1/2 rounded-full px-3 py-1.5 text-xs font-semibold">
              Swipe right to reply
            </div>
          )}
          <div className="media-viewer-panel flex h-[100dvh] w-full touch-none items-center justify-center">
          {viewingIsVideo ? (
            <video
              key={viewing.id}
              ref={videoRef}
              aria-label={`Snap video from @${viewing.sender.username}`}
              src={viewingImageUrl ?? undefined}
              autoPlay
              playsInline
              muted={videoMuted}
              onLoadedData={revealSnap}
              onEnded={advanceSnap}
              className={`max-h-full max-w-full object-contain ${snapClosing ? "snap-media-exit" : ""}`}
            />
          ) : (
          <DecodedImage
            key={viewing.id}
            src={viewingImageUrl!}
            alt={`Snap from @${viewing.sender.username}`}
            onReady={revealSnap}
            className={`h-full w-full ${snapClosing ? "snap-media-exit" : ""}`}
          />
          )}
          </div>
          {viewing.isEncrypted && (
            <div className="absolute left-4 top-[calc(max(1rem,env(safe-area-inset-top))+3.25rem)] z-10 flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-[11px] font-medium text-green-300 backdrop-blur-md" onClick={(event) => event.stopPropagation()}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-3 w-3" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 4.5 4.5L19 7" /></svg>
              End-to-end encrypted
            </div>
          )}
          {viewingText && (
            <p data-snap-controls onClick={(event) => event.stopPropagation()} className="snap-caption absolute max-w-[90vw] break-words rounded-2xl bg-black/60 px-4 py-2 text-center text-white">
              {viewingText}
            </p>
          )}
          <div data-snap-controls className="viewer-reply-bar absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/80 to-transparent px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-14" onClick={(event) => event.stopPropagation()}>
            {viewingIsVideo && <button type="button" onClick={() => setVideoMuted((current) => !current)} aria-label={videoMuted ? "Turn Snap sound on" : "Turn Snap sound off"} className="mb-2 min-h-11 rounded-full bg-black/40 px-3 py-2 text-xs text-white">{videoMuted ? "Sound on" : "Mute"}</button>}
            {snapError && <p role="alert" className="mb-2 text-xs text-white">{snapError}</p>}
            <div className="viewer-reply-options mb-2 flex items-center gap-2">
              {(navigator.language.startsWith("de") ? ["Bin dabei", "Später", "😂"] : ["I'm in", "Later", "😂"]).map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => void quickReply(chip)}
                  disabled={quickReplyBusy}
                  className="glass-media-control pressable min-h-11 min-w-11 rounded-full px-3 text-xs font-semibold disabled:opacity-50"
                >
                  {chip}
                </button>
              ))}
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void quickReply(quickReplyText);
              }}
              className="flex items-center gap-2"
            >
              <button type="button" aria-label="Reply with a Snap" disabled={quickReplyBusy} onPointerDown={camera.prepare} onClick={() => { closeSnap(); camera.openSnap(viewing.sender.username); }} className="glass-media-control pressable flex h-12 w-12 shrink-0 items-center justify-center rounded-full"><CameraIcon /></button>
              <ViewerReplyField
                inputRef={replyInputRef}
                value={quickReplyText}
                busy={quickReplyBusy}
                onChange={setQuickReplyText}
                onFocusChange={setReplyFocused}
                label="Quick reply"
              />
            </form>
          </div>
        </div>, document.body
      )}
    </main>
  );
}
