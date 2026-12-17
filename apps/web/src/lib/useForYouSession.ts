import { useEffect, useRef, useState } from "react";
import type { ForYouSession } from "@app/shared";
import { apiFetch } from "./api.js";

const REFRESH_INTERVAL_MS = 8_000;
type Action = "start" | "refresh" | "pause";

interface SessionReading {
  id: string;
  sentAt: number;
  snapshot: ForYouSession;
}

function requestSession(sessionId: string, action: Action) {
  return apiFetch<ForYouSession>("/feed/suggestions/session", {
    method: "POST",
    body: JSON.stringify({ sessionId, action }),
    keepalive: action === "pause",
  });
}

export function useForYouSession(paused = false) {
  const [reading, setReading] = useState<SessionReading | null>(null);
  const [clock, setClock] = useState(() => performance.now());
  const [error, setError] = useState(false);
  const retryRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (paused) return;
    let disposed = false;
    let activeId: string | null = null;
    let lastState: ForYouSession["state"] | null = null;
    const pending = new Set<string>();

    function pause(id: string) {
      void requestSession(id, "pause").catch(() => undefined);
    }

    async function synchronize() {
      const id = activeId;
      if (!id || pending.has(id)) return;
      pending.add(id);
      const sentAt = performance.now();
      try {
        const snapshot = await requestSession(id, lastState === "active" ? "refresh" : "start");
        if (disposed || id !== activeId) {
          if (snapshot.state === "active") pause(id);
          return;
        }
        lastState = snapshot.state;
        setClock(performance.now());
        setReading({ id, sentAt, snapshot });
        setError(false);
      } catch {
        if (!disposed && id === activeId) setError(true);
      } finally {
        pending.delete(id);
      }
    }

    function start() {
      if (activeId || document.visibilityState === "hidden") return;
      activeId = crypto.randomUUID();
      lastState = null;
      setReading(null);
      setError(false);
      void synchronize();
    }

    function stop() {
      if (!activeId) return;
      const id = activeId;
      activeId = null;
      pause(id);
    }

    function visibilityChanged() {
      if (document.visibilityState === "hidden") stop();
      else start();
    }

    retryRef.current = () => { if (!activeId) start(); else void synchronize(); };
    const initial = window.setTimeout(start, 0);
    const refresh = window.setInterval(() => {
      if (lastState !== "limit" && lastState !== "disabled") void synchronize();
    }, REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", start);

    return () => {
      disposed = true;
      window.clearTimeout(initial);
      window.clearInterval(refresh);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", start);
      stop();
    };
  }, [paused]);

  useEffect(() => {
    if (paused || reading?.snapshot.state !== "active") return;
    const updateClock = () => setClock(performance.now());
    // The label changes once per minute. Account for the exact lease
    // expiry even if the server is unreachable or the next minute is far away.
    const elapsed = performance.now() - reading.sentAt;
    const remaining = reading.snapshot.remainingMs - elapsed;
    const expiry = reading.snapshot.leaseMs - elapsed;
    if (expiry <= 0 || remaining <= 0) {
      updateClock();
      return;
    }
    const timer = window.setTimeout(updateClock, Math.ceil(Math.min(remaining % 60_000 || 60_000, expiry)));
    const lease = window.setTimeout(updateClock, Math.ceil(expiry) + 1);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(lease);
    };
  }, [reading, paused]);

  const elapsed = reading?.snapshot.state === "active" ? Math.max(0, clock - reading.sentAt) : 0;
  const remainingMs = reading ? Math.max(0, reading.snapshot.remainingMs - elapsed) : 0;
  let state: ForYouSession["state"] | "loading" | "error" = reading?.snapshot.state ?? "loading";
  if (state === "active" && !remainingMs) state = "limit";
  else if (state === "active" && reading && elapsed >= reading.snapshot.leaseMs) state = error ? "error" : "loading";
  else if (!reading && error) state = "error";

  return {
    state, remainingMs, sessionId: state === "active" ? reading?.id : undefined,
    resetsAt: reading?.snapshot.resetsAt,
    retry: () => retryRef.current(),
  };
}
