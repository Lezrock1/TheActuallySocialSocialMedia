import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { InboxSnap } from "@app/shared";
import { apiFetch, ApiError } from "./api.js";

export interface SnapInboxData {
  snaps: InboxSnap[];
  recentlyViewed: InboxSnap[];
}

const storageKey = (userId: string) => `intouch:snap-views:${userId}`;
const inFlight = new Set<string>();
const fallback = new Map<string, Map<string, number>>();
const lifetime = 24 * 60 * 60 * 1000;

// Never persist received media, captions, sender details or encryption envelopes.
function pending(userId: string) {
  const memory = fallback.get(userId);
  if (memory) return memory;
  const views = new Map<string, number>();
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(storageKey(userId)) ?? "[]");
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && Number.isFinite(entry[1]) && entry[1] <= Date.now() + lifetime) {
          views.set(entry[0], entry[1]);
        }
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
    console.warn("Could not load pending Snap views on this device.");
  }
  return views;
}

function save(userId: string, views: Map<string, number>) {
  try {
    if (views.size) localStorage.setItem(storageKey(userId), JSON.stringify([...views]));
    else localStorage.removeItem(storageKey(userId));
    fallback.delete(userId);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    console.warn("Snap views will retry only while this page is open.");
    fallback.set(userId, views);
  }
}

export function clearSnapViews(userId: string) {
  fallback.delete(userId);
  localStorage.removeItem(storageKey(userId));
}

// A refresh or a new Snap can race a delayed view acknowledgement.
export function withPendingViews(userId: string, inbox: SnapInboxData) {
  const views = pending(userId);
  if (!views.size) return inbox;
  const snaps: InboxSnap[] = [];
  const recentlyViewed = [...inbox.recentlyViewed];
  for (const snap of inbox.snaps) {
    const at = views.get(snap.id);
    if (at && at > Date.now() - lifetime) recentlyViewed.push({ ...snap, viewedAt: new Date(at).toISOString() });
    else snaps.push(snap);
  }
  recentlyViewed.sort((a, b) => (b.viewedAt ?? b.createdAt).localeCompare(a.viewedAt ?? a.createdAt));
  return { snaps, recentlyViewed };
}

async function syncViews(userId: string, client: QueryClient) {
  if (!navigator.onLine || inFlight.has(userId)) return;
  let views = pending(userId);
  if (!views.size) return;
  inFlight.add(userId);
  let changed = false;
  try {
    while (views.size && navigator.onLine) {
      const [id, at] = views.entries().next().value!;
      if (at > Date.now() - lifetime) {
        try {
          await apiFetch(`/snaps/${encodeURIComponent(id)}/view`, { method: "POST" });
        } catch (error) {
          // A deleted/expired Snap has nothing left to acknowledge.
          if (!(error instanceof ApiError && error.status === 404)) {
            console.warn("Snap view not confirmed. Will retry when connected.");
            break;
          }
        }
      }
      // The user may have opened another Snap during this request.
      views = pending(userId);
      if (views.delete(id)) save(userId, views);
      changed = true;
    }
  } finally {
    inFlight.delete(userId);
    if (changed) {
      // A cold-start GET can contain unread data from before this POST. Invalidation
      // alone reuses that in-flight query when it has no cached data yet.
      await Promise.all([
        client.cancelQueries({ queryKey: ["snaps-inbox"] }),
        client.cancelQueries({ queryKey: ["snaps", "unread-count"] }),
      ]);
      void client.invalidateQueries({ queryKey: ["snaps-inbox"] });
      void client.invalidateQueries({ queryKey: ["snaps", "unread-count"] });
    }
  }
}

export function markSnapViewed(userId: string, id: string, client: QueryClient) {
  const views = pending(userId);
  if (views.has(id)) return;
  views.set(id, Date.now());
  save(userId, views);
  client.setQueryData<SnapInboxData>(["snaps-inbox"], (inbox) => inbox && withPendingViews(userId, inbox));
  client.setQueryData<number>(["snaps", "unread-count"], (count) => count === undefined ? count : Math.max(0, count - 1));
  void syncViews(userId, client);
}

export function useSnapViewSync(userId: string | undefined) {
  const client = useQueryClient();
  useEffect(() => {
    if (!userId) return;
    const retry = () => { if (!document.hidden) void syncViews(userId, client); };
    retry();
    const interval = window.setInterval(retry, 20_000);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [client, userId]);
}
