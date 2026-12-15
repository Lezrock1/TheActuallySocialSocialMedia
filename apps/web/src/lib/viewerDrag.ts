import { useEffect, useRef } from "react";

// Keep pointer movement off the React render path so playback and lists stay stable.
export function useViewerDrag() {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const point = useRef({ x: 0, y: 0 });
  const frame = useRef<number | null>(null);

  function cancelFrame() {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }

  useEffect(() => cancelFrame, []);

  function updateDrag(x: number, y: number) {
    point.current = { x, y };
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const surface = surfaceRef.current;
      if (!surface) return;
      const { x, y } = point.current;
      const distance = Math.max(x, y);
      surface.dataset.dragging = "";
      surface.toggleAttribute("data-reply-swipe", x > 14);
      surface.style.setProperty("--viewer-x", `${x}px`);
      surface.style.setProperty("--viewer-y", `${y}px`);
      surface.style.setProperty("--viewer-scale", String(Math.max(0.86, 1 - distance / 1400)));
      surface.style.setProperty("--viewer-shade", String(Math.max(0.35, 1 - distance / 500)));
    });
  }

  function resetDrag() {
    cancelFrame();
    const surface = surfaceRef.current;
    if (!surface) return;
    delete surface.dataset.dragging;
    delete surface.dataset.replySwipe;
    for (const property of ["--viewer-x", "--viewer-y", "--viewer-scale", "--viewer-shade"]) {
      surface.style.removeProperty(property);
    }
  }
  return { surfaceRef, updateDrag, resetDrag };
}
