import { useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";

type Point = { x: number; y: number };
type Pose = Point & { scale: number };
const rest: Pose = { x: 0, y: 0, scale: 1 };

function center(first: Point, second = first) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}
function distance(first: Point, second: Point) {
  return Math.hypot(first.x - second.x, first.y - second.y);
}
function bound(value: number, extent: number) {
  return Math.sign(value) * Math.min(Math.abs(value), Math.max(0, extent / 2));
}

// Coordinates are relative to the centre of the fitted image. A zoom keeps the
// point between the fingers in place until the edge of the photo is reached.
export function usePhotoGestures(onClose: () => void) {
  const dialog = useRef<HTMLDialogElement>(null);
  const plane = useRef<HTMLDivElement>(null);
  const pose = useRef(rest);
  const pointers = useRef(new Map<number, Point>()).current;
  const start = useRef({ pose: rest, point: rest as Point, span: 0, time: 0, multi: false });
  const lastTap = useRef<{ point: Point; time: number } | null>(null);
  const size = useRef({ width: 0, height: 0, photoWidth: 0, photoHeight: 0 });
  const frame = useRef(0);
  const closing = useRef(0);
  const [zoomed, setZoomed] = useState(false);

  function measure() {
    const node = dialog.current;
    if (!node) return;
    const image = node.querySelector("img");
    const width = node.clientWidth;
    const height = node.clientHeight;
    const iw = image?.naturalWidth || width;
    const ih = image?.naturalHeight || height;
    const fit = Math.min(width / iw, height / ih);
    size.current = { width, height, photoWidth: iw * fit, photoHeight: ih * fit };
  }

  function paint() {
    frame.current = 0;
    if (!plane.current || !dialog.current) return;
    const { x, y, scale } = pose.current;
    const fade = scale === 1 ? Math.min(1, Math.abs(y) / Math.min(420, size.current.height)) : 0;
    plane.current.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale - fade * 0.18})`;
    dialog.current.style.backgroundColor = `rgb(0 0 0 / ${1 - fade})`;
  }

  function move(next: Pose, animate = false) {
    if ((pose.current.scale > 1) !== (next.scale > 1)) setZoomed(next.scale > 1);
    pose.current = next;
    if (animate) {
      cancelAnimationFrame(frame.current);
      dialog.current?.removeAttribute("data-dragging");
      paint();
    } else if (!frame.current) {
      dialog.current?.setAttribute("data-dragging", "");
      frame.current = requestAnimationFrame(paint);
    }
  }

  function zoom(base: Pose, origin: Point, target: Point, scale: number) {
    const { photoWidth, photoHeight, width, height } = size.current;
    const ratio = scale / base.scale;
    return {
      x: bound(target.x - (origin.x - base.x) * ratio, photoWidth * scale - width),
      y: bound(target.y - (origin.y - base.y) * ratio, photoHeight * scale - height),
      scale,
    };
  }

  function toggleZoom(point: Point = rest) {
    if (closing.current || pointers.size) return;
    measure();
    lastTap.current = null;
    move(pose.current.scale > 1 ? rest : zoom(rest, point, point, 2.5), true);
  }

  function rebase(time: number, multi: boolean) {
    const [a, b] = pointers.values();
    start.current = { pose: pose.current, point: center(a, b), span: b ? Math.max(1, distance(a, b)) : 0, time, multi };
    if (multi) lastTap.current = null;
  }

  function track(event: PointerEvent) {
    const { width, height } = size.current;
    pointers.set(event.pointerId, { x: event.clientX - width / 2, y: event.clientY - height / 2 });
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || closing.current || (event.target as Element).closest("button")) return;
    if (event.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
    measure();
    track(event);
    rebase(event.timeStamp, pointers.size > 1);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.has(event.pointerId)) return;
    track(event);
    const [a, b] = pointers.values();
    const { pose: base, point, span, multi } = start.current;
    if (b || base.scale > 1) {
      const scale = b ? Math.min(5, Math.max(1, base.scale * distance(a, b) / span)) : base.scale;
      move(zoom(base, point, center(a, b), scale));
    } else if (!multi) {
      const dy = a.y - point.y;
      move({ ...rest, y: Math.abs(dy) > Math.abs(a.x - point.x) ? dy : 0 });
    }
  }

  function onPointerEnd(event: PointerEvent<HTMLDivElement>) {
    const point = pointers.get(event.pointerId);
    if (!point) return;
    pointers.delete(event.pointerId);
    if (pointers.size) return rebase(event.timeStamp, true);

    const began = start.current;
    const elapsed = event.timeStamp - began.time;
    const { y, scale } = pose.current;
    move(scale > 1.03 ? pose.current : rest, true);
    if (event.type !== "pointerup" || began.multi) {
      lastTap.current = null;
      return;
    }
    if (elapsed < 280 && distance(point, began.point) < 10) {
      const tap = lastTap.current;
      if (tap && event.timeStamp - tap.time < 320 && distance(tap.point, point) < 32) toggleZoom(point);
      else lastTap.current = { point, time: event.timeStamp };
      return;
    }
    lastTap.current = null;
    const travel = Math.abs(y);
    if (scale === 1 && (travel > 100 || (travel > 40 && travel / elapsed > 0.7))) {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return onClose();
      move({ ...rest, y: Math.sign(y) * size.current.height }, true);
      closing.current = window.setTimeout(onClose, 175);
    }
  }

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const observer = new ResizeObserver(() => {
      if (closing.current) return;
      pointers.clear();
      lastTap.current = null;
      measure();
      move(rest, true);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
      clearTimeout(closing.current);
      node.close();
    };
  }, [pointers]);

  return {
    dialog, plane, zoomed, toggleZoom,
    handlers: { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd, onLostPointerCapture: onPointerEnd },
  };
}
