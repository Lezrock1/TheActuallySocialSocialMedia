import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext.js";

const loadCamera = () => import("./CameraStudio.js");
const CameraStudio = lazy(loadCamera);

function prepareCamera() {
  void loadCamera().catch(() => undefined);
}

interface CameraContextValue {
  open: () => void;
  openMoment: () => void;
  prepare: () => void;
}

const CameraContext = createContext<CameraContextValue>({ open: () => undefined, openMoment: () => undefined, prepare: prepareCamera });

export function useCamera(): CameraContextValue {
  return useContext(CameraContext);
}

// Mounts the camera above every page so the magenta button opens it instantly, without a route change.
export function CameraProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [momentMode, setMomentMode] = useState(false);
  const [initialSnapRecipient, setInitialSnapRecipient] = useState<string | null>(null);

  const openCamera = useCallback(() => {
    setMomentMode(false);
    setInitialSnapRecipient(null);
    setOpen(true);
  }, []);
  const openMoment = useCallback(() => {
    setMomentMode(true);
    setOpen(true);
  }, []);
  const closeCamera = useCallback(() => setOpen(false), []);
  const value = useMemo(() => ({ open: openCamera, openMoment, prepare: prepareCamera }), [openCamera, openMoment]);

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
    setMomentMode(wantsMoment);
    setInitialSnapRecipient(!wantsMoment && snapTo ? snapTo.replace(/^@/, "") : null);
    setOpen(true);
    navigate(location.pathname, { replace: true });
  }, [location.pathname, location.search, navigate, user]);

  return (
    <CameraContext.Provider value={value}>
      {children}
      {open && user && createPortal(
        <Suspense fallback={
          <div className="camera-opening fixed inset-0 z-[60] grid place-items-center bg-black text-white"
            role="dialog" aria-modal="true" aria-label="Opening camera">
            <p role="status" className="text-sm text-white/75">Opening camera…</p>
            <button type="button" onClick={closeCamera} aria-label="Close camera"
              className="glass-media-control pressable absolute left-4 top-[max(0.75rem,env(safe-area-inset-top))] grid h-11 w-11 place-items-center rounded-full text-xl">
              <span aria-hidden="true">×</span>
            </button>
          </div>
        }>
          <CameraStudio initialSnapRecipient={initialSnapRecipient} momentMode={momentMode} onClose={closeCamera} />
        </Suspense>, document.body
      )}
    </CameraContext.Provider>
  );
}
