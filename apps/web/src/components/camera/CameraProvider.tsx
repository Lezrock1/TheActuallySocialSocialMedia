import { useSystemClose } from "../../lib/useSystemClose.js";
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext.js";
import CameraPreparing from "./CameraPreparing.js";
import { fitOverlayToKeyboard } from "../../lib/overlayViewport.js";
import { useSnapQueueRunner } from "../../lib/snapQueue.js";

const loadCamera = () => import("./CameraStudio.js");
const CameraStudio = lazy(loadCamera);

function prepareCamera() {
  void loadCamera().catch(() => undefined);
}

interface CameraContextValue {
  open: () => void;
  openMoment: () => void;
  openSnap: (username: string) => void;
  prepare: () => void;
}

const CameraContext = createContext<CameraContextValue>({ open: () => undefined, openMoment: () => undefined, openSnap: () => undefined, prepare: prepareCamera });

export function useCamera(): CameraContextValue {
  return useContext(CameraContext);
}

const FOCUSABLE = "a[href], button, input, select, textarea, video[controls], [tabindex]:not([tabindex='-1'])";

function CameraLayer({ children }: { children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  useSystemClose(true, () => {
    layer.current?.querySelector<HTMLButtonElement>('button[aria-label="Close camera"]:not(:disabled)')?.click();
  });

  useLayoutEffect(() => {
    const element = layer.current;
    const previousFocus = document.activeElement;
    element?.focus({ preventScroll: true });
    const stopFitting = fitOverlayToKeyboard(element);
    return () => {
      stopFitting?.();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected &&
        (document.activeElement === document.body || element?.contains(document.activeElement))) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented) return;
    const element = event.currentTarget;
    if (event.key === "Escape") {
      element.querySelector<HTMLButtonElement>('button[aria-label="Close camera"]:not(:disabled)')?.click();
      event.preventDefault();
    } else if (event.key === "Tab") {
      const controls = [...element.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter((control) => !control.matches(":disabled, [tabindex='-1']") &&
          control.getClientRects().length && getComputedStyle(control).visibility === "visible");
      const boundary = event.shiftKey ? controls[0] : controls.at(-1);
      if (event.target === element || event.target === boundary || !boundary) {
        event.preventDefault();
        (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
      }
    }
  }

  return createPortal(
    <div ref={layer} className="camera-layer" role="dialog" aria-modal="true" aria-label="Camera"
      tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="camera-surface">{children}</div>
    </div>,
    document.body,
  );
}

// Keep the same surface on screen while the studio loads, waits for permission and shows a preview.
export function CameraProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [momentMode, setMomentMode] = useState(false);
  const [initialSnapRecipient, setInitialSnapRecipient] = useState<string | null>(null);
  useSnapQueueRunner(user?.id);

  const openCamera = useCallback((recipient: string | null, moment: boolean) => {
    setMomentMode(moment);
    setInitialSnapRecipient(recipient);
    setOpen(true);
  }, []);
  const closeCamera = useCallback(() => setOpen(false), []);
  const value = useMemo(() => ({
    open: () => openCamera(null, false),
    openMoment: () => openCamera(null, true),
    openSnap: (username: string) => openCamera(username, false),
    prepare: prepareCamera,
  }), [openCamera]);

  useEffect(() => {
    if (!user || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    if (typeof window.requestIdleCallback === "function") {
      const request = window.requestIdleCallback(prepareCamera, { timeout: 3000 });
      return () => window.cancelIdleCallback(request);
    }
    const timer = window.setTimeout(prepareCamera, 1500);
    return () => window.clearTimeout(timer);
  }, [user?.id]);

  // Older links and push targets still use /snaps?camera=1; the Moment push opens /?moment=1.
  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(location.search);
    const wantsMoment = params.get("moment") === "1";
    const snapTo = params.get("snapTo");
    if (params.get("camera") !== "1" && !wantsMoment) return;
    openCamera(!wantsMoment && snapTo ? snapTo.replace(/^@/, "") : null, wantsMoment);
    navigate(location.pathname, { replace: true });
  }, [location.pathname, location.search, navigate, openCamera, user]);

  return (
    <CameraContext.Provider value={value}>
      {children}
      {open && user && (
        <CameraLayer>
          <Suspense fallback={<>
            <CameraPreparing />
            <button type="button" onClick={closeCamera} aria-label="Close camera"
              className="glass-media-control pressable absolute left-4 top-[max(0.75rem,env(safe-area-inset-top))] grid h-11 w-11 place-items-center rounded-full">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" className="h-[22px] w-[22px]"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </>}>
            <CameraStudio initialSnapRecipient={initialSnapRecipient} momentMode={momentMode} onClose={closeCamera} />
          </Suspense>
        </CameraLayer>
      )}
    </CameraContext.Provider>
  );
}
