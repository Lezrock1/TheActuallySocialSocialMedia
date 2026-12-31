import { Link, useLocation } from "react-router-dom";
import type { CSSProperties, MouseEvent } from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api.js";
import { useDockSlide } from "../lib/useDockSlide.js";
import { warmTab } from "../lib/prefetch.js";
import { refreshForum } from "../lib/forumRefresh.js";
import { getSocket } from "../lib/socket.js";
import { useSnapViewSync } from "../lib/snapViews.js";
import BrandMark from "./BrandMark.js";
import Avatar from "./Avatar.js";
import { HeaderMenu } from "./PageHeader.js";
import { useAuth } from "../auth/AuthContext.js";
import CameraIcon from "./CameraIcon.js";
import { useCamera } from "./camera/CameraProvider.js";

function TabIcon({ name }: { name: "feed" | "snaps" | "messages" | "alerts" }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      className="dock-icon"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === "feed" && <path d="M3.3 10.6c0-1 .4-1.6 1.1-2.2l6-5a2.45 2.45 0 0 1 3.2 0l6 5c.7.6 1.1 1.3 1.1 2.2v7.9a2.6 2.6 0 0 1-2.6 2.6h-3.5v-6a1 1 0 0 0-1-1h-3.2a1 1 0 0 0-1 1v6H5.9a2.6 2.6 0 0 1-2.6-2.6Z" />}
      {name === "snaps" && <>
        <path d="M12 2.4c3.9 0 5.85.04 7.32 1.5C20.8 5.4 21 7.15 21 12s-.2 6.6-1.68 8.1C17.85 21.56 15.9 21.6 12 21.6s-5.85-.04-7.32-1.5C3.2 18.6 3 16.85 3 12s.2-6.6 1.68-8.1C6.15 2.44 8.1 2.4 12 2.4Z" />
        <path className="snap-bolt" stroke="none" fill="currentColor"
          d="M13.95 5.85c.31-.38.92-.1.81.39l-1.15 4.54h2.79c.54 0 .76.59.42 1L10.19 18.4c-.32.34-.91.02-.79-.43l1.22-4.73H7.68c-.49 0-.69-.6-.4-.94Z" />
      </>}
      {name === "messages" && <>
        <path d="M21.7 11.6c0 5.2-4.4 9.1-9.7 9.1a11 11 0 0 1-4.4-.9l-5 1.6L4 16.8a9 9 0 0 1-1.7-5.2C2.3 6.5 6.7 2.5 12 2.5s9.7 4 9.7 9.1Z" />
        <path className="dock-detail" d="M8.2 11.7h.1m3.65 0h.1m3.65 0h.1" strokeWidth="2.4" />
      </>}
      {name === "alerts" && <>
        <path d="M18.8 9.1a6.8 6.8 0 1 0-13.6 0c0 3-1.1 4.7-2 6.3a1.6 1.6 0 0 0 1.4 2.4h14.8a1.6 1.6 0 0 0 1.4-2.4c-.9-1.6-2-3.3-2-6.3Z" />
        <path d="M9.6 20.7a3.7 3.7 0 0 0 4.8 0" />
      </>}
    </svg>
  );
}

function useTabProps() {
  const queryClient = useQueryClient();
  const location = useLocation();
  // Pressing a tab warms its page; pressing the tab you are on scrolls back to the top, like native apps.
  return (path: string) => ({
    onPointerDown: () => warmTab(queryClient, path),
    onMouseEnter: () => warmTab(queryClient, path),
    onFocus: () => warmTab(queryClient, path),
    onClick: (event: MouseEvent) => {
      if (event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || location.pathname !== path || location.search) return;
      if (path === "/") return refreshForum(event);
      event.preventDefault();
      const instant = matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: instant ? "instant" : "smooth" });
    },
  });
}

function CountBadge({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span key={count} aria-hidden="true" className="dock-count chat-badge-pop absolute -right-2 -top-1.5 z-10 inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-4">
      {count > 9 ? "9+" : count}
    </span>
  );
}

function useNavCounts() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const socket = getSocket();
    // A Snap arrived, was opened, or changed a streak: refresh the badge, the Snap list and streaks.
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ["snaps", "unread-count"] });
      void queryClient.invalidateQueries({ queryKey: ["snaps-inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["snaps-sent"] });
      void queryClient.invalidateQueries({ queryKey: ["snap-streaks"] });
    };
    socket.on("snaps:changed", refresh);
    // An opening receipt can arrive between HTTP coming back and the socket rejoining.
    socket.io.on("reconnect", refresh);
    return () => {
      socket.off("snaps:changed", refresh);
      socket.io.off("reconnect", refresh);
    };
  }, [queryClient]);
  const { data: { unreadCount: notificationCount = 0, messageUnreadCount = 0, feedUnreadCount = 0 } = {} } = useQuery({
    queryKey: ["notifications", "unread-count"],
    queryFn: () => apiFetch<{ unreadCount: number; messageUnreadCount: number; feedUnreadCount: number }>("/notifications/unread-count"),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  const { data: snapUnreadCount = 0 } = useQuery({
    queryKey: ["snaps", "unread-count"],
    queryFn: ({ signal }) => apiFetch<{ unreadCount: number }>("/snaps/unread-count", { signal }).then((result) => result.unreadCount),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  return { notificationCount, messageUnreadCount, feedUnreadCount, snapUnreadCount };
}

function NavigationTabs({ mobile = false }: { mobile?: boolean }) {
  const { notificationCount, messageUnreadCount, feedUnreadCount, snapUnreadCount } = useNavCounts();
  const camera = useCamera();
  const tab = useTabProps();
  const { pathname } = useLocation();
  const dock = useDockSlide(mobile);
  const activeTab = pathname === "/" || pathname === "/news" || pathname === "/for-you" ? 0
    : pathname.startsWith("/snaps") ? 1
      : pathname.startsWith("/dms") ? 3
        : pathname.startsWith("/notifications") ? 4 : -1;
  const items = [
    { path: "/", label: "Forum", icon: "feed", count: feedUnreadCount },
    { path: "/snaps", label: "Snaps", icon: "snaps", count: snapUnreadCount },
    null,
    { path: "/dms", label: "Chats", icon: "messages", count: messageUnreadCount },
    { path: "/notifications", label: "Alerts", icon: "alerts", count: notificationCount },
  ] as const;

  return (
    <div ref={dock} className={mobile ? "mobile-dock-surface glass-surface" : "desktop-rail-tabs"}
      data-section={activeTab !== -1 ? items[activeTab]?.icon : undefined}>
      {mobile && <span aria-hidden="true" className="mobile-dock-indicator" data-visible={activeTab !== -1}
        style={{ "--dock-index": Math.max(activeTab, 0) } as CSSProperties} />}
      {items.map((item, index) => item ? (
        <Link key={item.path} to={item.path} draggable={mobile ? false : undefined}
          state={item.path === "/" ? { preserveFeedPosition: true } : undefined}
          aria-label={item.label} aria-description={item.count ? `${item.count} unread` : undefined}
          aria-current={activeTab === index ? (pathname === item.path ? "page" : "location") : undefined}
          className="dock-link pressable" data-section={item.icon} data-selected={activeTab === index} {...tab(item.path)}>
          <span className="relative inline-flex">
            <TabIcon name={item.icon} />
            <CountBadge count={item.count} />
          </span>
          <span>{item.label}</span>
        </Link>
      ) : (
        <button key="camera" type="button" onClick={camera.open} onPointerDown={camera.prepare} onFocus={camera.prepare}
          onPointerEnter={(event) => { if (event.pointerType === "mouse") camera.prepare(); }}
          aria-label="Open camera" aria-haspopup="dialog" className="dock-camera pressable">
          <CameraIcon />
          {!mobile && <span>Camera</span>}
        </button>
      ))}
      {!mobile && (
        <Link to="/people" className="dock-link pressable" aria-label="Search friends"
          aria-current={pathname === "/people" ? "page" : undefined} data-selected={pathname === "/people"}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="23" height="23" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
            <circle cx="10.6" cy="10.6" r="7.3" /><path d="m16.1 16.1 4.7 4.7" />
          </svg>
          Search
        </Link>
      )}
    </div>
  );
}

const wideLayout = "(min-width: 1152px)";
function subscribeToLayout(onChange: () => void) {
  const media = window.matchMedia(wideLayout);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

// Only one set of unread counters and socket listeners, even while the route is changing.
export default function NavBar() {
  useSnapViewSync(useAuth().user?.id);
  const wide = useSyncExternalStore(subscribeToLayout, () => window.matchMedia(wideLayout).matches);
  return wide ? <DesktopNav /> : <MobileNav />;
}

function DesktopNav() {
  const tab = useTabProps();
  const { user } = useAuth();
  const { pathname } = useLocation();
  return (
    <nav aria-label="Primary navigation" className="desktop-rail">
      <Link to="/" state={{ preserveFeedPosition: true }} className="desktop-brand pressable" {...tab("/")}>
        <BrandMark />
      </Link>
      <NavigationTabs />
      <div className="desktop-rail-account">
        {user && (
          <Link className="rail-profile pressable" to={`/u/${user.username}`} aria-label={`Your profile: @${user.username}`}
            aria-current={pathname === `/u/${user.username}` ? "page" : undefined}>
            <Avatar avatarKey={user.avatarKey} username={user.username} size={38} />
            <span className="min-w-0">
              <strong className="block truncate">{user.displayName || "Profile"}</strong>
              <span className="block truncate text-[13px] text-gray-500">@{user.username}</span>
            </span>
          </Link>
        )}
        <HeaderMenu rail />
      </div>
    </nav>
  );
}

// Rendered once outside the page transition so tab changes never remount it.
function MobileNav() {
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    const update = () => {
      const active = document.activeElement;
      const editing = active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit"].includes(active.type)) ||
        (active instanceof HTMLElement && active.isContentEditable);
      setKeyboardOpen(editing && !!viewport && window.innerHeight - viewport.height > 150);
    };
    viewport?.addEventListener("resize", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      viewport?.removeEventListener("resize", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);

  return createPortal(
    <nav aria-label="Primary navigation" className={`mobile-dock${keyboardOpen ? " hidden" : ""}`}>
      <NavigationTabs mobile />
    </nav>,
    document.body,
  );
}
