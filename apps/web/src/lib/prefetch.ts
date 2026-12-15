import type { QueryClient } from "@tanstack/react-query";
import type { ConversationSummary, FeedPage } from "@app/shared";
import { apiFetch } from "./api.js";

// Dynamic imports share the chunks that React.lazy uses in App.tsx, so warming them removes the loading flash on first visit.
const chunkLoaders: Record<string, () => Promise<unknown>> = {
  "/": () => import("../pages/FeedPage.js"),
  "/news": () => import("../pages/NewsPage.js"),
  "/snaps": () => import("../pages/SnapsPage.js"),
  "/dms": () => import("../pages/DMsPage.js"),
  "/notifications": () => import("../pages/NotificationsPage.js"),
  "/people": () => import("../pages/PeopleSearchPage.js"),
  "/circles": () => import("../pages/CirclesPage.js"),
  "/profile": () => import("../pages/ProfilePage.js"),
  "/post": () => import("../pages/PostThreadPage.js"),
};

export function preloadRoute(path: string): void {
  void chunkLoaders[path]?.().catch(() => undefined);
}

export function fetchFriendsFeed(cursor: string | null = null, signal?: AbortSignal, limit?: number): Promise<FeedPage> {
  const params = new URLSearchParams({ view: "friends" });
  if (cursor) params.set("cursor", cursor);
  if (limit) params.set("limit", String(limit));
  return apiFetch<FeedPage>(`/feed?${params}`, { signal });
}

export function preloadMainRoutes(): (() => void) | undefined {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  const run = () => { for (const path of ["/", "/snaps", "/dms", "/news", "/notifications"]) preloadRoute(path); };
  if (typeof window.requestIdleCallback === "function") {
    const request = window.requestIdleCallback(run, { timeout: 1600 });
    return () => window.cancelIdleCallback(request);
  }
  const timer = window.setTimeout(run, 700);
  return () => window.clearTimeout(timer);
}

// Warms what the destination of a tap needs, so the page opens with its content.
export function warmTab(queryClient: QueryClient, path: string): void {
  preloadRoute(path);
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  if (path === "/") {
    void queryClient.prefetchQuery({ queryKey: ["feed", "first"], queryFn: ({ signal }) => fetchFriendsFeed(null, signal) });
  }
  if (path === "/snaps") {
    void queryClient.prefetchQuery({ queryKey: ["snaps-inbox"], queryFn: ({ signal }) => apiFetch("/snaps/inbox", { signal }) });
  }
  if (path === "/dms") {
    void queryClient.prefetchQuery({
      queryKey: ["conversations"],
      queryFn: async () => (await apiFetch<{ conversations: ConversationSummary[] }>("/conversations")).conversations,
      staleTime: 15_000,
    });
  }
}

export function warmProfile(queryClient: QueryClient, username: string): void {
  preloadRoute("/profile");
  void queryClient.prefetchQuery({
    queryKey: ["profile", username],
    queryFn: async () => (await apiFetch<{ profile: unknown }>(`/users/${username}`)).profile,
    staleTime: 15_000,
  });
}
