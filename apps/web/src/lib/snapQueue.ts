import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CreateSnapInput, PublicUser } from "@app/shared";
import { ApiError, apiFetch } from "./api.js";
import { encryptSnap } from "./encryption.js";
import type { PublicEncryptionKey } from "./encryption.js";
import { registerDeviceEncryptionKey } from "./encryptionRegistration.js";
import { recordQualityRetry } from "./quality.js";
import { editQueue, expired, loadQueue, openDraft, saveDraft, sealDraft } from "./snapDrafts.js";
import type { QueuedSnap } from "./snapDrafts.js";
import { prepareSnap, uploadMedia } from "./upload.js";

interface SnapQueueResult {
  sent: number;
  failed: number;
  remaining: number;
}

const empty: QueuedSnap[] = [];
const unavailable = new Set<string>();
const snapshots = new Map<string, QueuedSnap[]>();
const listeners = new Set<() => void>();
const results = new Set<(userId: string, result: SnapQueueResult) => void>();
const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("intouch-snap-outbox") : null;

function publish(userId: string, items: QueuedSnap[], changed = true) {
  unavailable.delete(userId);
  snapshots.set(userId, items);
  for (const listener of listeners) listener();
  if (changed) channel?.postMessage(userId);
}

function reportUnavailable(userId: string) {
  unavailable.add(userId);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useSnapQueue(userId: string | undefined) {
  return useSyncExternalStore(subscribe, () => userId ? snapshots.get(userId) ?? empty : empty);
}

export function useSnapQueueUnavailable(userId: string | undefined) {
  return useSyncExternalStore(subscribe, () => !!userId && unavailable.has(userId));
}

export function onSnapQueueResult(listener: (userId: string, result: SnapQueueResult) => void) {
  results.add(listener);
  return () => { results.delete(listener); };
}

async function uploadDraft(userId: string, item: QueuedSnap): Promise<CreateSnapInput> {
  const { recipientUsernames, recipientIds } = item;
  await registerDeviceEncryptionKey(userId);
  const { keys } = await apiFetch<{ keys: PublicEncryptionKey[] }>("/snaps/encryption-keys", {
    method: "POST", body: JSON.stringify({ recipientUsernames }),
  });
  const keyedUsers = new Set(keys.map((key) => key.userId));
  if (!recipientIds || !keyedUsers.has(userId) || keyedUsers.size !== recipientIds.length + 1 ||
      recipientIds.some((id) => !keyedUsers.has(id))) {
    throw new Error("Recipient or encryption keys unavailable. Check the recipients and ask them to open InTouch.");
  }
  const { file, caption } = await openDraft(userId, item);
  const { encryptedImage, payload } = await encryptSnap(file, caption, keys, userId);
  const imageKey = await uploadMedia(encryptedImage, { resize: false });
  return { clientRequestId: item.id, recipientUsernames, imageKey, encryptedPayload: payload };
}

async function remove(userId: string, id: string) {
  publish(userId, await editQueue(userId, (items, drafts) => {
    const index = items.findIndex((item) => item.id === id);
    if (index >= 0) items.splice(index, 1);
    drafts.delete([userId, id]);
  }));
}

async function sendQueued(userId: string) {
  const items = await loadQueue(userId);
  publish(userId, items, false);
  if (!navigator.onLine || !items.some((item) => !item.failure)) return;
  let sent = 0;
  let failed = 0;
  let checkedSession = false;
  for (const item of items) {
    if (item.failure || expired(item) || !navigator.onLine) continue;
    try {
      // Cookies can change in another tab while an offline camera stays open.
      if (!checkedSession) {
        const session = await apiFetch<{ user: PublicUser }>("/auth/me");
        if (session.user.id !== userId) {
          reportUnavailable(userId);
          break;
        }
        checkedSession = true;
      }
      let body = item.body;
      if (!body) {
        body = await uploadDraft(userId, item);
        // Checkpoint the exact upload before POST. A lost reply must reuse both
        // the encrypted payload and the request ID, including after a reload.
        const updated = await editQueue(userId, (queue) => {
          const current = queue.find((entry) => entry.id === item.id);
          if (current) current.body = body;
        });
        if (!updated.some((entry) => entry.id === item.id)) continue;
      }
      await apiFetch("/snaps", { method: "POST", body: JSON.stringify(body) });
    } catch (error) {
      if (error instanceof TypeError || !navigator.onLine ||
          (error instanceof ApiError && ([401, 408, 429].includes(error.status) || error.status >= 500))) break;
      const reason = error instanceof Error ? error.message : "Could not send this Snap.";
      publish(userId, await editQueue(userId, (queue) => {
        const current = queue.find((entry) => entry.id === item.id);
        if (!current) return;
        current.failure = { at: new Date().toISOString(), reason };
        // A definitive rejection (for example, changed keys) requires fresh encryption.
        if (current.recipientIds) delete current.body;
      }));
      failed++;
      continue;
    }
    await remove(userId, item.id);
    sent++;
  }
  if (sent || failed) {
    const remaining = snapshots.get(userId)?.filter((item) => !item.failure).length ?? 0;
    for (const listener of results) listener(userId, { sent, failed, remaining });
  }
}

// Only one tab uploads at a time. The server also deduplicates by sender and request ID.
let pending = Promise.resolve();
function runExclusive(userId: string, work: () => Promise<void>) {
  const run = pending.then(() => navigator.locks?.request(`snap-send:${userId}`, work) ?? work());
  pending = run.then(() => undefined, () => undefined);
  return run;
}

export async function enqueueSnap(userId: string, file: File, caption: string, recipients: PublicUser[]) {
  if (!recipients.length || recipients.length > 50) throw new Error("Choose between 1 and 50 friends.");
  const item: QueuedSnap = {
    id: crypto.randomUUID(), queuedAt: new Date().toISOString(),
    recipientUsernames: recipients.map(({ username }) => username),
    recipientIds: recipients.map(({ id }) => id),
  };
  const prepared = await prepareSnap(file);
  try {
    const draft = await sealDraft(userId, item, prepared, caption);
    publish(userId, await saveDraft(userId, item, draft));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    throw new Error(error.name === "QuotaExceededError"
      ? "Snap not saved. Free up space on this device and try again."
      : "Snap not saved. Allow storage on this device and try again.");
  }
  // After commit, the queue owns this request. Never invite the camera to
  // create a second request if a later checkpoint or cleanup fails.
  if (navigator.onLine) await flushSnapQueue(userId);
  return snapshots.get(userId)?.find((entry) => entry.id === item.id);
}

export function flushSnapQueue(userId: string) {
  return runExclusive(userId, () => sendQueued(userId)).catch(() => reportUnavailable(userId));
}

export function retrySnap(userId: string, id: string) {
  return runExclusive(userId, async () => {
    recordQualityRetry("api");
    publish(userId, await editQueue(userId, (items) => {
      const item = items.find((entry) => entry.id === id);
      if (!item?.failure) throw new Error("This Snap is no longer waiting for a retry.");
      delete item.failure;
    }));
    await sendQueued(userId);
  });
}

export function discardSnap(userId: string, id: string) {
  return runExclusive(userId, () => remove(userId, id));
}

function subscribeOnline(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine);
}

export function useSnapQueueRunner(userId: string | undefined) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!userId) return;
    const unsubscribe = onSnapQueueResult((owner, result) => {
      if (owner !== userId || !result.sent) return;
      for (const key of ["snaps-inbox", "snaps-sent", "snap-streaks"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    });
    const flush = () => { void flushSnapQueue(userId); };
    const onVisible = () => { if (document.visibilityState === "visible") flush(); };
    const onMessage = (event: MessageEvent) => {
      if (event.data === userId) {
        void loadQueue(userId).then((items) => publish(userId, items, false), () => reportUnavailable(userId));
      }
    };
    flush();
    const interval = window.setInterval(() => {
      if (snapshots.get(userId)?.some((item) => expired(item) || (!item.failure && navigator.onLine))) flush();
    }, 20_000);
    window.addEventListener("online", flush);
    document.addEventListener("visibilitychange", onVisible);
    channel?.addEventListener("message", onMessage);
    return () => {
      unsubscribe();
      snapshots.delete(userId);
      unavailable.delete(userId);
      window.clearInterval(interval);
      window.removeEventListener("online", flush);
      document.removeEventListener("visibilitychange", onVisible);
      channel?.removeEventListener("message", onMessage);
    };
  }, [queryClient, userId]);
}
