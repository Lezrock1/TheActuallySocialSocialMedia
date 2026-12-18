import { useEffect, useRef, useState } from "react";
import RefreshIndicatorGlyph from "./RefreshIndicatorGlyph.js";
import { resolveRefreshColor, useRefreshAppearance } from "../lib/refreshAppearance.js";

const THRESHOLD = 108;
const MAX_LIFT = 96;
const SLOP = 8;
const WHEEL_GAP = 180;
const WHEEL_RELEASE = 100;
const RETURN = { duration: 360, easing: "cubic-bezier(0.23, 0.64, 0.29, 1)" };
type Phase = "idle" | "armed" | "refreshing";

export default function PullToRefresh({
  onRefresh,
  enabled = true,
  triggerEvent,
}: {
  onRefresh: () => Promise<unknown>;
  enabled?: boolean;
  triggerEvent?: string;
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
    let initialLift = 0;
    let wheelTimer: number | undefined;
    let lastWheel = -Infinity;
    let wheelBlocked = false;
    let wheelDistance = 0;
    let atTopSince = window.scrollY <= 1 ? -Infinity : Infinity;
    let returning: Animation[] = [];
    const interruptReturn = () => {
      for (const animation of returning) animation.cancel();
      returning = [];
    };
    setPhase("idle");
    page.dataset.refresh = "idle";

    // A little resistance at the top, then progressively less travel. Only
    // transform the page, so the dock and the measured feed rows stay put.
    const draw = (lift: number, progress: number) => {
      if (!reduced.matches && lift) page.style.transform = `translate3d(0, ${lift}px, 0)`;
      else page.style.removeProperty("transform");
      indicator.style.opacity = String(reduced.matches ? (armed ? 1 : progress * 0.7) : Math.min(lift / 25, 1));
      indicator.style.transform = `translate3d(-50%, calc(-50% - ${lift * 0.5}px), 0) scale(${0.72 + progress * 0.28})`;
      indicator.style.setProperty("--pull-progress", String(progress));
    };

    function paint() {
      frame = 0;
      // Take over on the same frame as the next drag, never between frames.
      if (returning.length) interruptReturn();
      const progress = pull / (THRESHOLD - SLOP);
      const lift = MAX_LIFT - (MAX_LIFT - initialLift) * Math.exp(-progress);
      draw(lift, Math.min(progress, 1));
    }

    const stopTracking = () => {
      start = null;
      window.clearTimeout(wheelTimer);
      wheelTimer = undefined;
      wheelDistance = 0;
      document.removeEventListener("touchmove", onTouchMove);
      cancelAnimationFrame(frame);
      frame = 0;
    };

    // The page and mark make a single trip home. Only the mark's visibility
    // follows the network, so a response can never restart the motion.
    const release = (refreshing: boolean) => {
      pull = 0;
      armed = false;
      busy = refreshing;
      const from = page.style.transform;
      const mark = indicator.style.transform;
      page.dataset.refresh = "idle";
      page.style.removeProperty("transform");
      indicator.style.removeProperty("transform");
      // Animate the last painted position once, with the resting styles already
      // in place underneath. Re-rendering the feed cannot retarget the return.
      if (from && !reduced.matches && page.animate) {
        returning = [
          page.animate([{ transform: from }, { transform: "translate3d(0, 0, 0)" }], RETURN),
          indicator.animate([{ transform: mark, offset: 0 }], RETURN),
        ];
      }
      indicator.style.removeProperty("opacity");
      indicator.style.removeProperty("--pull-progress");
      setPhase(refreshing ? "refreshing" : "idle");
    };

    const cancelPull = () => {
      stopTracking();
      if (page.dataset.refresh === "pulling") release(false);
    };

    const canPull = (source: EventTarget | null) => {
      if (busy || window.scrollY > 1 || document.documentElement.scrollTop > 1) return false;
      const target = source instanceof Element ? source : null;
      if (target?.closest("input, textarea, select, video, audio, [contenteditable], dialog, [role='dialog'], [role='menu'], [data-app-overlay], .chat-conversation, .mobile-dock, .camera-layer, .media-viewer-surface")) return false;
      if (document.querySelector("body > [data-app-overlay], .camera-layer, .media-viewer-surface, [aria-modal='true']")) return false;
      for (let node = target; node && node !== document.body; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return false;
      }
      return true;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || wheelTimer !== undefined) return cancelPull();
      if (!canPull(event.target)) return;
      const touch = event.touches[0];
      start = { x: touch.clientX, y: touch.clientY };
      document.addEventListener("touchmove", onTouchMove, { passive: false });
    };

    const move = (dy: number) => {
      if (page.dataset.refresh !== "pulling") {
        // A second drag can catch a return in progress. Sample once, never per frame.
        const transform = getComputedStyle(page).transform;
        initialLift = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
        page.dataset.refresh = "pulling";
      }
      pull = Math.max(0, dy - SLOP);
      // A few pixels of hysteresis keep the wings from stuttering at the threshold.
      const next = dy >= THRESHOLD - (armed ? SLOP : 0);
      if (armed !== next) {
        armed = next;
        setPhase(armed ? "armed" : "idle");
      }
      if (!frame) frame = requestAnimationFrame(paint);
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
      move(dy);
    };

    const finish = (explicit = false) => {
      stopTracking();
      if (!explicit && page.dataset.refresh !== "pulling") return;
      const shouldRefresh = explicit || armed;
      release(shouldRefresh);
      if (!shouldRefresh) return;
      void Promise.resolve().then(() => refresh.current()).catch(() => undefined).finally(() => {
        if (!active) return;
        busy = false;
        setPhase("idle");
      });
    };

    const onTouchEnd = () => { if (start) finish(); };
    const onTrigger = () => {
      if (!busy) finish(true);
      else window.scrollTo({ top: 0, behavior: "instant" });
    };

    // Safari can commit the scroll before dispatching a passive wheel event.
    // A flick that just reached the edge is still the previous gesture.
    const onScroll = () => {
      if (window.scrollY > 1) {
        atTopSince = Infinity;
        if (wheelTimer !== undefined) cancelPull();
      } else if (atTopSince === Infinity) {
        atTopSince = performance.now();
      }
    };

    // Wheel events have no end phase on the web. Only accept a gesture that
    // *started* at the top. Discard its momentum until the next quiet gap.
    const onWheel = (event: WheelEvent) => {
      const now = performance.now();
      if (now - lastWheel > WHEEL_GAP) wheelBlocked = false;
      lastWheel = now;
      if (wheelBlocked || start) return;
      if (busy || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
          event.deltaY >= 0 || Math.abs(event.deltaX) > -event.deltaY * 0.7 ||
          window.scrollY > 1 || now - atTopSince < WHEEL_GAP || (!wheelDistance && !canPull(event.target))) {
        wheelBlocked = true;
        if (wheelTimer !== undefined) cancelPull();
        return;
      }
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
      wheelDistance = Math.min(THRESHOLD * 2, wheelDistance - event.deltaY * unit);
      if (wheelDistance > SLOP) move(wheelDistance);
      window.clearTimeout(wheelTimer);
      // Start promptly on a decisive pull, even if a trackpad coasts for a second.
      if (armed) wheelBlocked = true;
      wheelTimer = window.setTimeout(() => {
        if (window.scrollY > 1) return cancelPull();
        finish();
      }, armed ? 70 : WHEEL_RELEASE);
    };

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("touchcancel", cancelPull, { passive: true });
    document.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    if (triggerEvent) window.addEventListener(triggerEvent, onTrigger);
    window.addEventListener("blur", cancelPull);
    return () => {
      active = false;
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", cancelPull);
      document.removeEventListener("wheel", onWheel);
      window.removeEventListener("scroll", onScroll);
      if (triggerEvent) window.removeEventListener(triggerEvent, onTrigger);
      window.removeEventListener("blur", cancelPull);
      stopTracking();
      interruptReturn();
      page.style.removeProperty("transform");
      delete page.dataset.refresh;
    };
  }, [enabled, triggerEvent]);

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
