import { expect } from "@playwright/test";
import { API } from "./seed.mjs";

const IMAGE = new URL("../apps/web/public/apple-touch-icon.png", import.meta.url).pathname;

async function hasDeviceKey(context, username) {
  const response = await context.request.get(`${API}/users/${username}/encryption-keys`);
  return response.ok() && (await response.json()).keys.length > 0;
}

// Snaps are encrypted in the browser, so tests send them through the app's own camera flow.
export async function sendSnapThroughApp(senderContext, recipientContext, recipient) {
  await Promise.all([senderContext, recipientContext].map((context) => context.request.post(`${API}/users/me/update-notice/acknowledge`)));
  const recipientPage = await recipientContext.newPage();
  const senderPage = await senderContext.newPage();
  try {
    await recipientPage.goto("/snaps", { waitUntil: "domcontentloaded" });
    await expect.poll(() => hasDeviceKey(senderContext, recipient)).toBe(true);
    await senderPage.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Test camera unavailable", "NotAllowedError"); };
    });
    await senderPage.goto(`/snaps?camera=1&snapTo=${recipient}`);
    await senderPage.locator("#camera-file-picker").setInputFiles(IMAGE);
    const [created] = await Promise.all([
      senderPage.waitForResponse((response) => response.url() === `${API}/snaps` && response.request().method() === "POST"),
      senderPage.getByRole("button", { name: "Send Snap", exact: true }).click(),
    ]);
    expect(created.status()).toBe(201);
    return (await created.json()).snapId;
  } finally {
    await senderPage.close();
    await recipientPage.close();
  }
}
