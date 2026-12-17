import { useEffect, useRef, useState } from "react";
import RefreshIndicatorGlyph from "./RefreshIndicatorGlyph.js";
import { resolveRefreshColor, useRefreshAppearance } from "../lib/refreshAppearance.js";

const THRESHOLD = 108;
const HOLD = 48;
const SLOP = 8;
type Phase = "idle" | "armed" | "refreshing";

export default function PullToRefresh({
  onRefresh,
  enabled = true,
}: {
  onRefresh: () => Promise<unknown>;
  enabled?: boolean;
}) {
  const refresh = useRef(onRefresh);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [appearance] = useRefreshAppearance();
  const color = resolveRefreshColor(appearance.bird, appearance.color);
  const classic = appearance.bird === "classic";
  refresh.current = onRefresh;

  useEffect(() => {
    const indicator = indicatorRef.current;
    const page = indicator?.parentElement;
    if (!enabled || !indicator || !page) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let start: { x: number; y: number } | null = null;
    let pull = 0;
    let armed = false;
    let busy = false;
    let active = true;
    let frame = 0;
    let timer = 0;
    setPhase("idle");
    page.dataset.refresh = "idle";

    // A little resistance at the top, then progressively less travel. Only
    // transform the page, so the dock and the measured feed rows stay put.
    const draw = (lift: number, progress: number) => {
      if (!reduced.matches && lift) page.style.transform = `translate3d(0, ${lift}px, 0)`;
      else page.style.removeProperty("transform");
      indicator.style.opacity = String(reduced.matches ? (armed || busy ? 1 : progress * 0.7) : Math.min(lift / 25, 1));
      indicator.style.transform = `translate3d(-50%, calc(-50% - ${lift * 0.5}px), 0) scale(${0.72 + progress * 0.28})`;
      indicator.style.setProperty("--pull-progress", String(progress));
    };

    function paint() {
      frame = 0;
      const progress = pull / (THRESHOLD - SLOP);
      draw(96 * (1 - Math.exp(-progress)), Math.min(progress, 1));
    }

    const stopTracking = () => {
      start = null;
      document.removeEventListener("touchmove", onTouchMove);
      cancelAnimationFrame(frame);
      frame = 0;
    };

    const settle = () => {
      page.dataset.refresh = busy ? "leaving" : "idle";
      pull = 0;
      busy = armed = false;
      setPhase("idle");
      draw(0, 0);
    };

    const cancelPull = () => {
      if (!start) return;
      stopTracking();
      if (page.dataset.refresh === "pulling") settle();
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return cancelPull();
      if (busy || window.scrollY > 1 || document.documentElement.scrollTop > 1) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, video, audio, [contenteditable], dialog, [role='dialog'], [data-app-overlay], .chat-conversation, .mobile-dock, .camera-layer, .media-viewer-surface")) return;
      for (let node = target; node && node !== document.body; node = node.parentElement) {
        if (node.scrollTop > 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return;
      }
      const touch = event.touches[0];
      start = { x: touch.clientX, y: touch.clientY };
      document.addEventListener("touchmove", onTouchMove, { passive: false });
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!start) return;
      if (event.touches.length !== 1 || window.scrollY > 1) return cancelPull();
      const touch = event.touches[0];
      const dy = touch.clientY - start.y;
      const dx = Math.abs(touch.clientX - start.x);
      if (dy < -SLOP || dx > Math.max(14, dy * 0.7)) return cancelPull();
      if (!pull && dy <= SLOP) return;
      if (event.cancelable) event.preventDefault();
      if (!pull) page.dataset.refresh = "pulling";
      pull = Math.max(0, dy - SLOP);
      // A few pixels of hysteresis keep the wings from stuttering at the threshold.
      const next = dy >= THRESHOLD - (armed ? SLOP : 0);
      if (armed !== next) {
        armed = next;
        setPhase(armed ? "armed" : "idle");
      }
      if (!frame) frame = requestAnimationFrame(paint);
    };

    const onTouchEnd = () => {
      if (!start) return;
      stopTracking();
      if (page.dataset.refresh !== "pulling") return;
      if (!armed) return settle();
      busy = true;
      page.dataset.refresh = "holding";
      setPhase("refreshing");
      draw(HOLD, 1);
      const began = performance.now();
      // Start the request immediately. A cached response still gets one wingbeat.
      void Promise.resolve().then(() => refresh.current()).catch(() => undefined).finally(() => {
        if (!active) return;
        const remaining = reduced.matches ? 0 : 280 - (performance.now() - began);
        if (remaining > 0) timer = window.setTimeout(settle, remaining);
        else settle();
      });
    };

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("touchcancel", cancelPull, { passive: true });
    window.addEventListener("blur", cancelPull);
    return () => {
      active = false;
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", cancelPull);
      window.removeEventListener("blur", cancelPull);
      stopTracking();
      clearTimeout(timer);
      page.style.removeProperty("transform");
      delete page.dataset.refresh;
    };
  }, [enabled]);

  if (!enabled) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={phase === "refreshing" ? classic ? "Refreshing" : "Bird flapping, refreshing" : phase === "armed" ? "Release to refresh" : "Pull to refresh"}
      ref={indicatorRef}
      data-refresh-bird={appearance.bird}
      data-phase={phase}
      className="refresh-bird-indicator"
      style={{ color }}
    >
      <span className={!classic && phase !== "idle" ? "refresh-flight refresh-trail" : "refresh-flight"}>
        <RefreshIndicatorGlyph bird={appearance.bird} color={color} animated={phase !== "idle"}
          size={classic ? 30 : appearance.bird === "flappy" ? 56 : 46} />
      </span>
    </div>
  );
}
