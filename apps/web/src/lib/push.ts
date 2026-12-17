import { apiFetch } from "./api.js";
import { forgetPushKey, provisionPushKey } from "./pushKey.js";

export interface PushConfig {
  ownerId?: string;
  enabled: boolean;
  publicKey: string | null;
}

const PUSH_PREFERENCE_KEY = "intouch:push-enabled";
let recovery: Promise<boolean> | null = null;
let session = 0;

// Invalidate work that began in the previous session without changing the
// user's opt-in preference for the next sign-in.
export async function clearPushSession() {
  ++session;
  recovery = null;
  await forgetPushKey();
}

export function pushOptedOut(): boolean {
  try { return localStorage.getItem(PUSH_PREFERENCE_KEY) === "false"; } catch { return false; }
}

function rememberPush(enabled: boolean) {
  try { localStorage.setItem(PUSH_PREFERENCE_KEY, String(enabled)); } catch {}
}

export function restorePushSubscription(): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== "granted" || pushOptedOut()) return Promise.resolve(false);
  if (recovery) return recovery;
  const started = session;
  recovery = (async () => {
    const config = await apiFetch<PushConfig>("/notifications/push/config");
    if (started !== session || !config.enabled || !config.publicKey || pushOptedOut()) return false;
    const registration = await getActiveServiceWorkerRegistration();
    const subscription = await registration.pushManager.getSubscription()
      ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeApplicationServerKey(config.publicKey) });
    if (pushOptedOut()) { await subscription.unsubscribe(); return false; }
    if (started !== session) return false;
    await saveSubscription(subscription, config.ownerId, started);
    if (started !== session) return false;
    if (pushOptedOut()) { await subscription.unsubscribe(); return false; }
    rememberPush(true);
    return true;
  })().finally(() => { if (started === session) recovery = null; });
  return recovery;
}

export async function disablePush(): Promise<void> {
  rememberPush(false);
  await clearPushSession().catch(() => undefined);
  const registration = await navigator.serviceWorker.getRegistration("/");
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await subscription.unsubscribe();
  await apiFetch("/notifications/push/subscription", { method: "DELETE", body: JSON.stringify({ endpoint: subscription.endpoint }) });
}

export function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function pushSupported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function decodeApplicationServerKey(value: string): ArrayBuffer {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = window.atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer as ArrayBuffer;
}

export async function getActiveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js");
  return navigator.serviceWorker.ready;
}

async function saveSubscription(subscription: PushSubscription, ownerId: string | undefined, started: number): Promise<void> {
  const value = subscription.toJSON();
  if (!value.endpoint || !value.keys?.p256dh || !value.keys.auth) {
    throw new Error("The browser returned an incomplete push subscription.");
  }
  // A browser without a usable vault still gets a generic alert.
  const pushPublicKey = ownerId ? await provisionPushKey(ownerId).catch(() => undefined) : undefined;
  if (started !== session || pushOptedOut()) return;
  await apiFetch("/notifications/push/subscription", {
    method: "PUT",
    body: JSON.stringify({ ...value, ownerId, pushPublicKey }),
  });
}

export type EnablePushResult = "enabled" | "denied" | "dismissed" | "unavailable";

// Must be called from a user gesture so the browser shows its permission dialog.
export async function enablePush(): Promise<EnablePushResult> {
  const started = session;
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "dismissed";
  const config = await apiFetch<PushConfig>("/notifications/push/config");
  if (started !== session || !config.enabled || !config.publicKey) return "unavailable";
  rememberPush(true);
  const registration = await getActiveServiceWorkerRegistration();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: decodeApplicationServerKey(config.publicKey),
  });
  if (started !== session) return "unavailable";
  await saveSubscription(subscription, config.ownerId, started);
  return started === session && !pushOptedOut() ? "enabled" : "unavailable";
}
