import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { FeedItem, FeedPage } from "@app/shared";
import { apiFetch } from "./api.js";
import { getSocket } from "./socket.js";

export const FORUM_REFRESH = "intouch:refresh-forum";

export function refreshForum(event: MouseEvent) {
  if (event.button > 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  window.dispatchEvent(new Event(FORUM_REFRESH));
}

type HeadItem = Pick<FeedItem, "type" | "id" | "createdAt">;

// Keep previews separate from the query driving the virtual list. No post is
// inserted or marked read until the reader explicitly asks for a refresh.
export function useForumUpdates(page: FeedPage | undefined, updatedAt: number, restored: boolean) {
  // Restoring scroll clears the page's snapshot before the first paint. Keep
  // the original cache timestamp so that layout pass cannot cancel catch-up.
  const restoredAt = useRef(restored ? updatedAt : null).current;
  const [preview, setPreview] = useState<{ baseline: number; count: number } | null>(null);
  useEffect(() => {
    if (!page) return;
    const socket = getSocket();
    const known = new Set(page.items.map(({ type, id }) => type + ":" + id));
    const oldest = page.items.at(-1)?.createdAt;
    let active = true;
    let timer: number | undefined;
    let pending = false;
    let request: AbortController | null = null;

    async function check() {
      if (!active || document.hidden || !navigator.onLine) return;
      if (request) {
        pending = true;
        return;
      }
      request = new AbortController();
      try {
        const { items } = await apiFetch<{ items: HeadItem[] }>("/feed?view=friends&head=1", { signal: request.signal });
        if (!active) return;
        // A deletion can pull older items up into the first page. Delayed
        // imports inside the visible time range, however, really are new.
        const count = items.filter(({ id, type, createdAt }) =>
          type !== "follow" && (!oldest || createdAt >= oldest) && !known.has(type + ":" + id)
        ).length;
        setPreview(count ? { baseline: updatedAt, count } : null);
      } catch {
        // Keep the current list and any existing indicator on network loss.
      } finally {
        request = null;
        if (active && pending) {
          pending = false;
          schedule();
        }
      }
    }

    function schedule() {
      if (timer !== undefined || document.hidden) return;
      timer = window.setTimeout(() => { timer = undefined; void check(); }, 250);
    }
    // The timer covers external imports and missed socket events. Never
    // replace the first page just because the user switched browser tabs.
    const interval = window.setInterval(check, 60_000);
    if (restoredAt === updatedAt || Date.now() - updatedAt > 10_000) schedule();
    socket.on("feed:changed", schedule);
    socket.io.on("reconnect", schedule);
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("online", schedule);
    return () => {
      active = false;
      request?.abort();
      window.clearTimeout(timer);
      window.clearInterval(interval);
      socket.off("feed:changed", schedule);
      socket.io.off("reconnect", schedule);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("online", schedule);
    };
  }, [page, updatedAt, restoredAt]);

  return preview?.baseline === updatedAt ? preview.count : 0;
}
