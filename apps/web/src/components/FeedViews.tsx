import { useRef } from "react";
import type { CSSProperties, TouchEvent } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { preloadRoute } from "../lib/prefetch.js";

export default function FeedViews({ onLeaveFriends }: { onLeaveFriends?: () => void }) {
  const { pathname } = useLocation();
  return (
    <nav aria-label="Feed views" className="feed-view-switch feed-view-switch-header"
      style={{ "--feed-view-index": pathname === "/news" ? 1 : 0 } as CSSProperties}>
      <span className="feed-view-indicator" aria-hidden="true" />
      <NavLink to="/" end className="feed-view-link pressable" state={{ preserveFeedPosition: true, feedDirection: -1 }}
        onFocus={() => preloadRoute("/")} onPointerDown={() => preloadRoute("/")}>
        {({ isActive }) => isActive ? <h1>Friends</h1> : <span>Friends</span>}
      </NavLink>
      <NavLink to="/news" end className="feed-view-link pressable" state={{ feedDirection: 1 }}
        onFocus={() => preloadRoute("/news")} onPointerDown={() => preloadRoute("/news")} onClick={onLeaveFriends}>
        {({ isActive }) => isActive ? <h1>News</h1> : <span>News</span>}
      </NavLink>
    </nav>
  );
}

export function useFeedSwipe(onLeaveFriends?: () => void) {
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
        onLeaveFriends?.();
        navigate("/news", { state: { feedDirection: 1 } });
      }
      if (pathname === "/news" && dx > 0) navigate("/", { state: { preserveFeedPosition: true, feedDirection: -1 } });
    },
  };
}
