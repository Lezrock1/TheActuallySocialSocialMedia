import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { cameraMediaIssue, prepareSnap, unreadablePhoto, uploadMedia } from "../../lib/upload.js";
import { btnPrimary } from "../../lib/ui.js";
import { captureVideoPoster } from "../../lib/video.js";
import AudiencePicker from "../AudiencePicker.js";
import CameraCapture from "./CameraCapture.js";
import Avatar from "../Avatar.js";
import SearchField from "../SearchField.js";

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

const targetLabels = { post: "Post", story: "Story", snap: "Snap" };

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
  const [preview, setPreview] = useState<{ file: File; url: string; failed: boolean } | null>(null);
  const currentPreview = preview?.file === file ? preview : null;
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

  const { data: followingData, isLoading: loadingFriends, isError: friendsError, refetch: reloadFriends } = useQuery({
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

  // A file replacement must never mount the previous (possibly broken) URL
  // again. Late decode failures only apply to the preview that started them.
  useLayoutEffect(() => {
    if (!file) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview({ file, url, failed: false });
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
    setMissingKeys([]);
  }

  const captionLimit = target === "post" ? 2000 : target === "moment" ? 200 : 500;
  const tooLong = caption.length > captionLimit;
  const mediaIssue = file && (cameraMediaIssue(file, target === "snap") ?? (currentPreview?.failed ? unreadablePhoto : null));

  async function share() {
    if (sendingLock.current || !file || mediaIssue || tooLong || (target === "snap" && recipients.length === 0)) return;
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
          const resized = await prepareSnap(file);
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
      setError(caught instanceof Error ? caught.message : "Could not share this photo or video.");
    } finally {
      sendingLock.current = false;
      setSending(false);
    }
  }

  const filePicker = (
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
  );
  function pickFile() {
    document.getElementById("camera-file-picker")?.click();
  }

  if (!file) {
    return (
      <div className="absolute inset-0 flex flex-col">
        <CameraCapture onCaptured={capture} onClose={closeStudio} onPickFile={pickFile} />
        {queueInfo && <p role="status" className="pointer-events-none absolute inset-x-4 bottom-32 z-20 mx-auto max-w-sm rounded-2xl bg-black/80 p-3 text-center text-sm text-white">{queueInfo}</p>}
        {filePicker}
      </div>
    );
  }

  const snap = target === "snap";
  const sendLabel = mediaIssue ? "Choose another file" : sending ? "Sharing…" : error ? "Try again"
    : target === "post" ? (isVideo ? "Post video" : "Post photo")
    : target === "moment" ? "Share Moment" : target === "story" ? "Share story" : "Send Snap";

  return (
    <div role="region" aria-label={momentMode ? "Share Moment" : "Share from camera"}
      className="camera-review absolute inset-0 flex flex-col">
      <header className="mx-auto flex w-full max-w-xl shrink-0 items-center justify-between px-2 pb-1 pt-[max(0.25rem,env(safe-area-inset-top))]">
        <button type="button" onClick={() => setFile(null)} disabled={sending} className="pressable grid h-11 w-11 place-items-center disabled:opacity-40" aria-label="Retake">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="23" height="23" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m15 4-8 8 8 8" />
          </svg>
        </button>
        <h2 className="text-[1.0625rem] font-semibold tracking-tight">{momentMode ? "Today's Moment" : "Share"}</h2>
        <button type="button" onClick={closeStudio} disabled={sending} className="pressable grid h-11 w-11 place-items-center disabled:opacity-40" aria-label="Close camera">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="23" height="23" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </header>

      <div data-snap={snap || undefined} className="camera-composition min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
        <fieldset disabled={sending} className="mx-auto flex w-full min-w-0 max-w-lg flex-col gap-4 pb-4">
          {!momentMode && (
            <div role="group" aria-label="Share to" className="segmented-control">
              {(["post", "story", "snap"] as const).map((option) => (
                <button key={option} type="button" aria-pressed={target === option} className="segmented-option"
                  onClick={(event) => {
                    if (target === option) return;
                    event.currentTarget.closest(".camera-composition")?.scrollTo(0, 0);
                    setTarget(option);
                    setMissingKeys([]);
                    setError(null);
                  }}>{targetLabels[option]}</button>
              ))}
            </div>
          )}

          <div className={snap ? "flex items-center gap-3" : "flex flex-col gap-3"}>
            <div className={snap ? "camera-thumbnail" : "camera-preview"}>
              {currentPreview?.failed && <span className="text-sm text-[color:var(--secondary-text)]">No preview</span>}
              {currentPreview && !currentPreview.failed && (isVideo
                ? <video key={currentPreview.url} src={currentPreview.url} autoPlay loop muted playsInline controls aria-label="Video preview" />
                : <img key={currentPreview.url} src={currentPreview.url} alt="Photo preview" onError={() => {
                    setPreview((latest) => latest === currentPreview ? { ...currentPreview, failed: true } : latest);
                  }} />)}
            </div>
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="sr-only">Caption</span>
              <textarea value={caption} onChange={(event) => setCaption(event.target.value)}
                maxLength={captionLimit} rows={snap ? 2 : 3} placeholder="Add a caption…"
                aria-invalid={tooLong} className="camera-caption friends-compose-input" />
              {caption.length >= captionLimit - 40 && (
                <span aria-live="polite" className={`text-right text-xs tabular-nums ${tooLong ? "text-red-600" : "text-[color:var(--secondary-text)]"}`}>
                  {caption.length} / {captionLimit}
                </span>
              )}
            </label>
          </div>

          {momentMode ? (
            <p className="text-sm leading-5 text-[color:var(--secondary-text)]">
              Only friends who also shared today's Moment will see this.
            </p>
          ) : !snap ? (
            <div className="flex items-center justify-between gap-3 border-t border-[color:var(--glass-line)] pt-3">
              <span className="shrink-0 text-sm font-medium">Visible to</span>
              <AudiencePicker value={audience} onChange={setAudience} tone={dark ? "dark" : "light"} showHint={false} className="composer-audience" />
            </div>
          ) : (
            <div className="snap-share-enter border-t border-[color:var(--glass-line)] pt-3">
              <div className="mb-2 flex items-center justify-between gap-3">
                <label htmlFor="camera-friend-search" className="font-semibold tracking-tight">Send to</label>
                <span aria-live="polite" className="text-xs tabular-nums text-[color:var(--secondary-text)]">
                  {recipients.length} selected
                  <span className="sr-only" id="snap-recipients">{recipients.map((name) => `@${name}`).join(", ")}</span>
                </span>
              </div>
              <SearchField id="camera-friend-search" value={friendSearch} onChange={(event) => setFriendSearch(event.target.value)}
                autoComplete="off" placeholder="Search friends" />
              <div className="camera-people">
                <div aria-label="Friends" role="listbox" aria-multiselectable="true" className="mt-1">
                  {matchingFriends.map(({ friend, streak, isNew }) => {
                    const selected = recipients.includes(friend.username);
                    return (
                      <button key={friend.id} type="button" role="option" aria-selected={selected}
                        onClick={() => {
                          setMissingKeys([]);
                          setError(null);
                          setRecipients((current) => selected
                            ? current.filter((name) => name !== friend.username)
                            : [...current, friend.username]);
                        }}
                        className="recipient-row flex w-full items-center gap-3 text-left">
                        <Avatar avatarKey={friend.avatarKey} username={friend.username} size={44} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[0.9375rem] font-semibold">{friend.displayName || `@${friend.username}`}</span>
                          <span className={`block truncate text-[0.8125rem] ${isNew || streak?.waitingForYou ? "text-[color:var(--glass-accent-text)]" : "text-[color:var(--secondary-text)]"}`}>
                            {isNew ? "New friend" : streak?.waitingForYou ? "Sent you a Snap" : `@${friend.username}`}
                          </span>
                        </span>
                        {!!streak?.currentStreak && (
                          <span className="shrink-0 text-xs font-semibold tabular-nums" aria-label={`${streak.currentStreak} day streak`}>
                            🔥 {streak.currentStreak}
                          </span>
                        )}
                        <span aria-hidden="true" className="recipient-check">{selected && "✓"}</span>
                      </button>
                    );
                  })}
                </div>
                {matchingFriends.length === 0 && (
                  <div className="py-5 text-center text-sm text-[color:var(--secondary-text)]">
                    {loadingFriends ? <p role="status">Loading friends…</p>
                      : friendsError ? <button type="button" onClick={() => void reloadFriends()} className="min-h-11 font-medium">Retry loading friends</button>
                      : friends.length === 0 ? "Follow someone first to send a Snap." : "No friends match that search."}
                  </div>
                )}
                <p className="my-2 text-center text-xs leading-5 text-[color:var(--secondary-text)]">Encrypted on this device when every recipient has registered a key.</p>
              </div>
            </div>
          )}
        </fieldset>
      </div>

      <footer className="border-t border-[color:var(--glass-line)] px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
        <div className="mx-auto max-w-lg">
          {missingKeys.length > 0 && (
            <div role="alert" className="mb-2 max-h-24 overflow-y-auto break-words text-sm">
              <p className="font-semibold">Encryption keys missing: {missingKeys.join(", ")}</p>
              <p className="mt-1">Ask everyone to open the updated InTouch. Then tap Send again.</p>
            </div>
          )}
          {(queueInfo || queueSize > 0) && (
            <div role="status" className="mb-2 text-xs leading-5">
              <p className="font-semibold">{queueInfo || `${queueSize} queued Snap${queueSize === 1 ? "" : "s"} waiting for connection.`}</p>
              {queueSize > 0 && <p>They retry automatically while this screen is open and when you come back online.</p>}
            </div>
          )}
          {filePicker}
          {(mediaIssue || error) && (
            <p role="alert" className={`mb-2 text-sm ${dark ? "text-red-300" : "text-red-700"}`}>{mediaIssue || error}</p>
          )}
          <button type="button" onClick={mediaIssue ? pickFile : () => void share()} aria-busy={sending} aria-describedby={snap && !mediaIssue ? "snap-recipients" : undefined}
            disabled={sending || (!mediaIssue && (tooLong || (snap && recipients.length === 0)))}
            className={`${btnPrimary} flex min-h-12 w-full items-center justify-center gap-2`}>
            {sending && <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />}
            <span className="shrink-0">{sendLabel}</span>
            {snap && recipients.length > 0 && !sending && !mediaIssue && (
              <span aria-hidden="true" className="truncate font-normal">
                · {recipients.length === 1 ? `@${recipients[0]}` : `${recipients.length} people`}
              </span>
            )}
          </button>
        </div>
      </footer>
    </div>
  );
}
