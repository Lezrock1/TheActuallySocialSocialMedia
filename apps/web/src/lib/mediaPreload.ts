const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:4000";
const warmedMediaUrls = new Set<string>();
const decodedUrls = new Set<string>();
const MAX_WARMED_MEDIA_URLS = 2000;
const MAX_KEYS_PER_SCAN = 12;
const THUMBNAIL_QUERY = "?thumb=160";

export function constrainedConnection(): boolean {
  if (typeof navigator === "undefined") return false;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!connection?.saveData || connection?.effectiveType === "2g" || connection?.effectiveType === "slow-2g";
}

export interface PreloadMediaOptions {
  priority?: "high" | "low";
}

export function mediaUrl(key: string): string {
  return `${API_BASE}/media/${key}`;
}

export function thumbnailUrl(key: string): string {
  return mediaUrl(key) + THUMBNAIL_QUERY;
}

// Only hints for skipping a repeated entrance, never a cache of private
// bytes. The browser still checks the normal cookie-scoped HTTP cache.
export function wasDecoded(url: string): boolean {
  return decodedUrls.has(url);
}

export function rememberDecoded(url: string): void {
  if (decodedUrls.size >= MAX_WARMED_MEDIA_URLS) decodedUrls.clear();
  decodedUrls.add(url);
}

export function clearPreloadHistory(): void {
  warmedMediaUrls.clear();
  decodedUrls.clear();
}

// Same request mode as a plain <img>, so the warmed response is reused from the HTTP cache.
export function preloadMediaUrl(url: string, options: PreloadMediaOptions = {}): void {
  if (typeof window === "undefined" || !url || warmedMediaUrls.has(url)) return;
  if (options.priority === "low" && constrainedConnection()) return;
  if (warmedMediaUrls.size >= MAX_WARMED_MEDIA_URLS) warmedMediaUrls.clear();
  warmedMediaUrls.add(url);

  const image = new Image();
  image.decoding = "async";
  image.fetchPriority = options.priority === "low" ? "low" : "high";
  image.onerror = () => warmedMediaUrls.delete(url);
  if (url.endsWith(THUMBNAIL_QUERY)) {
    image.onload = async () => {
      try {
        await image.decode?.();
        if (warmedMediaUrls.has(url)) rememberDecoded(url);
      } catch {
        warmedMediaUrls.delete(url);
      }
    };
  }
  image.src = url;
}

export function preloadMediaKeys(
  keys: Array<string | null | undefined>,
  options: PreloadMediaOptions = {}
): void {
  for (const key of keys) {
    if (key) preloadMediaUrl(mediaUrl(key), options);
  }
}

// Warm avatars near the start of the response while visible content gets priority.
export function preloadAvatarsFromPayload(payload: unknown, priority: "low" | "high" = "low"): void {
  if (constrainedConnection()) return;
  const keys = new Set<string>();
  const stack: unknown[] = [payload];
  let visited = 0;
  while (stack.length > 0 && keys.size < MAX_KEYS_PER_SCAN && visited < 5000) {
    const value = stack.pop();
    visited += 1;
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index--) stack.push(value[index]);
      continue;
    }
    for (const [name, child] of Object.entries(value)) {
      if (name === "avatarKey" && typeof child === "string") keys.add(child);
      else if (child && typeof child === "object") stack.push(child);
    }
  }
  for (const key of keys) preloadMediaUrl(thumbnailUrl(key), { priority });
}
