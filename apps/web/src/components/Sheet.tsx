import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

const CLOSE_ANIMATION_MS = 180;
const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";

// Bottom sheet on phones (drag the top down to dismiss), centered dialog on larger screens.
export default function Sheet({
  open,
  title,
  onClose,
  children,
  footer,
  tall = false,
  className = "",
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  tall?: boolean;
  className?: string;
}) {
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const sheetRef = useRef<HTMLElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startY: number; startAt: number; dy: number } | null>(null);
  const frameRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  const resetDrag = useCallback(() => {
    dragRef.current = null;
    if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    delete overlayRef.current?.dataset.dragging;
    overlayRef.current?.style.removeProperty("--sheet-scrim");
    sheetRef.current?.style.removeProperty("--sheet-drag");
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      resetDrag();
      onCloseRef.current();
      return;
    }
    if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    dragRef.current = null;
    delete overlayRef.current?.dataset.dragging;
    closingRef.current = true;
    setClosing(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      resetDrag();
      closingRef.current = false;
      setClosing(false);
      onCloseRef.current();
    }, CLOSE_ANIMATION_MS);
  }, [resetDrag]);

  useEffect(() => {
    if (!open) {
      closingRef.current = false;
      setClosing(false);
      return;
    }
    const sheet = sheetRef.current;
    const previousFocus = document.activeElement;
    if (!sheet?.contains(previousFocus)) sheet?.focus({ preventScroll: true });

    function onKeyDown(event: KeyboardEvent) {
      const sheets = document.querySelectorAll("[data-app-overlay] > [role='dialog']");
      if (!sheet || sheets.item(sheets.length - 1) !== sheet) return;
      if (event.target instanceof HTMLElement && event.target.getAttribute("aria-autocomplete") === "list") {
        const popup = document.getElementById(event.target.getAttribute("aria-controls") ?? "");
        if (popup?.getAttribute("role") === "listbox") return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      } else if (event.key === "Tab") {
        const children = [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)]
          .filter((element) => !element.matches(":disabled, [tabindex='-1'], [hidden]") && element.getClientRects().length);
        const first = children[0];
        const last = children.at(-1);
        const active = document.activeElement;
        if (!first || active === sheet || !sheet.contains(active) || (event.shiftKey ? active === first : active === last)) {
          event.preventDefault();
          (event.shiftKey ? last ?? sheet : first ?? sheet).focus();
        }
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      resetDrag();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected &&
        (document.activeElement === document.body || sheet?.contains(document.activeElement))) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, [open, requestClose, resetDrag]);

  function onDragStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (closingRef.current || dragRef.current || event.button !== 0 ||
      !window.matchMedia("(max-width: 639px)").matches || (event.target as Element).closest("button")) return;
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY, startAt: performance.now(), dy: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onDragMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.dy = Math.max(0, event.clientY - drag.startY);
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      if (!overlayRef.current) return;
      overlayRef.current.dataset.dragging = "";
      overlayRef.current.style.setProperty("--sheet-scrim", String(0.5 * (1 - Math.min(0.82, drag.dy / 420))));
      sheetRef.current?.style.setProperty("--sheet-drag", `${drag.dy}px`);
    });
  }

  function onDragEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const distance = Math.max(0, event.clientY - drag.startY);
    const velocity = distance / Math.max(1, performance.now() - drag.startAt);
    if (distance > 110 || (velocity > 0.6 && distance > 36)) {
      requestClose();
      return;
    }
    resetDrag();
  }

  if (!open) return null;

  return createPortal(
    <div
      ref={overlayRef}
      data-app-sheet
      data-app-overlay
      className={`${closing ? "sheet-backdrop-exit" : "sheet-backdrop-enter"} sheet-overlay fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:px-4`}
      onClick={(event) => {
        event.stopPropagation();
        requestClose();
      }}
    >
      <section
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className={`${closing ? "sheet-exit" : "sheet-enter"} glass-sheet glass-surface flex w-full max-w-md flex-col overflow-hidden rounded-t-[1.75rem] outline-none sm:rounded-[1.75rem] ${tall ? "max-h-[88dvh]" : "max-h-[80dvh]"} ${className}`}
      >
        <div
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={resetDrag}
          onLostPointerCapture={() => { if (!closingRef.current) resetDrag(); }}
          className="touch-none sm:touch-auto"
        >
          <div aria-hidden="true" className="mx-auto mt-2 h-1 w-10 rounded-full bg-gray-300 sm:hidden" />
          <header className="glass-sheet-header flex items-center justify-between gap-3 px-5 pb-2 pt-2 sm:pt-4">
            <h2 className="min-w-0 truncate text-base font-semibold text-gray-900">{title}</h2>
            <button
              type="button"
              onClick={requestClose}
              aria-label="Close"
              className="app-header-action pressable flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl"
            >
              ×
            </button>
          </header>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4"
          style={!footer ? { paddingBottom: "max(1rem, env(safe-area-inset-bottom))" } : undefined}>{children}</div>
        {footer && (
          <footer
            className="glass-sheet-footer border-t px-5 pt-3"
            style={{ paddingBottom: "max(0.9rem, env(safe-area-inset-bottom))" }}
          >
            {footer}
          </footer>
        )}
      </section>
    </div>, document.body
  );
}
