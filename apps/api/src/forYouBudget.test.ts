import { describe, expect, it } from "vitest";
import { advanceForYouSession, canReadForYouDiscovery } from "./forYouBudget.js";

const start = new Date("2026-12-15T10:00:00Z");
const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);

describe("For You daily budget", () => {
  it("counts time while a view is open and keeps the remaining time on another device", () => {
    const first = advanceForYouSession(null, start, 10, true, "browser-a", "start");
    expect(first.snapshot).toMatchObject({ state: "active", remainingMs: 600_000 });
    const pause = advanceForYouSession(first.update, at(7), 10, true, "browser-a", "pause");
    expect(pause.snapshot).toMatchObject({ state: "paused", remainingMs: 593_000 });
    const next = advanceForYouSession(pause.update, at(70), 10, true, "browser-b", "start");
    expect(next.snapshot).toMatchObject({ state: "active", remainingMs: 593_000 });
    expect(canReadForYouDiscovery(next.update, at(72), "browser-a", 10)).toBe(false);
    expect(canReadForYouDiscovery(next.update, at(72), "browser-b", 10)).toBe(true);
  });

  it("serializes simultaneous tabs and ignores a different tab's pause call", () => {
    const first = advanceForYouSession(null, start, 10, true, "active", "start");
    const competing = advanceForYouSession(first.update, at(2), 10, true, "second", "start");
    expect(competing).toMatchObject({ snapshot: { state: "busy" }, update: null });
    expect(advanceForYouSession(first.update, at(3), 10, true, "second", "pause").update).toBeNull();
    const refresh = advanceForYouSession(first.update, at(8), 10, true, "active", "refresh");
    expect(refresh.snapshot.remainingMs).toBe(592_000);
    const abandoned = advanceForYouSession(refresh.update, at(600), 10, true, "second", "start");
    expect(abandoned.snapshot.remainingMs).toBe(572_000);
  });

  it("clamps the final lease and keeps the daily limit across reloads", () => {
    const current = {
      dayStart: new Date("2026-12-15T00:00:00Z"), usedMs: 59_000,
      sessionId: null, activeSince: null, activeUntil: null,
    };
    const first = advanceForYouSession(current, start, 1, true, "old", "start");
    expect(first.snapshot.leaseMs).toBe(1000);
    expect(canReadForYouDiscovery(first.update, at(1), "old", 1)).toBe(false);
    expect(advanceForYouSession(first.update, at(2), 1, true, "new", "start").snapshot.state).toBe("limit");
    expect(advanceForYouSession(first.update, at(2), 10, true, "new", "start").snapshot.remainingMs).toBe(540_000);
  });

  it("resets the account budget at the next UTC day boundary", () => {
    const nearMidnight = new Date("2026-12-15T23:59:58Z");
    const previous = advanceForYouSession(null, nearMidnight, 10, true, "old", "start");
    expect(previous.snapshot.leaseMs).toBe(2000);
    const following = advanceForYouSession(previous.update, new Date("2026-12-16T00:00:02Z"), 10, true, "new", "start");
    expect(following.snapshot.remainingMs).toBe(600_000);
    expect(following.snapshot.resetsAt).toBe("2026-12-17T00:00:00.000Z");
  });
});
