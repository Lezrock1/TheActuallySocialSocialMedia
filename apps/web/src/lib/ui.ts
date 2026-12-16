// Shared Tailwind class fragments so the app looks consistent everywhere.
export const card = "app-card p-4";
export const activityList = "activity-list overflow-hidden";
export const activityRow =
  "flex w-full min-w-0 items-center gap-3 border-b border-gray-100 px-4 py-3 text-left transition-[background-color,transform] duration-200 last:border-b-0 hover:bg-gray-50 active:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#007AFF]";
export const input =
  "app-field px-3.5 py-2.5 text-base disabled:opacity-60";
export const btnPrimary =
  "accent-button pressable min-h-11 rounded-[0.875rem] px-4 py-2 text-[0.9375rem] font-semibold disabled:cursor-not-allowed disabled:opacity-50";
export const btnSecondary =
  "secondary-button pressable min-h-11 rounded-[0.875rem] px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";
export const btnDanger = "text-xs font-medium text-red-600 hover:underline";
export const pill = "rounded-full px-2.5 py-0.5 text-[11px] font-medium";

export function formatActivityTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return "Yesterday";
  }

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  }).format(date);
}
