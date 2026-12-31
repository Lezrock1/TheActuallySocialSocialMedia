import { test, expect } from "@playwright/test";
import { API } from "../seed.mjs";
import { withKeyboard } from "../mobileViewport.mjs";
import { WEB } from "../testEnvironment.mjs";

const headers = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" };
const createdAt = new Date().toISOString();
const person = (username) => ({ id: username, username, displayName: username, avatarKey: null, createdAt });
const summary = { status: "open", serverNow: createdAt, startsAt: createdAt, windowEndsAt: new Date(Date.now() + 180_000).toISOString(), myPost: null, currentStreak: 0, bestStreak: 0 };

async function images(page) {
  return page.evaluate(() => ["#ed1212", "#1616ed"].map((color) => {
    const canvas = document.createElement("canvas"); canvas.width = 180; canvas.height = 320;
    const paint = canvas.getContext("2d"); paint.fillStyle = color; paint.fillRect(0, 0, 180, 320);
    return canvas.toDataURL("image/png").split(",")[1];
  })).then((values) => values.map((value) => Buffer.from(value, "base64")));
}

async function checkReplyDraft(page, field, media, progress) {
  await field.fill("Unsent reply");
  await withKeyboard(page, field, async () => {
    await media.tap();
    await expect(field).not.toBeFocused();
    await expect(field).toHaveValue("Unsent reply");
  });
  const paused = await progress.getAttribute("aria-valuenow");
  await page.clock.fastForward(12_000);
  await expect(progress).toHaveAttribute("aria-valuenow", paused);
  await expect(field).toHaveValue("Unsent reply");
  await field.fill("");
  await field.blur();
}

async function videoFixture(page, info) {
  const apple = info.project.name === "iphone";
  test.skip(apple && process.platform !== "darwin", "Synthetic MP4 capture needs the macOS WebKit media backend");
  const extension = apple ? "mp4" : "webm";
  const contentType = `video/${extension}`;
  const encoded = await page.evaluate(async (mimeType) => new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas"); canvas.width = 160; canvas.height = 240;
    const paint = canvas.getContext("2d");
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    const draw = window.setInterval(() => { paint.fillStyle = "#1616ed"; paint.fillRect(0, 0, 160, 240); }, 40);
    recorder.onerror = (event) => { window.clearInterval(draw); stream.getTracks().forEach((track) => track.stop()); reject(new Error(String(event))); };
    recorder.onstop = async () => {
      window.clearInterval(draw); stream.getTracks().forEach((track) => track.stop());
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      resolve(btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")));
    };
    recorder.start(); window.setTimeout(() => recorder.stop(), 2000);
  }), contentType);
  const clip = Buffer.from(encoded, "base64");
  expect(clip.length).toBeGreaterThan(0);
  return {
    extension,
    serve: (route) => {
      // WebKit checks byte-range support before playing an MP4.
      const range = route.request().headers().range?.match(/^bytes=(\d+)-(\d*)$/);
      if (!range) return route.fulfill({ headers, contentType, body: clip });
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1;
      if (start > end) return route.fulfill({ status: 416, headers: { ...headers, "content-range": `bytes */${clip.length}` } });
      return route.fulfill({
        status: 206, contentType, body: clip.subarray(start, end + 1),
        headers: { ...headers, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${clip.length}` },
      });
    },
  };
}

test.beforeEach(async ({ context }, info) => {
  await context.setExtraHTTPHeaders({ "x-forwarded-for": `198.51.100.${info.testId.split("").reduce((total, char) => total + char.charCodeAt(0), 0) % 200 + 30}` });
  await context.request.post(`${API}/users/me/update-notice/acknowledge`);
});

test("Stories decode atomically, pause while replying or holding, and advance across authors", async ({ page }, info) => {
  const [red, blue] = await images(page);
  await page.clock.install();
  const story = (id, imageKey) => ({ id, imageKey, videoKey: null, audioKey: null, audioDurationMs: null, text: null, createdAt, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), visibility: "public", circle: null, meetup: null, reactionCounts: [], myReaction: null });
  await page.route(/\/stories$/, (route) => route.fulfill({ headers, json: { groups: [
    { author: person("mia"), stories: [story("first", "story-red.png"), story("second", "story-blue.png")] },
    { author: person("noah"), stories: [story("third", "story-last.png")] },
  ] } }));
  let releaseRed, releaseBlue;
  const redGate = new Promise((resolve) => { releaseRed = resolve; });
  const blueGate = new Promise((resolve) => { releaseBlue = resolve; });
  await page.route(/\/media\/story-/, async (route) => {
    const redImage = route.request().url().includes("story-red");
    if (redImage) await redGate;
    else if (route.request().url().includes("story-blue")) await blueGate;
    await route.fulfill({ headers, contentType: "image/png", body: redImage ? red : blue });
  });
  await page.goto("/?story=first");
  let dialog = page.getByRole("dialog", { name: "Stories from @mia" });
  const progress = () => page.getByRole("progressbar", { name: "Story progress" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Story 1 from @mia" })).toHaveCount(0);
  await expect(dialog.getByRole("status", { name: "Loading Story 1 from @mia" })).toBeVisible();
  await page.clock.fastForward(12_000);
  await expect(progress()).toHaveAttribute("aria-valuenow", "0");
  releaseRed();
  await expect(dialog.getByRole("img", { name: "Story 1 from @mia" })).toBeVisible();
  await expect(dialog.getByRole("status", { name: "Loading Story 1 from @mia" })).toHaveCount(0);
  await dialog.getByPlaceholder("Reply to @mia...").focus();
  await dialog.getByPlaceholder("Reply to @mia...").press("ArrowRight");
  await expect(dialog.getByRole("img", { name: "Story 1 from @mia" })).toBeVisible();
  const paused = await progress().getAttribute("aria-valuenow");
  await page.clock.fastForward(12_000);
  await expect(progress()).toHaveAttribute("aria-valuenow", paused);
  await checkReplyDraft(page, dialog.getByPlaceholder("Reply to @mia..."),
    dialog.getByRole("button", { name: "Next story" }), progress());
  await page.clock.fastForward(7500);
  await expect(dialog.getByRole("img", { name: "Story 2 from @mia" })).toHaveCount(0);
  await expect(dialog.getByRole("img", { name: "Story 1 from @mia" })).toHaveCount(0);
  releaseBlue();
  await expect(dialog.getByRole("img", { name: "Story 2 from @mia" })).toBeVisible();
  const next = dialog.getByRole("button", { name: "Next story" });
  await next.dispatchEvent("pointerdown", { clientX: 200, clientY: 200 });
  await page.clock.fastForward(12_000);
  await expect(dialog.getByRole("img", { name: "Story 2 from @mia" })).toBeVisible();
  await next.dispatchEvent("pointerup", { clientX: 200, clientY: 200 });
  await page.clock.fastForward(7500);
  dialog = page.getByRole("dialog", { name: "Stories from @noah" });
  await expect(dialog.getByRole("img", { name: "Story 1 from @noah" })).toBeVisible();
  await page.screenshot({ path: `screenshots/${info.project.name}/story-experience.png`, animations: "disabled" });
  const mobileViewport = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 1000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: `screenshots/${info.project.name}/story-experience-desktop.png`, animations: "disabled" });
  await page.setViewportSize(mobileViewport);
  await dialog.getByRole("button", { name: "Next story" }).dispatchEvent("pointerdown", { clientX: 200, clientY: 200 });
  await dialog.getByRole("button", { name: "Next story" }).dispatchEvent("pointerup", { clientX: 200, clientY: 310 });
  await expect(dialog).toHaveCount(0);
});

test("failed Story images can retry without advancing or exposing an incomplete image", async ({ page }) => {
  const [red] = await images(page);
  await page.clock.install();
  await page.route(/\/stories$/, (route) => route.fulfill({ headers, json: { groups: [{ author: person("mia"), stories: [{ id: "retry-story", imageKey: "retry-story.png", videoKey: null, audioKey: null, audioDurationMs: null, reactionCounts: [], myReaction: null, createdAt }] }] } }));
  await page.route(/\/media\/retry-story.png/, (route) => route.request().url().includes("retry=")
    ? route.fulfill({ headers, contentType: "image/png", body: red }) : route.fulfill({ headers, status: 503 }));
  await page.goto("/?story=retry-story");
  const dialog = page.getByRole("dialog", { name: "Stories from @mia" });
  await expect(dialog.getByRole("button", { name: "Retry Story 1 from @mia", exact: true })).toBeVisible();
  await page.clock.fastForward(20_000);
  await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
  await dialog.getByRole("button", { name: "Retry Story 1 from @mia", exact: true }).click();
  await expect(dialog.getByRole("img", { name: "Story 1 from @mia" })).toBeVisible();
});

test("Moment identities survive refresh and slow media never overlays another person's picture", async ({ page }, info) => {
  const [red, blue] = await images(page);
  await page.clock.install();
  const mine = { id: "moment-leo", user: person("leo"), imageKey: "moment-red.png", mediaType: "image", caption: "Red Moment", late: false, lateBySeconds: 0, createdAt };
  const theirs = { ...mine, id: "moment-mia", user: person("mia"), imageKey: "moment-blue.png", caption: "Blue Moment" };
  await page.route(/\/moments\/today$/, (route) => route.fulfill({ headers, json: { ...summary, myPost: mine } }));
  let reads = 0;
  await page.route(/\/moments\/today\/feed$/, (route) => route.fulfill({ headers, json: { locked: false, friendPostCount: 1, posts: reads++ ? [mine, theirs] : [theirs, mine] } }));
  await page.route(/\/moments\/posts\/.*\/reactions$/, (route) => route.fulfill({ headers, json: { reactions: [] } }));
  let releaseBlue;
  const blueGate = new Promise((resolve) => { releaseBlue = resolve; });
  await page.route(/\/media\/moment-/, async (route) => {
    if (route.request().url().includes("blue")) await blueGate;
    await route.fulfill({ headers, contentType: "image/png", body: route.request().url().includes("blue") ? blue : red });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Today's Moment" }).click();
  const dialog = page.getByRole("dialog", { name: "Today's Moment", exact: true });
  await expect(dialog).toHaveCSS("opacity", "1");
  await expect(dialog.getByRole("img", { name: "Moment from @leo" })).toBeVisible();
  const redPixel = await dialog.getByRole("img", { name: "Moment from @leo" }).evaluate(async (image) => {
    const bitmap = await createImageBitmap(await (await fetch(image.currentSrc, { credentials: "include" })).blob());
    const canvas = document.createElement("canvas"); canvas.width = 1; canvas.height = 1;
    const paint = canvas.getContext("2d"); paint.drawImage(bitmap, 0, 0, 1, 1);
    const pixel = Array.from(paint.getImageData(0, 0, 1, 1).data); bitmap.close(); return pixel;
  });
  expect(redPixel[0]).toBeGreaterThan(200);
  expect(redPixel[2]).toBeLessThan(50);
  await page.clock.fastForward(31_000);
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect(dialog.getByRole("img", { name: "Moment from @leo" })).toBeVisible();
  await dialog.getByRole("button", { name: "Previous Moment" }).click();
  await expect(dialog.getByText("@mia", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Moment from @leo" })).toHaveCount(0);
  await expect(dialog.getByRole("img", { name: "Moment from @mia" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Next Moment" }).click();
  releaseBlue();
  await expect(dialog.getByRole("img", { name: "Moment from @leo" })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Moment from @mia" })).toHaveCount(0);
  await page.screenshot({ path: `screenshots/${info.project.name}/moment-stable-media.png`, animations: "disabled" });
});

test("feed video keeps its poster and loading status until playback data is ready", async ({ page }, info) => {
  const clip = await videoFixture(page, info);
  await page.route(/\/feed\?/, (route) => route.fulfill({ headers, json: {
    items: [{ type: "post", id: "video-feed-item", createdAt, post: {
      id: "video-feed-post", author: person("mia"), text: "Video post", imageKey: `feed-clip.${clip.extension}`, mediaType: "video",
      createdAt, visibility: "public", circle: null, parentPostId: null, pollId: null, replyCount: 0, commentCount: 0, factCheckCount: 0,
    } }],
    nextCursor: null, caughtUp: false, boundaryIndex: null,
  } }));
  await page.route(/\/media\/feed-clip\.(?:webm|mp4)\?poster=1/, (route) => route.fulfill({ headers, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") }));
  let releaseVideo;
  const videoGate = new Promise((resolve) => { releaseVideo = resolve; });
  let videoRequests = 0;
  await page.route(/\/media\/feed-clip\.(?:webm|mp4)$/, async (route) => { videoRequests++; await videoGate; await clip.serve(route); });
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Loading post video" })).toBeVisible();
  await expect.poll(() => videoRequests).toBeGreaterThan(0);
  releaseVideo();
  await expect(page.getByRole("status", { name: "Loading post video" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry video" })).toHaveCount(0);
});

test("Snaps load without consuming, pause for hold and reply, and advance without replaying stale inbox entries", async ({ page }, info) => {
  await page.addInitScript(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Test camera unavailable", "NotAllowedError"); }; });
  const [red, blue] = await images(page);
  await page.clock.install();
  const snaps = ["red", "blue"].map((color) => ({ id: `snap-${color}`, sender: person("mia"), imageKey: `snap-${color}.png`, text: `${color} Snap`, isEncrypted: false, encryptedPayload: null, createdAt, viewedAt: null }));
  await page.route(/\/snaps\/inbox$/, (route) => route.fulfill({ headers, json: { snaps, recentlyViewed: [] } }));
  await page.route(/\/snaps\/streaks$/, (route) => route.fulfill({ headers, json: { streaks: [] } }));
  const viewed = [];
  await page.route(/\/snaps\/snap-(red|blue)\/view$/, (route) => {
    if (route.request().method() !== "OPTIONS") viewed.push(route.request().url().split("/").at(-2));
    return route.fulfill({ status: 204, headers: { ...headers, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type,x-forwarded-for" } });
  });
  let releaseRed, releaseBlue;
  const redGate = new Promise((resolve) => { releaseRed = resolve; });
  const blueGate = new Promise((resolve) => { releaseBlue = resolve; });
  await page.route(/\/media\/snap-/, async (route) => {
    const isRed = route.request().url().includes("snap-red");
    await (isRed ? redGate : blueGate);
    await route.fulfill({ headers, contentType: "image/png", body: isRed ? red : blue });
  });
  await page.goto("/snaps");
  const row = page.getByRole("region", { name: "Received Snaps" }).getByRole("button", { name: /New Snap/ });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("New Snap · 2");
  await row.click();
  await expect(page.getByRole("dialog", { name: "Opening Snap", exact: true })).toBeVisible();
  await page.clock.fastForward(12_000);
  expect(viewed).toEqual([]);
  await page.getByRole("button", { name: "Cancel opening Snap" }).click();
  releaseRed();
  await expect(page.getByRole("dialog", { name: "Opening Snap", exact: true })).toHaveCount(0);
  expect(viewed).toEqual([]);
  await row.click();
  const dialog = page.getByRole("dialog", { name: "Snap from @mia", exact: true });
  await expect(dialog).toHaveCSS("opacity", "1");
  const image = dialog.getByRole("img", { name: "Snap from @mia", exact: true });
  await expect(image).toBeVisible();
  await expect.poll(() => viewed.length).toBe(1);
  const field = dialog.getByPlaceholder("Quick reply");
  await field.focus();
  const progress = page.getByRole("progressbar", { name: "Snap progress" });
  const paused = await progress.getAttribute("aria-valuenow");
  await page.clock.fastForward(12_000);
  await expect(progress).toHaveAttribute("aria-valuenow", paused);
  await checkReplyDraft(page, field, image, progress);
  await image.dispatchEvent("pointerdown", { clientX: 150, clientY: 250 });
  await page.clock.fastForward(12_000);
  await expect(dialog.getByText("red Snap", { exact: true })).toBeVisible();
  await image.dispatchEvent("pointerup", { clientX: 150, clientY: 250 });
  await image.click();
  await expect(page.getByRole("dialog", { name: "Opening Snap", exact: true })).toBeVisible();
  await expect(image).toHaveCount(0);
  releaseBlue();
  await expect(dialog.getByText("blue Snap", { exact: true })).toBeVisible();
  await expect.poll(() => viewed).toEqual(["snap-red", "snap-blue"]);
  await expect(dialog.getByRole("button", { name: "Reply with a Snap" })).toBeVisible();
  await page.screenshot({ path: `screenshots/${info.project.name}/snap-experience.png`, animations: "disabled" });
  await image.click();
  await page.clock.fastForward(300);
  await expect(dialog).toHaveCount(0);
  expect(viewed).toEqual(["snap-red", "snap-blue"]);
});

test("Snap camera replies open the camera with the sender selected", async ({ page }) => {
  const [red] = await images(page);
  await page.addInitScript(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Test camera unavailable", "NotAllowedError"); }; });
  await page.route(/\/snaps\/inbox$/, (route) => route.fulfill({ headers, json: { snaps: [{ id: "camera-reply", sender: person("mia"), imageKey: "snap-camera.png", text: null, isEncrypted: false, createdAt }], recentlyViewed: [] } }));
  await page.route(/\/media\/snap-camera.png/, (route) => route.fulfill({ headers, contentType: "image/png", body: red }));
  await page.route(/\/snaps\/camera-reply\/view$/, (route) => route.fulfill({ headers, status: 204 }));
  await page.goto("/snaps");
  await page.getByRole("region", { name: "Received Snaps" }).getByRole("button", { name: /New Snap/ }).click();
  const before = await page.evaluate(() => history.length);
  await page.getByRole("button", { name: "Reply with a Snap" }).click();
  await expect(page).toHaveURL(`${WEB}/snaps`);
  expect(await page.evaluate(() => history.length)).toBe(before);
  await expect(page.getByRole("button", { name: "Close camera", exact: true })).toBeVisible();
  await expect(page.locator("#camera-file-picker")).toHaveCount(1);
});

test("Snap receipts prioritize unread Snaps, then the latest activity in either direction", async ({ page }, info) => {
  const theme = info.project.name === "android" ? "dark" : "light";
  await page.addInitScript((value) => localStorage.setItem("intouch:theme", value), theme);
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const [mia, noah, ivy, ben, ellie] = ["Mia", "Noah", "Ivy", "Ben", "Ellie"].map(person);
  const snap = (sender, minutes, viewedAt = null) => ({
    id: `${sender.id}-${minutes}`, sender, imageKey: "snap-receipt.png", createdAt: ago(minutes), viewedAt,
    text: null, isEncrypted: false, encryptedPayload: null,
  });
  const receipt = (recipient, minutes, viewedAt = null) => ({
    id: `sent-${recipient.id}`, recipient, createdAt: ago(minutes), viewedAt,
  });
  const [image] = await images(page);
  await page.route(/\/media\/snap-receipt.png/, (route) => route.fulfill({ headers, contentType: "image/png", body: Buffer.from(image, "base64") }));
  await page.route(/\/users\/leo\/following$/, (route) => route.fulfill({ headers, json: { users: [ellie] } }));
  await page.route(/\/snaps\/inbox$/, (route) => route.fulfill({ headers, json: {
    snaps: [snap(mia, 5), snap(mia, 10)], recentlyViewed: [snap(ben, 25, ago(7)), snap(ivy, 30, ago(12))],
  } }));
  const openedAt = ago(4);
  await page.route(/\/snaps\/sent$/, (route) => route.fulfill({ headers, json: {
    snaps: [receipt(mia, 1), receipt(noah, 2), receipt(ben, 20), receipt(ivy, 40, openedAt)],
  } }));
  await page.route(/\/snaps\/streaks$/, (route) => route.fulfill({ headers, json: {
    streaks: [{ friend: mia, currentStreak: 12, atRisk: true }, { friend: noah, currentStreak: 4 }],
  } }));
  await page.goto("/snaps");
  const rows = page.locator(".conversation-row");
  await expect(rows).toHaveCount(5);
  await expect(rows).toHaveText([/Mia.*New Snap · 2/, /Noah.*Sent/, /Ivy.*Opened/, /Ben.*Opened by you/, /Ellie/]);
  await expect(rows.first().locator(".snap-status rect")).toBeVisible();
  await expect(rows.nth(3).locator(".snap-status svg")).toHaveAttribute("fill", "none");
  await expect(rows.nth(2).locator("time")).toHaveAttribute("datetime", openedAt);
  for (const width of [320, 390, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: info.outputPath(`snaps-${width}.png`), animations: "disabled", scale: "css" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator(".snap-status .truncate").evaluateAll((labels) =>
      labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent))).toEqual([]);
  }
  await page.getByRole("tab", { name: /New Snaps/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Mia");
});

test("queued Snaps keep sending after the camera closes and show Sending, Sent or Not sent", async ({ page, context }, info) => {
  await page.addInitScript(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Test camera unavailable", "NotAllowedError"); }; });
  const { user } = await (await context.request.get(`${API}/auth/me`)).json();
  const [mia, noah] = ["Mia", "Noah"].map(person);
  const queued = (recipient, index) => ({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    queuedAt: new Date(Date.now() - 60_000).toISOString(),
    body: {
      clientRequestId: `00000000-0000-4000-8000-00000000000${index}`,
      imageKey: `queued-${index}.bin`,
      encryptedPayload: {
        version: 2, imageIv: "a".repeat(16), textIv: "b".repeat(16), encryptedText: "c".repeat(24),
        wrappedKeys: { ["f".repeat(64)]: Buffer.alloc(1168).toString("base64") },
      },
      recipientUsernames: [recipient.username],
    },
  });
  await page.addInitScript(({ key, items }) => {
    if (sessionStorage.getItem("queue-seeded")) return;
    sessionStorage.setItem("queue-seeded", "1");
    localStorage.setItem(key, JSON.stringify(items));
  }, { key: `intouch:snap-send-queue:pq:${user.id}`, items: [queued(mia, 1), queued(noah, 2)] });

  let online = false;
  let deliveredAt = null;
  const attempts = [];
  await page.route(`${API}/snaps`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON();
    attempts.push(body.recipientUsernames[0]);
    if (!online) return route.abort("internetdisconnected");
    if (body.recipientUsernames[0] === "Mia") {
      deliveredAt = new Date().toISOString();
      return route.fulfill({ headers, status: 201, json: { snapId: "delivered" } });
    }
    return route.fulfill({ headers, status: 409, json: { error: "The recipient device keys changed. Refresh them and try again." } });
  });
  await page.route(/\/users\/leo\/following$/, (route) => route.fulfill({ headers, json: { users: [mia, noah] } }));
  await page.route(/\/snaps\/inbox$/, (route) => route.fulfill({ headers, json: { snaps: [], recentlyViewed: [] } }));
  await page.route(/\/snaps\/streaks$/, (route) => route.fulfill({ headers, json: { streaks: [] } }));
  await page.route(/\/snaps\/sent$/, (route) => route.fulfill({ headers, json: {
    snaps: deliveredAt ? [{ id: "delivered", recipient: mia, createdAt: deliveredAt, viewedAt: null }] : [],
  } }));

  await page.goto("/snaps");
  const rows = page.locator(".conversation-row");
  const status = (name) => rows.filter({ hasText: name }).locator(".snap-status");
  await expect(status("Mia")).toHaveAttribute("data-status", "sending");
  await expect.poll(() => attempts.length).toBeGreaterThan(0);
  await context.setOffline(true);
  for (const name of ["Mia", "Noah"]) {
    await expect(status(name)).toContainText("Sends when online");
    await expect(status(name).locator("svg")).toHaveAttribute("fill", "currentColor");
  }
  await page.setViewportSize({ width: 320, height: 760 });
  await page.screenshot({ path: info.outputPath("snap-queue-offline-320.png"), animations: "disabled", scale: "css" });
  expect(await page.locator(".snap-status .truncate").evaluateAll((labels) =>
    labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent))).toEqual([]);

  online = true;
  await context.setOffline(false);
  await expect(page.getByRole("button", { name: "Close camera" })).toHaveCount(0);
  await expect(status("Mia")).toHaveAttribute("data-status", "sent");
  await expect(status("Mia")).toContainText("Sent");
  await expect(status("Noah")).toHaveAttribute("data-status", "failed");
  await expect(status("Noah")).toContainText("Not sent");
  await expect(status("Noah")).toHaveAttribute("title", /device keys changed/);
  expect(await page.evaluate((key) => localStorage.getItem(key), `intouch:snap-send-queue:pq:${user.id}`)).toBeNull();
  const hintPlacement = () => status("Noah").evaluate((el) => {
    const box = el.getBoundingClientRect();
    const hint = el.querySelector(".snap-status-hint").getBoundingClientRect();
    if (hint.top >= box.bottom) return "hidden";
    return hint.left >= box.left && hint.right <= box.right + 0.5 && hint.bottom <= box.bottom + 0.5 ? "shown" : "clipped";
  });
  for (const width of [320, 390, 1366]) {
    await page.setViewportSize({ width, height: 760 });
    await page.screenshot({ path: info.outputPath(`snap-queue-${width}.png`), animations: "disabled", scale: "css" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator(".snap-status .truncate").evaluateAll((labels) =>
      labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent))).toEqual([]);
    expect(await hintPlacement(), `Tap to resend is never cut off at ${width}px`).toMatch(width === 320 ? /^hidden$/ : width === 1366 ? /^shown$/ : /^(shown|hidden)$/);
  }
  const retries = attempts.length;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(300);
  expect(attempts.length, "permanently rejected Snaps are not resent").toBe(retries);

  await rows.filter({ hasText: "Noah" }).getByRole("button", { name: /Not sent/ }).click();
  const review = page.getByRole("dialog", { name: "Snap not sent" });
  await expect(review).toContainText("No preview for this earlier upload.");
  await review.getByRole("button", { name: "Discard" }).click();
  await review.getByRole("button", { name: "Confirm discard" }).click();
  await expect(review).toHaveCount(0);
  await expect(status("Noah")).toHaveCount(0);
});

test("Snap viewer replays on a left tap and the list shows Opened before the server answers", async ({ page }) => {
  await page.addInitScript(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Test camera unavailable", "NotAllowedError"); }; });
  const [red] = await images(page);
  await page.clock.install();
  await page.route(/\/snaps\/inbox$/, (route) => route.fulfill({ headers, json: { snaps: [{ id: "replay", sender: person("mia"), imageKey: "snap-replay.png", text: null, isEncrypted: false, createdAt, viewedAt: null }], recentlyViewed: [] } }));
  await page.route(/\/snaps\/streaks$/, (route) => route.fulfill({ headers, json: { streaks: [] } }));
  await page.route(/\/media\/snap-replay.png/, (route) => route.fulfill({ headers, contentType: "image/png", body: red }));
  let releaseView;
  const viewGate = new Promise((resolve) => { releaseView = resolve; });
  await page.route(/\/snaps\/replay\/view$/, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...headers, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type,x-forwarded-for" } });
    await viewGate;
    return route.fulfill({ status: 204, headers });
  });
  await page.goto("/snaps");
  const list = page.getByRole("region", { name: "Received Snaps" });
  await list.getByRole("button", { name: /New Snap/ }).click();
  const dialog = page.getByRole("dialog", { name: "Snap from @mia", exact: true });
  await expect(dialog.getByRole("img", { name: "Snap from @mia", exact: true })).toBeVisible();
  const progress = page.getByRole("progressbar", { name: "Snap progress" });
  await page.clock.fastForward(4000);
  await expect.poll(async () => Number(await progress.getAttribute("aria-valuenow"))).toBeGreaterThan(30);
  await dialog.click({ position: { x: 8, y: 300 } });
  await expect.poll(async () => Number(await progress.getAttribute("aria-valuenow"))).toBeLessThan(15);
  await dialog.getByRole("button", { name: "Close Snap" }).click();
  await page.clock.fastForward(300);
  await expect(dialog).toHaveCount(0);
  const opened = list.getByRole("button", { name: /Opened by you/ });
  await expect(opened).toBeVisible();
  await expect(opened.locator(".snap-status svg")).toHaveAttribute("fill", "none");
  releaseView();
});

test("Snap video pauses on hold and advances once when the clip ends", async ({ page }, info) => {
  const [red] = await images(page);
  const clip = await videoFixture(page, info);
  const snaps = [{ id: "video", sender: person("mia"), imageKey: `clip.${clip.extension}`, text: "Video Snap", isEncrypted: false, createdAt }, { id: "photo", sender: person("mia"), imageKey: "after-video.png", text: "Next photo", isEncrypted: false, createdAt }];
  await page.route(/\/snaps\/inbox$/, (route) => route.fulfill({ headers, json: { snaps, recentlyViewed: [] } }));
  await page.route(/\/snaps\/(video|photo)\/view$/, (route) => route.fulfill({ headers, status: 204 }));
  await page.route(/\/media\/clip\.(?:webm|mp4)/, clip.serve);
  await page.route(/\/media\/after-video.png/, (route) => route.fulfill({ headers, contentType: "image/png", body: red }));
  await page.goto("/snaps");
  await page.getByRole("region", { name: "Received Snaps" }).getByRole("button", { name: /New Snap/ }).click();
  const video = page.getByLabel("Snap video from @mia", { exact: true });
  await expect(video).toBeVisible();
  await video.dispatchEvent("pointerdown", { clientX: 180, clientY: 200 });
  await expect(video).toHaveJSProperty("paused", true);
  await video.dispatchEvent("pointerup", { clientX: 180, clientY: 200 });
  await expect(page.getByText("Next photo", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(video).toHaveCount(0);
});

test("Story video pauses during a reply and advances to the next image on end", async ({ page }, info) => {
  const [red] = await images(page);
  const clip = await videoFixture(page, info);
  const base = { audioKey: null, audioDurationMs: null, text: null, createdAt, reactionCounts: [], myReaction: null };
  await page.route(/\/stories$/, (route) => route.fulfill({ headers, json: { groups: [{ author: person("mia"), stories: [{ ...base, id: "clip", imageKey: "video-poster.png", videoKey: `story-clip.${clip.extension}` }, { ...base, id: "image", imageKey: "after-clip.png", videoKey: null }] }] } }));
  await page.route(/\/media\/(video-poster|after-clip).png/, (route) => route.fulfill({ headers, contentType: "image/png", body: red }));
  await page.route(/\/media\/story-clip\.(?:webm|mp4)/, clip.serve);
  await page.goto("/?story=clip");
  const video = page.getByLabel("Story video", { exact: true });
  await expect(video).toBeVisible();
  await page.getByPlaceholder("Reply to @mia...").focus();
  await expect(video).toHaveJSProperty("paused", true);
  await page.getByPlaceholder("Reply to @mia...").blur();
  await expect(page.getByRole("img", { name: "Story 2 from @mia" })).toBeVisible({ timeout: 10_000 });
  await expect(video).toHaveCount(0);
});