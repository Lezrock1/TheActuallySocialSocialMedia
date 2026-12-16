import { useSystemClose } from "../lib/useSystemClose.js";
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

export default function AppDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  pending = false,
  onConfirm,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  useSystemClose(open && !pending, onClose);
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    dialog?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected &&
        (document.activeElement === document.body || dialog?.contains(document.activeElement))) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);
  if (!open) return null;

  return createPortal(
    <div data-app-overlay className="sheet-overlay sheet-backdrop-enter fixed inset-0 z-[70] flex items-center justify-center px-4 pb-[env(safe-area-inset-bottom)]"
      onClick={(event) => {
        event.stopPropagation();
        if (!pending) onClose();
      }}>
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="glass-surface menu-enter w-full max-w-sm rounded-3xl p-5 outline-none"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !pending) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key !== "Tab") return;
          const dialog = event.currentTarget;
          const controls = [...dialog.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])")]
            .filter((element) => !element.matches(":disabled, [tabindex='-1']") && element.getClientRects().length);
          const first = controls[0];
          const last = controls.at(-1);
          if (!first || document.activeElement === dialog || document.activeElement === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last ?? dialog : first ?? dialog).focus();
          }
        }}
      >
        <h2 id={titleId} className="text-base font-semibold text-gray-900">{title}</h2>
        {description && <p className="mt-1 text-sm leading-6 text-gray-600">{description}</p>}
        {children && <div className="mt-3">{children}</div>}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="pressable min-h-11 rounded-xl border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className={`pressable min-h-11 rounded-xl px-3 text-sm font-semibold text-white disabled:opacity-50 ${danger ? "bg-red-600 hover:bg-red-700" : "bg-black hover:bg-gray-800"}`}
          >
            {pending ? "Working..." : confirmLabel}
          </button>
        </div>
      </section>
    </div>,
    document.body
  );
}
