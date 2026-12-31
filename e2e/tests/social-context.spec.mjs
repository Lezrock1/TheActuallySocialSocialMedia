import { test, expect } from "@playwright/test";
import { testDatabaseUrl, WEB } from "../testEnvironment.mjs";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "../../apps/api/node_modules/@prisma/client/default.js";
import { API, email, PASSWORD } from "../seed.mjs";

const database = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
test.afterAll(async () => database.$disconnect());
test.beforeEach(async ({ context }, info) => {
  await context.setExtraHTTPHeaders({ "x-forwarded-for": `192.0.2.${info.testId.split("").reduce((sum, char) => sum + char.charCodeAt(0), 0) % 240 + 1}` });
  await database.message.deleteMany();
  await database.encryptionKey.deleteMany();
});

async function prepare(context, username) {
  await context.addInitScript(() => {
    // Keep the mock alive even when WebKit releases its native mediaDevices wrapper.
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { enumerateDevices: async () => [] } });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async (constraints) => {
      const stream = new MediaStream();
      if (constraints.audio) {
        const audioContext = new AudioContext();
        const destination = audioContext.createMediaStreamDestination();
        const oscillator = audioContext.createOscillator();
        oscillator.connect(destination);
        oscillator.start();
        destination.stream.getTracks().forEach((track) => stream.addTrack(track));
      }
      if (constraints.video) {
        window.__cameraRequests = (window.__cameraRequests ?? 0) + 1;
        const canvas = document.createElement("canvas");
        window.__testCameraCanvas = canvas;
        canvas.width = 320; canvas.height = 240;
        const paint = canvas.getContext("2d");
        const paintFrame = () => {
          paint.fillStyle = "#ff0000"; paint.fillRect(0, 0, 160, 240);
          paint.fillStyle = "#0000ff"; paint.fillRect(160, 0, 160, 240);
        };
        paintFrame();
        canvas.captureStream(15).getTracks().forEach((track) => stream.addTrack(track));
        // A cloned track needs another frame after the preview has attached.
        const timer = setInterval(paintFrame, 66);
        window.addEventListener("pagehide", () => clearInterval(timer), { once: true });
      }
      return stream;
    } });
  });
  await context.request.post(`${API}/users/me/update-notice/acknowledge`);
  const page = await context.newPage();
  await page.goto("/dms", { waitUntil: "domcontentloaded" });
  await expect.poll(async () => (await context.request.get(`${API}/users/${username}/encryption-keys`)).json().then((data) => data.keys.length)).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { name: "Chats", exact: true })).toBeVisible();
  return page;
}

async function friend(browser, username = "mia") {
  return browser.newContext({ baseURL: WEB, storageState: `.auth/${username}.json`, permissions: ["camera", "microphone"], extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${100 + Math.floor(Math.random() * 100)}` } });
}

async function uploadImage(context) {
  const response = await context.request.post(`${API}/media`, { multipart: {
    file: { name: "story-context.png", mimeType: "image/png", buffer: await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url)) },
  } });
  expect(response.status()).toBe(201);
  return (await response.json()).key;
}

test("Chat messages stay encrypted with delivery ticks across light and dark conversation layouts", async ({ browser, context }, info) => {
  const mia = await friend(browser);
  try {
    const recipient = await prepare(mia, "mia");
    const sender = await prepare(context, "leo");
    const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
    await sender.goto(`/dms?conversation=${conversationId}`);
    await recipient.goto(`/dms?conversation=${conversationId}`);
    await sender.getByRole("textbox", { name: "Message", exact: true }).fill("See you soon, Mia.");
    await sender.getByRole("button", { name: "Send message", exact: true }).click();
    await expect(recipient.getByText("See you soon, Mia.", { exact: true })).toBeVisible();
    await recipient.getByRole("textbox", { name: "Message", exact: true }).fill("See you there!");
    await recipient.getByRole("button", { name: "Send message", exact: true }).click();
    await expect(sender.getByText("See you there!", { exact: true })).toBeVisible();
    await expect(sender.getByRole("img", { name: "Read", exact: true }).first()).toBeVisible();
    for (const theme of ["light", "dark"]) {
      await sender.evaluate((value) => localStorage.setItem("intouch:theme", value), theme);
      await sender.reload();
      await expect(sender.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(sender.getByText("See you there!", { exact: true })).toBeVisible();
      expect(await sender.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await sender.screenshot({ path: `screenshots/${info.project.name}/chat-conversation-${theme}.png`, animations: "disabled" });
    }
    await sender.setViewportSize({ width: 1440, height: 1000 });
    await sender.screenshot({ path: `screenshots/${info.project.name}/chat-conversation-desktop.png`, animations: "disabled" });
  } finally { await mia.close(); }
});

test("Chat sends encrypted photos and selfie replies to a message", async ({ browser, context }) => {
  const mia = await friend(browser);
  try {
    const recipient = await prepare(mia, "mia");
    const sender = await prepare(context, "leo");
    const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
    await sender.goto(`/dms?conversation=${conversationId}`);
    await recipient.goto(`/dms?conversation=${conversationId}`);

    const photo = sender.locator('input[type="file"][accept="image/*"]');
    await photo.setInputFiles({
      name: "chat-photo.png",
      mimeType: "image/png",
      buffer: await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url)),
    });
    await sender.getByRole("button", { name: "Send message", exact: true }).click();
    const received = recipient.getByRole("button", { name: "Open photo", exact: true }).first();
    await expect(received).toBeVisible();
    await expect.poll(() => received.locator("img").evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect.poll(async () => {
      const { messages } = await (await context.request.get(`${API}/conversations/${conversationId}/messages`)).json();
      return messages.some((message) => message.isEncrypted && message.encryptedPayload?.version === 2 && message.mediaKey);
    }).toBe(true);

    await received.click();
    const viewer = recipient.getByRole("dialog", { name: "Chat photo" });
    await expect(viewer.getByRole("img")).toHaveAttribute("src", /^blob:/);
    expect(await viewer.evaluate((dialog) => dialog.parentElement === document.body && dialog.clientWidth === innerWidth)).toBe(true);
    await viewer.getByRole("button", { name: "Zoom in" }).click();
    await expect(viewer.getByRole("button", { name: "Zoom out" })).toBeVisible();
    await recipient.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);

    const photoBubble = recipient.locator(".chat-bubble", { has: received });
    const box = await photoBubble.boundingBox();
    await recipient.mouse.move(box.x + 30, box.y + box.height / 2);
    await recipient.mouse.down();
    await recipient.waitForTimeout(500);
    await recipient.mouse.up();
    await recipient.getByRole("button", { name: "React with selfie", exact: true }).click();
    await recipient.getByRole("button", { name: "Take and send selfie", exact: true }).click();
    await expect(sender.getByText("Selfie reply to @leo", { exact: true })).toBeVisible();
    const images = sender.locator('button[aria-label="Open photo"]');
    await expect(images).toHaveCount(2);
    await expect.poll(() => images.last().locator("img").evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
  } finally { await mia.close(); }
});

test("Chat releases a late microphone grant and plays an encrypted voice message after retry", async ({ browser, context }) => {
  const mia = await friend(browser);
  try {
    const recipient = await prepare(mia, "mia");
    const sender = await prepare(context, "leo");
    const created = await context.request.post(`${API}/conversations`, { data: { username: "mia" } });
    const { conversationId } = await created.json();
    const chat = `/dms?conversation=${conversationId}`;
    await sender.goto(chat);
    await recipient.goto(chat);
    await sender.evaluate(() => {
      // Supply a silent stream for both permission attempts, without accessing hardware.
      const audio = new AudioContext();
      const original = () => {
        void audio.resume();
        const destination = audio.createMediaStreamDestination();
        const source = audio.createConstantSource();
        source.offset.value = 0;
        source.connect(destination);
        source.start();
        return destination.stream;
      };
      window.__delayedMic = { tracks: [], grant: null };
      const mic = window.__delayedMic;
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => {
        const stream = original();
        if (mic.grant) return stream;
        return new Promise((resolve) => {
          mic.grant = () => {
            mic.tracks.push(...stream.getTracks());
            const clone = stream.clone.bind(stream);
            stream.clone = () => {
              const copy = clone();
              mic.tracks.push(...copy.getTracks());
              return copy;
            };
            resolve(stream);
          };
        });
      } } });
    });
    const record = sender.getByRole("button", { name: "Record a voice message", exact: true });
    const back = sender.getByRole("button", { name: "Back to Chats" });
    await record.tap();
    await expect.poll(() => sender.evaluate(() => !!window.__delayedMic.grant)).toBe(true);
    await back.tap();
    await expect(back).toHaveCount(0);
    await sender.evaluate(() => window.__delayedMic.grant());
    await expect.poll(() => sender.evaluate(() => window.__delayedMic.tracks.map((track) => track.readyState))).toEqual(["ended", "ended"]);
    await sender.locator(`[data-conversation-id="${conversationId}"] > button`).first().tap();
    await expect(record).toBeEnabled();
    await record.tap();
    const meter = sender.locator(".recording-meter");
    await expect(meter).toBeVisible();
    await expect.poll(() => meter.evaluate((node) => node.style.getPropertyValue("--voice-level"))).not.toBe("");
    await sender.waitForTimeout(1250);
    let uploads = 0;
    await sender.route(`${API}/media`, (route) => {
      if (route.request().method() !== "POST" || uploads++ > 0) return route.continue();
      return route.fulfill({ status: 503, headers: { "access-control-allow-origin": WEB,
        "access-control-allow-credentials": "true" }, json: { error: "Try again" } });
    });
    await sender.getByRole("button", { name: "Send voice message", exact: true }).tap();
    const retry = sender.getByRole("button", { name: "Retry voice message" });
    await expect(retry).toBeVisible();
    await back.tap();
    await sender.locator(`[data-conversation-id="${conversationId}"] > button`).first().tap();
    await retry.tap();
    await expect(retry).toHaveCount(0);
    expect(uploads).toBe(2);
    const play = recipient.getByRole("button", { name: "Play voice message" });
    await expect(play).toBeVisible();
    await expect(recipient.getByRole("button", { name: "Voice clip" })).toHaveCount(0);
    let attempts = 0;
    await recipient.route(/\/media\/[^/]+$/, (route) => {
      if (route.request().method() !== "GET" || attempts++ > 0) return route.continue();
      return route.fulfill({ status: 503, headers: { "access-control-allow-origin": WEB,
        "access-control-allow-credentials": "true" }, json: { error: "Try again" } });
    });
    await play.click();
    await expect(recipient.getByText("Could not play")).toBeVisible();
    await play.click();
    const audio = recipient.locator(".chat-bubble audio");
    await expect(audio).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => audio.evaluate((node) => node.readyState)).toBeGreaterThanOrEqual(2);
    const speed = recipient.getByRole("button", { name: "Change playback speed" });
    await speed.click();
    await expect(audio).toHaveJSProperty("playbackRate", 1.5);
    expect(attempts).toBe(2);
  } finally { await mia.close(); }
});

test("Chat forwards an encrypted photo to a selected conversation", async ({ browser, context }) => {
  const mia = await friend(browser, "mia");
  const noah = await browser.newContext({
    baseURL: WEB,
    permissions: ["camera", "microphone"],
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.91" },
  });
  try {
    const sender = await prepare(context, "leo");
    const miaPage = await prepare(mia, "mia");
    const noahLogin = await noah.request.post(`${API}/auth/login`, { data: { email: email("noah"), password: PASSWORD } });
    expect(noahLogin.ok()).toBe(true);
    const noahPage = await prepare(noah, "noah");
    const sourceId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
    const targetId = (await (await context.request.post(`${API}/conversations`, { data: { username: "noah" } })).json()).conversationId;
    await sender.goto(`/dms?conversation=${sourceId}`);
    await miaPage.goto(`/dms?conversation=${sourceId}`);
    await noahPage.goto(`/dms?conversation=${targetId}`);

    await sender.locator('input[type="file"][accept="image/*"]').setInputFiles({
      name: "forward-source.png",
      mimeType: "image/png",
      buffer: await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url)),
    });
    await sender.getByRole("button", { name: "Send message", exact: true }).click();
    const sourcePhoto = sender.getByRole("button", { name: "Open photo", exact: true }).last();
    await expect(sourcePhoto).toBeVisible();
    const sourceBubble = sender.locator(".chat-bubble", { has: sourcePhoto }).last();
    const box = await sourceBubble.boundingBox();
    await sender.mouse.move(box.x + 30, box.y + box.height / 2);
    await sender.mouse.down();
    await sender.waitForTimeout(500);
    await sender.mouse.up();
    const actions = sender.locator("[data-message-actions]");
    await expect(actions).toBeVisible();
    await actions.getByRole("button", { name: "Forward", exact: true }).click();

    const forwardDialog = sender.getByRole("dialog", { name: "Forward message", exact: true });
    await forwardDialog.getByRole("radio", { name: /noah/i }).click();
    await forwardDialog.getByRole("button", { name: "Forward", exact: true }).click();
    const forwardedPhoto = noahPage.getByRole("button", { name: "Open photo", exact: true });
    await expect(forwardedPhoto).toBeVisible();
    await expect.poll(() => forwardedPhoto.locator("img").evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(noahPage.getByText("Forwarded from @leo", { exact: true })).toBeVisible();
  } finally {
    await mia.close();
    await noah.close();
  }
});

test("Meetups invite contacts, share attendee names, and export a calendar file", async ({ browser, context }) => {
  const mia = await friend(browser, "mia");
  const noah = await browser.newContext({
    baseURL: WEB,
    permissions: ["camera", "microphone"],
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.92" },
  });
  try {
    const sender = await prepare(context, "leo");
    const miaPage = await prepare(mia, "mia");
    const noahLogin = await noah.request.post(`${API}/auth/login`, { data: { email: email("noah"), password: PASSWORD } });
    expect(noahLogin.ok()).toBe(true);
    const noahPage = await prepare(noah, "noah");
    const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
    const meetupTitle = `Coffee ${Date.now()}`;
    await sender.addInitScript(() => {
      try { Object.defineProperty(navigator, "share", { configurable: true, value: undefined }); } catch {}
      try { Object.defineProperty(navigator, "canShare", { configurable: true, value: undefined }); } catch {}
    });
    await sender.goto(`/dms?conversation=${conversationId}`);
    await miaPage.goto(`/dms?conversation=${conversationId}`);
    await sender.getByRole("button", { name: "More message options", exact: true }).click();
    await sender.getByRole("button", { name: "Propose a meetup", exact: true }).click();
    await sender.getByLabel("What", { exact: true }).fill(meetupTitle);
    await sender.getByLabel("Where", { exact: true }).fill("Harbor Cafe");
    await sender.getByRole("checkbox", { name: "Invite @noah", exact: true }).check();
    await sender.getByRole("button", { name: "Send proposal", exact: true }).click();

    const goingButton = sender.getByRole("button", { name: "I'm in", exact: true });
    await expect(goingButton).toBeVisible();
    const downloadPromise = sender.waitForEvent("download");
    await sender.getByRole("button", { name: "Add to calendar", exact: true }).click();
    const calendarDownload = await downloadPromise;
    const calendarPath = await calendarDownload.path();
    expect(calendarPath).toBeTruthy();
    const calendar = await readFile(calendarPath, "utf8");
    expect(calendar).toContain("BEGIN:VCALENDAR");
    expect(calendar).toContain("SUMMARY:Coffee");
    expect(calendar).toContain("LOCATION:Harbor Cafe");
    expect(calendar).toMatch(/DTSTART:\d{8}T\d{6}Z/);
    expect(calendar).toContain("END:VCALENDAR");

    await noahPage.goto("/dms");
    await noahPage.getByRole("button", { name: new RegExp(`Meetup: ${meetupTitle}`) }).click();
    await noahPage.getByRole("button", { name: "I'm in", exact: true }).click();
    const senderAttendees = sender.getByText("Going:", { exact: false });
    await expect(senderAttendees).toContainText("@noah");

    await miaPage.goto("/dms");
    await miaPage.getByRole("button", { name: new RegExp(`Meetup: ${meetupTitle}`) }).click();
    await miaPage.getByRole("button", { name: "I'm in", exact: true }).click();
    await expect(senderAttendees).toContainText("@mia");
    const noahAttendees = noahPage.getByText("Going:", { exact: false });
    await expect(noahAttendees).toContainText("@mia");
    await expect(noahAttendees).toContainText("@noah");
  } finally {
    await mia.close();
    await noah.close();
  }
});

test("Chat shows typing live, sends one bubble per message and swipes to reply", async ({ browser, context }) => {
  const mia = await friend(browser);
  try {
    const recipient = await prepare(mia, "mia");
    const sender = await prepare(context, "leo");
    const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
    await sender.goto(`/dms?conversation=${conversationId}`);
    await recipient.goto(`/dms?conversation=${conversationId}`);
    const field = sender.getByRole("textbox", { name: "Message", exact: true });
    const header = recipient.locator(".chat-conversation-header");
    await expect(header.locator('[data-online="true"]')).toBeVisible();
    const restingHeight = (await header.boundingBox()).height;
    await field.pressSequentially("Hel");
    const recipientChat = recipient.getByRole("region", { name: "Conversation", exact: true });
    const typing = recipientChat.getByText("typing", { exact: true }).filter({ visible: true });
    await expect(typing).toBeVisible();
    expect((await header.boundingBox()).height).toBe(restingHeight);
    await field.fill("");
    await expect(typing).toHaveCount(0);

    await sender.evaluate(() => {
      window.__maxBubbles = 0;
      const tick = () => {
        const count = [...document.querySelectorAll(".chat-bubble p")].filter((node) => node.textContent === "Instant hello").length;
        window.__maxBubbles = Math.max(window.__maxBubbles, count);
        window.__bubbleFrame = requestAnimationFrame(tick);
      };
      tick();
    });
    await field.fill("Instant hello");
    await sender.getByRole("button", { name: "Send message", exact: true }).click();
    await expect(recipient.getByText("Instant hello", { exact: true })).toBeVisible();
    await expect(sender.getByRole("img", { name: /Sent|Delivered|Read/ }).first()).toBeVisible();
    await sender.waitForTimeout(600);
    expect(await sender.evaluate(() => { cancelAnimationFrame(window.__bubbleFrame); return window.__maxBubbles; })).toBe(1);

    const bubble = recipient.locator(".chat-bubble", { hasText: "Instant hello" });
    const box = await bubble.boundingBox();
    await recipient.mouse.move(box.x + 20, box.y + box.height / 2);
    await recipient.mouse.down();
    await recipient.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 });
    await expect.poll(() => bubble.evaluate((node) => node.style.transform)).toContain("translateX");
    await recipient.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 4 });
    await recipient.mouse.up();
    await expect(recipient.getByText(/Replying to @leo/)).toBeVisible();
    await expect.poll(() => bubble.evaluate((node) => node.style.transform)).toBe("");
    const shared = "https://example.test/coffee";
    await field.fill(shared);
    await sender.getByRole("button", { name: "Send message", exact: true }).click();
    await expect(recipientChat.getByText(shared, { exact: true })).toBeVisible();
    await recipient.getByRole("button", { name: "More message options" }).click();
    const links = recipient.getByRole("region", { name: "Shared links" });
    await expect(links.getByRole("link")).toHaveAttribute("href", shared);
  } finally { await mia.close(); }
});

test("Chat counts new messages while scrolled up and closes the message menu on outside tap", async ({ browser, context }) => {
  const mia = await friend(browser);
  try {
    const recipient = await prepare(mia, "mia");
    const reader = await prepare(context, "leo");
    const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
    const members = await database.conversationMember.findMany({ where: { conversationId }, select: { userId: true } });
    const start = Date.now() - 3_600_000;
    // Members only see history from their own joinedAt on, so backdate it with the messages.
    await database.conversationMember.updateMany({ where: { conversationId }, data: { joinedAt: new Date(start - 1000) } });
    await database.message.createMany({ data: Array.from({ length: 30 }, (_, index) => ({
      conversationId, senderId: members[index % 2].userId, text: `Earlier message ${index}`, isEncrypted: false, createdAt: new Date(start + index * 1000),
    })) });
    await reader.goto(`/dms?conversation=${conversationId}`);
    await recipient.goto(`/dms?conversation=${conversationId}`);
    await expect(reader.getByRole("region", { name: "Conversation", exact: true }).getByText("Earlier message 29", { exact: true })).toBeVisible();
    // A user scrolling up to earlier messages must stay there when the next one arrives.
    const scroller = reader.locator("div.overflow-y-auto", { has: reader.locator(".chat-bubble") }).first();
    await scroller.evaluate((node) => { node.scrollTop = 0; });
    await expect(reader.getByRole("button", { name: "Jump to latest message", exact: true })).toBeVisible();
    await recipient.getByRole("textbox", { name: "Message", exact: true }).fill("Fresh arrival");
    await recipient.getByRole("button", { name: "Send message", exact: true }).click();
    await expect(reader.getByRole("button", { name: "Jump to latest message, 1 new", exact: true })).toBeVisible();
    await reader.getByRole("button", { name: /Jump to latest message/ }).click();
    await expect(reader.getByText("Fresh arrival", { exact: true })).toBeInViewport();
    await expect(reader.getByRole("button", { name: /Jump to latest message/ })).toHaveCount(0);

    const bubble = reader.locator(".chat-bubble", { hasText: "Fresh arrival" });
    const box = await bubble.boundingBox();
    await reader.mouse.move(box.x + 20, box.y + box.height / 2);
    await reader.mouse.down();
    await expect(reader.getByRole("button", { name: "React ❤️", exact: true })).toBeVisible();
    await reader.mouse.up();
    await reader.getByRole("textbox", { name: "Message", exact: true }).click();
    await expect(reader.getByRole("button", { name: "React ❤️", exact: true })).toHaveCount(0);
  } finally { await mia.close(); }
});

test("Story reply sends directly and keeps its thumbnail after Story deletion", async ({ browser, context }, info) => {
  const mia = await friend(browser);
  await prepare(mia, "mia");
  const page = await prepare(context, "leo");
  const key = await uploadImage(mia);
  const response = await mia.request.post(`${API}/stories`, { data: { imageKey: key, visibility: "public" } });
  expect(response.status()).toBe(201);
  const storyId = (await response.json()).story.id;
  await page.goto(`/?story=${storyId}`);
  await page.getByPlaceholder("Reply to @mia...").fill("This is a reply with Story context");
  await page.getByRole("dialog", { name: "Stories from @mia" }).getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.getByText("This is a reply with Story context", { exact: true })).toBeVisible();
  const thumbnail = page.locator(`[data-story-id="${storyId}"] img`);
  await expect(thumbnail).toBeVisible();
  await expect.poll(() => thumbnail.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
  await mia.request.delete(`${API}/stories/${storyId}`);
  await page.reload();
  await expect(thumbnail).toBeVisible();
  await expect.poll(() => thumbnail.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
  await page.screenshot({ path: `screenshots/${info.project.name}/story-reply-context.png` });
  await mia.close();
});

test("Snap quick replies keep an encrypted thumbnail and identify the source in chat", async ({ browser, context }, info) => {
  const mia = await friend(browser);
  try {
    const sender = await prepare(mia, "mia");
    const page = await prepare(context, "leo");
    const response = await context.request.post(`${API}/conversations`, { data: { username: "mia" } });
    const conversation = (await response.json()).conversationId;
    await page.goto(`/dms?conversation=${conversation}`);
    await page.getByLabel("Message", { exact: true }).fill("An earlier draft");
    await page.getByRole("button", { name: "Back to Chats" }).click();
    await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: /Snaps/ }).click();
    await sender.goto("/snaps?camera=1&snapTo=leo");
    await sender.locator("#camera-file-picker").setInputFiles(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url).pathname);
    const [created] = await Promise.all([
      sender.waitForResponse((response) => response.url() === `${API}/snaps` && response.request().method() === "POST"),
      sender.getByRole("button", { name: "Send Snap", exact: true }).click(),
    ]);
    expect(created.status()).toBe(201);
    const { snapId } = await created.json();
    const homeScreenPrompt = page.getByRole("button", { name: "Got it", exact: true });
    if (await homeScreenPrompt.isVisible().catch(() => false)) await homeScreenPrompt.click();
    await page.getByRole("region", { name: "Received Snaps" }).getByRole("button", { name: /New Snap/ }).first().click();
    const snap = page.getByRole("dialog", { name: "Snap from @mia" });
    await expect(snap).toBeVisible();
    await snap.getByPlaceholder("Quick reply").fill("This is my Snap reply");
    await snap.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(page.getByLabel("Message", { exact: true })).toHaveValue("This is my Snap reply");
    await expect(page.getByText("Replying to Snap", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => history.state?.usr?.snapReply)).toBeUndefined();
    const swap = page.getByRole("button", { name: "Switch drafts", exact: true });
    await swap.click();
    await expect(page.getByLabel("Message", { exact: true })).toHaveValue("An earlier draft");
    await swap.click();
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    const conversationId = new URL(page.url()).searchParams.get("conversation");
    expect(conversationId).toBeTruthy();
    const preview = page.locator(`[data-snap-id="${snapId}"] img`);
    const replyCard = page.locator(`[data-snap-id="${snapId}"]`);
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(replyCard.getByText("Snap reply", { exact: true })).toBeVisible();
    await expect(replyCard).toContainText("@mia");
    await expect(page.getByRole("button", { name: "Voice clip" })).toHaveCount(0);
    await expect(page.getByText("This is my Snap reply", { exact: true })).toBeVisible();
    const messages = (await (await context.request.get(`${API}/conversations/${conversationId}/messages`)).json()).messages;
    const reply = messages.find((message) => message.mediaKey);
    expect(reply?.isEncrypted).toBe(true);
    expect(reply?.encryptedPayload?.version).toBe(2);
    expect(reply?.mediaKey).toBeTruthy();
    await page.screenshot({ path: `screenshots/${info.project.name}/snap-reply-context.png` });
  } finally {
    await mia.close();
  }
});

for (const type of ["audio", "video"]) {
  test(`${type} call reaches the Feed and records completed duration and notification`, async ({ browser, context }, info) => {
    test.skip(info.project.name !== "android", "Chromium provides fake media devices");
    const mia = await friend(browser);
    const recipient = await prepare(mia, "mia");
    const sender = await prepare(context, "leo");
    const result = await context.request.post(`${API}/conversations`, { data: { username: "mia" } });
    const conversationId = (await result.json()).conversationId;
    await sender.goto(`/dms?conversation=${conversationId}`);
    await recipient.goto("/");
    await expect.poll(() => sender.evaluate(async () => (await import("/src/lib/socket.ts")).getSocket().connected)).toBe(true);
    await expect.poll(() => recipient.evaluate(async () => (await import("/src/lib/socket.ts")).getSocket().connected)).toBe(true);
    await sender.evaluate(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    });
    await sender.getByRole("button", { name: `Start ${type} call` }).click();
    await expect(sender.getByRole("dialog", { name: `${type} call`, exact: true }), await sender.locator("body").innerText()).toBeVisible({ timeout: 15_000 });
    await expect(recipient.getByRole("dialog", { name: "Incoming call" })).toBeVisible();
    await expect(recipient.getByText(`Incoming ${type} call`, { exact: true })).toBeVisible();
    await expect.poll(async () => {
      const response = await mia.request.get(`${API}/notifications`);
      return (await response.json()).notifications.some((item) => item.type === "call" && item.conversationId === conversationId);
    }).toBe(true);
    await recipient.getByRole("button", { name: "Answer", exact: true }).click();
    await expect(recipient.getByRole("dialog", { name: `${type} call`, exact: true })).toBeVisible();
    if (type === "video") {
      await expect(sender.getByLabel("Your camera preview", { exact: true })).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
      await expect(recipient.getByLabel("Your camera preview", { exact: true })).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
      await expect(sender.getByLabel("Participant camera", { exact: true })).toHaveCSS("transform", "none");
      await sender.getByRole("button", { name: "Camera off", exact: true }).click();
      await expect(sender.getByLabel("Your camera preview", { exact: true })).toHaveCount(0);
      await sender.getByRole("button", { name: "Camera on", exact: true }).click();
      await expect(sender.getByLabel("Your camera preview", { exact: true })).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
    }
    await recipient.waitForTimeout(1200);
    await recipient.getByLabel("End call", { exact: true }).click();
    await expect(sender.getByRole("dialog", { name: `${type} call`, exact: true })).not.toBeVisible();
    await expect.poll(async () => {
      const rows = (await (await context.request.get(`${API}/conversations/${conversationId}/messages`)).json()).messages;
      const calls = rows.filter((row) => row.callId).map((row) => JSON.parse(row.text));
      return calls.some((call) => call.callType === type && call.status === "completed" && call.durationSeconds >= 1);
    }).toBe(true);
    await expect(sender.getByText(/Duration/).last()).toBeVisible();
    await sender.screenshot({ path: `screenshots/${info.project.name}/${type}-call-history.png` });
    await mia.close();
  });
}

test("camera preview needs no microphone and a released shutter ignores a late grant", async ({ context }, info) => {
  test.skip(info.project.name === "iphone" && process.platform !== "darwin", "Synthetic capture needs macOS WebKit");
  const page = await prepare(context, "leo");
  await page.evaluate(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    // A slow lens list must not block shooting.
    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", { value: () => new Promise(() => {}) });
    window.__mic = { requests: 0, grant: null, tracks: [] };
    const mic = window.__mic;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async (constraints) => {
      if (!constraints.audio) return original(constraints);
      if (++mic.requests > 1) throw new DOMException("Test microphone denied", "NotAllowedError");
      return new Promise((resolve) => {
        mic.grant = async () => {
          const stream = await original({ audio: true });
          mic.tracks.push(...stream.getTracks());
          const clone = stream.clone.bind(stream);
          stream.clone = () => {
            const copy = clone();
            mic.tracks.push(...copy.getTracks());
            return copy;
          };
          resolve(stream);
        };
      });
    } });
  });
  const open = page.getByRole("button", { name: "Open camera", exact: true });
  const shutter = page.getByRole("button", { name: "Take photo, or hold to record video", exact: true });
  await open.tap();
  await expect(shutter).toBeEnabled();
  expect(await page.evaluate(() => window.__mic.requests)).toBe(0);
  await shutter.hover();
  await page.mouse.down();
  await expect.poll(() => page.evaluate(() => window.__mic.requests)).toBe(1);
  await page.mouse.up();
  await page.getByRole("button", { name: "Close camera", exact: true }).tap();
  await page.evaluate(() => window.__mic.grant());
  await expect.poll(() => page.evaluate(() => window.__mic.tracks.map((track) => track.readyState))).toEqual(["ended", "ended"]);
  await open.tap();
  await expect(shutter).toBeEnabled();
  await shutter.hover();
  await page.mouse.down();
  await expect(page.getByText(/Recording without sound/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Recording video" })).toBeVisible();
  await page.waitForTimeout(1100);
  await page.mouse.up();
  await expect(page.getByLabel("Video preview")).toBeVisible();
  await page.getByRole("button", { name: "Retake", exact: true }).tap();
  await shutter.tap();
  await expect(page.getByAltText("Photo preview")).toBeVisible();
  expect(await page.evaluate(() => window.__mic.requests)).toBe(2);
});

for (const facing of ["environment", "user"]) {
  test(`${facing} camera mirrors its preview, photo pixels and recorded video pixels`, async ({ context }, info) => {
    test.skip(info.project.name === "iphone" && process.platform !== "darwin", "Synthetic capture needs macOS WebKit");
    const page = await prepare(context, "leo");
    await page.getByRole("button", { name: "Open camera", exact: true }).click();
    const shutter = page.getByRole("button", { name: "Take photo, or hold to record video", exact: true });
    await expect(shutter).toBeEnabled();
    if (facing === "user") {
      await page.getByRole("button", { name: "Switch to front camera", exact: true }).click();
      await expect(shutter).toBeEnabled();
    }
    const preview = page.getByLabel("Camera preview", { exact: true });
    const viewRatio = await preview.evaluate((video) => video.parentElement.clientWidth / video.parentElement.clientHeight);
    await expect(preview).toHaveCSS("transform", facing === "user" ? "matrix(-1, 0, 0, 1, 0, 0)" : "matrix(1, 0, 0, 1, 0, 0)");
    await shutter.click();
    const photo = page.getByRole("img", { name: "Photo preview", exact: true });
    await expect(photo).toBeVisible();
    await expect.poll(() => photo.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
    expect(await photo.evaluate((img) => img.naturalWidth / img.naturalHeight)).toBeCloseTo(viewRatio, 2);
    const checkPixels = (media) => {
      const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 240;
      const paint = canvas.getContext("2d"); paint.drawImage(media, 0, 0, 320, 240);
      return [Array.from(paint.getImageData(80, 120, 1, 1).data), Array.from(paint.getImageData(240, 120, 1, 1).data)];
    };
    const [left, right] = await photo.evaluate(checkPixels);
    const [leftPrimary, rightPrimary] = facing === "user" ? [left, right] : [right, left];
    expect(leftPrimary[2]).toBeGreaterThan(200); expect(leftPrimary[0]).toBeLessThan(50);
    expect(rightPrimary[0]).toBeGreaterThan(200); expect(rightPrimary[2]).toBeLessThan(50);
    {
      await page.getByRole("button", { name: "Retake", exact: true }).click();
      await expect(shutter).toBeEnabled();
      if (facing === "user") {
        await page.getByRole("button", { name: "Switch to front camera", exact: true }).click();
        await expect(shutter).toBeEnabled();
      }
      await shutter.hover(); await page.mouse.down();
      await expect(page.getByRole("button", { name: "Recording video", exact: true })).toBeVisible();
      const startedAt = Date.now();
      await expect.poll(() => Date.now() - startedAt).toBeGreaterThan(1200);
      await page.mouse.up();
      const clip = page.locator("video[src^='blob:']");
      await expect(clip).toBeVisible();
      await expect.poll(() => clip.evaluate((video) => video.readyState)).toBeGreaterThanOrEqual(2);
      expect(await clip.evaluate((video) => video.videoWidth / video.videoHeight)).toBeCloseTo(viewRatio, 2);
      const [videoLeft, videoRight] = await clip.evaluate(checkPixels);
      const [videoLeftPrimary, videoRightPrimary] = facing === "user" ? [videoLeft, videoRight] : [videoRight, videoLeft];
      expect(videoLeftPrimary[2]).toBeGreaterThan(180); expect(videoLeftPrimary[0]).toBeLessThan(70);
      expect(videoRightPrimary[0]).toBeGreaterThan(180); expect(videoRightPrimary[2]).toBeLessThan(70);
    }
  });
}

for (const swapped of [false, true]) {
  test(`dual camera captures both live views in photo and video, swapped=${swapped}`, async ({ context }, info) => {
    test.skip(info.project.name === "iphone" && process.platform !== "darwin", "Synthetic capture needs macOS WebKit");
    const page = await prepare(context, "leo");
    await page.getByRole("button", { name: "Open camera", exact: true }).click();
    const shutter = page.getByRole("button", { name: "Take photo, or hold to record video", exact: true });
    async function enableDual() {
      await expect(shutter).toBeEnabled();
      await page.getByRole("button", { name: "Dual camera", exact: true }).click();
      await expect(shutter).toBeEnabled();
      await expect(page.getByLabel("Second camera preview", { exact: true })).toHaveJSProperty("readyState", 4);
      if (swapped) {
        const requests = await page.evaluate(() => window.__cameraRequests);
        await page.getByRole("button", { name: "Swap dual camera views", exact: true }).click();
        expect(await page.evaluate(() => window.__cameraRequests)).toBe(requests);
      }
    }
    const pixels = (source) => {
      const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 240;
      const paint = canvas.getContext("2d"); paint.drawImage(source, 0, 0, 320, 240);
      return [Array.from(paint.getImageData(64, 48, 1, 1).data), Array.from(paint.getImageData(243, 176, 1, 1).data)];
    };
    function checkColors([main, inset]) {
      expect(main[swapped ? 2 : 0]).toBeGreaterThan(180);
      expect(main[swapped ? 0 : 2]).toBeLessThan(70);
      expect(inset[swapped ? 0 : 2]).toBeGreaterThan(180);
      expect(inset[swapped ? 2 : 0]).toBeLessThan(70);
    }
    await enableDual();
    await page.screenshot({ path: `screenshots/${info.project.name}/dual-camera-${swapped}.png`, animations: "disabled" });
    const inset = await page.getByRole("button", { name: "Swap dual camera views", exact: true }).boundingBox();
    expect(inset.width).toBeGreaterThan(40);
    expect(inset.x + inset.width).toBeLessThanOrEqual(page.viewportSize().width);
    expect(inset.width / inset.height).toBeCloseTo(0.75, 1);
    const mobileSize = page.viewportSize();
    await page.setViewportSize({ width: 1440, height: 1000 });
    const desktopInset = await page.getByRole("button", { name: "Swap dual camera views", exact: true }).boundingBox();
    expect(desktopInset.width / desktopInset.height).toBeCloseTo(0.75, 1);
    await page.screenshot({ path: `screenshots/${info.project.name}/dual-camera-desktop-${swapped}.png`, animations: "disabled" });
    await page.setViewportSize(mobileSize);
    await page.evaluate(() => { window.__dualTracks = [...document.querySelectorAll("video")].flatMap((video) => video.srcObject?.getTracks() ?? []); });
    await shutter.click();
    const photo = page.getByRole("img", { name: "Photo preview", exact: true });
    await expect.poll(() => photo.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
    checkColors(await photo.evaluate(pixels));
    expect(await page.evaluate(() => window.__dualTracks.length >= 2 && window.__dualTracks.every((track) => track.readyState === "ended"))).toBe(true);
    await page.getByRole("button", { name: "Retake", exact: true }).click();
    await enableDual();
    await shutter.hover(); await page.mouse.down();
    await expect(page.getByRole("button", { name: "Recording video", exact: true })).toBeVisible();
    const cameraRequests = await page.evaluate(() => window.__cameraRequests);
    await page.getByRole("button", { name: "Swap dual camera views", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__cameraRequests)).toBe(cameraRequests);
    const started = Date.now();
    await expect.poll(() => Date.now() - started).toBeGreaterThan(1200);
    await page.mouse.up();
    const clip = page.locator("video[src^='blob:']");
    await expect.poll(() => clip.evaluate((video) => video.readyState)).toBeGreaterThanOrEqual(2);
    checkColors(await clip.evaluate(pixels));
  });
}

test("dual camera failure restores the single camera", async ({ context }, info) => {
  test.skip(info.project.name === "iphone" && process.platform !== "darwin", "Synthetic capture needs macOS WebKit");
  const page = await prepare(context, "leo");
  await page.evaluate(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: (constraints) => {
      if (constraints.video?.facingMode?.exact) return Promise.reject(new DOMException("Camera busy", "NotReadableError"));
      return original(constraints);
    } });
  });
  await page.getByRole("button", { name: "Open camera", exact: true }).click();
  const shutter = page.getByRole("button", { name: "Take photo, or hold to record video", exact: true });
  await expect(shutter).toBeEnabled();
  await page.getByRole("button", { name: "Dual camera", exact: true }).click();
  await expect(page.getByText("This device or browser cannot use both cameras at once.", { exact: true })).toBeVisible();
  await expect(shutter).toBeEnabled();
  await expect(page.getByRole("button", { name: "Dual camera", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByLabel("Second camera preview", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Close camera", exact: true }).click();
});

test("mirrored security scanner still verifies an unchanged QR payload", async ({ browser, context }, info) => {
  test.skip(info.project.name !== "android", "Requires synthetic canvas media streams");
  const mia = await friend(browser);
  try {
    await prepare(mia, "mia");
    const page = await prepare(context, "leo");
    const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
    await page.goto(`/dms?conversation=${conversationId}`);
    await page.getByRole("button", { name: "Security code", exact: true }).click();
    const qr = page.getByRole("img", { name: "Security code QR", exact: true });
    await expect(qr).toBeVisible();
    const source = await qr.getAttribute("src");
    await page.getByRole("button", { name: "Scan their QR code", exact: true }).click();
    const scanner = page.getByLabel("QR camera preview", { exact: true });
    await expect(scanner).toHaveCSS("transform", "none");
    await expect.poll(() => scanner.evaluate((video) => video.readyState)).toBeGreaterThanOrEqual(2);
    const decoded = await page.evaluate(async (source) => {
      const image = new Image(); image.src = source; await image.decode();
      const canvas = window.__testCameraCanvas;
      const paint = canvas.getContext("2d");
      paint.fillStyle = "white"; paint.fillRect(0, 0, canvas.width, canvas.height);
      paint.drawImage(image, 40, 0, 240, 240);
      const { default: jsQR } = await import("/node_modules/.vite/deps/jsqr.js");
      const pixels = paint.getImageData(0, 0, canvas.width, canvas.height);
      const redraw = () => {
        paint.drawImage(image, 40, 0, 240, 240);
        requestAnimationFrame(redraw);
      };
      redraw();
      return jsQR(pixels.data, pixels.width, pixels.height)?.data ?? null;
    }, source);
    expect(decoded).not.toBeNull();
    await expect(page.getByRole("button", { name: "Remove verification", exact: true })).toBeVisible();
    await expect(scanner).toHaveCount(0);
  } finally {
    await mia.close();
  }
});

test("A saved call ID cannot overwrite earlier call history", async ({ context }) => {
  const page = await prepare(context, "leo");
  const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
  const conversation = await database.conversation.findUnique({ where: { id: conversationId }, include: { members: { include: { user: true } } } });
  const callId = crypto.randomUUID();
  const text = JSON.stringify({ type: "call", callType: "audio", status: "completed", durationSeconds: 42 });
  const message = await database.message.create({ data: { callId, conversationId, senderId: conversation.members.find((member) => member.user.username === "mia").userId, text } });
  const result = await page.evaluate(async ({ callId, conversationId }) => {
    const { getSocket } = await import("/src/lib/socket.ts");
    return new Promise((resolve) => getSocket().timeout(5000).emit("call:start", { callId, conversationId, callType: "audio" }, (error, response) => resolve(error ? { error: error.message } : response)));
  }, { callId, conversationId });
  expect(result).toEqual({ ok: false, error: "Call ID has already been used" });
  expect((await database.message.findUnique({ where: { id: message.id } })).text).toBe(text);
});

test("Declined and unanswered calls appear in history", async ({ browser, context }, info) => {
  test.skip(info.project.name !== "android", "Requires fake media devices");
  const mia = await friend(browser);
  const recipient = await prepare(mia, "mia");
  const sender = await prepare(context, "leo");
  const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
  await sender.goto(`/dms?conversation=${conversationId}`);
  await recipient.goto("/");
  await sender.getByRole("button", { name: "Start audio call" }).click();
  await expect(sender.getByRole("dialog", { name: "audio call", exact: true }), await sender.locator("body").innerText()).toBeVisible();
  await recipient.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(sender.getByText("Declined call", { exact: true }).last()).toBeVisible();
  const dismiss = sender.getByRole("alertdialog").getByRole("button", { name: "Close", exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
  await sender.getByRole("button", { name: "Start video call" }).click();
  await expect(recipient.getByRole("dialog", { name: "Incoming call" })).toBeVisible();
  await sender.getByLabel("End call", { exact: true }).click();
  await expect(sender.getByText("Missed call", { exact: true }).last()).toBeVisible();
  await expect(recipient.getByRole("dialog", { name: "Incoming call" })).not.toBeVisible();
  await mia.close();
});

test("Unanswered call expires automatically and clears incoming notification", async ({ browser, context }, info) => {
  test.skip(info.project.name !== "android", "Uses synthetic Chromium media streams");
  const mia = await friend(browser);
  const recipient = await prepare(mia, "mia");
  const sender = await prepare(context, "leo");
  const conversationId = (await (await context.request.post(`${API}/conversations`, { data: { username: "mia" } })).json()).conversationId;
  await sender.goto(`/dms?conversation=${conversationId}`);
  await recipient.goto("/");
  await sender.getByRole("button", { name: "Start audio call" }).click();
  await expect(recipient.getByRole("dialog", { name: "Incoming call" })).toBeVisible();
  await expect(recipient.getByRole("dialog", { name: "Incoming call" })).not.toBeVisible({ timeout: 50_000 });
  await expect(sender.getByRole("dialog", { name: "audio call", exact: true })).not.toBeVisible();
  const messages = (await (await context.request.get(`${API}/conversations/${conversationId}/messages`)).json()).messages;
  const latest = messages.filter((message) => message.callId).at(-1);
  await expect.poll(async () => {
    const message = await database.message.findUnique({ where: { id: latest.id } });
    return JSON.parse(message.text).status;
  }).toBe("missed");
  await mia.close();
});

test("Moments wait for the shared drop, then unlock friends after posting", async ({ browser, context }, info) => {
  const mia = await friend(browser);
  const miaPage = await prepare(mia, "mia");
  const page = await prepare(context, "leo");
  const today = new Date().toISOString().slice(0, 10);
  const moment = await database.moment.upsert({ where: { day: today }, create: { day: today, startsAt: new Date(Date.now() + 10 * 60_000) }, update: { startsAt: new Date(Date.now() + 10 * 60_000) } });
  const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
  const miaUser = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  await database.momentPost.deleteMany({ where: { momentId: moment.id } });
  const imageKey = await uploadImage(mia);
  const miaPost = await database.momentPost.create({ data: { momentId: moment.id, userId: miaUser.id, imageKey } });
  expect((await context.request.post(`${API}/moments/posts/${miaPost.id}/reactions`, { data: { emoji: "🔥" } })).status()).toBe(404);
  expect((await (await context.request.get(`${API}/moments/today/feed`)).json()).posts).toHaveLength(0);
  const ownKey = await uploadImage(context);
  expect((await context.request.post(`${API}/moments/today/post`, { data: { imageKey: ownKey } })).status()).toBe(409);
  await page.goto("/");
  const waitingMoment = page.getByRole("button", { name: "Today's Moment is waiting", exact: true });
  await expect(waitingMoment).toBeVisible();
  await expect(waitingMoment).toBeDisabled();
  await expect(page.getByRole("button", { name: "Create Today's Moment" })).toHaveCount(0);
  await database.moment.update({ where: { id: moment.id }, data: { startsAt: new Date(Date.now() - 60_000) } });
  await page.reload();
  await page.getByRole("button", { name: "Create Today's Moment" }).click();
  await expect(page.getByRole("button", { name: "Close camera", exact: true })).toBeVisible();
  await page.locator("#camera-file-picker").setInputFiles({
    name: "daily-moment.png", mimeType: "image/png",
    buffer: await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url)),
  });
  await page.getByRole("button", { name: "Share Moment", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Today's Moment" })).toBeVisible();
  const postedSummary = await (await context.request.get(`${API}/moments/today`)).json();
  expect(postedSummary.myPost.early).toBeUndefined();
  await page.getByRole("button", { name: "Open Today's Moment" }).click();
  await page.getByRole("button", { name: "Next Moment" }).click();
  await page.getByRole("button", { name: "React 🔥", exact: true }).click();
  await expect(page.getByLabel("Moment reactions")).toContainText("@leo 🔥");
  await page.getByRole("button", { name: "React 😂", exact: true }).click();
  await expect(page.getByLabel("Moment reactions")).toContainText("@leo 😂");
  await expect(page.getByLabel("Moment reactions")).not.toContainText("@leo 🔥");
  await miaPage.goto("/");
  await miaPage.reload();
  await miaPage.getByRole("button", { name: "Open Today's Moment" }).click();
  await expect(miaPage.getByLabel("Moment reactions")).toContainText("@leo 😂");
  await page.screenshot({ path: `screenshots/${info.project.name}/moment-reactions.png` });
  await page.getByRole("button", { name: "React 😂", exact: true }).click();
  await expect(page.getByLabel("Moment reactions")).not.toContainText("@leo 😂");
  expect((await context.request.post(`${API}/moments/posts/${miaPost.id}/reactions`, { data: { emoji: "invalid" } })).status()).toBe(400);
  await mia.close();
});

test("Music suggestion selection and corrections keep all service links accurate", async ({ context }, info) => {
  await context.request.post(`${API}/users/me/update-notice/acknowledge`);
  const page = await context.newPage();
  const corsHeaders = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" };
  await page.route(/\/music\/search\?/, (route) => route.fulfill({ headers: corsHeaders, json: { tracks: [
    { id: "1", title: "One More Time", artist: "Daft Punk", appleUrl: "https://music.apple.com/us/album/one-more-time/1" },
  ] } }));
  await page.route("**/music/links", (route) => route.fulfill({ headers: corsHeaders, json: { links: {
    spotify: "https://open.spotify.com/track/one", apple_music: "https://music.apple.com/us/album/one-more-time/1", soundcloud: "https://soundcloud.com/daft-punk/one-more-time",
  } } }));
  await page.goto("/u/leo");
  await expect(page.getByText("Music", { exact: true })).toBeVisible();
  await page.screenshot({ path: `screenshots/${info.project.name}/profile-music-collapsed.png`, animations: "disabled" });
  await page.getByText("Music", { exact: true }).click();
  const panel = page.getByRole("region", { name: "Now playing", exact: true });
  await panel.getByRole("button", { name: /Share|Edit/, exact: true }).click();
  await page.getByRole("textbox", { name: "Track title", exact: true }).fill("One More");
  await page.getByRole("option", { name: "One More Time Daft Punk" }).click();
  await expect(page.getByRole("textbox", { name: "Artist", exact: true })).toHaveValue("Daft Punk");
  await expect(page.getByRole("textbox", { name: "Preferred service link", exact: true })).toHaveValue("https://open.spotify.com/track/one");
  await page.getByRole("textbox", { name: "Track title", exact: true }).fill("Corrected Song");
  await expect(page.getByRole("textbox", { name: "Preferred service link", exact: true })).toHaveValue(/search.*Corrected/);
  await page.getByRole("textbox", { name: "Artist", exact: true }).fill("Corrected Artist");
  await expect(page.getByRole("textbox", { name: "Preferred service link", exact: true })).toHaveValue(/Corrected%20Artist.*Corrected%20Song/);
  await panel.getByRole("button", { name: "Share track" }).click();
  await expect(panel.getByRole("link", { name: "Spotify", exact: true })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Apple Music", exact: true })).toBeVisible();
  await expect(panel.getByRole("link", { name: "SoundCloud", exact: true })).toHaveCount(0);
  await page.screenshot({ path: `screenshots/${info.project.name}/music-correction.png` });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.locator("body").evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
