export type Locale = "en" | "de";

export function detectLocale(): Locale {
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("de") ? "de" : "en";
}
