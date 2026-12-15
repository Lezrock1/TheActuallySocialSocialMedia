import { Link, useLocation } from "react-router-dom";
import type { CSSProperties, MouseEvent } from "react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api.js";
import { warmTab } from "../lib/prefetch.js";
import { getSocket } from "../lib/socket.js";
import BrandMark from "./BrandMark.js";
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
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === "feed" && <><path d="m3 10 9-7 9 7" /><path d="M5 9v11h14V9M9 20v-6h6v6" /></>}
      {name === "snaps" && <><rect x="3" y="6" width="18" height="15" rx="3" /><path d="m8 6 1.5-3h5L16 6" /><circle cx="12" cy="13.5" r="3.5" /></>}
      {name === "messages" && <path d="M20.5 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6.5a7.5 7.5 0 1 1 17.5-3Z" />}
      {name === "alerts" && <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>}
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
      event.preventDefault();
      const instant = path === "/" || matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: instant ? "instant" : "smooth" });
    },
  });
}

function CountBadge({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span key={count} className="dock-count chat-badge-pop absolute -right-2 -top-1.5 z-10 inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-4">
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
    return () => { socket.off("snaps:changed", refresh); };
  }, [queryClient]);
  const { data: { unreadCount: notificationCount = 0, messageUnreadCount = 0, feedUnreadCount = 0 } = {} } = useQuery({
    queryKey: ["notifications", "unread-count"],
    queryFn: () => apiFetch<{ unreadCount: number; messageUnreadCount: number; feedUnreadCount: number }>("/notifications/unread-count"),
    staleTime: 30_000,
      refetchInterval: 30_000,
  });
  const { data: snapUnreadCount = 0 } = useQuery({
    queryKey: ["snaps", "unread-count"],
    queryFn: () => apiFetch<{ unreadCount: number }>("/snaps/unread-count").then((result) => result.unreadCount),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  return { notificationCount, messageUnreadCount, feedUnreadCount, snapUnreadCount };
}

function NavigationTabs({ mode = "inline" }: { mode?: "mobile" | "inline" | "rail" }) {
  const mobile = mode === "mobile";
  const { notificationCount, messageUnreadCount, feedUnreadCount, snapUnreadCount } = useNavCounts();
  const camera = useCamera();
  const tab = useTabProps();
  const { pathname } = useLocation();
  const activeTab = pathname === "/" || pathname === "/news" ? 0
    : pathname.startsWith("/snaps") ? 1
      : pathname.startsWith("/dms") ? 3
        : pathname.startsWith("/notifications") ? 4 : -1;
  const items = [
    { path: "/", label: "Friends", icon: "feed", count: feedUnreadCount },
    { path: "/snaps", label: "Snaps", icon: "snaps", count: snapUnreadCount },
    null,
    { path: "/dms", label: "Messages", icon: "messages", count: messageUnreadCount },
    { path: "/notifications", label: "Alerts", icon: "alerts", count: notificationCount },
  ] as const;

  return (
    <div className={mobile ? "mobile-dock-surface" : mode === "rail" ? "desktop-rail-tabs" : "desktop-dock-tabs"}
      data-section={activeTab !== -1 ? items[activeTab]?.icon : undefined}>
      {mobile && <span aria-hidden="true" className="mobile-dock-indicator" data-visible={activeTab !== -1}
        style={{ "--dock-index": Math.max(activeTab, 0) } as CSSProperties} />}
      {items.map((item, index) => item ? (
        <Link key={item.path} to={item.path}
          state={item.path === "/" ? { preserveFeedPosition: true } : undefined}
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
    </div>
  );
}

export default function NavBar() {
  return (
    <nav aria-label="Primary navigation" className="desktop-dock mb-3 hidden sm:block">
      <NavigationTabs />
    </nav>
  );
}

export function DesktopNav() {
  const tab = useTabProps();
  return (
    <nav aria-label="Primary navigation" className="desktop-rail">
      <Link to="/" state={{ preserveFeedPosition: true }} className="desktop-brand pressable" {...tab("/")}>
        <BrandMark />
      </Link>
      <NavigationTabs mode="rail" />
    </nav>
  );
}

// Rendered once outside the page transition so tab changes never remount it.
export function MobileNav() {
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
      <nav
        aria-label="Primary navigation"
        className={`mobile-dock ${keyboardOpen ? "hidden" : ""} sm:hidden`}
      >
        <NavigationTabs mode="mobile" />
      </nav>, document.body
  );
}
