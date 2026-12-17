// The production build supplies a self-contained, same-origin HPKE reader.
// Browsers without it only show the generic fallback below.
if (typeof importScripts === "function") {
  try { importScripts("/push-crypto.js"); } catch { /* an older installation */ }
}

const SHELL_CACHE = "intouch-shell-v11";
const MEDIA_CACHE = "intouch-media-v2";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(["/", "/index.html", "/manifest.webmanifest", "/icon.svg?v=6", "/apple-touch-icon.png?v=6"]);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) =>
          (key.startsWith("intouch-shell-") && key !== SHELL_CACHE)
          || (key.startsWith("intouch-media-") && key !== MEDIA_CACHE)
        )
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

// Clone before the page consumes the response. A slow or full cache must
// never delay a successful navigation, script, stylesheet or image.
function saveInBackground(event, response, cacheName, key) {
  event.waitUntil(response.then((value) => {
    if (!value?.ok) return;
    const copy = value.clone();
    return caches.open(cacheName).then((cache) => cache.put(key, copy));
  }).catch(() => undefined));
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const requestUrl = new URL(event.request.url);
  const isSameOrigin = requestUrl.origin === self.location.origin;

  if (isSameOrigin && event.request.mode === "navigate") {
    const network = fetch(event.request);
    saveInBackground(event, network, SHELL_CACHE, "/index.html");
    event.respondWith(network.catch(async () => (await caches.match("/index.html")) || Response.error()));
    return;
  }

  // Authenticated media follows its HTTP cache lifetime and Vary: Cookie.
  // Never look up or save an API response in a shared worker cache.
  if (!isSameOrigin || requestUrl.pathname.startsWith("/media/")) return;
  const destination = event.request.destination;
  const isImage = destination === "image";
  if (!isImage && !["script", "style", "font", "manifest"].includes(destination)) return;

  const targetCache = isImage ? MEDIA_CACHE : SHELL_CACHE;

  // Vite fingerprints production assets. A different build has a different URL.
  const immutable = isImage || /^\/assets\/[^/]+-[\w-]{8,}\.(?:js|css|woff2?)$/.test(requestUrl.pathname);
  const cached = caches.open(targetCache).then((cache) => cache.match(event.request)).catch(() => undefined);
  const network = cached.then((hit) => hit && immutable ? undefined : fetch(event.request));
  saveInBackground(event, network, targetCache, event.request);
  event.respondWith(cached.then((hit) => hit || network));
});

async function clearDisplayedNotifications(tags, activeTags) {
  const notifications = await self.registration.getNotifications();
  const selected = new Set(tags || []);
  const active = activeTags ? new Set(activeTags) : null;
  for (const notification of notifications) {
    const managed = notification.tag && notification.tag !== "moment" && notification.tag !== "quiet-hours-digest" && !notification.tag.startsWith("news-");
    if (selected.has(notification.tag) || (active && managed && !active.has(notification.tag)) || (active?.size === 0 && notification.tag === "quiet-hours-digest")) notification.close();
  }
}

self.addEventListener("message", (event) => {
  if (event.data?.type === "notifications:clear" && Array.isArray(event.data.tags)) event.waitUntil(clearDisplayedNotifications(event.data.tags));
  if (event.data?.type === "notifications:sync" && Array.isArray(event.data.tags)) event.waitUntil(clearDisplayedNotifications([], event.data.tags));
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {
    payload = {};
  }
  if (payload?.type === "notifications:clear" && Array.isArray(payload.tags)) {
    event.waitUntil(clearDisplayedNotifications(payload.tags));
    return;
  }

  event.waitUntil((async () => {
    let details = {};
    if (payload?.version === 1 && typeof payload.sealed === "string" && typeof self.openInTouchAlert === "function") {
      try { details = await self.openInTouchAlert(payload.sealed) ?? {}; }
      catch { /* Missing, changed or invalid key. Never display unverified details. */ }
    }
    await self.registration.showNotification(details.title || "InTouch", {
      body: details.body || "You have a new notification.",
      icon: "/icon-192.png?v=6",
      badge: "/badge-96.png?v=6",
      tag: details.tag,
      data: { url: details.url || "/notifications" },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || "/notifications", self.location.origin);
  if (targetUrl.origin !== self.location.origin) return;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const controlled = await self.clients.matchAll({ type: "window" });
    const candidates = windows.filter((client) => new URL(client.url).origin === self.location.origin);
    const existing = candidates.find((client) => client.focused)
      || candidates.find((client) => client.visibilityState === "visible")
      || candidates[0];
    if (existing) {
      await existing.focus();
      if (controlled.some((client) => client.id === existing.id)) {
        existing.postMessage({ type: "intouch:notification-open", url: targetUrl.href });
        return;
      }
      const navigated = await existing.navigate(targetUrl.href);
      if (navigated) return;
    }
    await self.clients.openWindow(targetUrl.href);
  })());
});
