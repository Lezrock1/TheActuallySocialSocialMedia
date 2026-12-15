const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export function nextNewsDelivery(after: Date, minutes: readonly number[], timeZone: string): Date | null {
  if (!minutes.length) return null;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", hourCycle: "h23",
  });
  function localTimestamp(timestamp: number): number {
    const parts = Object.fromEntries(formatter.formatToParts(timestamp).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  }
  const today = Math.floor(localTimestamp(after.getTime()) / DAY) * DAY;

  for (let day = today; day <= today + 2 * DAY; day += DAY) {
    const offsets = [day - DAY, day, day + DAY].map((time) => localTimestamp(time) - time);
    let next = Infinity;
    for (const minute of minutes) {
      const desired = day + minute * MINUTE;
      // A repeated time uses its first occurrence. A nonexistent time is skipped for this day.
      const firstOccurrence = Math.min(...offsets.map((offset) => desired - offset)
        .filter((time) => localTimestamp(time) === desired));
      if (firstOccurrence > after.getTime()) next = Math.min(next, firstOccurrence);
    }
    if (Number.isFinite(next)) return new Date(next);
  }
  return null;
}
