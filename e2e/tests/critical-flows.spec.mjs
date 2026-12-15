import { randomBytes } from "node:crypto";
import { test, expect } from "@playwright/test";
import { API, PASSWORD, email } from "../seed.mjs";
import { fileURLToPath } from "node:url";

test.use({ actionTimeout: 12_000 });

const WEB = process.env.E2E_WEB ?? "http://localhost:5173";
const image = fileURLToPath(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url));
const problem = {
  status: 503,
  headers: { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" },
  json: { error: "Try again in a moment" },
};

test.beforeEach(async ({ context }) => {
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.origin === API || url.origin === WEB ? route.continue() : route.abort();
  });
  await context.request.post(`${API}/users/me/update-notice/acknowledge`);
});

test("registration, first follow and chat start recover from failed responses", async ({ browser, browserName, context }) => {
  const invite = await context.request.post(`${API}/invitations`);
  expect(invite.ok()).toBe(true);
  const { code } = await invite.json();
  const guest = await browser.newContext({ baseURL: WEB, serviceWorkers: "block" });
  try {
    const page = await guest.newPage();
    const username = `qa${browserName}${Date.now().toString(36)}`;
    let signups = 0;
    await page.route(`${API}/auth/register`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      if (++signups === 1) return route.fulfill(problem);
      return route.continue();
    });

    await page.goto("/register");
    await page.getByPlaceholder("Email", { exact: true }).fill(email(username));
    await page.getByPlaceholder("Username").fill(username);
    await page.getByPlaceholder(/Password/).fill(PASSWORD);
    await page.getByPlaceholder("Invitation code").fill(code);
    await page.getByRole("checkbox", { name: /accept the community rules/i }).check();
    const submit = page.getByRole("button", { name: "Create account" });
    await submit.evaluate((button) => {
      const form = button.form;
      form.requestSubmit(button);
      form.requestSubmit(button);
    });
    await expect(page.getByRole("alert")).toContainText("Try again in a moment");
    expect(signups).toBe(1);
    await expect(page.getByPlaceholder("Username")).toHaveValue(username);
    await expect(page.getByPlaceholder(/Password/)).toHaveValue(PASSWORD);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page).toHaveURL(`${WEB}/`);
    expect(signups).toBe(2);

    await guest.request.post(`${API}/users/me/update-notice/acknowledge`);
    await page.goto("/u/mia");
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
  await page.getByRole("button", { name: "Create a story" }).click();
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

test("encrypted Snap reconnects after a lost response and reaches its recipient once", async ({ page, context, browser }) => {
  const recipient = await browser.newContext({ baseURL: WEB, storageState: ".auth/mia.json", serviceWorkers: "block" });
  try {
    const receiver = await recipient.newPage();
    const registered = receiver.waitForResponse((response) =>
      response.url() === `${API}/users/me/encryption-keys` && response.request().method() === "POST" && response.ok()
    );
    await receiver.goto("/dms");
    await registered;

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
    await page.goto("/snaps?camera=1&snapTo=mia");
    await page.locator("#camera-file-picker").setInputFiles(image);
    await page.getByRole("button", { name: "Send Snap", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Your encrypted Snap is queued" })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByRole("status").filter({ hasText: "Queued Snaps have been sent" })).toBeVisible();
    expect(attempts).toBe(2);
    const inbox = await recipient.request.get(`${API}/snaps/inbox`);
    expect((await inbox.json()).snaps.filter(({ id }) => id === snapId)).toHaveLength(1);
    const sent = await context.request.get(`${API}/snaps/sent`);
    expect((await sent.json()).snaps.filter(({ id }) => id === snapId)).toHaveLength(1);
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
