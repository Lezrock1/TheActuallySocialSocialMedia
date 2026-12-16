import { getTimeZone } from "../lib/theme.js";

export default function PostTime({ value, compact }: { value: string; compact: boolean }) {
  const date = new Date(value);
  const timeZone = getTimeZone();
  const full = date.toLocaleString("en-US", { timeZone, dateStyle: "medium", timeStyle: "short" });
  const calendar = new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "short" });
  const today = calendar.format(date) === calendar.format(new Date());
  return (
    <time className="shrink-0 text-xs tabular-nums text-gray-500" dateTime={value} title={full} aria-label={full}>
      {compact ? date.toLocaleString("en-US", {
        timeZone,
        ...(today ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" }),
      }) : full}
    </time>
  );
}
