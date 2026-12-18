import { useRef } from "react";
import type { TouchEvent } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext.js";
import { warmTab } from "../lib/prefetch.js";
import { useFeedPreferences } from "../lib/feedPreferences.js";
import { refreshForum } from "../lib/forumRefresh.js";

function useForYouEnabled() {
  const { user } = useAuth();
  return useFeedPreferences(user?.id).data?.suggestionsEnabled === true;
}

export default function FeedViews({ onLeaveForum }: { onLeaveForum?: () => void }) {
  const { pathname } = useLocation();
  const forYou = useForYouEnabled();
  const client = useQueryClient();
  const { user } = useAuth();
  const warm = (path: string) => { if (user) warmTab(client, path, user.id); };
  return (
    <nav aria-label="Feed views" className="feed-view-switch">
      <NavLink to="/" end className="feed-view-link pressable" state={{ preserveFeedPosition: true, feedDirection: -1 }}
        onFocus={() => warm("/")} onPointerDown={() => warm("/")} onClick={pathname === "/" ? refreshForum : undefined}>
        {({ isActive }) => isActive ? <h1 className="page-title">Forum</h1> : <span>Forum</span>}
      </NavLink>
      <NavLink to="/news" end className="feed-view-link pressable" state={{ feedDirection: pathname === "/for-you" ? -1 : 1 }}
        onFocus={() => warm("/news")} onPointerDown={() => warm("/news")} onClick={onLeaveForum}>
        {({ isActive }) => isActive ? <h1 className="page-title">News</h1> : <span>News</span>}
      </NavLink>
      {(forYou || pathname === "/for-you") && (
        <NavLink to="/for-you" end className="feed-view-link pressable" state={{ feedDirection: 1 }}
          onFocus={() => warm("/for-you")} onPointerDown={() => warm("/for-you")} onClick={onLeaveForum}>
          {({ isActive }) => isActive ? <h1 className="page-title">For You</h1> : <span>For You</span>}
        </NavLink>
      )}
    </nav>
  );
}

export function useFeedSwipe(onLeaveForum?: () => void) {
  const { pathname, search } = useLocation();
  const forYou = useForYouEnabled();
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
      if (pathname === "/news" && dx < 0 && forYou) navigate("/for-you", { state: { feedDirection: 1 } });
      if (pathname === "/for-you" && dx > 0) navigate("/news", { state: { feedDirection: -1 } });
      if (pathname === "/news" && dx > 0) navigate("/", { state: { preserveFeedPosition: true, feedDirection: -1 } });
    },
  };
}
