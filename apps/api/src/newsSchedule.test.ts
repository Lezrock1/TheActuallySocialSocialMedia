import { describe, expect, it } from "vitest";
import { newsScheduleSchema } from "@app/shared";
import { nextNewsDelivery } from "./newsSchedule.js";

describe("News delivery schedule", () => {
  const next = (after: string, minutes: number[], timeZone = "Europe/Berlin") =>
    nextNewsDelivery(new Date(after), minutes, timeZone)?.toISOString();

  it("chooses the next local time and rolls into tomorrow after the last edition", () => {
    expect(next("2026-12-15T07:00:00Z", [480, 1080])).toBe("2026-12-15T17:00:00.000Z");
    expect(next("2026-12-15T17:00:00Z", [480, 1080])).toBe("2026-12-16T07:00:00.000Z");
  });

  it("handles zones that are not on a whole-hour offset", () => {
    expect(next("2026-12-15T00:00:00Z", [480], "Asia/Kathmandu")).toBe("2026-12-15T02:15:00.000Z");
  });

  it("preserves wall-clock times across a spring clock change", () => {
    expect(next("2026-03-28T07:00:00Z", [480])).toBe("2026-03-29T06:00:00.000Z");
    expect(next("2026-03-28T23:00:00Z", [150, 480])).toBe("2026-03-29T06:00:00.000Z");
  });

  it("uses only the first occurrence of a repeated hour", () => {
    expect(next("2026-10-24T22:00:00Z", [150])).toBe("2026-10-25T00:30:00.000Z");
    expect(next("2026-10-25T00:30:00Z", [150])).toBe("2026-10-26T01:30:00.000Z");
  });

  it("allows pausing and rejects duplicate or out-of-range schedules", () => {
    const base = { timeZone: "UTC", newsOnly: false };
    expect(newsScheduleSchema.safeParse({ ...base, minutes: [] }).success).toBe(true);
    expect(nextNewsDelivery(new Date(), [], "UTC")).toBeNull();
    expect(newsScheduleSchema.safeParse({ ...base, minutes: [480, 480] }).success).toBe(false);
    expect(newsScheduleSchema.safeParse({ ...base, minutes: [1440] }).success).toBe(false);
    expect(newsScheduleSchema.safeParse({ ...base, minutes: [0, 1, 2, 3, 4, 5] }).success).toBe(false);
  });
});
