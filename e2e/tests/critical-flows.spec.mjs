import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { API, PASSWORD, email } from "../seed.mjs";
import { fileURLToPath } from "node:url";
import { testDatabaseUrl, WEB } from "../testEnvironment.mjs";
import { PrismaClient } from "../../apps/api/node_modules/@prisma/client/default.js";
import { expectTappable, withKeyboard } from "../mobileViewport.mjs";

test.use({ actionTimeout: 12_000 });

const image = fileURLToPath(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url));
const problem = {
  status: 503,
  headers: { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" },
  json: { error: "Try again in a moment" },
};

test.beforeEach(async ({ context }, info) => {
  // Independent browser scenarios should not share the API's per-IP request budget.
  const address = createHash("sha256").update(info.testId).digest();
  await context.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${address[0]}.${address[1]}` });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.origin === API || url.origin === WEB ? route.continue() : route.abort();
  });
  await context.request.post(`${API}/users/me/update-notice/acknowledge`);
});

// Development serves source modules. This regression needs the production
// worker and its generated, content-addressed dependency list.
test("a fresh installation can show the login page offline after one visit", async ({ browser }) => {
  test.skip(!process.env.CI && process.env.E2E_USE_EXTERNAL_SERVERS !== "1", "Requires the built web app");
  // newContext inherits the test account unless storage is explicitly empty.
  const fresh = await browser.newContext({
    baseURL: WEB, serviceWorkers: "allow", storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await fresh.newPage();
    const session = page.waitForResponse((response) =>
      response.url() === `${API}/auth/me` && response.request().method() === "GET"
    );
    await page.goto("/login");
    expect((await session).status()).toBe(401);
    const title = page.getByRole("heading", { name: "Log in", exact: true });
    await expect(title).toBeVisible();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true);
    const files = await page.evaluate(async () => {
      const cacheNames = (await caches.keys()).filter((name) => name.startsWith("intouch-shell-"));
      const urls = (await Promise.all(cacheNames.map(async (name) => (await caches.open(name)).keys())))
        .flat().map((request) => new URL(request.url));
      const entry = document.querySelector("script[type=module][src]").src;
      return {
        hasEntry: urls.some((url) => url.href === entry),
        hasLogin: urls.some((url) => url.pathname.startsWith("/assets/LoginPage-")),
        hasLanding: urls.some((url) => url.pathname.startsWith("/assets/LandingPage-")),
        hasStyle: urls.some((url) => url.pathname.endsWith(".css")),
        onlyStatic: urls.every((url) => url.origin === location.origin && (
          url.pathname.startsWith("/assets/") || url.pathname.startsWith("/fonts/") ||
          ["/index.html", "/manifest.webmanifest", "/apple-touch-icon.png", "/icon.svg"].includes(url.pathname)
        )),
      };
    });
    expect(files).toEqual({ hasEntry: true, hasLogin: true, hasLanding: true, hasStyle: true, onlyStatic: true });
    await fresh.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(title).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Email or username", exact: true })).toBeVisible();
  } finally {
    await fresh.close();
  }
});

test("public registration, first follow and chat start recover from failed responses", async ({ browser, browserName }) => {
  const guest = await browser.newContext({
    baseURL: WEB, serviceWorkers: "block", storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await guest.newPage();
    const username = `qa${browserName}${Date.now().toString(36)}`;
    let signups = 0;
    await page.route(`${API}/auth/register`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const signup = route.request().postDataJSON();
      expect(signup).not.toHaveProperty("inviteCode");
      if (++signups === 1) return route.fulfill(problem);
      return route.continue({ postData: { ...signup, joinedByInvitation: true } });
    });

    await page.goto("/register");
    await page.getByLabel("Email", { exact: true }).fill(email(username));
    await page.getByLabel("Username", { exact: true }).fill(username);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await expect(page.getByPlaceholder("Invitation code")).toHaveCount(0);
    await page.getByRole("checkbox", { name: /accept the community rules/i }).check();
    const submit = page.getByRole("button", { name: "Create account" });
    await submit.evaluate((button) => {
      const form = button.form;
      form.requestSubmit(button);
      form.requestSubmit(button);
    });
    await expect(page.getByRole("alert")).toContainText("Try again in a moment");
    expect(signups).toBe(1);
    await expect(page.getByLabel("Username", { exact: true })).toHaveValue(username);
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue(PASSWORD);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page).toHaveURL(`${WEB}/`);
    expect(signups).toBe(2);

    await guest.request.post(`${API}/users/me/update-notice/acknowledge`);
    const status = await guest.request.get(`${API}/auth/me`);
    expect((await status.json()).user.joinedByInvitation).toBe(false);
    await page.goto(`/u/${username}`);
    await expect(page.getByRole("heading", { name: `@${username}`, exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "Joined by invitation" })).toHaveCount(0);
    await page.goto("/u/mia");
    const profileName = page.getByRole("heading", { name: "@mia", exact: true });
    await expect(profileName.locator("..").getByRole("img", { name: "Joined by invitation" })).toBeVisible();
    let followAttempts = 0;
    await page.route(`${API}/users/mia/follow`, (route) => {
      if (route.request().method() !== "POST") return route.continue();
      return ++followAttempts === 1 ? route.fulfill(problem) : route.continue();
    });
    const follow = page.getByRole("button", { name: "Follow", exact: true });
    await follow.click();
    await expect(page.getByRole("alert")).toContainText("Try again in a moment");
    await follow.click();
    await expect(page.getByRole("button", { name: "Unfollow", exact: true })).toBeVisible();
    const following = await guest.request.get(`${API}/users/${username}/following`);
    expect((await following.json()).users.map((person) => person.username)).toEqual(["mia"]);

    let chatAttempts = 0;
    let conversationId;
    await page.route(`${API}/conversations`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      if (++chatAttempts !== 1) return route.continue();
      const responses = await Promise.all([route.fetch(), route.fetch()]);
      expect(responses.map((response) => response.status()).sort()).toEqual([200, 201]);
      const ids = await Promise.all(responses.map(async (response) => (await response.json()).conversationId));
      expect(ids[0]).toBe(ids[1]);
      conversationId = ids[0];
      return route.fulfill(problem);
    });
    await page.goto("/dms");
    await page.getByRole("button", { name: "New chat" }).click();
    const search = page.getByRole("combobox");
    await search.fill("mia");
    await page.getByRole("option", { name: /mia/i }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not open" })).toBeVisible();
    await expect(search).toHaveValue("mia");
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    const list = await guest.request.get(`${API}/conversations`);
    expect((await list.json()).conversations.map(({ id }) => id)).toEqual([conversationId]);
    expect(chatAttempts).toBe(2);
  } finally {
    await guest.close();
  }
});

test.describe("Drafts", () => {
  // Each browser context creates a new device key. Keep the sender's slots for the delivery tests.
  test.use({ storageState: ".auth/ivy.json" });

  test("post editor restores a dismissed draft, recovers from failure and accepts one retry", async ({ page, context, browserName }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    const caption = `Morning walk\n${browserName} ${Date.now()}`;
    let submissions = 0;
    let uploaded = 0;
    let postId;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url() === `${API}/media`) uploaded++;
    });
    await page.route(`${API}/posts`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      if (++submissions === 1) return route.fulfill(problem);
      const saved = await route.fetch();
      postId = (await saved.json()).post.id;
      await route.fulfill({ response: saved });
    });

    await page.goto("/");
    const trigger = page.getByRole("button", { name: "Write a post", exact: true });
    const dialog = page.getByRole("dialog", { name: "New post" });
    const draft = dialog.getByRole("textbox", { name: "Write a post" });
    await trigger.focus();
    await trigger.press("Enter");
    await expect(draft).toBeFocused();
    await draft.fill(caption);
    const upright = page.viewportSize();
    await page.setViewportSize({ width: 640, height: 304 });
    await withKeyboard(page, draft, async () => {
      await expectTappable(dialog.getByLabel("Who can see this"));
      for (const name of ["Close", "Add poll", "Add photo or video", "Open music", "Post"]) {
        await expectTappable(dialog.getByRole("button", { name, exact: true }));
      }
    }, { keyboardHeight: 178, offset: 24 });
    await page.setViewportSize(upright);
    await expect(draft).toHaveValue(caption);
    await dialog.locator('input[type="file"]').setInputFiles(image);
    await expect(dialog.getByRole("img", { name: "Post preview" })).toBeVisible();
    await dialog.getByLabel("Who can see this").selectOption("close_friends");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("data-marked", "true");
    await trigger.click();
    await expect(draft).toHaveValue(caption);
    await expect(dialog.getByLabel("Who can see this")).toHaveValue("close_friends");
    await expect(dialog.getByRole("img", { name: "Post preview" })).toBeVisible();
    await dialog.getByLabel("Who can see this").selectOption("public");
    await dialog.getByRole("button", { name: "Post", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("Try again in a moment");
    await expect(draft).toHaveValue(caption);
    await expect(dialog.getByRole("img", { name: "Post preview" })).toBeVisible();
    try {
      await dialog.getByRole("button", { name: "Retry", exact: true }).evaluate((button) => {
        button.click();
        button.click();
      });
      await expect(dialog).toHaveCount(0);
      const post = page.locator("article").filter({ hasText: caption });
      await expect(post).toHaveCount(1);
      expect(submissions).toBe(2);
      expect(uploaded).toBe(1);
      // Leave room for two caption lines and the raised camera on compact phones.
      const actions = post.locator(".feed-card-action");
      const camera = page.locator(".mobile-dock-surface .dock-camera");
      for (const viewport of [{ width: 375, height: 627 }, { width: 320, height: 568 }, upright]) {
        await page.setViewportSize(viewport);
        await expect.poll(async () => {
          const top = (await camera.boundingBox())?.y ?? 0;
          const buttons = await actions.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
          return buttons.length >= 2 && buttons.every(({ bottom, height, width }) => bottom + 5 <= top && height >= 44 && width >= 44);
        }, { message: `Post actions clear the camera at ${viewport.width}×${viewport.height}` }).toBe(true);
      }
      // In shorter windows the photo keeps its aspect ratio. A scroll reveals every action.
      await page.setViewportSize({ width: 320, height: 480 });
      const photo = await post.locator(".feed-image-frame").boundingBox();
      expect(photo.height).toBeCloseTo(photo.width * 0.75, 0);
      await actions.first().evaluate((node) => node.scrollIntoView({ block: "end", behavior: "instant" }));
      for (const action of await actions.all()) await expectTappable(action);
      await page.setViewportSize(upright);
      await post.getByRole("button", { name: "Post options" }).click();
      const options = page.getByRole("dialog", { name: "Post options" });
      await expect(options.getByRole("link", { name: "Open post" })).toHaveAttribute("href", `/post/${postId}`);
      await expect(options.getByRole("button", { name: "Delete" })).toBeVisible();
    } finally {
      if (postId) await context.request.delete(`${API}/posts/${postId}`);
    }
  });

  test("camera keeps the draft, selected people and caption limits when switching destinations", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
        getUserMedia: async () => { throw new DOMException("Test permission denied", "NotAllowedError"); },
      } });
    });
    await page.goto("/snaps?camera=1&snapTo=mia");
    const camera = page.getByRole("dialog", { name: "Camera", exact: true });
    await expect(camera.getByRole("heading", { name: "Camera access is off" })).toBeVisible();
    await expect(camera.getByRole("button", { name: "Take photo, or hold to record video" })).toHaveCount(0);
    let uploadAttempts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url() === `${API}/media`) uploadAttempts++;
    });
    const picker = camera.locator("#camera-file-picker");
    // Simulate file metadata at the cutoff without allocating or encrypting 50 MB.
    await picker.evaluate((input) => {
      const file = new File(["oversize"], "large.mov", { type: "video/quicktime" });
      Object.defineProperty(file, "size", { value: 50 * 1024 * 1024 });
      Object.defineProperty(input, "files", { configurable: true, value: [file] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      delete input.files;
    });
    await expect(camera.getByRole("alert")).toContainText("under 50 MB");
    await expect(camera.getByRole("button", { name: "Send Snap" })).toHaveCount(0);
    await camera.getByPlaceholder("Add a caption…").fill("Keep this caption");
    await picker.setInputFiles({ name: "broken.heic", mimeType: "image/heic", buffer: Buffer.from("unreadable") });
    await expect(camera.getByRole("alert")).toContainText("Choose a JPEG");
    const choose = page.waitForEvent("filechooser");
    await camera.getByRole("button", { name: "Choose another file" }).click();
    await (await choose).setFiles(image);
    const replacement = camera.getByAltText("Photo preview");
    await expect(replacement).toBeVisible();
    await expect.poll(() => replacement.evaluate((photo) => photo.complete && photo.naturalWidth > 0)).toBe(true);
    await expect(camera.getByRole("alert")).toHaveCount(0);
    await expect(camera.getByPlaceholder("Add a caption…")).toHaveValue("Keep this caption");
    expect(uploadAttempts).toBe(0);
    const destination = camera.getByRole("group", { name: "Share to" });
    await expect(destination.getByRole("button", { name: "Snap" })).toHaveAttribute("aria-pressed", "true");
    await destination.getByRole("button", { name: "Post" }).click();
    const caption = camera.getByPlaceholder("Add a caption…");
    const text = "a".repeat(501);
    await caption.fill(text);
    await destination.getByRole("button", { name: "Story" }).click();
    await expect(camera.getByRole("button", { name: "Share story" })).toBeDisabled();
    await expect(caption).toHaveValue(text);
    await caption.fill("See you soon");
    await destination.getByRole("button", { name: "Snap" }).click();
    await expect(caption).toHaveValue("See you soon");
    await camera.getByPlaceholder("Search friends").fill("no-such-person");
    const send = camera.getByRole("button", { name: "Send Snap", exact: true });
    await expect(send).toBeEnabled();
    await expect(send).toContainText("@mia");
    await expect(send).toHaveAccessibleDescription("@mia");
    await camera.getByRole("button", { name: "Close camera", exact: true }).click();
    await expect(camera).toHaveCount(0);
  });
});


test.describe("Mobile conversation drafts", () => {
  test.use({ storageState: ".auth/ivy.json" });

  test("Back restores the inbox and a late failure can only restore its original draft", async ({ browser, page, context }) => {
    const recipient = await browser.newContext({ baseURL: WEB, storageState: ".auth/mia.json", serviceWorkers: "block" });
    let unblock;
    const pending = new Promise((resolve) => { unblock = resolve; });
    try {
      const receiver = await recipient.newPage();
      const registered = receiver.waitForResponse((response) =>
        response.url() === `${API}/users/me/encryption-keys` && response.request().method() === "POST" && response.ok()
      );
      await receiver.goto("/dms");
      await registered;
      const chatWith = async (username) => {
        const response = await context.request.post(`${API}/conversations`, { data: { username } });
        expect(response.ok()).toBe(true);
        return (await response.json()).conversationId;
      };
      const mia = await chatWith("mia");
      const noah = await chatWith("noah");
      const row = (id) => page.locator(`[data-conversation-id="${id}"] > button`).first();
      const message = page.getByRole("textbox", { name: "Message", exact: true });
      const back = page.getByRole("button", { name: "Back to Chats" });
      const photo = page.getByRole("img", { name: "Photo to send" });
      await page.goto("/dms");
      await row(mia).tap();
      await expect(page.getByRole("button", { name: "Attach photo", exact: true })).toBeEnabled();
      await withKeyboard(page, message, async () => {
        await message.fill("Draft");
        await message.press("Enter");
        await expect(message).toHaveValue("Draft\n");
      });
      await message.fill("Photo for Mia only");
      await page.locator('.chat-composer input[type="file"]').setInputFiles(image);
      await expect(photo).toBeVisible();
      const upright = page.viewportSize();
      await page.setViewportSize({ width: 640, height: 304 });
      await message.fill("Photo for Mia only\nThree lines\nOn a short screen");
      await withKeyboard(page, message, async () => {
        for (const name of ["Back to Chats", "Remove photo", "Send message"]) {
          await expectTappable(page.getByRole("button", { name, exact: true }));
        }
      }, { keyboardHeight: 178, offset: 24 });
      await page.setViewportSize(upright);
      await expect(message).toHaveValue("Photo for Mia only\nThree lines\nOn a short screen");
      await message.fill("Photo for Mia only");
      await page.goBack();
      await expect(page).toHaveURL(`${WEB}/dms`);
      await expect(row(mia)).toContainText("Draft");
      await expect(row(mia)).not.toContainText("Photo for Mia only");
      await row(noah).tap();
      await expect(message).toHaveValue("");
      await expect(photo).toHaveCount(0);
      await message.fill("Different recipient");
      await back.tap();
      await row(mia).tap();
      await expect(message).toHaveValue("Photo for Mia only");
      await expect(photo).toBeVisible();
      const endpoint = `${API}/conversations/${mia}/messages`;
      let attempts = 0;
      await page.route(endpoint, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        attempts++;
        await pending;
        return route.fulfill(problem);
      });
      const send = page.getByRole("button", { name: "Send message", exact: true });
      await send.tap();
      await expect.poll(() => attempts, { timeout: 12_000 }).toBe(1);
      await message.fill("Next draft for Mia");
      await back.tap();
      await row(noah).tap();
      const response = page.waitForResponse((response) => response.url() === endpoint && response.status() === 503);
      unblock();
      await response;
      await expect(message).toHaveValue("Different recipient");
      await expect(photo).toHaveCount(0);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await back.tap();
      await row(mia).tap();
      await expect(message).toHaveValue("Next draft for Mia");
      await page.getByRole("button", { name: "Switch drafts", exact: true }).tap();
      await expect(message).toHaveValue("Photo for Mia only");
      await expect(photo).toBeVisible();
      await page.getByRole("button", { name: "Switch drafts", exact: true }).tap();
      await expect(message).toHaveValue("Next draft for Mia");
      expect(attempts).toBe(1);
      await back.tap();
      const nav = page.getByRole("navigation", { name: "Primary navigation" });
      await nav.getByRole("link", { name: /Snaps/ }).tap();
      await expect(page).toHaveURL(`${WEB}/snaps`);
      await nav.getByRole("link", { name: /Chats/ }).tap();
      await row(noah).tap();
      await expect(message).toHaveValue("Different recipient");
      await back.tap();
      await row(mia).tap();
      await expect(message).toHaveValue("Next draft for Mia");
      await page.getByRole("button", { name: "Switch drafts", exact: true }).tap();
      await expect(photo).toBeVisible();
      expect(await page.evaluate(() => [localStorage, sessionStorage].some((store) =>
        Object.values(store).some((item) => item.includes("Next draft for Mia") || item.includes("Different recipient"))
      ))).toBe(false);
      await page.reload();
      await expect(message).toHaveValue("");
      await expect(photo).toHaveCount(0);
    } finally {
      unblock();
      await recipient.close();
    }
  });
});

test("Story retry keeps the draft, reuses the upload and publishes once", async ({ page, context, browserName }) => {
  const caption = `Story retry ${browserName} ${Date.now()}`;
  let uploads = 0;
  let submissions = 0;
  let createdId;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url() === `${API}/media`) uploads++;
  });
  await page.route(`${API}/stories`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if (++submissions !== 1) return route.continue();
    const responses = await Promise.all([route.fetch(), route.fetch()]);
    expect(responses.map((response) => response.status()).sort()).toEqual([200, 201]);
    const ids = await Promise.all(responses.map(async (response) => (await response.json()).story.id));
    expect(ids[0]).toBe(ids[1]);
    createdId = ids[0];
    return route.fulfill(problem);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Add story" }).click();
  const composer = page.getByRole("dialog", { name: "New story" });
  const imageBase64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 3000;
    canvas.height = 2000;
    const context = canvas.getContext("2d");
    context.fillStyle = "#4838a8";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const original = Buffer.from(imageBase64, "base64");
  await composer.locator('input[type="file"]').setInputFiles({ name: "story-photo.png", mimeType: "image/png", buffer: original });
  const input = composer.getByPlaceholder("Add a caption…");
  await input.fill(caption);
  const uploaded = page.waitForResponse((response) =>
    response.url() === `${API}/media` && response.request().method() === "POST" && response.ok()
  );
  await composer.getByRole("button", { name: "Share story" }).click();
  expect((await (await uploaded).json()).originalSize).toBeLessThan(original.byteLength);
  await expect(composer.getByRole("alert")).toContainText("Try again in a moment");
  await expect(input).toHaveValue(caption);
  await composer.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(composer).toBeHidden();
  const response = await context.request.get(`${API}/stories`);
  const published = (await response.json()).groups.flatMap((group) => group.stories).filter((story) => story.text === caption);
  expect(published.map(({ id }) => id)).toEqual([createdId]);
  expect(uploads).toBe(1);
  expect(submissions).toBe(2);
});

// Each fresh browser registers a device. Delivery tests must not depend on
// how many of the shared demo accounts' ten slots earlier tests have used.
async function snapPair(context, recipient, info) {
  for (const url of [API, WEB]) expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
  const suffix = randomBytes(4).toString("hex");
  const sender = `from${suffix}`;
  const to = `to${suffix}`;
  const address = createHash("sha256").update(info.testId).digest();
  for (const [client, username] of [[context, sender], [recipient, to]]) {
    await client.clearCookies();
    const signup = await client.request.post(`${API}/auth/register`, {
      headers: { "x-forwarded-for": `198.19.${address[0]}.${address[1]}` },
      data: { email: email(username), username, password: PASSWORD, communityRulesVersion: "2026-12-15" },
    });
    expect(signup.ok(), `Snap fixture registration: ${signup.status()}`).toBe(true);
    await client.request.post(`${API}/users/me/update-notice/acknowledge`);
  }
  expect((await context.request.post(`${API}/users/${to}/follow`)).ok()).toBe(true);
  const receiver = await recipient.newPage();
  const registration = receiver.waitForResponse((r) =>
    r.url() === `${API}/users/me/encryption-keys` && r.request().method() === "POST");
  await receiver.goto("/snaps");
  expect((await registration).status()).toBe(201);
  return { sender, to, receiver };
}

test("encrypted Snap reconnects after a lost response and reaches its recipient once", async ({ page, context, browser }, info) => {
  const recipient = await browser.newContext({ baseURL: WEB, serviceWorkers: "block" });
  try {
    const { sender, to, receiver } = await snapPair(context, recipient, info);

    let attempts = 0;
    let originalBody;
    let snapId;
    await page.route(`${API}/snaps`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const body = route.request().postDataJSON();
      if (++attempts === 1) {
        expect(body.clientRequestId).toBeTruthy();
        expect(body.encryptedPayload.version).toBe(2);
        originalBody = body;
        const forwarded = await route.fetch();
        expect(forwarded.status()).toBe(201);
        snapId = (await forwarded.json()).snapId;
        return route.abort();
      }
      expect(body).toEqual(originalBody);
      const retried = await route.fetch();
      expect(retried.status()).toBe(200);
      expect((await retried.json()).snapId).toBe(snapId);
      return route.fulfill({ response: retried });
    });
    const senderRegistration = page.waitForResponse((response) =>
      response.url() === `${API}/users/me/encryption-keys` && response.request().method() === "POST"
    );
    await page.goto(`/snaps?camera=1&snapTo=${to}`);
    // This 1 x 1 BMP is decodable by both browsers but not accepted by /media.
    // Even when JPEG is larger, conversion has to happen before encryption.
    const bmp = Buffer.alloc(58);
    bmp.write("BM");
    for (const [offset, value] of [[2, 58], [10, 54], [14, 40], [18, 1], [22, 1], [26, 1], [28, 24], [34, 4], [54, 255]]) {
      bmp[offset] = value;
    }
    await page.locator("#camera-file-picker").setInputFiles({ name: "tiny.bmp", mimeType: "image/bmp", buffer: bmp });
    await page.getByRole("button", { name: "Send Snap", exact: true }).click();
    expect((await senderRegistration).status(), "Snap sender device registration").toBe(201);
    await expect(page.getByRole("status").filter({ hasText: "Your encrypted Snap is queued" })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByRole("status").filter({ hasText: "Queued Snaps have been sent" })).toBeVisible();
    expect(attempts).toBe(2);
    const inbox = await recipient.request.get(`${API}/snaps/inbox`);
    const received = (await inbox.json()).snaps.filter(({ id }) => id === snapId);
    expect(received).toHaveLength(1);
    expect(received[0].isEncrypted).toBe(true);
    const stored = await recipient.request.get(`${API}/media/${received[0].imageKey}`);
    expect(stored.headers()["content-type"]).toContain("image/jpeg");
    const outgoing = page.locator(".conversation-row").filter({
      has: page.getByRole("button", { name: `Send a Snap to @${to}`, exact: true }),
    }).locator(".snap-status");
    await expect(outgoing).toContainText("Sent");
    await expect(outgoing.locator("svg")).toHaveAttribute("fill", "currentColor");
    const viewUrl = `${API}/snaps/${snapId}/view`;
    let views = 0;
    await receiver.route(viewUrl, (route) => {
      if (route.request().method() === "POST" && ++views === 1) return route.fulfill(problem);
      return route.continue();
    });
    await receiver.goto("/snaps");
    await Promise.all([
      receiver.waitForResponse((r) => r.url() === viewUrl && r.status() === 503),
      receiver.getByRole("button", { name: /New Snap/ }).first().tap(),
    ]);
    const decoded = receiver.getByRole("dialog", { name: `Snap from @${sender}` }).getByRole("img", { name: `Snap from @${sender}` });
    await expect(decoded).toHaveJSProperty("naturalWidth", 1);
    const plainSize = await decoded.evaluate(async (photo) => (await (await fetch(photo.src)).blob()).size);
    expect((await stored.body()).length).toBe(plainSize + 16);
    await receiver.getByRole("button", { name: "Close Snap" }).click();
    await expect(receiver.getByRole("button", { name: /Opened by you/ })).toBeVisible();
    await expect(outgoing).toContainText("Sent");
    const synced = receiver.waitForResponse((r) => r.url() === viewUrl && r.request().method() === "POST" && r.ok());
    await receiver.reload();
    await synced;
    await expect(receiver.getByRole("button", { name: /Opened by you/ })).toBeVisible();
    await expect(receiver.getByRole("button", { name: /New Snap/ })).toHaveCount(0);
    expect(views).toBe(2);
    const sent = await context.request.get(`${API}/snaps/sent`);
    expect((await sent.json()).snaps.filter(({ id }) => id === snapId)).toHaveLength(1);
    await expect(outgoing).toContainText("Opened");
    await expect(outgoing.locator("svg")).toHaveAttribute("fill", "none");
  } finally {
    await recipient.close();
  }
});

test("an offline camera Snap survives closing the camera and arrives encrypted exactly once", async ({ page, context, browser }, info) => {
  const recipient = await browser.newContext({ baseURL: WEB, serviceWorkers: "block" });
  try {
    const { sender, to, receiver } = await snapPair(context, recipient, info);

    await page.addInitScript(() => {
      let draw;
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
        async getUserMedia() {
          clearInterval(draw);
          const canvas = document.createElement("canvas");
          canvas.width = 240;
          canvas.height = 320;
          const paint = canvas.getContext("2d");
          paint.fillStyle = "#258894";
          const stream = canvas.captureStream(12);
          // The camera previews a clone even when the original track is stopped.
          draw = setInterval(() => paint.fillRect(0, 0, 240, 320), 70);
          return stream;
        },
      } });
    });
    const attempts = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && ["/snaps/encryption-keys", "/media", "/snaps"].includes(new URL(request.url()).pathname)) {
        attempts.push(new URL(request.url()).pathname);
      }
    });
    const caption = `Offline photo ${info.project.name} 🌊`;
    await page.goto("/snaps");
    const sendTo = page.getByRole("button", { name: `Send a Snap to @${to}`, exact: true });
    const row = page.locator(".conversation-row").filter({ has: sendTo });
    await sendTo.click();
    const camera = page.getByRole("dialog", { name: "Camera", exact: true });
    const shutter = camera.getByRole("button", { name: "Take photo, or hold to record video" });
    await expect(shutter).toBeEnabled();
    await context.setOffline(true);
    await shutter.tap();
    await camera.getByPlaceholder("Add a caption…").fill(caption);
    const photoBytes = (image) => image.evaluate(async (element) =>
      Array.from(new Uint8Array(await (await fetch(element.src)).arrayBuffer())));
    const original = await photoBytes(camera.getByAltText("Photo preview"));
    await camera.getByRole("button", { name: "Send Snap", exact: true }).tap();
    await expect(camera.getByRole("status").filter({ hasText: "Your encrypted Snap is queued" })).toBeVisible();
    await camera.getByRole("button", { name: "Close camera", exact: true }).click();
    await expect(camera).toHaveCount(0);
    await expect(row).toContainText("Sends when online");
    expect(attempts).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(caption);
    await page.screenshot({ path: info.outputPath("offline-camera.png"), animations: "disabled", scale: "css" });

    const submitted = page.waitForResponse((r) => r.url() === `${API}/snaps` && r.request().method() === "POST");
    await context.setOffline(false);
    const response = await submitted;
    expect(response.status()).toBe(201);
    const { snapId } = await response.json();
    await expect(row.locator(".snap-status")).toHaveAttribute("data-status", "sent");
    const { snaps } = await (await recipient.request.get(`${API}/snaps/inbox`)).json();
    const received = snaps.filter(({ id }) => id === snapId);
    expect(received).toHaveLength(1);
    expect(received[0].isEncrypted).toBe(true);
    expect(JSON.stringify(received)).not.toContain(caption);
    const stored = await (await recipient.request.get(`${API}/media/${received[0].imageKey}`)).body();
    expect(stored.length).toBe(original.length + 16);
    await receiver.getByRole("button", { name: /New Snap/ }).first().tap();
    const viewer = receiver.getByRole("dialog", { name: `Snap from @${sender}` });
    await expect(viewer.getByText(caption)).toBeVisible();
    expect(await photoBytes(viewer.getByRole("img", { name: `Snap from @${sender}` }))).toEqual(original);
    await expect(row.locator(".snap-status")).toHaveAttribute("data-status", "opened");
    expect(attempts).toEqual(["/snaps/encryption-keys", "/media", "/snaps"]);
  } finally {
    await context.setOffline(false);
    await recipient.close();
  }
});

test("an interrupted Snap upload survives reload and a rejection can be retried with the original photo", async ({ page, context, browser }, info) => {
  const recipient = await browser.newContext({ baseURL: WEB, serviceWorkers: "block" });
  try {
    const { sender, to, receiver } = await snapPair(context, recipient, info);
    const caption = `Retry this photo ${info.project.name}`;
    let uploads = 0;
    const posts = [];
    await page.route(`${API}/media`, async (route) => {
      if (route.request().method() === "POST" && ++uploads === 1) return route.fulfill(problem);
      return route.continue();
    });
    await page.route(`${API}/snaps`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts.push(route.request().postDataJSON());
      if (posts.length === 1) return route.fulfill({
        ...problem, status: 409, json: { error: "The recipient device keys changed. Refresh them and try again." },
      });
      return route.continue();
    });
    const draftState = () => page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open("intouch-snap-outbox");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(["drafts", "queue"]);
        const drafts = tx.objectStore("drafts").getAll();
        const queue = tx.objectStore("queue").getAll();
        tx.oncomplete = () => resolve({
          count: drafts.result.length, metadata: JSON.stringify([drafts.result, queue.result]),
          encrypted: drafts.result.every((item) => item.key.extractable === false && item.ciphertext.byteLength > item.size),
        });
        tx.onabort = () => reject(tx.error);
        db.close();
      };
    }));
    await page.goto(`/snaps?camera=1&snapTo=${to}`);
    const camera = page.getByRole("dialog", { name: "Camera", exact: true });
    await camera.locator("#camera-file-picker").setInputFiles(image);
    await camera.getByPlaceholder("Add a caption…").fill(caption);
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (...args) {
        if (this.name !== "drafts") return add.apply(this, args);
        IDBObjectStore.prototype.add = add;
        throw new DOMException("Storage full", "QuotaExceededError");
      };
    });
    await camera.getByRole("button", { name: "Send Snap", exact: true }).click();
    await expect(camera.getByRole("alert")).toContainText("Free up space");
    await expect(camera.getByPlaceholder("Add a caption…")).toHaveValue(caption);
    await expect(camera.getByAltText("Photo preview")).toBeVisible();
    expect((await draftState()).count).toBe(0);
    expect(uploads).toBe(0);
    await camera.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(camera.getByRole("status").filter({ hasText: "Your encrypted Snap is queued" })).toBeVisible();
    await camera.getByRole("button", { name: "Close camera", exact: true }).click();
    const queued = await draftState();
    expect(queued.count).toBe(1);
    expect(queued.encrypted).toBe(true);
    expect(queued.metadata).not.toContain(caption);
    expect(posts).toHaveLength(0);
    await page.reload();
    const failed = page.getByRole("button", { name: /Not sent/ });
    await expect(failed).toBeVisible();
    await page.reload();
    await failed.click();
    const review = page.getByRole("dialog", { name: "Snap not sent" });
    await expect(review.getByText(caption)).toBeVisible();
    await expect(review).toContainText(`To @${to}`);
    await expect(review).toContainText("device keys changed");
    const bytes = async (locator) => Buffer.from(await locator.evaluate(async (img) =>
      Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer()))));
    const original = await readFile(image);
    expect(await bytes(review.getByAltText("Saved Snap"))).toEqual(original);
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: 760 });
      await expect(review.getByRole("button", { name: "Resend Snap" })).toBeInViewport();
      expect(await review.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`snap-review-${width}.png`), scale: "css", animations: "disabled" });
    }
    expect(posts).toHaveLength(1);
    const sent = page.waitForResponse((r) => r.url() === `${API}/snaps` && r.request().method() === "POST" && r.ok());
    await review.getByRole("button", { name: "Resend Snap" }).click();
    const { snapId } = await (await sent).json();
    await expect(review).toHaveCount(0);
    await expect(failed).toHaveCount(0);
    expect(uploads).toBe(3);
    expect(posts).toHaveLength(2);
    expect(posts[1].clientRequestId).toBe(posts[0].clientRequestId);
    expect(posts[1].imageKey).not.toBe(posts[0].imageKey);
    expect(posts[1].recipientUsernames).toEqual([to]);
    const { snaps } = await (await context.request.get(`${API}/snaps/sent`)).json();
    expect(snaps.filter(({ id }) => id === snapId)).toHaveLength(1);
    expect((await draftState()).count).toBe(0);
    await receiver.getByRole("button", { name: /New Snap/ }).first().tap();
    const viewer = receiver.getByRole("dialog", { name: `Snap from @${sender}` });
    await expect(viewer.getByText(caption)).toBeVisible();
    expect(await bytes(viewer.getByAltText(`Snap from @${sender}`))).toEqual(original);
  } finally {
    await recipient.close();
  }
});

test("quality reports use route and release, and reject identifying fields", async ({ page, context, browserName }) => {
  const fixtureHeaders = { "x-forwarded-for": browserName === "webkit" ? "192.0.2.228" : "192.0.2.229" };
  await context.setExtraHTTPHeaders(fixtureHeaders);
  const token = process.env.QUALITY_METRICS_TOKEN;
  const reports = [];
  await page.route(`${API}/system/quality`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    reports.push({ data: route.request().postDataJSON(), headers: await route.request().allHeaders() });
    return route.continue();
  });
  await page.goto("/u/mia?private=value");
  await expect(page.getByRole("button", { name: "Unfollow", exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(new ErrorEvent("error", { message: "private-message-sample", filename: "/media/private-key-sample" }));
    window.dispatchEvent(new Event("pagehide"));
  });
  await expect.poll(() => reports.flatMap(({ data }) => data.events)).toContainEqual({
    route: "profile", metric: "runtime", outcome: "exception", value: 0,
  });
  for (const { data, headers } of reports) {
    expect(Object.keys(data).sort()).toEqual(["events", "release"]);
    expect(data.release).toMatch(/^(development|[a-f0-9]{7,40})$/);
    expect(JSON.stringify(data)).not.toMatch(/mia|private|\/media\//);
    expect(headers.cookie).toBeUndefined();
  }

  const release = reports[0].data.release;
  const path = `${API}/system/quality?release=${release}`;
  const invalid = await context.request.post(`${API}/system/quality`, {
    headers: fixtureHeaders,
    data: { release, events: [{ route: "profile", metric: "api", outcome: "ok", value: 12, url: "/media/private" }] },
  });
  expect(invalid.status()).toBe(400);
  expect((await context.request.get(path)).status()).toBe(404);
  if (!token) return;
  await expect.poll(async () => {
    const response = await context.request.get(path, { headers: { authorization: `Bearer ${token}` } });
    if (!response.ok()) return null;
    return (await response.json()).routes.profile?.runtime?.outcomes.exception;
  }).toBeGreaterThan(0);

  const testRelease = randomBytes(10).toString("hex");
  const recorded = await context.request.post(`${API}/system/quality`, {
    headers: fixtureHeaders,
    data: {
      release: testRelease,
      events: [
        { route: "snaps", metric: "upload", outcome: "ok", value: 100 },
        { route: "snaps", metric: "upload", outcome: "ok", value: 220 },
        { route: "snaps", metric: "upload", outcome: "http5xx", value: 15 },
        { route: "snaps", metric: "upload", outcome: "retry", value: 0 },
      ],
    },
  });
  expect(recorded.status()).toBe(204);
  const aggregates = await context.request.get(`${API}/system/quality?release=${testRelease}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect((await aggregates.json()).routes.snaps.upload).toEqual({
    outcomes: { ok: 2, http5xx: 1, retry: 1 },
    failureRate: 1 / 3,
    average: 160,
    p75UpperBound: 300,
  });
});


test("a reported post reaches an authorized moderator and both accounts see the decision", async ({ page, context, browser, browserName }) => {
  test.skip(process.env.E2E_MODERATION !== "1", "Requires the isolated moderation fixture");
  const moderator = await browser.newContext({ baseURL: WEB, storageState: ".auth/mia.json", serviceWorkers: "block" });
  const author = await browser.newContext({ baseURL: WEB, serviceWorkers: "block" });
  try {
    const login = await author.request.post(`${API}/auth/login`, { data: { email: email("noah"), password: PASSWORD } });
    expect(login.ok()).toBe(true);
    const text = `Synthetic moderation exercise ${browserName} ${Date.now()}`;
    const create = await author.request.post(`${API}/posts`, { data: { text } });
    expect(create.status()).toBe(201);
    const { post } = await create.json();
    const wrongAccess = await context.request.get(`${API}/moderation/reports`);
    expect(wrongAccess.status()).toBe(404);

    await page.goto(`/post/${post.id}`);
    await page.getByRole("button", { name: "Report post", exact: true }).click();
    const report = page.getByRole("dialog", { name: "Report post", exact: true });
    const explanation = `Please review this test post ${browserName}`;
    await report.getByRole("textbox").fill(explanation);
    const sent = page.waitForResponse((response) =>
      response.url() === `${API}/reports` && response.request().method() === "POST" && response.ok()
    );
    await report.getByRole("button", { name: "Send report" }).click();
    const { report: sentReport } = await (await sent).json();
    await page.getByRole("link", { name: "Report sent" }).click();
    const status = page.locator("li").filter({ hasText: sentReport.id });
    await expect(status.getByText("Awaiting review")).toBeVisible();

    await moderator.request.post(`${API}/users/me/update-notice/acknowledge`);
    const moderatorPage = await moderator.newPage();
    await moderatorPage.goto("/settings/moderation");
    const item = moderatorPage.locator("article").filter({ hasText: explanation });
    await expect(item.getByText(text, { exact: true })).toBeVisible();
    await item.getByRole("button", { name: "Remove content" }).click();
    const resolution = moderatorPage.getByRole("dialog", { name: "Remove content" });
    const decisionReason = "Synthetic content removed in the moderation exercise.";
    await resolution.getByRole("textbox", { name: "Reason for decision" }).fill(decisionReason);
    await resolution.getByRole("button", { name: "Save decision" }).click();
    await expect(moderatorPage.getByRole("status").filter({ hasText: "Decision saved" })).toBeVisible();
    await expect(item).toHaveCount(0);

    const unavailable = await author.request.get(`${API}/posts/${post.id}/thread`);
    expect(unavailable.status()).toBe(404);
    await page.reload();
    await expect(status.getByText("Content removed", { exact: true })).toBeVisible();
    await expect(status.getByText(decisionReason, { exact: true })).toBeVisible();
    const authorReports = await author.request.get(`${API}/reports/mine`);
    const { aboutYourContent } = await authorReports.json();
    expect(aboutYourContent).toEqual(expect.arrayContaining([expect.objectContaining({ decisionReason })]));
    expect(JSON.stringify(aboutYourContent)).not.toContain(explanation);
  } finally {
    await Promise.all([moderator.close(), author.close()]);
  }
});

test("the camera keeps a full-size, fresh preview when switching lenses and resuming", async ({ page }) => {
  await page.addInitScript(() => {
    let draw;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      async getUserMedia({ video }) {
        clearInterval(draw);
        const front = video.facingMode.ideal === "user";
        if (front) await new Promise((resolve) => { window.releaseLens = resolve; });
        const canvas = document.createElement("canvas");
        canvas.width = front ? 180 : 320;
        canvas.height = front ? 320 : 180;
        const paint = canvas.getContext("2d");
        paint.fillStyle = front ? "#258894" : "#df953b";
        const stream = canvas.captureStream(12);
        // Keep frames arriving while the app attaches a clone of the track.
        draw = setInterval(() => paint.fillRect(0, 0, canvas.width, canvas.height), 80);
        return stream;
      },
    } });
  });
  await page.goto("/");
  // Simulate WebKit compositing the native video in a smaller central
  // rectangle while its layout box still measures full screen.
  await page.addStyleTag({ content: ".camera-viewfinder video { clip-path: inset(22%) !important; }" });
  await page.getByRole("button", { name: "Open camera", exact: true }).click();
  const preview = page.getByLabel("Camera preview", { exact: true });
  const shutter = page.getByRole("button", { name: "Take photo, or hold to record video" });
  const cover = page.locator(".camera-viewfinder canvas.camera-cover");
  const live = page.locator(".camera-viewfinder canvas.camera-live-preview");
  const check = async (width) => {
    await expect(preview).toHaveJSProperty("videoWidth", width);
    await expect(shutter).toBeEnabled();
    await expect(preview).toHaveCSS("object-fit", "cover");
    await expect(preview).toHaveCSS("opacity", "1");
    await expect(cover).toHaveJSProperty("width", 0);
    // Measure both boxes during the same frame of the camera entrance.
    const [frame, image] = await preview.evaluate((video) =>
      [video.closest(".camera-viewfinder"), video].map((node) => node.getBoundingClientRect().toJSON())
    );
    expect(frame.width).toBeGreaterThan(0);
    expect(frame.height).toBeGreaterThan(0);
    expect(image).toEqual(frame);
    expect(frame.width).toBeCloseTo(page.viewportSize().width, 0);
    expect(frame.height).toBeCloseTo(page.viewportSize().height, 0);
    await expect(live).toBeVisible();
    await expect.poll(() => live.evaluate(canvas => {
      if (!canvas.width || !canvas.height) return [];
      const context = canvas.getContext("2d");
      return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => {
        const [r, g, b, a] = context.getImageData(x * (canvas.width - 1), y * (canvas.height - 1), 1, 1).data;
        return a !== 255 ? "transparent" : r > 165 && g > 80 && b < 115 ? "rear"
          : r < 100 && g > 85 && b > 90 ? "front" : "blank";
      });
    })).toEqual(Array(4).fill(width === 180 ? "front" : "rear"));
  };
  await check(320);
  for (const lens of ["front", "rear", "resume"]) {
    const old = await preview.evaluateHandle((video) => ({ video, track: video.srcObject.getVideoTracks()[0] }));
    if (lens === "resume") {
      await page.evaluate(() => {
        for (const hidden of [true, false]) {
          Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
          document.dispatchEvent(new Event("visibilitychange"));
        }
      });
    } else {
      await page.getByRole("button", { name: `Switch to ${lens} camera` }).click();
    }
    // iOS can paint a second stream at 56% size even when the element's box is correct.
    await expect.poll(() => old.evaluate(({ video, track }) =>
      !video.isConnected && video.srcObject === null && track.readyState === "ended"
    )).toBe(true);
    await old.dispose();
    if (lens === "front") {
      // Hold the sensor change open. A black video element with the right
      // dimensions is not sufficient. Check that the rear image survives.
      await page.waitForFunction(() => !!window.releaseLens);
      try {
        await expect(shutter).toBeDisabled();
        await expect(page.getByLabel("Preparing camera")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "1x zoom" })).toBeVisible();
        await expect(cover).toHaveCSS("opacity", "1");
        const [r, g, b, a] = await cover.evaluate((canvas) =>
          [...canvas.getContext("2d").getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data]
        );
        expect(a).toBe(255);
        expect(r).toBeGreaterThan(180);
        expect(g).toBeGreaterThan(100);
        expect(b).toBeLessThan(110);
      } finally {
        await page.evaluate(() => window.releaseLens());
      }
    }
    await check(lens === "front" ? 180 : 320);
  }
  await page.getByRole("button", { name: "Close camera", exact: true }).click();
});

test("News previews deliveries without replacing the open archive or moving the reader", async ({ page }, info) => {
  const database = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
  const created = [];
  const now = Date.now();
  const item = (excerpt) => ({ source: "City desk", url: "https://example.test/news", excerpt, publishedAt: new Date(now) });
  async function deliver(username, hour) {
    const edition = await database.newsEdition.create({
      data: {
        user: { connect: { username } }, scheduledAt: new Date(now + hour * 3_600_000),
        items: { create: [item(`City bulletin ${hour}`)] },
      },
    });
    created.push(edition.id);
    return edition;
  }
  async function checkPreview() {
    const preview = page.waitForResponse(`${API}/news/preview`);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    return (await preview).json();
  }
  try {
    for (let hour = -10; hour <= 0; hour++) await deliver("leo", hour);
    await deliver("mia", 2);
    let reads = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/news/editions") reads++;
    });
    await page.goto("/news");
    await page.getByRole("button", { name: "Load older editions" }).click();
    const oldest = page.getByText("City bulletin -10", { exact: true });
    await expect(oldest).toBeVisible();
    const initialReads = reads;
    const incoming = await deliver("leo", 1);
    const update = page.getByRole("button", { name: "New edition", exact: true });
    for (const width of [375, 1366]) {
      await page.setViewportSize({ width, height: 740 });
      await oldest.scrollIntoViewIfNeeded();
      const top = (await oldest.boundingBox()).y;
      expect(await checkPreview()).toEqual({
        latest: { id: incoming.id, scheduledAt: incoming.scheduledAt.toISOString(), itemCount: 1 },
      });
      await expect(update).toBeInViewport();
      await expect(page.getByText("City bulletin 1", { exact: true })).toHaveCount(0);
      expect((await oldest.boundingBox()).y).toBeCloseTo(top, 0);
      expect(reads).toBe(initialReads);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`news-${width}.png`), animations: "disabled", scale: "css" });
    }
    await page.route(`${API}/news/editions`, (route) => route.fulfill(problem));
    await update.click();
    const retry = page.getByRole("button", { name: "Retry update" });
    await expect(retry).toBeVisible();
    await expect(oldest).toBeInViewport();
    await page.unroute(`${API}/news/editions`);
    await retry.click();
    await expect(page.getByText("City bulletin 1", { exact: true })).toBeInViewport();
    await expect(update).toHaveCount(0);
    await database.newsEditionItem.create({ data: { editionId: incoming.id, ...item("Late arrival") } });
    await checkPreview();
    await expect(page.getByText("Late arrival")).toHaveCount(0);
    const revised = page.getByRole("button", { name: "Edition updated" });
    await expect(revised).toBeVisible();
    await page.getByRole("button", { name: "Dismiss update" }).click();
    await checkPreview();
    await expect(revised).toHaveCount(0);
    await database.newsEditionItem.create({ data: { editionId: incoming.id, ...item("Local sports") } });
    await checkPreview();
    await revised.click();
    await expect(page.getByText("Late arrival")).toBeVisible();
  } finally {
    await database.newsEdition.deleteMany({ where: { id: { in: created } } });
    await database.$disconnect();
  }
});

test.describe("Forum touch", () => {
  // Each browser context registers a device. Leave sender slots for delivery tests.
  test.use({ storageState: ".auth/noah.json" });

  test("Forum loads its code in parallel and waits for authentication before requesting posts", async ({ page }) => {
    let releaseAuth, releaseCode;
    const auth = new Promise((resolve) => { releaseAuth = resolve; });
    const code = new Promise((resolve) => { releaseCode = resolve; });
    let startedAuth = false;
    let startedCode = false;
    let requests = 0;
    await page.addInitScript(() => localStorage.setItem("intouch:member", "1"));
    await page.route(`${API}/auth/me`, async (route) => {
      startedAuth = true;
      await auth;
      await route.continue();
    });
    await page.route(/\/(?:assets\/FeedPage-[\w-]+\.js|src\/pages\/FeedPage\.tsx)(?:\?.*)?$/, async (route) => {
      startedCode = true;
      await code;
      await route.continue();
    });
    await page.route(/\/feed\?/, (route) => {
      requests++;
      return route.fulfill({ headers: problem.headers, json: { items: [], nextCursor: null, caughtUp: true, boundaryIndex: null } });
    });
    try {
      await page.goto("/", { waitUntil: "commit" });
      await expect.poll(() => startedCode && startedAuth).toBe(true);
      await expect(page.locator(".app-page[aria-busy=true] .feed-skeleton")).toBeVisible();
      expect(requests).toBe(0);
      releaseAuth();
      await expect.poll(() => requests).toBe(1);
    } finally {
      releaseAuth();
      releaseCode();
    }
    await expect(page.getByText("Start with a friend", { exact: true })).toBeVisible();
    expect(requests).toBe(1);
  });

  test("Forum groups media below the author and caption and opens a Bluesky photo in place", async ({ page, context }) => {
    const full = "https://example.test/public/full.png";
    const original = "https://example.test/source/post";
    const createdAt = new Date().toISOString();
    const post = {
      platform: "bluesky", externalId: "public-photo", authorName: "Public desk", authorHandle: "desk.example.test",
      authorAvatarUrl: null, profileUrl: "https://example.test/source", url: original,
      text: "Public photo", mediaUrl: full, thumbnailUrl: null, publishedAt: createdAt,
    };
    const rows = [post, { ...post, externalId: "next", text: "A separate note", mediaUrl: null }];
    const referrers = [];
    await page.route(full, (route) => {
      referrers.push(route.request().headers().referer);
      return route.fulfill({ path: image });
    });
    await page.route(/\/feed\?/, (route) => route.fulfill({
      headers: problem.headers,
      json: { items: rows.map((external) => ({ type: "external", id: external.externalId, createdAt, external })),
        nextCursor: null, caughtUp: false, boundaryIndex: null },
    }));
    await page.goto("/");
    const entry = page.locator("article").filter({ hasText: "Public photo" });
    const control = entry.getByRole("button", { name: "Enlarge photo by @desk.example.test" });
    const photo = control.locator("img");
    await expect.poll(() => photo.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(entry.getByRole("link", { name: "Open on Bluesky" })).toHaveAttribute("href", original);
    const frames = await Promise.all([entry.locator(".feed-entry-header"), entry.getByText("Public photo"), control,
      entry.getByRole("button", { name: "Repost" }), page.locator("article").filter({ hasText: "A separate note" })]
      .map((node) => node.boundingBox()));
    for (let i = 1; i < frames.length; i++) expect(frames[i].y + 1).toBeGreaterThan(frames[i - 1].y + frames[i - 1].height);
    expect(frames[2].width).toBeCloseTo(page.viewportSize().width, 0);
    const tools = entry.getByRole("button", { name: "AI Tools", exact: true });
    const translate = entry.getByRole("button", { name: /^Translate to / });
    const [left, right] = await Promise.all([translate.boundingBox(), tools.boundingBox()]);
    expect(right.y).toBeCloseTo(left.y, 0);
    expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 1);
    await tools.tap();
    await expect(tools).toHaveAttribute("aria-expanded", "true");
    await tools.tap();
    await expect(tools).toHaveAttribute("aria-expanded", "false");
    expect(await photo.evaluate((el) => {
      const css = getComputedStyle(el);
      return [el.draggable, css.pointerEvents, css.userSelect || css.webkitUserSelect];
    })).toEqual([false, "none", "none"]);
    const pos = await page.evaluate(() => scrollY);
    await control.tap();
    const dialog = page.getByRole("dialog", { name: "Photo", exact: true });
    const detail = dialog.getByRole("img", { name: "Photo by @desk.example.test" });
    await expect(detail).toBeVisible();
    await expect(detail).toHaveAttribute("src", full);
    const zoom = dialog.getByRole("button", { name: "Zoom in" });
    await zoom.tap();
    await expect(dialog.getByRole("button", { name: "Zoom out" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close photo" }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(`${WEB}/`);
    // Keyboard activation must restore the focus target. A later tap must not
    // leave the keyboard focus outline on the whole image.
    await control.focus();
    await control.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(control).toBeFocused();
    await control.tap();
    await dialog.getByRole("button", { name: "Close photo" }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(control).toHaveCSS("outline-style", "none");
    expect(context.pages()).toHaveLength(1);
    expect(await page.evaluate(() => getSelection().isCollapsed)).toBe(true);
    expect(await page.evaluate(() => scrollY)).toBeCloseTo(pos, 0);
    expect(referrers.length).toBeGreaterThan(0);
    expect(referrers.every((value) => !value)).toBe(true);

    // Reflow both the story strip and the virtualized rows in the same frame.
    const reflow = await page.evaluate(async () => {
      const errors = [];
      const record = (event) => { if (event.message.includes("ResizeObserver")) errors.push(event.message); };
      window.addEventListener("error", record);
      document.documentElement.style.fontSize = "19px";
      for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      window.removeEventListener("error", record);
      const [first, second] = document.querySelectorAll("article.feed-entry");
      return { errors, gap: second.getBoundingClientRect().top - first.getBoundingClientRect().bottom };
    });
    expect(reflow.errors).toEqual([]);
    expect(Math.abs(reflow.gap)).toBeLessThanOrEqual(1);
  });

  test("Forum signals new posts without moving the reader or prematurely marking them seen", async ({ page, playwright }) => {
    const publisher = await playwright.request.newContext({ baseURL: API, storageState: ".auth/mia.json" });
    const published = [];
    async function publish(text, visibility = "public") {
      const response = await publisher.post("/posts", { data: { text, visibility } });
      expect(response.status()).toBe(201);
      const { post } = await response.json();
      published.push(post.id);
      return post;
    }
    let seen = 0;
    page.on("request", (request) => { if (request.url() === API + "/feed/mark-seen") seen++; });
    try {
      const secret = await publish("Not shared with this reader", "close_friends");
      await publish("A reading position to keep. ".repeat(20));
      await page.setViewportSize({ width: 393, height: 600 });
      await page.goto("/");
      const first = page.locator("article.feed-entry").first();
      await expect(first).toContainText("A reading position");
      await expect.poll(() => seen).toBe(1);
      await page.evaluate(() => window.scrollTo({ top: 180, behavior: "instant" }));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(180);
      const check = page.waitForResponse((response) =>
        response.url().startsWith(API + "/feed?") && new URL(response.url()).searchParams.has("head"));
      const incoming = await publish("The next post in Forum");
      const button = page.getByRole("button", { name: "1 new post", exact: true });
      await expect(button).toBeVisible({ timeout: 8_000 });
      const { items } = await (await check).json();
      expect(items[0].id).toBe(incoming.id);
      expect(items.some(({ id }) => id === secret.id)).toBe(false);
      for (const item of items) expect(Object.keys(item).sort()).toEqual(["createdAt", "id", "type"]);
      // The visible list predates the new post. A short detour must restore
      // both the reading position and the notice, without acknowledging it.
      const nav = page.getByRole("navigation", { name: "Primary navigation" });
      await nav.getByRole("link", { name: /^Snaps/ }).click();
      await expect(page.getByRole("heading", { name: "Snaps", exact: true })).toBeVisible();
      await nav.getByRole("link", { name: /^Forum/ }).click();
      await expect(button).toBeVisible();
      await expect(first).toContainText("A reading position");
      expect(seen).toBe(1);
      expect(await page.evaluate(() => window.scrollY)).toBe(180);
      await button.click();
      await expect(first).toContainText(incoming.text);
      await expect(button).toHaveCount(0);
      await expect.poll(() => seen).toBe(2);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    } finally {
      await Promise.all(published.map((id) => publisher.delete("/posts/" + id)));
      await publisher.dispose();
    }
  });

  test("unread badges keep navigation targets stable on phone and laptop", async ({ page }) => {
    await page.route(/\/notifications\/unread-count$/, (route) => route.fulfill({
      headers: problem.headers, json: { feedUnreadCount: 1, messageUnreadCount: 4, unreadCount: 105 },
    }));
    await page.route(/\/snaps\/unread-count$/, (route) => route.fulfill({ headers: problem.headers, json: { unreadCount: 2 } }));
    await page.goto("/snaps");
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    for (const width of [393, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      for (const [section, label, count] of [["feed", "Forum", 1], ["snaps", "Snaps", 2], ["messages", "Chats", 4], ["alerts", "Alerts", 105]]) {
        const link = nav.locator('a[data-section="' + section + '"]');
        await expect(link.locator(".dock-count")).toHaveText(count > 9 ? "9+" : String(count));
        await expect(link).toHaveAccessibleName(label);
        await expect(link).toHaveAccessibleDescription(count + " unread");
      }
    }
    await nav.getByRole("link", { name: "Forum", exact: true }).click();
    await expect(page).toHaveURL(WEB + "/");
  });

  test("Forum reselect refreshes immediately and one trackpad pull sends one request", async ({ page }) => {
    let requests = 0;
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    const author = { id: "reader", username: "reader", displayName: "Reader", avatarKey: null };
    const photo = (id) => {
      const createdAt = new Date().toISOString();
      return { type: "post", id, createdAt, post: { id, author, text: id, createdAt, visibility: "public",
        imageKey: "refresh-view.png", mediaType: "image", replyCount: 0, commentCount: 0, factCheckCount: 0 } };
    };
    const photos = ["Earlier", "Older", "Oldest"].map(photo);
    await page.route(/\/media\/refresh-view\.png/, (route) => route.fulfill({ path: image, headers: problem.headers }));
    await page.route(/\/feed\?/, async (route) => {
      if (++requests === 4) await hold;
      const items = requests > 4 ? [photo("Newest"), ...photos] : photos;
      await route.fulfill({ headers: problem.headers, json: { items, nextCursor: null, caughtUp: true, boundaryIndex: null } });
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    const indicator = page.locator(".refresh-bird-indicator");
    const forum = (name) => page.getByRole("navigation", { name }).getByRole("link", { name: /^Forum/ });
    await expect.poll(() => requests).toBe(1);
    await forum("Primary navigation").click();
    await expect.poll(() => requests).toBe(2);
    await expect(indicator).toHaveAttribute("data-phase", "idle");
    await forum("Feed views").click();
    await expect.poll(() => requests).toBe(3);
    await expect(indicator).toHaveAttribute("data-phase", "idle");
    const wheel = (options) => page.evaluate((init) => {
      document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true, ...init }));
    }, options);
    try {
      await wheel({ deltaY: -120, ctrlKey: true });
      await wheel({ deltaY: -120, deltaX: 300 });
      await page.waitForTimeout(240);
      expect(requests).toBe(3);
      await wheel({ deltaY: -58 });
      await wheel({ deltaY: -68 });
      await expect(indicator).toHaveAttribute("data-phase", "refreshing");
      await wheel({ deltaY: -200 });
      await expect.poll(() => requests).toBe(4);
    } finally { release(); }
    await expect(indicator).toHaveAttribute("data-phase", "idle");
    await expect(page.locator(".app-page[data-refresh]")).toHaveCSS("transform", "none");
    expect(requests).toBe(4);
    // A cached photo can be measured before WebKit delivers the next scroll
    // event. The previous row's offset must not be added back after the jump.
    await page.evaluate(() => window.scrollTo({ top: 410, behavior: "instant" }));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(410);
    await forum("Primary navigation").click();
    await expect(page.locator("article.feed-entry").first()).toContainText("Newest");
    const offsets = await page.evaluate(async () => {
      const values = [];
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        values.push(window.scrollY);
      } while (performance.now() - start < 420);
      return values;
    });
    expect(Math.max(...offsets)).toBe(0);
  });

  test("Pull to refresh has no disc, respects cancellation and keeps the dock steady", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("intouch:theme", "dark"));
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    let requests = 0;
    await page.route(/\/feed\?/, async (route) => {
      if (++requests > 1) await hold;
      await route.fulfill({ headers: problem.headers, json: { items: [], nextCursor: null, caughtUp: true, boundaryIndex: null } });
    });
    await page.goto("/");
    const indicator = page.locator(".refresh-bird-indicator");
    const content = page.locator(".app-page[data-refresh]");
    const dock = page.locator(".mobile-dock-surface");
    const mark = page.locator(".app-page .brand-wordmark").first();
    await expect(mark).toBeVisible();
    await expect.poll(() => requests).toBe(1);
    const pull = (type, dy = 0, dx = 0) => page.evaluate(([type, dy, dx]) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      const finger = { clientX: 120 + dx, clientY: 100 + dy };
      const touches = type === "touchstart" || type === "touchmove" ? [finger] : [];
      Object.assign(ev, { touches, targetTouches: touches, changedTouches: [finger] });
      document.body.dispatchEvent(ev);
    }, [type, dy, dx]);
    await expect(indicator).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(indicator).toHaveCSS("box-shadow", "none");
    await expect(indicator.locator(".refresh-bird-glyph")).toHaveCSS("filter", "none");
    await expect(indicator.locator(".refresh-bird-wing")).toHaveCSS("filter", "none");
    await pull("touchstart");
    await pull("touchmove", 145);
    await expect(indicator).toHaveAttribute("aria-label", "Release to refresh");
    await pull("touchcancel");
    await expect(indicator).toHaveCSS("opacity", "0");
    // A cancelled drag settles without refreshing.
    await expect(content).toHaveCSS("transform", "none");
    await pull("touchstart");
    await pull("touchmove", 130, 195);
    await pull("touchend");
    const top = async (item) => (await item.boundingBox()).y;
    const dockY = await top(dock);
    const titleY = await top(mark);
    try {
      await pull("touchstart");
      await pull("touchmove", 425);
      await expect(indicator).toHaveCSS("opacity", "1");
      expect(await top(mark)).toBeGreaterThan(titleY + 85);
      expect(await top(dock)).toBeCloseTo(dockY, 0);
      expect(requests).toBe(1);
      // Sample visible positions, including any reversal between assertions.
      const track = await mark.evaluateHandle((title) => {
        const positions = [];
        const read = () => {
          positions.push(title.getBoundingClientRect().top);
          frame = requestAnimationFrame(read);
        };
        let frame;
        read();
        return () => { cancelAnimationFrame(frame); return positions; };
      });
      await pull("touchend");
      await expect(indicator).toHaveAttribute("data-phase", "refreshing");
      await expect.poll(() => requests).toBe(2);
      // The response is still blocked. The page must already be back at rest
      // without waiting for a second transition triggered by network completion.
      await expect(content).toHaveCSS("transform", "none", { timeout: 1500 });
      const positions = await track.evaluate((stop) => stop());
      await track.dispose();
      for (let i = 1; i < positions.length; i++) {
        expect(positions[i], "The title must never bounce back down").toBeLessThanOrEqual(positions[i - 1] + 0.5);
      }
      expect(await top(mark)).toBeCloseTo(titleY, 0);
      expect(await top(dock)).toBeCloseTo(dockY, 0);
      await expect(indicator).toHaveAttribute("data-phase", "refreshing");
      await expect(indicator).toHaveCSS("opacity", "1");
      await pull("touchstart");
      await pull("touchmove", 140);
      await pull("touchend");
    } finally { release(); }
    await expect(indicator).toHaveCSS("opacity", "0");
    await expect(content).toHaveCSS("transform", "none");
    await expect.poll(() => top(mark)).toBeCloseTo(titleY, 0);
    expect(requests).toBe(2);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await pull("touchstart");
    await pull("touchmove", 145);
    await expect(indicator).toHaveCSS("opacity", "1");
    await expect(indicator.locator(".refresh-bird-wing")).toHaveCSS("animation-name", "none");
    expect(await top(mark)).toBeCloseTo(titleY, 0);
    await pull("touchcancel");
  });
});

test("profile upload delivers private 160px circles and upgrades only the large portrait", async ({ page, context, playwright }) => {
  const username = "portrait" + randomBytes(5).toString("hex");
  const peer = await playwright.request.newContext({ storageState: ".auth/ivy.json" });
  const bytes = await readFile(new URL("../../apps/web/public/icon-512.png", import.meta.url));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  try {
    const signup = await context.request.post(`${API}/auth/register`, {
      data: { email: email(username), username, password: PASSWORD, communityRulesVersion: "2026-12-15" },
    });
    expect(signup.status()).toBe(201);
    await context.request.post(`${API}/users/me/update-notice/acknowledge`);
    const upload = await context.request.post(`${API}/media`, {
      multipart: { file: { name: "portrait.png", mimeType: "image/png", buffer: bytes } },
    });
    expect(upload.status()).toBe(201);
    const { key } = await upload.json();
    const original = `${API}/media/${key}`;
    const thumb = original + "?thumb=160";
    expect((await peer.get(thumb)).status()).toBe(404);
    expect((await context.request.patch(`${API}/users/me`, { data: { avatarKey: key } })).ok()).toBe(true);
    expect((await context.request.post(`${API}/conversations`, { data: { username: "ivy" } })).ok()).toBe(true);
    const contactPhotos = async () => (await (await peer.get(`${API}/users/me/inbox-avatars`)).json()).avatars;
    expect(await contactPhotos()).toContainEqual({ avatarKey: key });
    const preview = await peer.get(thumb);
    expect(preview.status()).toBe(200);
    expect(preview.headers()["content-type"]).toBe("image/webp");
    expect(preview.headers()["cache-control"]).toContain("private");
    expect(preview.headers().vary).toContain("Cookie");
    expect((await preview.body()).length).toBeLessThan(bytes.length);

    await page.route(original, async (route) => { await gate; await route.continue(); });
    await page.goto(`/u/${username}`, { waitUntil: "domcontentloaded" });
    const portrait = page.locator(".profile-identity .avatar-frame");
    const small = portrait.locator(".photo-preview");
    const detail = portrait.locator(".photo-detail");
    await expect(small).toHaveAttribute("src", thumb);
    await expect(small).toHaveCSS("opacity", "1");
    await expect(small).not.toHaveCSS("filter", "none");
    expect(await small.evaluate((img) => [img.naturalWidth, img.naturalHeight])).toEqual([160, 160]);
    await expect(detail).toHaveCSS("opacity", "0");
    // Measure after the page entrance, while the original is still held.
    await expect(page.locator(".profile-intro")).toHaveCSS("transform", "none");
    const before = await portrait.boundingBox();
    release();
    await expect(detail).toHaveCSS("opacity", "1");
    await expect(small).toHaveCSS("visibility", "hidden");
    expect(await detail.evaluate((img) => [img.naturalWidth, img.naturalHeight])).toEqual([512, 512]);
    expect(await portrait.boundingBox()).toEqual(before);
    expect(await (await peer.get(original)).body()).toEqual(bytes);

    expect((await context.request.post(`${API}/users/ivy/block`)).ok()).toBe(true);
    expect(await contactPhotos()).not.toContainEqual({ avatarKey: key });
    expect((await peer.get(thumb)).status()).toBe(404);
    expect((await peer.get(original)).status()).toBe(404);
  } finally {
    release();
    await peer.dispose();
  }
});

test.describe("Mobile circles", () => {
  test.use({ storageState: ".auth/mia.json" });

  test("Unseen stories keep a continuous ring and a fixed rail across all layouts", async ({ page }) => {
    const createdAt = new Date().toISOString();
    const author = { id: "friend", username: "friend", displayName: "Friend", avatarKey: null, createdAt };
    const story = { id: "ring", imageKey: "ring.png", createdAt, viewedAt: null, visibility: "public",
      expiresAt: new Date(Date.now() + 86400000).toISOString(), reactionCounts: [], myReaction: null };
    await page.route(/\/stories$/, (route) => route.fulfill({ headers: problem.headers, json: { groups: [{ author, stories: [story] }] } }));
    const photos = [];
    await page.route(/\/media\/ring.png/, (route) => {
      photos.push(route.request().url());
      return route.fulfill({ path: image, headers: problem.headers });
    });
    await page.route(/\/feed\/preferences$/, (route) => route.request().method() === "PATCH"
      ? route.fulfill({ headers: problem.headers, status: 204 }) : route.continue());
    await page.goto("/");
    const rail = page.getByRole("region", { name: "Stories and moments" });
    const ring = rail.locator('[data-unseen="true"]');
    await expect(ring).toBeVisible();
    await expect(ring.locator("img")).toHaveCSS("opacity", "1");
    await expect(ring.locator("img")).toHaveCSS("animation-name", "none");
    expect([...new Set(photos)]).toEqual([`${API}/media/ring.png?thumb=160`]);
    const gradient = await ring.evaluate((el) => getComputedStyle(el, "::before").backgroundImage);
    expect(gradient).not.toMatch(/transparent|rgba\([^)]+, 0\)|^none$/);
    const geometry = () => rail.evaluate((row) => [row, ...row.querySelectorAll(".friends-story-tile, .friends-story-name")]
      .map((el) => [el.offsetWidth, el.offsetHeight, el.offsetTop]));
    const initial = await geometry();
    await page.getByRole("button", { name: "Feed settings", exact: true }).click();
    for (const mode of ["Entertainment", "Reading", "Classic"]) {
      await page.getByRole("dialog").getByRole("button", { name: mode, exact: true }).click();
      await expect(page.locator(".app-page[data-feed-mode]")).toHaveAttribute("data-feed-mode", mode.toLowerCase());
      expect(await geometry()).toEqual(initial);
    }
  });

  test("Snaps and Chats reveal only decoded avatars without shifting rows", async ({ page }) => {
    await page.addInitScript(() => {
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = async function () {
        await decode.call(this);
        if (this.isConnected && this.src.includes("delayed-avatar-")) {
          this.dataset.waitingForTest = "yes";
          await new Promise((resolve) => this.addEventListener("finish-decode", resolve, { once: true }));
        }
      };
    });
    const friend = (key) => ({ id: "peer", username: "peer", displayName: "Peer", avatarKey: "delayed-avatar-" + key + ".png" });
    const requests = [];
    const inboxRequests = [];
    page.on("request", (request) => {
      if (/\/(snaps\/inbox|conversations)$/.test(request.url())) inboxRequests.push(request.url());
    });
    await page.route(/\/users\/me\/inbox-avatars$/, (route) => route.fulfill({
      headers: problem.headers, json: { avatars: ["snap", "chat"].map((key) => ({ avatarKey: friend(key).avatarKey })) },
    }));
    await page.route(/\/media\/delayed-avatar-/, (route) => {
      requests.push(route.request().url());
      return route.fulfill({ path: image, headers: problem.headers });
    });
    await page.route(/\/snaps\/inbox$/, (route) => route.fulfill({ headers: problem.headers, json: {
      snaps: [{ id: "incoming", sender: friend("snap"), createdAt: new Date().toISOString() }], recentlyViewed: [],
    } }));
    await page.route(/\/conversations$/, (route) => route.fulfill({ headers: problem.headers, json: { conversations: [
      { id: "chat", isGroup: false, otherMember: friend("chat"), members: [friend("chat")], unreadCount: 0, lastMessage: null },
    ] } }));
    await page.goto("/");
    // Both thumbnails start in Forum, before any navigation intent.
    await expect.poll(() => [...new Set(requests)].sort()).toEqual([
      `${API}/media/delayed-avatar-chat.png?thumb=160`, `${API}/media/delayed-avatar-snap.png?thumb=160`,
    ]);
    expect(inboxRequests).toEqual([]);
    for (const tab of ["Snaps", "Chats"]) {
      await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: new RegExp("^" + tab) }).click();
      const avatar = page.locator('.conversation-row .inbox-avatar img[alt="peer"]');
      await expect(avatar).toHaveAttribute("data-waiting-for-test", "yes");
      await expect(avatar).toHaveCSS("opacity", "0");
      const dimensions = () => avatar.evaluate((img) => [img.offsetTop, img.offsetWidth, img.offsetHeight]);
      const before = await dimensions();
      await avatar.evaluate((img) => img.dispatchEvent(new Event("finish-decode")));
      await expect(avatar).toHaveCSS("opacity", "1");
      await expect(avatar).toHaveCSS("animation-name", "none");
      expect(await dimensions()).toEqual(before);
    }
    expect(requests.every((url) => url.endsWith("?thumb=160"))).toBe(true);
  });

  test("a soft preview stays under a slow feed photo until the original is ready", async ({ page }) => {
    const createdAt = new Date().toISOString();
    const author = { id: "artist", username: "artist", avatarKey: null, displayName: "Artist", createdAt };
    const post = { id: "layered", author, createdAt, imageKey: "layered.png", mediaType: "image", visibility: "public",
      text: "A summer evening", replyCount: 0, commentCount: 0, factCheckCount: 0 };
    await page.route(/\/feed\?/, (route) => route.fulfill({ headers: problem.headers, json: {
      items: [{ type: "post", id: post.id, createdAt, post }], nextCursor: null, caughtUp: false, boundaryIndex: null,
    } }));
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route(/\/media\/layered\.png/, async (route) => {
      if (!route.request().url().endsWith("?preview=1")) await gate;
      return route.fulfill({ path: image, headers: problem.headers });
    });
    const frame = page.locator(".feed-image-frame");
    const preview = frame.locator(".photo-preview");
    const detail = frame.locator(".photo-detail");
    try {
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(preview).toHaveCSS("opacity", "1");
      await expect(preview).not.toHaveCSS("filter", "none");
      await expect(detail).toHaveCSS("opacity", "0");
    } finally {
      release();
    }
    await expect(detail).toHaveCSS("animation-duration", "0.2s");
    await expect(detail).toHaveCSS("opacity", "1");
    await expect(detail).toHaveCSS("filter", "none");
    await expect(preview).toHaveCSS("visibility", "hidden");
  });

  test("Data Saver skips speculative inbox photos and a cold contact fades in once", async ({ page }) => {
    await page.addInitScript(() => {
      const connection = Object.assign(new EventTarget(), { saveData: true, effectiveType: "4g" });
      Object.defineProperty(navigator, "connection", { value: connection, configurable: true });
    });
    const contact = { id: "data-saver", username: "saver", avatarKey: "saver.png" };
    const requests = [];
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route(/\/media\/saver.png/, async (route) => {
      requests.push(route.request().url());
      await gate;
      await route.fulfill({ path: image, headers: problem.headers });
    });
    await page.route(/\/users\/mia\/following$/, (route) =>
      route.fulfill({ headers: problem.headers, json: { users: [contact] } }));
    await page.route(/\/conversations$/, (route) =>
      route.fulfill({ headers: problem.headers, json: { conversations: [
        { id: "user", isGroup: false, otherMember: contact, members: [contact], unreadCount: 0 },
      ] } }));
    const following = page.waitForResponse(/\/users\/mia\/following$/);
    await page.goto("/");
    await following;
    expect(requests).toEqual([]);
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    const avatar = page.locator('.inbox-avatar img[alt="saver"]');
    try {
      await nav.getByRole("link", { name: /^Chats/ }).click();
      await expect(avatar).toHaveCSS("opacity", "0");
      await expect.poll(() => requests).toEqual([`${API}/media/saver.png?thumb=160`]);
    } finally {
      release();
    }
    await expect(avatar).toHaveCSS("animation-duration", "0.15s");
    await expect(avatar).toHaveCSS("opacity", "1");
    await nav.getByRole("link", { name: /^Snaps/ }).click();
    await expect(avatar).toHaveCSS("opacity", "1");
    await expect(avatar).toHaveCSS("animation-name", "none");
  });

  test("a failed thumbnail uses the original once and then stable initials", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const chats = ["legacy", "broken"].map((username) => {
      const otherMember = { id: username, username, avatarKey: username + ".jpg" };
      return { id: username, isGroup: false, otherMember, members: [otherMember], unreadCount: 0 };
    });
    await page.route(/\/conversations$/, (route) =>
      route.fulfill({ headers: problem.headers, json: { conversations: chats } }));
    const originals = [];
    await page.route(/\/media\/(legacy|broken)\.jpg/, (route) => {
      const url = new URL(route.request().url());
      if (url.search) return route.fulfill(problem);
      originals.push(url.pathname);
      return url.pathname.includes("legacy")
        ? route.fulfill({ path: image, headers: problem.headers }) : route.fulfill(problem);
    });
    await page.goto("/dms");
    const legacy = page.locator('.inbox-avatar img[alt="legacy"]');
    await expect(legacy).toHaveAttribute("src", `${API}/media/legacy.jpg`);
    await expect(legacy).toHaveCSS("opacity", "1");
    await expect(legacy).toHaveCSS("animation-name", "none");
    await expect(page.locator('[data-conversation-id="broken"] .inbox-avatar')).toHaveText("BR");
    expect(originals.sort()).toEqual(["/media/broken.jpg", "/media/legacy.jpg"]);
  });
});

test.describe("Forum preferences", () => {
  // Each test browser is a new device. Keep layout tests separate from the
  // accounts that exercise encryption and the real per-account device limit.
  test.use({ storageState: ".auth/ivy.json" });

  test("Feed settings keep the centered column, scroll range and last choice during rapid saves", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1496, height: 888 });
    const preferences = {
      feedMode: "classic", filterFeedByMode: false, suggestionsEnabled: true, showShorts: true,
      forYouDiscoveryPlatforms: [], forYouDailyMinutes: 10, suggestionRevision: 0, suggestionFeedback: [],
    };
    const writes = [];
    const createdAt = new Date().toISOString();
    await page.route(`${API}/media/mode-check.png*`, (route) => route.fulfill({ path: image, headers: problem.headers }));
    await page.route(/\/feed\?/, (route) => route.fulfill({
      headers: problem.headers, json: {
        items: [{ type: "post", id: "mode-check", createdAt, post: {
          id: "mode-check", author: { id: "creator", username: "creator", avatarKey: null, displayName: "Creator" },
          text: "A photo for the weekend", mediaType: "image", imageKey: "mode-check.png", createdAt, visibility: "public",
          replyCount: 0, commentCount: 0, factCheckCount: 0,
        } }],
        nextCursor: null, caughtUp: false, boundaryIndex: null,
      },
    }));
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route(`${API}/feed/preferences`, async (route) => {
      const method = route.request().method();
      if (method === "GET") return route.fulfill({ json: preferences, headers: problem.headers });
      if (method !== "PATCH") return route.continue();
      const patch = route.request().postDataJSON();
      writes.push(patch.feedMode);
      if (writes.length === 1) await gate;
      Object.assign(preferences, patch);
      return route.fulfill({ status: 204, headers: problem.headers });
    });
    await page.goto("/");
    const header = page.locator(".app-page-header");
    await page.getByRole("button", { name: "Write a post", exact: true }).click();
    const post = page.getByRole("dialog", { name: "New post" });
    await expect(post).toBeVisible();
    const [column, composer, nav] = await Promise.all([
      header.boundingBox(), post.boundingBox(), page.getByRole("navigation", { name: "Primary navigation" }).boundingBox(),
    ]);
    expect(Math.abs(column.x + column.width / 2 - composer.x - composer.width / 2)).toBeLessThan(1);
    expect(nav.x).toBeLessThan(24);
    await post.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Feed settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Feed settings" });
    const option = (name) => settings.getByRole("button", { name, exact: true });
    await expect(option("Classic")).toHaveAttribute("aria-pressed", "true");
    await settings.evaluate((sheet) => Promise.all(sheet.getAnimations().map((animation) => animation.finished)));
    const box = await option("Classic").boundingBox();
    try {
      for (const mode of ["Reading", "Entertainment", "Classic", "Reading"]) {
        await option(mode).click();
        await expect(option(mode)).toHaveAttribute("aria-pressed", "true");
        expect(await option("Classic").boundingBox()).toEqual(box);
      }
      await expect.poll(() => writes.length).toBe(1);
    } finally {
      release();
    }
    await expect.poll(() => preferences.feedMode === "reading" && writes.length === 4).toBe(true);
    await expect(page.locator("[data-feed-mode]")).toHaveAttribute("data-feed-mode", "reading");

    await page.setViewportSize({ width: 1280, height: 515 });
    await settings.getByText("Platforms in Forum", { exact: true }).click();
    await option("Entertainment").click();
    const body = settings.locator(".sheet-body");
    await expect.poll(() => body.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    })).toBeGreaterThan(100);
    await expect(settings.getByLabel("Daily time limit")).toBeInViewport();
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    await expect(settings).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden");
    await expect(page.locator("[data-feed-mode]")).toHaveAttribute("data-feed-mode", "entertainment");
    const frame = page.locator(".feed-image-frame");
    await expect(frame).toBeVisible();
    await expect.poll(() => frame.evaluate((element) => {
      const image = element.querySelector("img:not([aria-hidden])");
      return image?.naturalWidth > 0 && image.clientHeight > 160 && image.clientHeight === element.clientHeight;
    })).toBe(true);
  });
});

test.describe("For You training", () => {
  test.use({ storageState: ".auth/ivy.json" });

  test("swipes, keyboard, undo and reset persist across visits without changing sources or time", async ({ page, context }) => {
    const path = API + "/feed/preferences";
    const preferences = () => context.request.get(path).then(response => response.json());
    const previous = await preferences();
    const platforms = ["youtube", "bluesky", "mastodon"];
    const feedback = API + "/feed/suggestions/feedback";
    const createdAt = new Date().toISOString();
    const rows = Array.from({ length: 10 }, (_, i) => {
      const platform = platforms[i % 3];
      const id = "qa-" + i;
      const profileUrl = "https://example.test/creator/" + id;
      return {
        item: { type: "external", id, createdAt, external: {
          platform, externalId: id, text: "Sample " + i + " about hiking and #mountains",
          authorHandle: id, authorName: "Creator " + i, profileUrl, authorAvatarUrl: null,
          mediaUrl: null, thumbnailUrl: null, url: profileUrl + "/post/1", publishedAt: createdAt,
        } },
        context: id, key: "source:" + platform + ":" + profileUrl,
      };
    });
    const pages = [];
    await page.route(/\/feed\?/, route => route.fulfill({
      headers: problem.headers, json: { items: [], nextCursor: null, caughtUp: false, boundaryIndex: null },
    }));
    await page.route(API + "/feed/suggestions/discover?*", route => {
      const index = Number(new URL(route.request().url()).searchParams.get("page"));
      pages.push(index);
      return route.fulfill({ headers: problem.headers, json: {
        posts: index ? rows.slice(3) : rows.slice(0, 3), unavailable: [], nextPage: index ? null : 1,
      } });
    });
    const dialog = page.getByRole("dialog", { name: "Train For You" });
    const card = dialog.getByRole("article", { name: "Training post" });
    const button = name => dialog.getByRole("button", { name, exact: true });
    const enter = async () => {
      await page.getByRole("button", { name: "Train", exact: true }).click();
      await expect(card).toBeVisible();
    };
    const swipe = async (x, y = 0) => {
      const box = await card.boundingBox();
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + x, cy + y, { steps: 6 });
      await page.mouse.up();
    };
    try {
      await context.request.patch(path, { data: {
        suggestionsEnabled: true, forYouDiscoveryPlatforms: platforms, forYouDailyMinutes: 10,
      } });
      await context.request.delete(feedback);
      const initial = await preferences();
      const invalid = await context.request.put(feedback, { data: {
        revision: initial.suggestionRevision, vote: "more", key: "train:0000000000000000", signals: ["private text"],
      } });
      expect(invalid.status()).toBe(400);
      await page.goto("/for-you");
      await expect(page.getByRole("timer")).toHaveText(/^\d+ min left$/);
      await expect(page.getByText("Sample 0 about", { exact: false }).first()).toBeVisible();
      await enter();
      await expect(card).toContainText("Sample 0");
      await swipe(14, 58);
      await swipe(13);
      expect((await preferences()).suggestionFeedback).toEqual([]);
      await swipe(124);
      await expect(card).toContainText("Sample 1");
      const first = (await preferences()).suggestionFeedback;
      expect(first).toHaveLength(1);
      expect(first[0].vote).toBe("more");
      expect(first[0].signals.length).toBeGreaterThan(1);
      expect(JSON.stringify(first)).not.toMatch(/hiking|mountains|creator|example\.test/i);
      await swipe(-124);
      await expect(card).toContainText("Sample 2");
      expect((await preferences()).suggestionFeedback.map(row => row.vote)).toEqual(["less", "more"]);
      await button("Undo").click();
      await expect(card).toContainText("Sample 1");
      expect((await preferences()).suggestionFeedback).toEqual(first);
      await button("Skip").click();
      await expect(card).toContainText("Sample 2");
      await dialog.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(card).toContainText("Sample 3");
      expect(pages).toContain(1);
      const last = await preferences();
      expect(last.suggestionFeedback[0].vote).toBe("less");
      await button("Close").click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText(/Sample 2 about/)).toHaveCount(0);
      await page.reload();
      await enter();
      await expect(card).toContainText("Sample 1");
      await button("Reset suggestions").click();
      const reset = page.getByRole("dialog", { name: "Reset suggestions?" });
      await reset.getByRole("button", { name: "Cancel" }).click();
      expect((await preferences()).suggestionFeedback).toEqual(last.suggestionFeedback);
      await button("Reset suggestions").click();
      await reset.getByRole("button", { name: "Reset", exact: true }).click();
      await expect(reset).toHaveCount(0);
      await expect(card).toContainText("Sample 0");
      expect(await preferences()).toMatchObject({
        suggestionFeedback: [], forYouDiscoveryPlatforms: platforms, suggestionsEnabled: true, forYouDailyMinutes: 10,
      });
      const stale = await context.request.put(feedback, { data: { ...first[0], revision: last.suggestionRevision } });
      expect(stale.status()).toBe(409);
      await button("Less like this").click();
      await expect(card).toContainText("Sample 1");
      expect((await preferences()).suggestionFeedback.map(entry => entry.vote)).toEqual(["less"]);
      await button("Close").click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("timer")).toHaveText(/^\d+ min left$/);
    } finally {
      await page.goto("about:blank");
      await context.request.delete(feedback);
      await context.request.patch(path, { data: {
        suggestionsEnabled: previous.suggestionsEnabled,
        forYouDiscoveryPlatforms: previous.forYouDiscoveryPlatforms,
        forYouDailyMinutes: previous.forYouDailyMinutes,
      } });
    }
  });
});

test("For You adds public posts after Forum and keeps the daily limit on reopening", async ({ page, context }) => {
  const preferencePath = `${API}/feed/preferences`;
  const previous = await context.request.get(preferencePath).then((response) => response.json());
  const platforms = ["youtube", "bluesky", "mastodon"];
  const publicPosts = Array.from({ length: 19 }, (_, index) => {
    const platform = platforms[index % platforms.length];
    const url = `https://example.test/${platform}/${index + 1}`;
    return {
      item: {
        type: "external", id: `public-${index}`, createdAt: new Date().toISOString(),
        external: {
          platform, externalId: String(index), authorHandle: "fixture", authorName: "Public creator",
          authorAvatarUrl: null, profileUrl: `https://example.test/${platform}`,
          text: `Discovery sample ${index + 1}`, mediaUrl: index === 1 ? `${WEB}/apple-touch-icon.png` : null,
          thumbnailUrl: index === 1 ? `${WEB}/icon-32.png` : null, url,
          publishedAt: new Date().toISOString(),
        },
      },
      key: `source:${platform}:https://example.test/${platform}`, context: "Public creator",
    };
  });

  async function save(change) {
    const response = page.waitForResponse((response) => response.url() === preferencePath &&
      response.request().method() === "PATCH" && response.ok());
    await change();
    await response;
  }

  let limitReached = false;
  await page.route(`${API}/feed/suggestions/session`, (route) => {
    const { action } = route.request().postDataJSON();
    return route.fulfill({
      headers: problem.headers,
      json: {
        state: action === "pause" ? "paused" : limitReached ? "limit" : "active",
        remainingMs: limitReached ? 0 : 300_000,
        leaseMs: limitReached ? 0 : 20_000,
        resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
  });
  await page.route(`${API}/feed/suggestions/discover?*`, (route) => route.fulfill({
    headers: problem.headers,
    json: { posts: publicPosts, unavailable: [] },
  }));

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Feed settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Feed settings" });
    if (await settings.getByRole("switch", { name: "For You suggestions" }).getAttribute("aria-checked") === "false") {
      await save(() => settings.getByRole("switch", { name: "For You suggestions" }).click());
    }
    await expect(settings.getByLabel("Daily time limit")).toHaveValue(String(previous.forYouDailyMinutes));
    await save(() => settings.getByLabel("Daily time limit").selectOption("5"));
    await settings.getByText("Discover beyond Forum", { exact: true }).click();
    for (const name of ["YouTube", "Bluesky", "Mastodon"]) {
      await save(() => settings.getByRole("switch", { name, exact: true }).click());
      await expect(settings.getByRole("switch", { name, exact: true })).toHaveAttribute("aria-checked", "true");
    }
    const saved = await context.request.get(preferencePath).then((response) => response.json());
    expect(saved).toMatchObject({ forYouDailyMinutes: 5, forYouDiscoveryPlatforms: platforms });

    await settings.getByRole("button", { name: "Close", exact: true }).click();
    const views = page.getByRole("navigation", { name: "Feed views" });
    await views.getByRole("link", { name: "News", exact: true }).click();
    await expect(views.getByRole("heading", { name: "News" })).toBeVisible();
    await views.getByRole("link", { name: "For You", exact: true }).click();
    const forYou = page.getByRole("main", { name: "For You", exact: true });
    await expect(forYou.getByRole("timer")).toHaveText("5 min left");
    const discovery = forYou.getByRole("region", { name: "Public discovery" });
    const scrollToEnd = () => discovery.evaluate(() => {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    });
    await scrollToEnd();
    await expect(discovery.getByText("Discovery sample 1", { exact: true })).toBeVisible();
    await expect(discovery.getByText("Discovery sample 8", { exact: true })).toBeVisible();
    const less = discovery.getByRole("button", { name: "Less like Public creator", exact: true }).first();
    await less.click();
    await expect(discovery.getByText("Discovery sample 1", { exact: true })).toHaveCount(0);
    await forYou.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(discovery.getByText("Discovery sample 1", { exact: true })).toBeVisible();
    // Closing a photo from a recommendation should leave its parent and its limit intact.
    await discovery.getByRole("button", { name: "Enlarge photo by @fixture" }).tap();
    const photo = page.getByRole("dialog", { name: "Photo", exact: true });
    await expect(photo.getByRole("img")).toHaveAttribute("src", `${WEB}/apple-touch-icon.png`);
    await page.keyboard.press("Escape");
    await expect(photo).toHaveCount(0);
    await expect(forYou.getByRole("timer")).toBeVisible();
    await scrollToEnd();
    await expect(discovery.getByText("Discovery sample 9", { exact: true })).toBeVisible();
    await expect(forYou.getByRole("link", { name: /on YouTube/ }).first()).toHaveAttribute("href", /^https:\/\/example\.test\/youtube/);

    limitReached = true;
    await views.getByRole("link", { name: "Forum", exact: true }).click();
    await expect(page.getByText("Discovery sample 1", { exact: true })).toHaveCount(0);
    await views.getByRole("link", { name: "For You", exact: true }).click();
    await expect(forYou.getByRole("status")).toContainText("You’ve reached your For You limit");
    await expect(forYou.getByRole("region", { name: "Public discovery" })).toHaveCount(0);
  } finally {
    await context.request.patch(preferencePath, {
      data: {
        suggestionsEnabled: previous.suggestionsEnabled,
        forYouDiscoveryPlatforms: previous.forYouDiscoveryPlatforms,
        forYouDailyMinutes: previous.forYouDailyMinutes,
      },
    });
  }
});
