import { useRef } from "react";
import type { ReactNode, TouchEvent } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext.js";
import { warmTab } from "../lib/prefetch.js";

export default function FeedViews({ onLeaveForum, children }: { onLeaveForum?: () => void; children?: ReactNode }) {
  const client = useQueryClient();
  const { user } = useAuth();
  const warm = (path: string) => { if (user) warmTab(client, path, user.id); };
  return (
    <nav aria-label="Feed views" className="feed-view-switch">
      <NavLink to="/" end className="feed-view-link pressable" state={{ preserveFeedPosition: true, feedDirection: -1 }}
        onFocus={() => warm("/")} onPointerDown={() => warm("/")}>
        {({ isActive }) => isActive ? <h1 className="page-title">Forum</h1> : <span>Forum</span>}
      </NavLink>
      <NavLink to="/news" end className="feed-view-link pressable" state={{ feedDirection: 1 }}
        onFocus={() => warm("/news")} onPointerDown={() => warm("/news")} onClick={onLeaveForum}>
        {({ isActive }) => isActive ? <h1 className="page-title">News</h1> : <span>News</span>}
      </NavLink>
      {children}
    </nav>
  );
}

export function useFeedSwipe(onLeaveForum?: () => void) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const start = useRef<{ x: number; y: number; at: number } | null>(null);

  return {
    onTouchStart(event: TouchEvent<HTMLElement>) {
      start.current = null;
      if (event.touches.length !== 1 || search) return;
      const { clientX: x, clientY: y } = event.touches[0];
      if (x < 26 || x > window.innerWidth - 26) return; // Leave the system back gesture alone.
      if (!(event.target instanceof Element) || event.target.closest("button, a, input, textarea, select, summary, audio, video, [contenteditable], [role='dialog']")) return;
      for (let element: Element | null = event.target; element && element !== event.currentTarget; element = element.parentElement) {
        if (element.scrollWidth > element.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(element).overflowX)) return;
      }
      start.current = { x, y, at: performance.now() };
    },
    onTouchCancel() { start.current = null; },
    onTouchEnd(event: TouchEvent<HTMLElement>) {
      const began = start.current;
      start.current = null;
      if (!began || event.touches.length > 0 || event.changedTouches.length !== 1 || performance.now() - began.at > 700) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - began.x;
      const dy = touch.clientY - began.y;
      if (Math.abs(dx) < 70 || Math.abs(dx) < 1.6 * Math.abs(dy)) return;
      if (pathname === "/" && dx < 0) {
        onLeaveForum?.();
        navigate("/news", { state: { feedDirection: 1 } });
      }
      if (pathname === "/news" && dx > 0) navigate("/", { state: { preserveFeedPosition: true, feedDirection: -1 } });
    },
  };
}
