import { useLayoutEffect, useRef } from "react";

// On supporting browsers the system back gesture dismisses the active layer
// before navigating. Other browsers keep the visible buttons and Escape keys.
type Watcher = EventTarget & { destroy(): void };

export function useSystemClose(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  useLayoutEffect(() => { closeRef.current = close; });
  useLayoutEffect(() => {
    const Watch = (window as Window & { CloseWatcher?: new () => Watcher }).CloseWatcher;
    if (!open || !Watch) return;
    const watcher = new Watch();
    watcher.addEventListener("close", () => closeRef.current(), { once: true });
    return () => watcher.destroy();
  }, [open]);
}
