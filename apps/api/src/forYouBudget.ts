import type { ForYouSession } from "@app/shared";

const DAY_MS = 24 * 60 * 60 * 1000;
const LEASE_MS = 20_000;

export interface ForYouUsageState {
  dayStart: Date;
  usedMs: number;
  sessionId: string | null;
  activeSince: Date | null;
  activeUntil: Date | null;
}

type SessionAction = "start" | "refresh" | "pause";

function currentUsage(previous: ForYouUsageState | null, now: Date): ForYouUsageState {
  const dayStart = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
  if (!previous || previous.dayStart.getTime() !== dayStart.getTime()) {
    return { dayStart, usedMs: 0, sessionId: null, activeSince: null, activeUntil: null };
  }
  return previous;
}

function usedAt(usage: ForYouUsageState, now: Date): number {
  if (!usage.activeSince || !usage.activeUntil) return usage.usedMs;
  const elapsed = Math.min(now.getTime(), usage.activeUntil.getTime()) - usage.activeSince.getTime();
  return usage.usedMs + Math.max(0, elapsed);
}

export function canReadForYouDiscovery(
  previous: ForYouUsageState | null,
  now: Date,
  sessionId: string,
  dailyMinutes: number,
): boolean {
  const usage = currentUsage(previous, now);
  return usage.sessionId === sessionId && !!usage.activeUntil && usage.activeUntil > now &&
    usedAt(usage, now) < dailyMinutes * 60_000;
}

export function advanceForYouSession(
  previous: ForYouUsageState | null,
  now: Date,
  dailyMinutes: number,
  enabled: boolean,
  sessionId: string,
  action: SessionAction,
): { snapshot: ForYouSession; update: ForYouUsageState | null } {
  const usage = currentUsage(previous, now);
  const usedMs = usedAt(usage, now);
  const remainingMs = Math.max(0, dailyMinutes * 60_000 - usedMs);
  const resetsAt = new Date(usage.dayStart.getTime() + DAY_MS);
  const snapshot = { remainingMs, leaseMs: 0, resetsAt: resetsAt.toISOString() };
  const sameSession = usage.sessionId === sessionId;

  // A stale pause can arrive after this browser has closed or another has taken over.
  if (action === "pause" && !sameSession) {
    return { snapshot: { ...snapshot, state: "paused" }, update: null };
  }
  if (enabled && remainingMs > 0 && action !== "pause" && !sameSession && usage.activeUntil && usage.activeUntil > now) {
    return { snapshot: { ...snapshot, state: "busy" }, update: null };
  }

  const next = { dayStart: usage.dayStart, usedMs, sessionId: null, activeSince: null, activeUntil: null };
  if (!enabled) return { snapshot: { ...snapshot, state: "disabled" }, update: next };
  if (!remainingMs) return { snapshot: { ...snapshot, state: "limit" }, update: next };
  if (action === "pause" || (action === "refresh" && !sameSession)) {
    return { snapshot: { ...snapshot, state: "paused" }, update: next };
  }

  const leaseMs = Math.min(LEASE_MS, remainingMs, resetsAt.getTime() - now.getTime());
  return {
    snapshot: { ...snapshot, state: "active", leaseMs },
    update: { ...next, sessionId, activeSince: now, activeUntil: new Date(now.getTime() + leaseMs) },
  };
}
