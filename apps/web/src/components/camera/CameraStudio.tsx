import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createSnapSchema } from "@app/shared";
import type { CreateSnapInput, PublicUser, SnapStreakSummary } from "@app/shared";
import { recordQualityRetry } from "../../lib/quality.js";
import { apiFetch, ApiError } from "../../lib/api.js";
import { encryptSnap, getDeviceEncryptionKeys } from "../../lib/encryption.js";
import type { PublicEncryptionKey } from "../../lib/encryption.js";
import { registerDeviceEncryptionKey } from "../../lib/encryptionRegistration.js";
import { useAuth } from "../../auth/AuthContext.js";
import { useThemePreference } from "../../lib/theme.js";
import { audienceBody, PUBLIC_AUDIENCE } from "../../lib/circles.js";
import type { Audience } from "../../lib/circles.js";
import { resizeImageForUpload, uploadMedia } from "../../lib/upload.js";
import { btnPrimary, input } from "../../lib/ui.js";
import { captureVideoPoster } from "../../lib/video.js";
import AudiencePicker from "../AudiencePicker.js";
import CameraCapture from "./CameraCapture.js";
import Avatar from "../Avatar.js";

type ShareTarget = "post" | "story" | "snap" | "moment";

const NEW_FRIEND_WINDOW_MS = 48 * 60 * 60 * 1000;

interface SnapFriendEntry {
  friend: PublicUser;
  streak: SnapStreakSummary | undefined;
  isNew: boolean;
}

interface SnapQueueItem {
  id: string;
  body: CreateSnapInput;
}

function snapQueueKey(userId: string): string {
  return `intouch:snap-send-queue:pq:${userId}`;
}

function loadSnapQueue(userId: string): SnapQueueItem[] {
  try {
    const raw = localStorage.getItem(snapQueueKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === "string" && createSnapSchema.safeParse(item.body).success) : [];
  } catch {
    return [];
  }
}

function saveSnapQueue(userId: string, queue: SnapQueueItem[]): void {
  localStorage.setItem(snapQueueKey(userId), JSON.stringify(queue.slice(0, 50)));
}

function enqueueSnap(userId: string, body: SnapQueueItem["body"]): void {
  const id = body.clientRequestId ?? crypto.randomUUID();
  const next = loadSnapQueue(userId);
  if (next.some((item) => item.id === id)) return;
  if (next.length >= 50) throw new Error("The Snap queue is full. Reconnect and try again.");
  saveSnapQueue(userId, [...next, { id, body: { ...body, clientRequestId: id } }]);
}

function isLikelyNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const text = error.message.toLocaleLowerCase();
  return text.includes("failed to fetch") || text.includes("network") || text.includes("load failed");
}

// Top 3 = most recent Snap contacts; new friends follow right after; slots 4-5 are sometimes shuffled.
function orderSnapFriends(
  friends: PublicUser[],
  streaks: SnapStreakSummary[],
  followedAt: Record<string, string>,
  luck: { shuffle: boolean; a: number; b: number }
): SnapFriendEntry[] {
  const now = Date.now();
  const streakByFriend = new Map(streaks.map((streak) => [streak.friend.id, streak]));
  const entries = friends.map((friend): SnapFriendEntry => {
    const streak = streakByFriend.get(friend.id);
    const followed = followedAt[friend.id] ? Date.parse(followedAt[friend.id]) : 0;
    return { friend, streak, isNew: !streak?.lastExchangeAt && followed > 0 && now - followed <= NEW_FRIEND_WINDOW_MS };
  });
  const name = (entry: SnapFriendEntry) => entry.friend.displayName || entry.friend.username;
  const lastAt = (entry: SnapFriendEntry) => (entry.streak?.lastExchangeAt ? Date.parse(entry.streak.lastExchangeAt) : 0);
  const regular = entries
    .filter((entry) => !entry.isNew)
    .sort((a, b) => lastAt(b) - lastAt(a) || name(a).localeCompare(name(b)));
  const fresh = entries
    .filter((entry) => entry.isNew)
    .sort((a, b) => Date.parse(followedAt[b.friend.id]) - Date.parse(followedAt[a.friend.id]));
  const ordered = [...regular.slice(0, 3), ...fresh, ...regular.slice(3)];
  if (luck.shuffle && ordered.length > 5) {
    const window = ordered.slice(3, 8);
    const first = Math.floor(luck.a * window.length);
    const [pickedA] = window.splice(first, 1);
    const second = Math.floor(luck.b * window.length);
    const [pickedB] = window.splice(second, 1);
    ordered.splice(3, 5, pickedA, pickedB, ...window);
  }
  return ordered;
}

function ShareTargetButton({
  target,
  selected,
  dark,
  onClick,
}: {
  target: Exclude<ShareTarget, "moment">;
  selected: boolean;
  dark: boolean;
  onClick: () => void;
}) {
  const labels = { post: "Post", story: "Story", snap: "Snap" };
  const icons = {
    post: <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 5h16v14H4zM8 9h8M8 13h5" /></svg>,
    story: <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="6" /></svg>,
    snap: <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M13.2 4.2c2.1-1.3 5.2-1.4 6.4-1.4 0 1.2-.1 4.3-1.4 6.4L12 15.4l-3.4-3.4 4.6-7.8Z" /><circle cx="15.3" cy="7.6" r="1.4" /><path d="m8.6 12-3.1.5-2.2 2.2 5.2.7m3.1-3.1-.5 3.1-2.2 2.2-.7-5.2M5.3 18.7c-.7.7-.7 1.8-.7 1.8s1.1 0 1.8-.7" /></svg>,
  };
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-[background-color,color,transform] active:scale-95 ${selected ? (dark ? "bg-white text-black shadow-sm" : "bg-white text-gray-900 shadow-sm") : (dark ? "text-white/65 hover:text-white" : "text-gray-500 hover:text-gray-900")}`}
    >
      {icons[target]} {labels[target]}
    </button>
  );
}

export default function CameraStudio({
  onClose,
  momentMode = false,
  initialSnapRecipient = null,
}: {
  onClose: () => void;
  momentMode?: boolean;
  initialSnapRecipient?: string | null;
}) {
  const { user } = useAuth();
  const [theme] = useThemePreference();
  const dark = theme === "dark";
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [target, setTarget] = useState<ShareTarget>(momentMode ? "moment" : "post");
  const [caption, setCaption] = useState("");
  const [audience, setAudience] = useState<Audience>(PUBLIC_AUDIENCE);
  const [friendSearch, setFriendSearch] = useState("");
  const [recipients, setRecipients] = useState<string[]>([]);
  const [missingKeys, setMissingKeys] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queueInfo, setQueueInfo] = useState<string | null>(null);
  const [queueSize, setQueueSize] = useState(() => user ? loadSnapQueue(user.id).length : 0);
  const flushingQueue = useRef(false);
  const sendingLock = useRef(false);
  const requestId = useRef<string | null>(null);
  const storyUpload = useRef<{ imageKey?: string; videoKey?: string }>({});
  const snapUpload = useRef<{ recipients: string[]; caption: string; body: CreateSnapInput } | null>(null);
  const isVideo = !!file?.type.startsWith("video/");

  const { data: followingData } = useQuery({
    queryKey: ["camera-following", user?.username],
    queryFn: () => apiFetch<{ users: PublicUser[]; followedAt?: Record<string, string> }>(`/users/${user!.username}/following`),
    enabled: !!user && target === "snap",
    staleTime: 30_000,
  });
  const { data: streaks } = useQuery({
    queryKey: ["snap-streaks"],
    queryFn: async () => (await apiFetch<{ streaks: SnapStreakSummary[] }>("/snaps/streaks")).streaks,
    enabled: !!user && target === "snap",
  });
  const luckRef = useRef({ shuffle: Math.random() < 0.5, a: Math.random(), b: Math.random() });
  const friends = useMemo(() => followingData?.users ?? [], [followingData]);
  const orderedFriends = useMemo(
    () => orderSnapFriends(friends, streaks ?? [], followingData?.followedAt ?? {}, luckRef.current),
    [friends, streaks, followingData]
  );

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const normalizedSearch = friendSearch.trim().replace(/^@/, "").toLocaleLowerCase();
  const matchingFriends = orderedFriends.filter(({ friend }) =>
    !normalizedSearch || friend.username.toLocaleLowerCase().includes(normalizedSearch) ||
    friend.displayName?.toLocaleLowerCase().includes(normalizedSearch)
  );

  useEffect(() => {
    if (!initialSnapRecipient || momentMode) return;
    setTarget("snap");
    setRecipients([initialSnapRecipient]);
    setFriendSearch("");
  }, [initialSnapRecipient, momentMode]);

  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;
    let cancelled = false;
    async function flushSnapQueue() {
      if (!userId || flushingQueue.current) return;
      const queue = loadSnapQueue(userId);
      if (queue.length === 0) {
        if (!cancelled) setQueueSize(0);
        return;
      }
      flushingQueue.current = true;
      const completed = new Set<string>();
      let failed = false;
      try {
        for (const item of queue) {
          if (cancelled) break;
          try {
            recordQualityRetry("api");
            await apiFetch("/snaps", {
              method: "POST",
              body: JSON.stringify({ ...item.body, clientRequestId: item.body.clientRequestId ?? item.id }),
            });
            completed.add(item.id);
          } catch (caught) {
            if (isLikelyNetworkError(caught)) break;
            failed = true;
          }
        }
      } finally {
        flushingQueue.current = false;
      }
      const remaining = loadSnapQueue(userId).filter(({ id }) => !completed.has(id));
      saveSnapQueue(userId, remaining);
      if (!cancelled) {
        setQueueSize(remaining.length);
        if (failed) {
          setQueueInfo("A queued Snap could not be sent. Check the recipient keys before trying again.");
        } else if (remaining.length === 0) {
          setQueueInfo("Queued Snaps have been sent.");
        }
        if (completed.size > 0) {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["snaps-inbox"] }),
            queryClient.invalidateQueries({ queryKey: ["snap-streaks"] }),
          ]);
        }
      }
    }

    void flushSnapQueue();
    const interval = window.setInterval(() => { void flushSnapQueue(); }, 20_000);
    const onOnline = () => { void flushSnapQueue(); };
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("online", onOnline);
    };
  }, [queryClient, user?.id]);

  function closeStudio() {
    if (sendingLock.current) return;
    setFile(null);
    setCaption("");
    setRecipients([]);
    setFriendSearch("");
    setMissingKeys([]);
    setError(null);
    onClose();
  }

  function capture(fileFromCamera: File) {
    requestId.current = null;
    storyUpload.current = {};
    snapUpload.current = null;
    setFile(fileFromCamera);
    setError(null);
  }

  async function share() {
    if (sendingLock.current || !file || (target === "snap" && recipients.length === 0)) return;
    sendingLock.current = true;
    if (error || missingKeys.length) recordQualityRetry("api");
    setSending(true);
    setError(null);
    setQueueInfo(null);
    setMissingKeys([]);
    try {
      let queued = false;
      if (target === "snap") {
        if (!user) throw new Error("Sign in to send a Snap.");
        if (snapUpload.current?.recipients !== recipients || snapUpload.current.caption !== caption) {
          await registerDeviceEncryptionKey(user.id);
          const keyResponse = await apiFetch<{ keys: PublicEncryptionKey[] }>("/snaps/encryption-keys", {
            method: "POST",
            body: JSON.stringify({ recipientUsernames: recipients }),
          });
          const recipientIds = [user.id, ...friends.filter((friend) => recipients.includes(friend.username)).map((friend) => friend.id)];
          const keyedUsers = new Set(keyResponse.keys.map((key) => key.userId));
          const missing = recipientIds.filter((id) => !keyedUsers.has(id));
          if (missing.length) {
            setMissingKeys([
              ...friends.filter((friend) => missing.includes(friend.id)).map((friend) => `@${friend.username}`),
              ...(missing.includes(user.id) ? ["your device"] : []),
            ]);
            return;
          }
          const resized = isVideo ? file : await resizeImageForUpload(file);
          const { encryptedImage, payload } = await encryptSnap(resized, caption, keyResponse.keys, user.id);
          const imageKey = await uploadMedia(encryptedImage, { resize: false });
          const clientRequestId = requestId.current ??= crypto.randomUUID();
          snapUpload.current = { recipients, caption, body: { clientRequestId, imageKey, encryptedPayload: payload, recipientUsernames: recipients } };
        }
        const { body } = snapUpload.current;
        try {
          await apiFetch("/snaps", { method: "POST", body: JSON.stringify(body) });
        } catch (caught) {
          // A changed device key requires a new encrypted upload, under the same request ID.
          if (caught instanceof ApiError && caught.status === 409) snapUpload.current = null;
          if (!isLikelyNetworkError(caught)) throw caught;
          enqueueSnap(user.id, body);
          setQueueSize(loadSnapQueue(user.id).length);
          setQueueInfo("Your encrypted Snap is queued. It will retry when you reconnect.");
          queued = true;
        }
      } else if (target === "story") {
        const media = storyUpload.current;
        if (!media.imageKey) {
          media.imageKey = isVideo
            ? await uploadMedia(await captureVideoPoster(file), { resize: false })
            : await uploadMedia(file);
        }
        if (isVideo && !media.videoKey) media.videoKey = await uploadMedia(file, { resize: false });
        const clientRequestId = requestId.current ??= crypto.randomUUID();
        await apiFetch("/stories", {
          method: "POST",
          body: JSON.stringify({ clientRequestId, ...media, text: caption.trim() || undefined, ...audienceBody(audience) }),
        });
      } else {
        const imageKey = await uploadMedia(file);
        const mediaType = isVideo ? "video" : "image";
        const text = caption.trim() || undefined;
        if (target === "moment") {
          await apiFetch("/moments/today/post", {
            method: "POST",
            body: JSON.stringify({ imageKey, mediaType, caption: text }),
          });
        } else {
          await apiFetch("/posts", {
            method: "POST",
            body: JSON.stringify({ imageKey, mediaType, text, ...audienceBody(audience) }),
          });
        }
      }
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["feed", "first"] }),
        queryClient.invalidateQueries({ queryKey: ["stories"] }),
        queryClient.invalidateQueries({ queryKey: ["snaps-inbox"] }),
        queryClient.invalidateQueries({ queryKey: ["snap-streaks"] }),
        queryClient.invalidateQueries({ queryKey: ["moment"] }),
      ]);
      setFile(null);
      requestId.current = null;
      storyUpload.current = {};
      snapUpload.current = null;
      setCaption("");
      setRecipients([]);
      setFriendSearch("");
      setMissingKeys([]);
      setError(null);
      if (!queued) onClose();
    } catch (caught) {
      setError(caught instanceof Error ? `${caught.message} · Try again.` : "Could not share this photo or video.");
    } finally {
      sendingLock.current = false;
      setSending(false);
    }
  }

  if (!file) {
    return (
      <div role="dialog" aria-modal="true" aria-label="Camera" className="camera-opening fixed inset-0 z-[60] flex flex-col bg-black text-white">
        <CameraCapture onCaptured={capture} onClose={closeStudio} onPickFile={() => document.getElementById("camera-file-picker")?.click()} />
        {queueInfo && <p role="status" className="pointer-events-none absolute inset-x-4 bottom-32 z-20 mx-auto max-w-sm rounded-2xl bg-black/80 p-3 text-center text-sm text-white">{queueInfo}</p>}
        <input
          id="camera-file-picker"
          type="file"
          accept="image/*,video/*"
          className="hidden"
          onChange={(event) => {
            const selected = event.target.files?.[0];
            event.target.value = "";
            if (selected) capture(selected);
          }}
        />
      </div>
    );
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={momentMode ? "Share Moment" : "Share from camera"}
      className={`camera-opening fixed inset-0 z-[60] flex flex-col ${dark ? "bg-[#0b0b0e] text-white" : "bg-[#f7f7f8] text-gray-900"}`}>
      <header className="glass-surface flex min-h-14 items-center justify-between rounded-b-2xl px-4 pt-[env(safe-area-inset-top)]">
        <button type="button" onClick={() => setFile(null)} disabled={sending} className={`flex h-10 w-10 items-center justify-center rounded-full text-xl disabled:opacity-40 ${dark ? "text-white/75 hover:bg-white/10" : "text-gray-600 hover:bg-gray-100"}`} aria-label="Retake">
          ‹
        </button>
        <h2 className="text-sm font-semibold">{momentMode ? "Today's Moment" : "Share your moment"}</h2>
        <button type="button" onClick={closeStudio} disabled={sending} className={`flex h-10 w-10 items-center justify-center rounded-full text-xl disabled:opacity-40 ${dark ? "text-white/75 hover:bg-white/10" : "text-gray-600 hover:bg-gray-100"}`} aria-label="Close camera">
          ×
        </button>
      </header>

      <main className={`min-h-0 flex-1 px-4 pb-3 pt-3 ${target === "snap" ? "snap-share-enter flex flex-col overflow-y-auto" : "overflow-y-auto"}`}>
        <div className={`relative mx-auto flex w-full shrink-0 items-center justify-center overflow-hidden rounded-3xl ${dark ? "bg-black" : "bg-gray-200"} ${target === "snap" ? "aspect-[4/3] max-h-[18vh] max-w-xl" : "aspect-[4/5] max-h-[44vh] max-w-sm"}`}>
          {previewUrl && (isVideo
            ? <video src={previewUrl} autoPlay loop muted playsInline controls className="h-full w-full object-contain" />
            : <img src={previewUrl} alt="Photo preview" className="h-full w-full object-contain" />)}
          <span className={`pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t ${dark ? "from-black/50" : "from-black/25"} to-transparent`} />
        </div>

        <div className={`mx-auto mt-4 w-full ${target === "snap" ? "max-w-2xl" : "max-w-sm"}`}>
          {momentMode ? (
            <p className={`rounded-2xl px-4 py-3 text-center text-xs leading-5 ${dark ? "bg-fuchsia-500/15 text-fuchsia-100" : "bg-fuchsia-50 text-fuchsia-900"}`}>
              Your friends who also shared today's Moment will see this. Post it as it is, no retakes needed.
            </p>
          ) : (
          <div className={`shrink-0 rounded-2xl p-1 ${dark ? "bg-white/10" : "bg-gray-200"}`}>
            <div role="tablist" aria-label="Share to" className="flex gap-1">
              {(["post", "story", "snap"] as const).map((option) => (
                <ShareTargetButton key={option} target={option} selected={target === option} dark={dark} onClick={() => { setTarget(option); setMissingKeys([]); }} />
              ))}
            </div>
          </div>
          )}

          {target === "moment" ? null : target !== "snap" ? (
            <div className={`mt-3 flex items-center justify-between gap-3 rounded-xl border px-3 py-1.5 ${dark ? "border-white/10 bg-white/5" : "border-gray-200 bg-white"}`}>
              <span className={`shrink-0 text-xs font-medium leading-none ${dark ? "text-white/65" : "text-gray-500"}`}>Visible to</span>
              <AudiencePicker value={audience} onChange={setAudience} tone={dark ? "dark" : "light"} showHint={false} className="flex-nowrap justify-end" />
            </div>
          ) : (
            <>
              <label className={`mt-3 flex flex-col gap-1 text-xs font-medium ${dark ? "text-white/65" : "text-gray-600"}`}>
                Caption
                <textarea
                  value={caption}
                  onChange={(event) => setCaption(event.target.value)}
                  maxLength={500}
                  rows={2}
                  placeholder="Add a caption…"
                  className={`resize-none rounded-xl border px-3 py-2.5 text-sm focus:outline-none focus:ring-4 ${dark ? "border-white/15 bg-white/5 text-white placeholder:text-white/35 focus:border-fuchsia-400 focus:ring-fuchsia-400/15" : "border-gray-200 bg-white text-gray-900 placeholder:text-gray-400 focus:border-fuchsia-500 focus:ring-fuchsia-500/10"}`}
                />
              </label>
              <div className={`mt-3 flex flex-col rounded-2xl border p-3 ${dark ? "border-white/10 bg-white/5" : "border-gray-200 bg-white shadow-sm"}`}>
              <div className="mb-2 flex items-center justify-between gap-3">
                <label htmlFor="camera-friend-search" className={`text-xs font-semibold ${dark ? "text-white/80" : "text-gray-700"}`}>Send to</label>
                <span className={`text-[11px] tabular-nums ${dark ? "text-white/55" : "text-gray-500"}`}>{recipients.length} selected</span>
              </div>
              <input
                id="camera-friend-search"
                value={friendSearch}
                onChange={(event) => setFriendSearch(event.target.value)}
                placeholder="Search friends"
                className={`w-full rounded-xl border px-3 py-2.5 text-sm focus:outline-none focus:ring-4 ${dark ? "border-white/15 bg-black/30 text-white placeholder:text-white/40 focus:border-fuchsia-400 focus:ring-fuchsia-400/15" : "border-gray-200 bg-gray-50 text-gray-900 placeholder:text-gray-400 focus:border-fuchsia-500 focus:ring-fuchsia-500/10"}`}
              />
              <div aria-label="Friends" role="listbox" aria-multiselectable="true" className={`mt-2 divide-y rounded-xl border ${dark ? "divide-white/10 border-white/10 bg-black/20" : "divide-gray-100 border-gray-100 bg-white"}`}>
                {matchingFriends.map(({ friend, streak, isNew }) => {
                  const selected = recipients.includes(friend.username);
                  return (
                    <button
                      key={friend.id}
                      type="button"
                      role="option"
                      onClick={() => setRecipients((current) => current.includes(friend.username)
                        ? current.filter((name) => name !== friend.username)
                        : [...current, friend.username])}
                      aria-pressed={selected}
                      aria-selected={selected}
                      className={`flex min-h-[58px] w-full items-center gap-3 px-3 text-left transition-colors ${selected ? (dark ? "bg-fuchsia-500/15" : "bg-fuchsia-50") : (dark ? "hover:bg-white/5" : "hover:bg-gray-50")}`}
                    >
                      <Avatar avatarKey={friend.avatarKey} username={friend.username} size={38} />
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm font-medium ${dark ? "text-white" : "text-gray-900"}`}>{friend.displayName || `@${friend.username}`}</span>
                        <span className={`block truncate text-xs ${isNew ? "gold-shimmer font-bold" : streak?.waitingForYou ? (dark ? "text-fuchsia-300" : "text-fuchsia-700") : (dark ? "text-white/50" : "text-gray-500")}`}>
                          {isNew ? "New friend, send a Snap!" : streak?.waitingForYou ? "Sent you a Snap" : `@${friend.username}`}
                        </span>
                      </span>
                      {!!streak?.currentStreak && (
                        <span className={`shrink-0 text-xs font-bold tabular-nums ${dark ? "text-orange-300" : "text-orange-600"}`} aria-label={`${streak.currentStreak} day streak`}>
                          🔥 {streak.currentStreak}
                        </span>
                      )}
                      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] transition-colors ${selected ? "border-fuchsia-500 bg-fuchsia-600 text-white" : (dark ? "border-white/35 text-transparent" : "border-gray-300 text-transparent")}`}>✓</span>
                    </button>
                  );
                })}
                {matchingFriends.length === 0 && (
                  <p className={`px-3 py-4 text-center text-xs ${dark ? "text-white/55" : "text-gray-500"}`}>
                    {friends.length === 0 ? "Follow someone first to send a Snap." : "No friends match that search."}
                  </p>
                )}
              </div>
              <p className={`mt-2 shrink-0 text-[10px] leading-4 ${dark ? "text-white/45" : "text-gray-500"}`}>Encrypted on this device when every recipient has registered a key.</p>
              </div>
            </>
          )}

          {target !== "snap" && <label className={`mt-3 flex flex-col gap-1 text-xs font-medium ${dark ? "text-white/65" : "text-gray-600"}`}>
            Caption
            <textarea
              value={caption}
              onChange={(event) => setCaption(event.target.value)}
              maxLength={target === "post" ? 2000 : target === "moment" ? 200 : 500}
              rows={2}
              placeholder="Add a caption…"
              className={`resize-none rounded-xl border px-3 py-2.5 text-sm focus:outline-none focus:ring-4 ${dark ? "border-white/15 bg-white/5 text-white placeholder:text-white/35 focus:border-fuchsia-400 focus:ring-fuchsia-400/15" : "border-gray-200 bg-white text-gray-900 placeholder:text-gray-400 focus:border-fuchsia-500 focus:ring-fuchsia-500/10"}`}
            />
          </label>}

          {missingKeys.length > 0 && (
            <div role="alert" className={`mt-3 shrink-0 rounded-2xl border p-3 text-xs leading-5 ${dark ? "border-amber-300/30 bg-amber-400/10 text-amber-100" : "border-amber-200 bg-amber-50 text-amber-900"}`}>
              <p className="font-semibold">Encryption keys missing: {missingKeys.join(", ")}</p>
              <p className="mt-1">Ask everyone to open the updated InTouch. Then tap Send again.</p>
            </div>
          )}
          {(queueInfo || queueSize > 0) && (
            <div role="status" className={`mt-3 shrink-0 rounded-2xl border p-3 text-xs leading-5 ${dark ? "border-cyan-300/30 bg-cyan-500/10 text-cyan-100" : "border-cyan-200 bg-cyan-50 text-cyan-900"}`}>
              <p className="font-semibold">{queueInfo || `${queueSize} queued Snap${queueSize === 1 ? "" : "s"} waiting for connection.`}</p>
              {queueSize > 0 && <p className="mt-1">They retry automatically while this screen is open and when you come back online.</p>}
            </div>
          )}
          {error && <p role="alert" className={`mt-3 shrink-0 text-sm ${dark ? "text-red-300" : "text-red-700"}`}>{error}</p>}
        </div>
      </main>

      <footer className="glass-surface rounded-t-2xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
        <button
          type="button"
          onClick={() => void share()}
          aria-busy={sending}
          disabled={sending || (target === "snap" && recipients.length === 0)}
          className="mx-auto flex min-h-12 w-full max-w-sm items-center justify-center gap-2 rounded-full bg-fuchsia-600 px-5 text-sm font-semibold text-white shadow-lg shadow-fuchsia-950/30 transition-[background-color,transform] hover:bg-fuchsia-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {sending ? (
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
          ) : (
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-4 w-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m5 12 4.5 4.5L19 7" />
            </svg>
          )}
          {sending ? "Sharing…" : error ? "Try again" : target === "post" ? (isVideo ? "Post video" : "Post photo") : target === "moment" ? "Share Moment" : target === "story" ? "Share story" : "Send Snap"}
        </button>
      </footer>
    </div>
  );
}
