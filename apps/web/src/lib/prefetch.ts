import { infiniteQueryOptions, type QueryClient } from "@tanstack/react-query";
import type { ConversationSummary, FeedPage, NewsEditionPage, NotificationsPage } from "@app/shared";
import { apiFetch } from "./api.js";
import { constrainedConnection } from "./mediaPreload.js";

// Dynamic imports share the chunks that React.lazy uses in App.tsx, so warming them removes the loading flash on first visit.
const chunkLoaders: Record<string, () => Promise<unknown>> = {
  "/": () => import("../pages/FeedPage.js"),
  "/for-you": () => import("../pages/ForYouPage.js"),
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

export const notificationsQuery = infiniteQueryOptions({
  queryKey: ["notifications", "list"],
  initialPageParam: null as string | null,
  queryFn: ({ pageParam, signal }) =>
    apiFetch<NotificationsPage>(`/notifications?${pageParam ? new URLSearchParams({ cursor: pageParam }) : ""}`, { signal }),
  getNextPageParam: (page) => page.nextCursor ?? undefined,
});

export function newsQuery(userId: string) {
  return infiniteQueryOptions({
    queryKey: ["news", userId, "editions"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => apiFetch<NewsEditionPage>(pageParam
      ? `/news/editions?before=${encodeURIComponent(pageParam)}` : "/news/editions", { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

// Only static code is requested before we know who is signed in.
export function preloadEntryRoute(path: string) {
  if (constrainedConnection()) return;
  preloadRoute(path.startsWith("/u/") ? "/profile" : path.startsWith("/post/") ? "/post" : path);
}

export function preloadMainRoutes(): () => void {
  if (constrainedConnection()) return () => {};
  const paths = ["/", "/snaps", "/dms", "/news", "/notifications"].filter((path) => path !== location.pathname);
  const avatars = new AbortController();
  let cancelled = false;
  let idle: number | undefined;
  let timer: number | undefined;
  // Leave the active route and its first visible media at the front of the queue.
  function schedule() {
    if (cancelled || !paths.length) return;
    if (typeof window.requestIdleCallback === "function") {
      idle = window.requestIdleCallback(next, { timeout: 1600 });
    } else {
      timer = window.setTimeout(next, 350);
    }
  }
  function next() {
    const path = paths.shift();
    if (!path || cancelled || constrainedConnection()) return;
    // apiFetch warms the returned avatar keys. Leave inbox data untouched
    // until the user actually heads to Snaps or Chats.
    if (path === "/snaps" && location.pathname === "/" && !document.hidden) {
      void apiFetch("/users/me/inbox-avatars", { signal: avatars.signal }).catch(() => undefined);
    }
    void chunkLoaders[path]().then(schedule, schedule);
  }
  timer = window.setTimeout(schedule, 300);
  return () => {
    cancelled = true;
    avatars.abort();
    if (idle !== undefined) window.cancelIdleCallback(idle);
    clearTimeout(timer);
  };
}

// Warms what the destination of a tap needs, so the page opens with its content.
export function warmTab(queryClient: QueryClient, path: string, userId?: string): void {
  preloadRoute(path);
  if (constrainedConnection()) return;
  // Don't re-fetch an entire paginated history on a pointer or focus event.
  if (path === "/notifications" && !queryClient.getQueryState(notificationsQuery.queryKey)) {
    void queryClient.prefetchInfiniteQuery(notificationsQuery);
  }
  if (path === "/news" && userId) {
    const editions = newsQuery(userId);
    if (!queryClient.getQueryState(editions.queryKey)) void queryClient.prefetchInfiniteQuery(editions);
  }
  // Hover, focus or an interrupted dock gesture must not change the feed
  // underneath someone reading it. Returning to Forum handles stale data.
  if (path === "/" && !queryClient.getQueryState(["feed", "first"])) {
    void queryClient.prefetchQuery({ queryKey: ["feed", "first"], queryFn: ({ signal }) => fetchFriendsFeed(null, signal) });
  }
  if (path === "/snaps") {
    void queryClient.prefetchQuery({ queryKey: ["snaps-inbox"], queryFn: ({ signal }) => apiFetch("/snaps/inbox", { signal }) });
  }
  if (path === "/dms") {
    void queryClient.prefetchQuery({
      queryKey: ["conversations"],
      queryFn: async ({ signal }) => (await apiFetch<{ conversations: ConversationSummary[] }>("/conversations", { signal })).conversations,
      staleTime: 15_000,
    });
  }
}

export function warmProfile(queryClient: QueryClient, username: string): void {
  preloadRoute("/profile");
  if (constrainedConnection()) return;
  void queryClient.prefetchQuery({
    queryKey: ["profile", username],
    queryFn: async () => (await apiFetch<{ profile: unknown }>(`/users/${username}`)).profile,
    staleTime: 15_000,
  });
}
