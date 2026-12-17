import type { QualityEvent, QualityRoute } from "@app/shared";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:4000";
const RELEASE = import.meta.env.VITE_RELEASE || "development";

const routeNames: ReadonlyMap<string, QualityRoute> = new Map([
  ["", "friends"], ["for-you", "friends"], ["news", "news"], ["snaps", "snaps"], ["dms", "chats"],
  ["people", "people"], ["u", "profile"], ["post", "post"], ["tags", "tag"],
  ["settings", "settings"], ["login", "auth"], ["register", "auth"], ["reset-password", "auth"],
  ["notifications", "notifications"], ["invitations", "invitations"], ["circles", "circles"], ["dashboard", "dashboard"],
]);

const routeChanges: Array<{ at: number; route: QualityRoute }> = [];
const events: QualityEvent[] = [];
let timer: number | undefined;
let running = false;

export function setQualityRoute(path: string): void {
  const route = routeNames.get(path.split("/", 2)[1] ?? "") ?? "other";
  if (routeChanges.at(-1)?.route === route) return;
  routeChanges.push({ at: routeChanges.length ? performance.now() : 0, route });
  if (routeChanges.length > 32) routeChanges.shift();
}

function routeAt(time = performance.now()): QualityRoute {
  for (let index = routeChanges.length - 1; index >= 0; index--) {
    if (time >= routeChanges[index].at) return routeChanges[index].route;
  }
  return "other";
}

function flush(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!events.length) return;
  const body = JSON.stringify({ release: RELEASE, events: events.splice(0, 32) });
  void fetch(`${API_BASE}/system/quality`, {
    method: "POST",
    body,
    credentials: "omit",
    keepalive: true,
    referrerPolicy: "no-referrer",
  }).catch(() => undefined);
}

function record(event: QualityEvent): void {
  if (!running || !Number.isFinite(event.value) || event.value < 0) return;
  events.push(event.metric !== "runtime" && event.value > 120_000 ? { ...event, value: 120_000 } : event);
  if (events.length >= 32) {
    flush();
  } else if (document.visibilityState === "hidden") {
    queueMicrotask(flush);
  } else {
    timer ??= window.setTimeout(flush, 15_000);
  }
}

type RequestMetric = "api" | "upload" | "media";

export async function measureQualityRequest<T>(
  metric: RequestMetric,
  run: (received: (response: Response) => void) => Promise<T>
): Promise<T> {
  const started = performance.now();
  const route = routeAt(started);
  let status: number | undefined;
  try {
    const data = await run((response) => { status = response.status; });
    record({ metric, route, outcome: "ok", value: performance.now() - started });
    return data;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    const outcome = status !== undefined && status >= 400
      ? (status < 500 ? "http4xx" : "http5xx")
      : status === undefined && error instanceof TypeError ? "network" : "error";
    record({ metric, route, outcome, value: performance.now() - started });
    throw error;
  }
}

export function recordQualityRetry(metric: RequestMetric): void {
  record({ metric, route: routeAt(), outcome: "retry", value: 0 });
}

export function startQualityMonitoring(): void {
  if (running) return;
  running = true;
  setQualityRoute(location.pathname);
  let entryRoute = routeAt();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
  window.addEventListener("pagehide", flush);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) entryRoute = routeAt();
  });

  // Web Vitals describe a document visit. SPA navigation is timed through API and media events.
  void import("web-vitals").then(({ onLCP, onINP, onCLS }) => {
    onLCP(({ value }) => record({ metric: "lcp", outcome: "ok", route: entryRoute, value }));
    onINP(({ value }) => record({ metric: "inp", outcome: "ok", route: entryRoute, value }));
    onCLS(({ value }) => record({ metric: "cls", outcome: "ok", route: entryRoute, value }));
  }).catch(() => undefined);

  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("resource")) {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
        if (!["img", "image", "video", "audio"].includes(entry.initiatorType) || entry.responseStatus >= 400) continue;
        if (!/^https?:/.test(entry.name)) continue;
        record({ metric: "media", outcome: "ok", route: routeAt(entry.startTime), value: entry.duration });
      }
    }).observe({ type: "resource", buffered: true });
  }
  window.addEventListener("error", (event) => {
    if (event.target instanceof HTMLImageElement || event.target instanceof HTMLMediaElement) {
      record({ metric: "media", route: routeAt(), outcome: "error", value: 0 });
    } else if (event instanceof ErrorEvent) {
      record({ metric: "runtime", route: routeAt(), outcome: "exception", value: 0 });
    }
  }, true);
  window.addEventListener("unhandledrejection", () => {
    record({ metric: "runtime", route: routeAt(), outcome: "rejection", value: 0 });
  });
}
