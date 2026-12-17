import { useEffect, useRef } from "react";

type Point = { x: number; y: number };

type Press = {
  id: number;
  start: Point;
  bounds: DOMRect;
  vertical: boolean;
  buttons: HTMLElement[];
  palette?: { ink: string; fill: string }[];
  hovering?: HTMLElement;
};

// The real links retain keyboard activation, history, and ordinary taps. Only
// a deliberate slide takes over. Its position and tint never re-render a page.
export function useDockSlide(mobile: boolean) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dock = ref.current;
    const lens = dock?.querySelector<HTMLElement>(".mobile-dock-indicator");
    if (!mobile || !dock || !lens) return;

    let press: Press | undefined;
    let suppressClick = false;
    const mixColors = CSS.supports("color", "color-mix(in srgb, red, blue)");
    const space = CSS.supports("color", "color-mix(in oklch, red, blue)") ? "oklch" : "srgb";
    const blend = (from: string, to: string, t: number) => mixColors
      ? `color-mix(in ${space}, ${from}, ${to} ${(t * 100).toFixed(1)}%)`
      : t < 0.5 ? from : to;

    const resetLens = () => {
      dock.removeAttribute("data-sliding");
      lens.style.removeProperty("--slide-position");
      lens.style.removeProperty("--slide-ink");
      lens.style.removeProperty("--slide-fill");
    };
    const clear = () => {
      if (!press) return;
      press.hovering?.removeAttribute("data-preview");
      press = undefined;
      resetLens();
    };

    const start = (event: PointerEvent) => {
      if (!event.isPrimary) { clear(); return; }
      if (event.button !== 0 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      clear();
      suppressClick = false;
      const bounds = dock.getBoundingClientRect();
      const vertical = bounds.height > bounds.width;
      if (vertical && bounds.height > window.innerHeight) return;
      const buttons = Array.from(dock.querySelectorAll<HTMLElement>(".dock-link, .dock-camera"));
      press = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, bounds, vertical, buttons };
      const target = (event.target as Element).closest<HTMLElement>(".dock-link, .dock-camera") ?? dock;
      if (event.isTrusted) target.setPointerCapture(event.pointerId);
    };

    const move = (event: PointerEvent) => {
      if (!press || press.id !== event.pointerId) return;
      const { start, bounds, vertical, buttons } = press;
      const x = event.clientX;
      const y = event.clientY;
      if (!press.palette) {
        const along = Math.abs(vertical ? y - start.y : x - start.x);
        const across = Math.abs(vertical ? x - start.x : y - start.y);
        if (along < 6 || across > along) return;
        suppressClick = true;
        // Read theme values just once, before writing any styles.
        press.palette = buttons.map(button => {
          const style = getComputedStyle(button);
          return { ink: style.getPropertyValue("--section-color").trim(), fill: style.getPropertyValue("--section-tint").trim() };
        });
      }
      const outside = x < bounds.left - 16 || x > bounds.right + 16 || y < bounds.top - 24 || y > bounds.bottom + 16;
      const fraction = vertical ? (y - bounds.top) / bounds.height : (x - bounds.left) / bounds.width;
      const last = buttons.length - 1;
      const position = Math.min(last, Math.max(0, fraction * buttons.length - 0.5));
      const next = outside ? undefined : buttons[Math.round(position)];
      if (next !== press.hovering) {
        press.hovering?.removeAttribute("data-preview");
        press.hovering = next;
        next?.setAttribute("data-preview", "");
        if (next) dock.setAttribute("data-sliding", "");
        else resetLens();
      }
      if (!next) return;
      const a = press.palette[Math.floor(position)];
      const b = press.palette[Math.ceil(position)];
      const t = position % 1;
      lens.style.setProperty("--slide-position", String(position));
      lens.style.setProperty("--slide-ink", blend(a.ink, b.ink, t));
      lens.style.setProperty("--slide-fill", blend(a.fill, b.fill, t));
    };

    const end = (event: PointerEvent) => {
      if (press?.id !== event.pointerId) return;
      move(event);
      const target = press.hovering;
      clear();
      if (target && target.getAttribute("aria-current") !== "page") target.click();
    };
    const cancel = (event: PointerEvent) => {
      if (press?.id === event.pointerId) clear();
    };
    const click = (event: MouseEvent) => {
      // Pointer capture sends the compatibility click to the original button.
      if (!suppressClick || !event.isTrusted || event.detail === 0) return;
      suppressClick = false;
      event.stopPropagation();
      event.preventDefault();
    };

    dock.addEventListener("pointerdown", start);
    dock.addEventListener("pointermove", move);
    dock.addEventListener("pointerup", end);
    dock.addEventListener("pointercancel", cancel);
    dock.addEventListener("lostpointercapture", cancel);
    dock.addEventListener("click", click, true);
    window.addEventListener("blur", clear);
    window.addEventListener("resize", clear);
    return () => {
      clear();
      dock.removeEventListener("pointerdown", start);
      dock.removeEventListener("pointermove", move);
      dock.removeEventListener("pointerup", end);
      dock.removeEventListener("pointercancel", cancel);
      dock.removeEventListener("lostpointercapture", cancel);
      dock.removeEventListener("click", click, true);
      window.removeEventListener("blur", clear);
      window.removeEventListener("resize", clear);
    };
  }, [mobile]);

  return ref;
}
