import { NavLink, useLocation } from "react-router-dom";
import type { CSSProperties, MouseEvent } from "react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api.js";
import { warmTab } from "../lib/prefetch.js";
import { getSocket } from "../lib/socket.js";
import CameraIcon from "./CameraIcon.js";
import { useCamera } from "./camera/CameraProvider.js";

const primaryLinkClass = ({ isActive }: { isActive: boolean }) =>
  `inline-flex h-10 items-center gap-2 border-b-2 px-1 text-sm font-medium transition-colors ${isActive ? "border-[#1D9BF0] text-gray-900" : "border-transparent text-gray-600 hover:text-gray-900"}`;

function MobileTabIcon({
  name,
  className = "h-6 w-6",
}: {
  name: "feed" | "snaps" | "messages" | "alerts";
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      className={className}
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

function CountBadge({
  count,
  tone,
}: {
  count: number;
  tone: "red" | "green" | "yellow" | "blue" | "magenta";
}) {
  if (!count) return null;
  const toneClass = {
    red: "bg-red-600 text-white",
    green: "bg-green-600 text-white",
    yellow: "bg-[#FFFC00] text-black ring-1 ring-yellow-500/60",
    blue: "bg-[#1D9BF0] text-white",
    magenta: "bg-[#c0268a] text-white",
  }[tone];
  return (
    <span key={count} className={`chat-badge-pop absolute -right-2 -top-1.5 z-10 inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-4 shadow-sm ring-2 ring-white ${toneClass}`}>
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

export default function NavBar() {
  const { notificationCount, messageUnreadCount, feedUnreadCount, snapUnreadCount } = useNavCounts();
  const tab = useTabProps();

  return (
    <>
      <nav aria-label="Primary navigation" className="mx-auto mb-3 hidden max-w-2xl items-center justify-between border-b border-gray-200 pb-2 sm:flex">
        <div className="flex items-center gap-6">
          <NavLink to="/" end state={{ preserveFeedPosition: true }} className={primaryLinkClass} {...tab("/")}>
            <span className="inline-flex items-center gap-1.5">
              <span className="relative inline-flex">
                <MobileTabIcon name="feed" className="h-5 w-5" />
                <CountBadge count={feedUnreadCount} tone="blue" />
              </span>
              Friends
            </span>
          </NavLink>
          <NavLink to="/snaps" className={primaryLinkClass} {...tab("/snaps")}>
            <span className="inline-flex items-center gap-1.5">
              <span className="relative inline-flex">
                <MobileTabIcon name="snaps" className="h-5 w-5" />
                <CountBadge count={snapUnreadCount} tone="yellow" />
              </span>
              Snaps
            </span>
          </NavLink>
          <NavLink to="/dms" className={primaryLinkClass} {...tab("/dms")}>
            <span className="inline-flex items-center gap-1.5">
              <span className="relative inline-flex">
                <MobileTabIcon name="messages" className="h-5 w-5" />
                <CountBadge count={messageUnreadCount} tone="green" />
              </span>
              Messages
            </span>
          </NavLink>
        </div>
        <div className="flex items-center gap-4">
          <NavLink
            to="/invitations"
            className={({ isActive }) => `inline-flex h-10 items-center border-b-2 px-1 bg-[linear-gradient(90deg,#ef4444_0%,#f97316_20%,#eab308_40%,#22c55e_60%,#3b82f6_80%,#d946ef_100%)] bg-clip-text text-sm font-semibold text-transparent hover:opacity-75 ${isActive ? "border-fuchsia-400" : "border-transparent"}`}
          >
            Invite your friends!
          </NavLink>
          <NavLink
            to="/notifications"
            {...tab("/notifications")}
            className={({ isActive }) => `inline-flex h-10 items-center gap-2 border-b-2 px-1 text-sm font-medium transition-colors ${isActive ? "border-[#c0268a] alerts-command" : "border-transparent text-gray-600 hover:text-gray-900"}`}
          >
            <span className="relative inline-flex">
              <MobileTabIcon name="alerts" className="h-5 w-5" />
              <CountBadge count={notificationCount} tone="magenta" />
            </span>
            <span>Notifications</span>
          </NavLink>
        </div>
      </nav>
    </>
  );
}

// Rendered once outside the page transition so tab changes never remount it.
export function MobileNav() {
  const { notificationCount, messageUnreadCount, feedUnreadCount, snapUnreadCount } = useNavCounts();
  const camera = useCamera();
  const tab = useTabProps();
  const { pathname } = useLocation();
  const activeTab = pathname === "/" || pathname === "/news" ? 0
    : pathname.startsWith("/snaps") ? 1
      : pathname.startsWith("/dms") ? 3
        : pathname.startsWith("/notifications") ? 4 : -1;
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
        <div className="mobile-dock-surface glass-surface">
          <span aria-hidden="true" className="mobile-dock-indicator" data-visible={activeTab !== -1}
            style={{ "--dock-index": Math.max(activeTab, 0) } as CSSProperties} />
          <NavLink to="/" end state={{ preserveFeedPosition: true }} className="mobile-dock-link pressable" data-selected={activeTab === 0} {...tab("/")}>
            <span className="relative inline-flex">
              <MobileTabIcon name="feed" />
              <CountBadge count={feedUnreadCount} tone="blue" />
            </span>
            <span>Friends</span>
          </NavLink>
          <NavLink to="/snaps" className="mobile-dock-link pressable" data-selected={activeTab === 1} {...tab("/snaps")}>
            <span className="relative inline-flex">
              <MobileTabIcon name="snaps" />
              <CountBadge count={snapUnreadCount} tone="yellow" />
            </span>
            <span>Snaps</span>
          </NavLink>
          <button type="button" onClick={camera.open} onPointerDown={camera.prepare} onFocus={camera.prepare}
            aria-label="Open camera" className="mobile-dock-camera pressable">
            <CameraIcon />
          </button>
          <NavLink to="/dms" className="mobile-dock-link pressable" data-selected={activeTab === 3} {...tab("/dms")}>
            <span className="relative inline-flex">
              <MobileTabIcon name="messages" />
              <CountBadge count={messageUnreadCount} tone="green" />
            </span>
            <span>Messages</span>
          </NavLink>
          <NavLink to="/notifications" className="mobile-dock-link pressable" data-selected={activeTab === 4} {...tab("/notifications")}>
            <span className="relative inline-flex">
              <MobileTabIcon name="alerts" />
              <CountBadge count={notificationCount} tone="magenta" />
            </span>
            <span>Alerts</span>
          </NavLink>
        </div>
      </nav>, document.body
  );
}
