import { test, expect } from "@playwright/test";
import { testDatabaseUrl, WEB } from "../testEnvironment.mjs";
import { PrismaClient } from "../../apps/api/node_modules/@prisma/client/default.js";
import { API } from "../seed.mjs";
import { readFile } from "node:fs/promises";

const database = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
test.afterAll(() => database.$disconnect());
test.beforeEach(async ({ context }, info) => {
  await context.setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${info.testId.split("").reduce((sum, char) => sum + char.charCodeAt(0), 0) % 240 + 1}` });
  await context.request.post(`${API}/users/me/update-notice/acknowledge`);
});

for (const theme of ["light", "dark"]) {
  test(`${theme} feed contains long clickable external links, an invites shortcut and borderless story previews`, async ({ page, context }, info) => {
    await page.addInitScript((value) => localStorage.setItem("intouch:theme", value), theme);
    const headers = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" };
    const image = await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url));
    await page.route(/\/media\/story-thumb/, (route) => route.fulfill({ contentType: "image/png", body: image }));
    const url = `https://example.test/@404mediaco/1175083025053424006?source=${"long-link-".repeat(35)}`;
    const text = `Long link example\nRE: ${url}\n\n${"UnbrokenText".repeat(45)}\n\n@not_an_intouch_user #external`;
    await page.route(/\/feed\?/, (route) => route.fulfill({ headers, json: {
      items: [{ type: "external", id: "external:overflow", createdAt: new Date().toISOString(), external: {
        platform: "mastodon", externalId: "overflow", authorHandle: "molly0xfff@hachyderm.io", authorName: "Molly White", authorAvatarUrl: null,
        profileUrl: "https://example.test/profile", text, mediaUrl: null, thumbnailUrl: null, url: "https://example.test/post", publishedAt: new Date().toISOString(),
      } }], nextCursor: null, caughtUp: false, boundaryIndex: null,
    } }));
    await page.route(/\/stories$/, (route) => route.fulfill({ headers, json: { groups: Array.from({ length: 10 }, (_, index) => ({
      author: { id: `story-author-${index}`, username: `friend${index}`, displayName: `Friend ${index}`, avatarKey: null, createdAt: new Date().toISOString() },
      stories: [{ id: `story-${index}`, imageKey: "story-thumb.png", audioKey: null, audioDurationMs: null, videoKey: null, text: null,
        viewedAt: null, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), visibility: "public", circle: null, meetup: null, reactionCounts: [], myReaction: null }],
    })) } }));
    await page.route(/\/external\/story-items$/, (route) => route.fulfill({ headers, json: { items: [{ id: "short-demo", platform: "youtube", title: "A Short", thumbnailUrl: `${API}/media/story-thumb.png`, url: "https://example.test/short", authorName: "Creator", authorAvatarUrl: null, live: false }] } }));
    await context.route("https://example.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>External link</title>External destination" }));
    await page.goto("/");
    const card = page.locator("article").filter({ hasText: "Long link example" });
    const link = card.getByRole("link", { name: url, exact: true });
    await expect(link).toHaveAttribute("href", url);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveCSS("text-decoration-line", "underline");
    await expect(card.locator('a[href^="/u/not_an_intouch"]')).toHaveCount(0);
    const bounds = await card.boundingBox();
    const linkBounds = await link.boundingBox();
    expect(linkBounds.x).toBeGreaterThanOrEqual(bounds.x);
    expect(linkBounds.x + linkBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => window.scrollTo(200, 0));
    expect(await page.evaluate(() => scrollX)).toBe(0);
    const story = page.getByRole("button", { name: "Stories from @friend0 · Unseen stories", exact: true });
    await expect(story).toBeVisible();
    expect(await story.locator('[class*="border-white"]').count()).toBe(0);
    const short = page.getByRole("link", { name: "Creator on YouTube: A Short", exact: true });
    expect(await short.locator('[class*="border-white"]').count()).toBe(0);
    const rowScroll = await story.evaluate((element) => { const row = element.parentElement; row.scrollLeft = 180; return row.scrollLeft; });
    expect(rowScroll).toBeGreaterThan(0);
    expect(await page.evaluate(() => scrollX)).toBe(0);
    await story.evaluate((element) => { element.parentElement.scrollLeft = 0; });
    await page.getByRole("button", { name: "Open settings menu", exact: true }).click();
    const invite = page.getByRole("menuitem", { name: "Invites", exact: true });
    await expect(invite).toHaveAttribute("href", "/invitations");
    await page.screenshot({ path: `screenshots/${info.project.name}/feed-overflow-menu-${theme}.png`, animations: "disabled" });
    await page.getByRole("button", { name: "Open settings menu", exact: true }).click();
    const popupPromise = page.waitForEvent("popup");
    await link.click();
    const popup = await popupPromise;
    await expect(popup).toHaveURL(url);
    await popup.close();
    await page.screenshot({ path: `screenshots/${info.project.name}/feed-overflow-links-${theme}.png`, animations: "disabled" });
    await page.setViewportSize({ width: 1440, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `screenshots/${info.project.name}/feed-overflow-desktop-${theme}.png`, animations: "disabled" });
  });
}

test("repost comments work for reposter and followers, notify and disappear when blocked", async ({ page, context, browser }, info) => {
  const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
  const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  const stamp = `comments-${Date.now()}-${info.project.name}`;
  const originalFollow = await database.follow.findUnique({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } } });
  await database.follow.upsert({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } }, create: { followerId: mia.id, followeeId: leo.id }, update: {} });
  const source = await database.externalFollow.create({ data: {
    userId: leo.id, platform: "bluesky", externalId: stamp, handle: stamp, displayName: "Source",
    profileUrl: "https://example.com/profile", lastSyncedAt: new Date(),
  } });
  const post = await database.externalPost.create({ data: {
    followId: source.id, platform: "bluesky", externalId: stamp, text: `Comment thread ${stamp}`,
    url: `https://example.com/${stamp}`, publishedAt: new Date(),
  } });
  const repost = await database.externalRepost.create({ data: {
    userId: leo.id, platform: "bluesky", externalId: stamp, authorHandle: stamp, profileUrl: "https://example.com/profile",
    text: `Comment thread ${stamp}`, url: post.url, publishedAt: post.publishedAt,
  } });
  const recipient = await browser.newContext({ storageState: ".auth/mia.json", extraHTTPHeaders: { "x-forwarded-for": "198.51.100.63" } });
  try {
    await page.goto("/");
    const card = page.locator("article").filter({ hasText: `Comment thread ${stamp}` }).first();
    await expect(card).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Write a comment", exact: true })).toHaveCount(0);
    await card.getByRole("button", { name: /^Comments/ }).click();
    const discussion = page.getByRole("dialog", { name: "Comments", exact: true });
    await discussion.getByRole("textbox", { name: "Write a comment", exact: true }).fill("First comment by Mia");
    await discussion.getByRole("button", { name: "Post", exact: true }).click();
    await expect(discussion.locator("p").filter({ hasText: "First comment by Mia" })).toBeVisible();
    await expect.poll(async () => (await database.comment.findFirst({ where: { repostId: repost.id, text: "First comment by Mia" } }))).not.toBeNull();
    const created = await database.comment.findFirst({ where: { repostId: repost.id, text: "First comment by Mia" } });
    expect(created.repostId).toBe(repost.id);
    const reply = await recipient.request.post(`${API}/external/reposts/${repost.id}/comments`, {
      data: { text: "Reply by Mia", parentCommentId: created.id },
    });
    expect(reply.status()).toBe(201);
    await page.reload();
    await card.getByRole("button", { name: /^Comments/ }).click();
    const replyRow = discussion.locator(".comment-enter").filter({ hasText: "Reply by Mia" }).last();
    await expect(replyRow).toBeVisible();
    await replyRow.getByRole("button", { name: "React with an emoji", exact: true }).click();
    await replyRow.getByRole("button", { name: "React with ❤️", exact: true }).click();
    await expect(replyRow.getByRole("button", { name: "1 reacted with ❤️", exact: true })).toBeVisible();
    const repostRow = await database.externalRepost.findUniqueOrThrow({ where: { id: repost.id } });
    expect(repostRow.commentCount).toBe(2);
  } finally {
    await database.commentLike.deleteMany({ where: { comment: { repostId: repost.id } } });
    await database.notification.deleteMany({ where: { comment: { repostId: repost.id } } });
    await database.comment.deleteMany({ where: { repostId: repost.id } });
    await database.externalRepost.deleteMany({ where: { id: repost.id } });
    await database.externalPost.deleteMany({ where: { id: post.id } });
    await database.externalFollow.deleteMany({ where: { id: source.id } });
    if (!originalFollow) await database.follow.deleteMany({ where: { followerId: mia.id, followeeId: leo.id } });
    await recipient.close();
  }
});

test("profiles list reposts for the reposter and followers and filter by source", async ({ page, browser }, info) => {
  const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
  const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  const stamp = `profile-${Date.now()}-${info.project.name}`;
  const originalFollow = await database.follow.findUnique({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } } });
  await database.follow.upsert({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } }, create: { followerId: mia.id, followeeId: leo.id }, update: {} });
  const repost = await database.externalRepost.create({ data: {
    userId: leo.id, platform: "mastodon", externalId: stamp, authorHandle: stamp, profileUrl: "https://example.com/profile",
    text: `Profile repost ${stamp}`, url: `https://example.com/${stamp}`, publishedAt: new Date(),
  } });
  const recipient = await browser.newContext({ storageState: ".auth/mia.json", extraHTTPHeaders: { "x-forwarded-for": "198.51.100.64" } });
  try {
    await page.goto("/u/leo");
    const card = page.locator("article").filter({ hasText: `Profile repost ${stamp}` });
    await expect(card).toBeVisible();
    await expect(card.getByRole("textbox", { name: "Write a comment", exact: true })).toBeVisible();
    const filters = page.getByRole("group", { name: "Show on this profile", exact: true });
    await filters.getByRole("button", { name: "InTouch posts", exact: true }).click();
    await expect(card).toHaveCount(0);
    await filters.getByRole("button", { name: "Bluesky reposts", exact: true }).click();
    await expect(filters.getByRole("button", { name: "Bluesky reposts", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(card).toHaveCount(0);
    await filters.getByRole("button", { name: "Mastodon reposts", exact: true }).click();
    await expect(card).toBeVisible();
    const timeline = async (client, filter = "all") => (await (await client.request.get(`${API}/users/leo/timeline?filter=${filter}`)).json()).items;
    expect((await timeline(recipient)).some((item) => item.external?.repostId === repost.id)).toBe(true);
    expect((await timeline(recipient, "intouch")).some((item) => item.external)).toBe(false);
    await database.follow.deleteMany({ where: { followerId: mia.id, followeeId: leo.id } });
    expect((await timeline(recipient)).some((item) => item.external)).toBe(false);
  } finally {
    await database.externalRepost.deleteMany({ where: { id: repost.id } });
    if (originalFollow) await database.follow.upsert({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } }, create: { followerId: mia.id, followeeId: leo.id }, update: {} });
    else await database.follow.deleteMany({ where: { followerId: mia.id, followeeId: leo.id } });
    await recipient.close();
  }
});

test("authors see who viewed their story and nobody else can", async ({ page, context, browser }, info) => {
  const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
  const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  const originalFollow = await database.follow.findUnique({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } } });
  await database.follow.upsert({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } }, create: { followerId: mia.id, followeeId: leo.id }, update: {} });
  const media = await context.request.post(`${API}/media`, { multipart: { file: { name: "story.png", mimeType: "image/png", buffer: await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url)) } } });
  expect(media.status()).toBe(201);
  const created = await context.request.post(`${API}/stories`, { data: { imageKey: (await media.json()).key, text: `Viewers ${info.project.name}` } });
  expect(created.status()).toBe(201);
  const storyId = (await created.json()).story.id;
  const recipient = await browser.newContext({ storageState: ".auth/mia.json", extraHTTPHeaders: { "x-forwarded-for": "198.51.100.65" } });
  try {
    expect((await recipient.request.post(`${API}/stories/${storyId}/view`)).status()).toBe(204);
    expect((await recipient.request.get(`${API}/stories/${storyId}/viewers`)).status()).toBe(404);
    await page.goto(`/?story=${storyId}`);
    const dialog = page.getByRole("dialog", { name: "Stories from @leo" });
    await dialog.getByRole("button", { name: "Seen by 1", exact: true }).click();
    const panel = dialog.getByRole("region", { name: "Story viewers", exact: true });
    await expect(panel.getByText("@mia", { exact: true })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Seen by 1" })).toBeVisible();
    await panel.getByRole("button", { name: "Close viewers", exact: true }).click();
    await expect(panel).toHaveCount(0);
  } finally {
    await database.story.deleteMany({ where: { id: storyId } });
    if (!originalFollow) await database.follow.deleteMany({ where: { followerId: mia.id, followeeId: leo.id } });
    await recipient.close();
  }
});

for (const viewport of [{ width: 390, height: 664 }, { width: 900, height: 840 }]) {
  test(`browser Back returns to the same place in Forum at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const headers = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" };
    const now = Date.now();
    const external = (n) => ({ type: "external", id: `external:scroll-${n}`, createdAt: new Date(now - n * 60_000).toISOString(), external: {
      platform: "mastodon", externalId: `scroll-${n}`, authorHandle: `scroll${n}@example.test`, authorName: `Scroll ${n}`, authorAvatarUrl: null,
      profileUrl: "https://example.test/profile", text: `Scroll item ${n}`, mediaUrl: null, thumbnailUrl: null, url: `https://example.test/${n}`, publishedAt: new Date(now - n * 60_000).toISOString(),
    } });
    const chunk = (start, next) => ({ items: Array.from({ length: 12 }, (_, index) => external(start + index)), nextCursor: next, caughtUp: false, boundaryIndex: null });
    await page.route(/\/feed\?/, (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      return route.fulfill({ headers, json: cursor === "c2" ? chunk(24, null) : cursor === "c1" ? chunk(12, "c2") : chunk(0, "c1") });
    });
    await page.goto("/");
    await expect(page.getByText("Scroll item 0", { exact: true })).toBeVisible();
    for (let step = 0; step < 12; step++) {
      await page.evaluate(() => window.scrollBy(0, 1200));
      await page.waitForTimeout(250);
      if (await page.getByText("Scroll item 30", { exact: true }).count()) break;
    }
    await expect(page.getByText(/Scroll item (2[4-9]|3\d)$/).first()).toBeAttached();
    const target = await page.evaluate(() => Math.round(scrollY));
    expect(target).toBeGreaterThan(3000);
    const alerts = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: /\bAlerts\b/ });
    await expect(alerts).toBeInViewport({ ratio: 0.9 });
    await alerts.click();
    await expect(page).toHaveURL(/\/notifications/);
    await expect(alerts).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => page.evaluate((y) => Math.abs(scrollY - y), target)).toBeLessThan(150);
  });
}

test("Story viewer follows a downward swipe and closes past the threshold", async ({ page, context }, info) => {
  const media = await context.request.post(`${API}/media`, { multipart: { file: { name: "story.png", mimeType: "image/png", buffer: await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url)) } } });
  expect(media.status()).toBe(201);
  const created = await context.request.post(`${API}/stories`, { data: { imageKey: (await media.json()).key, text: `Swipe ${info.project.name}` } });
  const storyId = (await created.json()).story.id;
  try {
    await page.goto(`/?story=${storyId}`);
    const dialog = page.getByRole("dialog", { name: "Stories from @leo" });
    const next = dialog.getByRole("button", { name: "Next story", exact: true });
    await expect(next).toBeAttached();
    await next.dispatchEvent("pointerdown", { clientX: 200, clientY: 200 });
    await next.dispatchEvent("pointermove", { clientX: 202, clientY: 260 });
    await expect.poll(() => dialog.evaluate((element) => element.style.getPropertyValue("--viewer-y"))).toBe("60px");
    await next.dispatchEvent("pointermove", { clientX: 202, clientY: 200 });
    await next.dispatchEvent("pointerup", { clientX: 202, clientY: 200 });
    await expect.poll(() => dialog.evaluate((element) => element.style.getPropertyValue("--viewer-y"))).toBe("");
    await next.dispatchEvent("pointerdown", { clientX: 200, clientY: 200 });
    await next.dispatchEvent("pointermove", { clientX: 202, clientY: 330 });
    await next.dispatchEvent("pointerup", { clientX: 202, clientY: 330 });
    await expect(dialog).toHaveCount(0);
  } finally {
    await database.story.deleteMany({ where: { id: storyId } });
  }
});

test("a new Snap appears in the list live without reloading", async ({ page, browser, context }, info) => {
  const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  const sender = await browser.newContext({ storageState: ".auth/mia.json", extraHTTPHeaders: { "x-forwarded-for": "198.51.100.66" } });
  const text = `Live Snap ${info.project.name}`;
  try {
    await page.goto("/snaps");
    const list = page.getByRole("region", { name: "Received Snaps" });
    await expect(list.getByRole("button", { name: /Chat with @mia/ })).toBeVisible();
    const inbox = async () => (await (await context.request.get(`${API}/snaps/inbox`)).json()).snaps.filter((snap) => snap.sender.username === "mia").length;
    const before = await inbox();
    const media = await sender.request.post(`${API}/media`, { multipart: { file: { name: "snap.png", mimeType: "image/png", buffer: await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url)) } } });
    expect(media.status()).toBe(201);
    const sent = await sender.request.post(`${API}/snaps`, { data: { imageKey: (await media.json()).key, text, recipientUsernames: ["leo"] } });
    expect(sent.status()).toBe(201);
    await expect(list.getByRole("button", { name: new RegExp(`New Snap · ${before + 1}`) })).toBeVisible({ timeout: 10_000 });
  } finally {
    await database.snap.deleteMany({ where: { senderId: mia.id, text } });
    await sender.close();
  }
});

test("typing @ in a post or comment suggests people and inserts the choice", async ({ page, context }) => {
  const list = page.getByRole("listbox", { name: "Mention suggestions" });
  await page.goto("/");
  await page.getByRole("button", { name: "Write a post", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "Write a post" });
  await expect(composer).toBeFocused();
  await composer.click();
  await composer.pressSequentially("Hi @mi");
  await expect(list.getByRole("option", { name: /@mia/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(composer).toHaveValue("Hi @mia ");
  await expect(list).toHaveCount(0);
  await composer.pressSequentially("mail@mi");
  await expect(list).toHaveCount(0);
  await composer.fill("");
  await composer.pressSequentially("@m");
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);

  const response = await context.request.post(`${API}/posts`, { data: { text: "Mention target post" } });
  expect(response.status()).toBe(201);
  const { post } = await response.json();
  try {
    await page.goto(`/post/${post.id}`);
    const comment = page.getByRole("textbox", { name: "Write a comment" }).first();
    await comment.click();
    await comment.pressSequentially("Thanks @mi");
    await list.getByRole("option", { name: /@mia/ }).click();
    await expect(comment).toHaveValue("Thanks @mia ");
    await expect(comment).toBeFocused();
  } finally { await context.request.delete(`${API}/posts/${post.id}`); }
});

test("post photos open full screen and close with Escape or the close button", async ({ page, context }) => {
  const media = await context.request.post(`${API}/media`, { multipart: { file: { name: "post-photo.png", mimeType: "image/png", buffer: await readFile(new URL("../../apps/web/public/apple-touch-icon.png", import.meta.url)) } } });
  expect(media.status()).toBe(201);
  const imageKey = (await media.json()).key;
  const response = await context.request.post(`${API}/posts`, { data: { imageKey, text: "Enlarge this photo" } });
  expect(response.status()).toBe(201);
  const { post } = await response.json();
  try {
    await page.goto(`/post/${post.id}`);
    const open = page.getByRole("button", { name: "Enlarge photo by @leo" });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Photo", exact: true });
    await expect(dialog.getByRole("img", { name: "Photo", exact: true })).toBeVisible();
    const plane = dialog.locator(".photo-plane");
    const centre = await dialog.evaluate((element) => ({ x: element.clientWidth / 2, y: element.clientHeight / 2 }));
    const scale = () => plane.evaluate((node) => new DOMMatrix(getComputedStyle(node).transform).a);
    const pointer = (kind, id, x, y) => plane.dispatchEvent("pointer" + kind, {
      pointerId: id, pointerType: "touch", clientX: centre.x + x, clientY: centre.y + y,
    });
    await page.touchscreen.tap(centre.x, centre.y);
    await page.touchscreen.tap(centre.x, centre.y);
    await expect.poll(scale).toBeCloseTo(2.5);
    await pointer("down", 1, 0, 0);
    await pointer("move", 1, 115, 170);
    await pointer("up", 1, 115, 170);
    await expect.poll(() => plane.evaluate((node) => new DOMMatrix(getComputedStyle(node).transform).e)).toBeCloseTo(115);
    await dialog.getByRole("button", { name: "Zoom out" }).tap();
    await expect.poll(scale).toBeCloseTo(1);
    await pointer("down", 1, -35, 0);
    await pointer("down", 2, 35, 0);
    await pointer("move", 1, -105, 0);
    await pointer("move", 2, 105, 0);
    await pointer("up", 1, -105, 0);
    await pointer("up", 2, 105, 0);
    await expect.poll(scale).toBeCloseTo(3);
    await page.keyboard.press("0");
    await expect.poll(scale).toBeCloseTo(1);
    await pointer("down", 1, 0, 0);
    await pointer("move", 1, 0, 185);
    await pointer("cancel", 1, 0, 185);
    await expect(plane).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await open.click();
    await page.getByRole("button", { name: "Close photo", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await open.click();
    const box = await dialog.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 220, { steps: 6 });
    await page.mouse.up();
    await expect(dialog).toHaveCount(0);
    await page.goto("/");
    const entry = page.locator("article").filter({ hasText: "Enlarge this photo" });
    const feedPhoto = entry.getByRole("button", { name: "Enlarge photo by @leo", exact: true });
    await expect(feedPhoto).toBeVisible();
    const photoBounds = await feedPhoto.boundingBox();
    const captionBounds = await entry.getByText("Enlarge this photo", { exact: true }).boundingBox();
    const frameBounds = await feedPhoto.locator(".feed-image-frame").boundingBox();
    expect(photoBounds.x).toBeCloseTo(0, 0);
    expect(photoBounds.width).toBeCloseTo(page.viewportSize().width, 0);
    expect(frameBounds.width).toBeCloseTo(photoBounds.width, 0);
    expect(photoBounds.y + 1).toBeGreaterThan(captionBounds.y + captionBounds.height);
  } finally { await context.request.delete(`${API}/posts/${post.id}`); }
});

test("app feels native: offline bar, detail slide, tab re-tap and sheet drag", async ({ page, context }, info) => {
  await page.goto("/notifications");
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();

  await context.setOffline(true);
  await expect(page.getByRole("status").filter({ hasText: "You're offline" })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole("status").filter({ hasText: "Back online" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Back online" })).toHaveCount(0, { timeout: 6000 });

  await page.evaluate(() => { document.body.style.minHeight = "4000px"; window.scrollTo(0, 1500); });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: /Alerts|Notifications/ }).filter({ visible: true }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(5);

  await page.getByRole("link", { name: "Your profile: @leo" }).click();
  await expect(page.locator(".route-enter-detail")).toHaveCount(1);

  if (info.project.name === "iphone" || info.project.name === "android") {
    await page.goto("/settings/account");
    await page.getByRole("button", { name: "Delete my account…" }).click();
    const sheet = page.getByRole("dialog", { name: "Delete your account?" });
    await expect(sheet).toBeVisible();
    const box = await sheet.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 14);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 250, { steps: 8 });
    await page.mouse.up();
    await expect(sheet).toHaveCount(0);
  }
});

for (const platform of ["bluesky", "mastodon", "youtube"]) {
  test(`${platform} feed posts translate into the preferred language and toggle the result`, async ({ page }, info) => {
    const headers = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" };
    await page.route(/\/users\/me\/preferences$/, (route) => route.fulfill({ headers, json: { translationLanguage: "fr" } }));
    await page.route(/\/feed\?/, (route) => route.fulfill({ headers, json: {
      items: [{ type: "external", id: "external:test", createdAt: new Date().toISOString(), external: {
        platform, externalId: "external-test", authorHandle: "author", authorName: "Test author", authorAvatarUrl: null,
        profileUrl: "https://example.com", text: "A post to translate", mediaUrl: null, thumbnailUrl: null,
        url: "https://example.com/post", publishedAt: new Date().toISOString(),
      } }], nextCursor: null, caughtUp: true, boundaryIndex: null,
    } }));
    let requests = 0;
    await page.route(/\/ai\/translate$/, async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ headers: { ...headers, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" }, body: "" });
      requests += 1;
      expect(route.request().postDataJSON()).toEqual({ externalPost: { platform, externalId: "external-test", url: "https://example.com/post" } });
      return route.fulfill({ headers, json: { translation: "Une publication traduite" } });
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Translate to Français", exact: true }).click();
    await expect(page.getByText("Une publication traduite", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Hide translation", exact: true }).click();
    await expect(page.getByText("Une publication traduite", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Translate to Français", exact: true }).click();
    await expect(page.getByText("Une publication traduite", { exact: true })).toBeVisible();
    expect(requests).toBe(1);
    await page.screenshot({ path: `screenshots/${info.project.name}/external-translation-${platform}.png`, animations: "disabled" });
  });
}

for (const platform of ["bluesky", "mastodon", "youtube"]) {
  test(`${platform} repost reaches followers, respects filters and blocks, and supports undo`, async ({ page, context, browser }, info) => {
    const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
    const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
    const stamp = `${platform}-${Date.now()}-${info.project.name}`;
    const originalFollow = await database.follow.findUnique({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } } });
    await database.follow.upsert({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } }, create: { followerId: mia.id, followeeId: leo.id }, update: {} });
    const source = await database.externalFollow.create({ data: {
      userId: leo.id, platform, externalId: stamp, handle: stamp, displayName: "External author",
      profileUrl: "https://example.com/profile", lastSyncedAt: new Date(),
    } });
    const post = await database.externalPost.create({ data: {
      followId: source.id, platform, externalId: stamp, text: `Shared story ${stamp}`,
      url: `https://example.com/${stamp}`, publishedAt: new Date(),
    } });
    const reference = { platform, externalId: stamp, url: post.url };
    const recipient = await browser.newContext({ storageState: ".auth/mia.json", extraHTTPHeaders: { "x-forwarded-for": "198.51.100.61" } });
    const originalPreferences = await (await recipient.request.get(`${API}/external/preferences`)).json();
    const ownPreferences = await (await context.request.get(`${API}/external/preferences`)).json();
    let block = null;
    try {
      await context.request.patch(`${API}/external/preferences`, { data: { hiddenPlatforms: [] } });
      await recipient.request.patch(`${API}/external/preferences`, { data: { hiddenPlatforms: [] } });
      await page.goto("/");
      await page.locator("article").filter({ hasText: `Shared story ${stamp}` }).getByRole("button", { name: "Repost", exact: true }).click();
      await expect.poll(() => database.externalRepost.count({ where: { userId: leo.id, externalId: stamp } })).toBe(1);
      const first = await context.request.post(`${API}/external/reposts`, { data: reference });
      expect(first.status()).toBe(201);
      const duplicate = await context.request.post(`${API}/external/reposts`, { data: reference });
      expect((await duplicate.json()).repostId).toBe((await first.json()).repostId);
      const feed = async () => (await (await recipient.request.get(`${API}/feed`)).json()).items;
      const visible = await feed();
      const repost = visible.find((item) => item.external?.externalId === stamp);
      expect(repost?.external.repostedBy.username).toBe("leo");
      expect(repost?.external.authorHandle).toBe(stamp);
      const seen = await recipient.request.post(`${API}/feed/mark-seen`, { data: { itemId: repost.id, itemType: "external" } });
      expect(seen.status()).toBe(204);
      await recipient.request.delete(`${API}/external/reposts`, { data: reference });
      expect((await feed()).some((item) => item.external?.externalId === stamp)).toBe(true);
      const hidden = await recipient.request.patch(`${API}/external/preferences`, { data: { hiddenPlatforms: [platform] } });
      expect(hidden.status()).toBe(200);
      expect((await feed()).some((item) => item.external?.externalId === stamp)).toBe(false);
      const invalid = await recipient.request.patch(`${API}/external/preferences`, { data: { hiddenPlatforms: ["intouch"] } });
      expect(invalid.status()).toBe(400);
      await recipient.request.patch(`${API}/external/preferences`, { data: { hiddenPlatforms: [] } });
      block = await database.blockedUser.create({ data: { blockerId: leo.id, blockedId: mia.id } });
      expect((await feed()).some((item) => item.external?.externalId === stamp)).toBe(false);
      expect((await recipient.request.post(`${API}/external/reposts`, { data: reference })).status()).toBe(404);
      await database.blockedUser.delete({ where: { id: block.id } }); block = null;
      expect((await recipient.request.post(`${API}/external/reposts`, { data: reference })).status()).toBe(201);
      await recipient.request.delete(`${API}/external/reposts`, { data: reference });
      await database.externalFollow.delete({ where: { id: source.id } });
      expect((await feed()).some((item) => item.external?.externalId === stamp)).toBe(true);
      await page.goto("/");
      const card = page.locator("article").filter({ hasText: `Shared story ${stamp}` });
      await expect(card.getByRole("button", { name: "Undo repost", exact: true })).toBeVisible();
      await page.screenshot({ path: `screenshots/${info.project.name}/repost-${platform}.png`, animations: "disabled" });
      await card.getByRole("button", { name: "Undo repost", exact: true }).click();
      await expect.poll(async () => (await feed()).some((item) => item.external?.externalId === stamp)).toBe(false);
      await expect(page.getByRole("switch", { name: "Bluesky", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Feed settings", exact: true }).click();
      const sources = page.getByRole("dialog", { name: "Feed settings", exact: true });
      await sources.getByText("Platforms in Forum", { exact: true }).click();
      await expect(sources.getByText("Always on", { exact: true })).toBeVisible();
      await sources.getByRole("button", { name: "Close", exact: true }).click();
      await page.goto("/settings/appearance");
      await expect(page.getByText("Always on", { exact: true })).toBeVisible();
      const toggle = page.getByRole("switch", { name: "Bluesky", exact: true });
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await page.reload();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await page.getByRole("region", { name: "Forum sources", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `screenshots/${info.project.name}/feed-sources-${platform}.png`, animations: "disabled" });
    } finally {
      if (block) await database.blockedUser.deleteMany({ where: { id: block.id } });
      await database.externalRepost.deleteMany({ where: { externalId: stamp } });
      await database.externalFollow.deleteMany({ where: { id: source.id } });
      if (!originalFollow) await database.follow.deleteMany({ where: { followerId: mia.id, followeeId: leo.id } });
      await recipient.request.patch(`${API}/external/preferences`, { data: originalPreferences });
      await context.request.patch(`${API}/external/preferences`, { data: ownPreferences });
      await database.user.update({ where: { id: mia.id }, data: { lastSeenPostId: mia.lastSeenPostId, lastSeenPostCreatedAt: mia.lastSeenPostCreatedAt } });
      await recipient.close();
    }
  });
}

test("a repost-only first page paginates beyond twenty posts", async ({ context, browser }) => {
  const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
  const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  const stamp = `pagination-${Date.now()}`;
  const originalFollow = await database.follow.findUnique({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } } });
  await database.follow.upsert({ where: { followerId_followeeId: { followerId: mia.id, followeeId: leo.id } }, create: { followerId: mia.id, followeeId: leo.id }, update: {} });
  const recipient = await browser.newContext({ storageState: ".auth/mia.json", extraHTTPHeaders: { "x-forwarded-for": "198.51.100.62" } });
  const originalPreferences = await (await recipient.request.get(`${API}/external/preferences`)).json();
  await database.externalRepost.createMany({ data: Array.from({ length: 30 }, (_, index) => ({
    userId: leo.id, platform: "bluesky", externalId: `${stamp}-${index}`, authorHandle: "source",
    profileUrl: "https://example.com", url: `https://example.com/${stamp}/${index}`, publishedAt: new Date(),
    createdAt: new Date(Date.now() + 3600000 + index * 1000),
  })) });
  try {
    await recipient.request.patch(`${API}/external/preferences`, { data: { hiddenPlatforms: [] } });
    const seen = new Set();
    const cursors = new Set();
    let cursor = null;
    for (let pageIndex = 0; pageIndex < 12; pageIndex += 1) {
      const response = await recipient.request.get(`${API}/feed?limit=7${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(response.status()).toBe(200);
      const page = await response.json();
      for (const item of page.items) if (item.external?.externalId.startsWith(stamp)) {
        expect(seen.has(item.id)).toBe(false); seen.add(item.id);
      }
      if (seen.size === 30 || !page.nextCursor) break;
      expect(cursors.has(page.nextCursor)).toBe(false);
      cursors.add(page.nextCursor); cursor = page.nextCursor;
    }
    expect(seen.size).toBe(30);
    await recipient.request.patch(`${API}/external/preferences`, { data: { hiddenPlatforms: ["bluesky", "mastodon", "youtube", "twitch"] } });
    const native = await (await recipient.request.get(`${API}/feed`)).json();
    expect(native.items.some((item) => item.type === "post")).toBe(true);
    expect(native.items.every((item) => item.type !== "external")).toBe(true);
  } finally {
    await database.externalRepost.deleteMany({ where: { userId: leo.id, externalId: { startsWith: stamp } } });
    if (!originalFollow) await database.follow.deleteMany({ where: { followerId: mia.id, followeeId: leo.id } });
    await recipient.request.patch(`${API}/external/preferences`, { data: originalPreferences });
    await recipient.close();
  }
});

test("Forum stays in publication order across native posts, reposts and Bluesky posts", async ({ page, context }) => {
  const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
  const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  const originalPreferences = await (await context.request.get(`${API}/external/preferences`)).json();
  const stamp = `friends-order-${Date.now()}`;
  const newestTime = new Date(Date.now() + 60_000);
  const olderTime = new Date(newestTime.getTime() - 10_000);
  const source = await database.externalFollow.create({ data: {
    userId: leo.id, platform: "bluesky", externalId: stamp, handle: stamp,
    profileUrl: "https://example.test", lastSyncedAt: new Date(),
  } });
  try {
    await context.request.patch(`${API}/external/preferences`, { data: { hiddenPlatforms: [] } });
    const newest = await database.post.create({ data: { authorId: leo.id, text: `${stamp} newest`, createdAt: newestTime } });
    const older = await database.post.create({ data: { authorId: leo.id, text: `${stamp} older`, createdAt: olderTime } });
    await database.comment.create({ data: {
      authorId: mia.id, postId: older.id, text: "Fresh reply", createdAt: new Date(newestTime.getTime() + 1000),
    } });
    const external = await database.externalPost.create({ data: {
      followId: source.id, platform: "bluesky", externalId: stamp, url: `https://example.test/${stamp}`, publishedAt: newestTime,
    } });
    const repost = await database.externalRepost.create({ data: {
      userId: leo.id, platform: "bluesky", externalId: `${stamp}-repost`, authorHandle: "another-source",
      profileUrl: "https://example.test", url: `https://example.test/${stamp}-repost`, createdAt: newestTime, publishedAt: olderTime,
    } });

    const browserFeed = page.waitForRequest((request) => new URL(request.url()).pathname === "/feed");
    await page.goto("/");
    expect(new URL((await browserFeed).url()).searchParams.get("view")).toBe("friends");
    await expect(page.getByRole("heading", { name: "Forum", exact: true })).toBeVisible();
    const seen = [];
    let cursor = null;
    for (let index = 0; index < 4; index += 1) {
      const params = new URLSearchParams({ view: "friends", limit: "1" });
      if (cursor) params.set("cursor", cursor);
      const response = await context.request.get(`${API}/feed?${params}`);
      expect(response.ok()).toBe(true);
      const result = await response.json();
      seen.push(result.items[0]?.id);
      cursor = result.nextCursor;
    }
    expect(seen).toEqual([newest.id, `repost:${repost.id}`, `external:${external.id}`, older.id]);
  } finally {
    await database.externalFollow.delete({ where: { id: source.id } });
    await database.externalRepost.deleteMany({ where: { userId: leo.id, externalId: `${stamp}-repost` } });
    await database.post.deleteMany({ where: { authorId: leo.id, text: { startsWith: stamp } } });
    await context.request.patch(`${API}/external/preferences`, { data: originalPreferences });
  }
});

test("installable app requests a fixed upright portrait orientation", async ({ page }) => {
  await page.goto("/");
  const manifestUrl = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(manifestUrl).toBeTruthy();
  const response = await page.request.get(manifestUrl);
  expect(response.ok()).toBeTruthy();
  expect((await response.json()).orientation).toBe("portrait-primary");
});

test("dashboard total sums all recorded buckets and fits mobile", async ({ page, context }, info) => {
  const response = await context.request.get(`${API}/public/usage-metrics`);
  expect(response.ok()).toBeTruthy();
  const data = await response.json();
  const rows = await database.usageMetricBucket.groupBy({ by: ["metric"], where: { metric: { in: Object.keys(data.total) }, bucket: { gte: new Date(data.trackingSince), lt: new Date(data.asOf) } }, _sum: { count: true } });
  for (const key of Object.keys(data.total)) expect(data.total[key]).toBe(rows.find((row) => row.metric === key)?._sum.count ?? 0);
  await page.goto("/dashboard");
  await expect(page.getByText("Total", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({ path: `screenshots/${info.project.name}/dashboard-total-mobile.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByText("Total", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({ path: `screenshots/${info.project.name}/dashboard-total-desktop.png`, fullPage: true });
});

test("following suggestions smoothly replaces them until no candidates remain", async ({ page }, info) => {
  const headers = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" };
  let candidates = Array.from({ length: 4 }, (_, index) => ({ id: `candidate-${index}`, username: `candidate${index}`, displayName: `Candidate ${index}`, avatarKey: null, createdAt: new Date().toISOString(), mutualCount: 0 }));
  await page.route(/\/users\/suggestions$/, (route) => route.fulfill({ headers, json: { users: candidates.slice(0, 3) } }));
  await page.route(/\/users\/candidate\d\/follow$/, (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...headers, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type,x-forwarded-for" } });
    const username = route.request().url().split("/").at(-2);
    candidates = candidates.filter((person) => person.username !== username);
    return route.fulfill({ status: 204, headers });
  });
  await page.goto("/people");
  const list = page.getByRole("region", { name: "People you may know" });
  await expect(list.getByRole("button", { name: /^Follow @/ })).toHaveCount(3);
  await page.screenshot({ path: `screenshots/${info.project.name}/profile-suggestions-mobile.png`, fullPage: true });
  const mobileViewport = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 1000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({ path: `screenshots/${info.project.name}/profile-suggestions-desktop.png`, fullPage: true });
  await page.setViewportSize(mobileViewport);
  for (let index = 0; index < 4; index++) {
    await list.getByRole("button", { name: `Follow @candidate${index}`, exact: true }).click();
    await expect(list.getByRole("button", { name: `Follow @candidate${index}`, exact: true })).toHaveCount(0);
    await expect(list.getByRole("button", { name: /^Follow @/ })).toHaveCount(Math.min(3, 3 - index));
  }
  await expect(page.getByText("No more suggestions right now.")).toBeVisible();
});

test("following from a profile refreshes suggestions when returning to search", async ({ page, context }) => {
  const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
  const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  const where = { followerId: leo.id, followeeId: mia.id };
  const original = await database.follow.findUnique({ where: { followerId_followeeId: where } });
  await database.follow.deleteMany({ where });
  try {
    await page.goto("/people");
    const suggestions = page.getByRole("region", { name: "People you may know" });
    await suggestions.locator('a[href="/u/mia"]').click();
    await page.getByRole("button", { name: "Follow", exact: true }).click();
    await expect(page.getByRole("button", { name: "Unfollow", exact: true })).toBeVisible();
    await page.goBack();
    await expect(suggestions).toBeVisible();
    await expect(suggestions.locator('a[href="/u/mia"]')).toHaveCount(0);
    const response = await context.request.get(`${API}/users/suggestions`);
    expect((await response.json()).users.some((person) => person.id === mia.id)).toBe(false);
  } finally {
    await database.follow.deleteMany({ where });
    if (original) await database.follow.create({ data: original });
  }
});

test("mobile navigation stays at viewport bottom, outside transformed content, and recovers after keyboard", async ({ page }, info) => {
  await page.goto("/");
  const nav = page.locator('nav[aria-label="Primary navigation"]:visible');
  await expect(nav).toBeVisible();
  await page.evaluate(() => {
    document.getElementById("root").style.transform = "translateY(120px)";
    document.body.style.minHeight = "3000px";
    window.scrollTo(0, 600);
  });
  let box = await nav.boundingBox();
  expect(Math.abs(page.viewportSize().height - box.y - box.height)).toBeLessThan(2);
  expect(Math.abs(box.x)).toBeLessThan(2);
  expect(Math.abs(box.width - page.viewportSize().width)).toBeLessThan(2);
  const surface = await nav.evaluate((element) => {
    const surface = element.querySelector(".mobile-dock-surface");
    const dock = surface.getBoundingClientRect();
    return { inset: dock.x, bottomPadding: parseFloat(getComputedStyle(element).paddingBottom), width: dock.width };
  });
  expect(surface.bottomPadding).toBeGreaterThanOrEqual(12);
  expect(surface.inset).toBeGreaterThanOrEqual(11);
  expect(surface.width).toBeLessThan(page.viewportSize().width);
  await page.getByRole("button", { name: "Write a post", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Write a post" });
  await field.focus();
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, "height", { configurable: true, value: window.innerHeight - 300 });
    window.visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect(nav).not.toBeVisible();
  const dialog = page.getByRole("dialog", { name: "New post" });
  const keyboardTop = page.viewportSize().height - 300;
  await expect.poll(async () => { const box = await dialog.boundingBox(); return box.y + box.height; }).toBeLessThanOrEqual(keyboardTop + 1);
  await field.blur();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, "height", { configurable: true, value: window.innerHeight });
    window.visualViewport.dispatchEvent(new Event("resize"));
    document.getElementById("root").style.transform = "";
  });
  await expect(nav).toBeVisible();
  box = await nav.boundingBox();
  expect(Math.abs(page.viewportSize().height - box.y - box.height)).toBeLessThan(2);
  await page.screenshot({ path: `screenshots/${info.project.name}/navigation-fixed.png` });
});

test("horizontal feed swipes change tabs without taking over vertical or edge gestures", async ({ page }) => {
  await page.goto("/");
  const source = page.getByRole("heading", { name: "Forum", exact: true });
  const friendsFeed = page.locator("[data-feed-mode]");
  await expect(source).toBeVisible();
  async function swipe(surface, x, y, endX, endY) {
    await surface.evaluate((target, points) => {
      const start = new Event("touchstart", { bubbles: true });
      const end = new Event("touchend", { bubbles: true });
      Object.defineProperty(start, "touches", { value: [{ clientX: points.x, clientY: points.y }] });
      Object.defineProperties(end, {
        touches: { value: [] },
        changedTouches: { value: [{ clientX: points.endX, clientY: points.endY }] },
      });
      target.dispatchEvent(start);
      target.dispatchEvent(end);
    }, { x, y, endX, endY });
  }
  await swipe(friendsFeed, 18, 180, 218, 183);
  await swipe(friendsFeed, 260, 340, 255, 170);
  await expect(source).toBeVisible();
  await page.evaluate(() => {
    document.body.style.minHeight = "2400px";
    window.scrollTo({ top: 650, behavior: "instant" });
  });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(500);
  const savedScroll = await page.evaluate(() => scrollY);
  await swipe(friendsFeed, 265, 222, 125, 225);
  const news = page.getByRole("heading", { name: "News", exact: true });
  await expect(news).toBeVisible();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(5);
  await swipe(page.locator("main").filter({ has: news }), 105, 220, 245, 220);
  await expect(source).toBeVisible();
  await expect.poll(() => page.evaluate((expected) => Math.abs(scrollY - expected), savedScroll)).toBeLessThan(150);
});

test("caught-up section stays hidden when every post was already seen", async ({ page }) => {
  await page.route(/\/feed\?/, (route) => route.fulfill({ headers: {
    "access-control-allow-origin": WEB, "access-control-allow-credentials": "true",
  }, json: { items: [{ type: "follow", id: "follow-demo", createdAt: new Date().toISOString(),
    follower: { id: "first", username: "mia", displayName: "Mia", avatarKey: null, createdAt: new Date().toISOString() },
    followee: { id: "second", username: "leo", displayName: "Leo", avatarKey: null, createdAt: new Date().toISOString() } }],
    nextCursor: null, caughtUp: true, boundaryIndex: 0 } }));
  await page.goto("/");
  await expect(page.getByText("No more posts.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "You're all caught up" })).toHaveCount(0);
});

test("caught-up section appears once only after scrolling through new entries", async ({ page }, info) => {
  const createdAt = new Date().toISOString();
  await page.route(/\/feed\?/, (route) => route.fulfill({ headers: {
    "access-control-allow-origin": WEB, "access-control-allow-credentials": "true",
  }, json: { items: Array.from({ length: 25 }, (_, index) => ({ type: "follow", id: `follow-${index}`, createdAt,
    follower: { id: "first", username: "mia", displayName: "Mia", avatarKey: null, createdAt },
    followee: { id: "second", username: "leo", displayName: "Leo", avatarKey: null, createdAt } })),
    nextCursor: null, caughtUp: true, boundaryIndex: 20 } }));
  await page.goto("/");
  const heading = page.getByRole("heading", { name: "You're all caught up" });
  await expect(page.getByText("Mia followed", { exact: false }).first()).toBeVisible();
  await expect(heading).not.toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(heading).toBeInViewport();
  await expect(heading).toHaveCount(1);
  await expect(page.getByText("Earlier posts", { exact: true })).toBeVisible();
  await page.screenshot({ path: `screenshots/${info.project.name}/caught-up-section.png` });
});

test("hashtag links open exact, case-insensitive results and preserve private/circle/block permissions", async ({ page, context }, info) => {
  const stamp = Date.now();
  const tag = `lokal${stamp}`;
  const mia = await database.user.findUniqueOrThrow({ where: { username: "mia" } });
  const leo = await database.user.findUniqueOrThrow({ where: { username: "leo" } });
  const ivy = await database.user.findUniqueOrThrow({ where: { username: "ivy" } });
  const caption = `Public topic #${tag} #Grüße https://example.com/#notahashtag`;
  const created = await context.request.post(`${API}/posts`, { data: { text: caption } });
  expect(created.status()).toBe(201);
  const { post } = await created.json();
  const privatePost = await database.post.create({ data: { authorId: mia.id, text: `Hidden #${tag}`, hashtags: [tag], visibility: "circle" } });
  const blockedPost = await database.post.create({ data: { authorId: ivy.id, text: `Blocked #${tag}`, hashtags: [tag], visibility: "public" } });
  const edge = await database.blockedUser.upsert({ where: { blockerId_blockedId: { blockerId: leo.id, blockedId: ivy.id } }, create: { blockerId: leo.id, blockedId: ivy.id }, update: {} });
  try {
    await page.goto(`/post/${post.id}`);
    const link = page.getByRole("link", { name: `#${tag}`, exact: true });
    await expect(link).toBeVisible();
    await expect(page.getByRole("link", { name: "#Grüße", exact: true })).toHaveAttribute("href", "/tags/gr%C3%BC%C3%9Fe");
    await expect(page.locator('a[href="/tags/notahashtag"]')).toHaveCount(0);
    await link.click();
    await expect(page.getByRole("heading", { name: `#${tag}`, exact: true })).toBeVisible();
    await expect(page.getByText(caption, { exact: true })).toBeVisible();
    const response = await context.request.get(`${API}/hashtags/${tag.toUpperCase()}/posts`);
    expect(response.status()).toBe(200);
    const data = await response.json();
    expect(data.posts.map((item) => item.id)).toContain(post.id);
    expect(data.posts.map((item) => item.id)).not.toContain(privatePost.id);
    expect(data.posts.map((item) => item.id)).not.toContain(blockedPost.id);
    await page.screenshot({ path: `screenshots/${info.project.name}/hashtag-feed.png` });
  } finally {
    await database.blockedUser.delete({ where: { id: edge.id } });
    await database.post.deleteMany({ where: { id: { in: [post.id, privatePost.id, blockedPost.id] } } });
  }
});

// The layout viewport and the visual viewport resize in separate frames during rotation.
async function resizeAndSettle(page, viewport) {
  await page.setViewportSize(viewport);
  await page.waitForFunction(({ width, height }) =>
    window.innerWidth === width && window.innerHeight === height &&
    Math.abs(window.visualViewport.width - width) < 1, viewport, { timeout: 3500 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

function relativeLuminance(rgb) {
  const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgb);
  expect(match, `${rgb} must be opaque to remain legible above photos`).not.toBeNull();
  const [red, green, blue] = match.slice(1).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

test("mobile dock keeps its original section colors in both appearances", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dock = page.getByRole("navigation", { name: "Primary navigation", exact: true });
  const sections = [
    ["/", "Forum", "rgb(27, 101, 147)", "rgb(123, 197, 243)"],
    ["/snaps", "Snaps", "rgb(143, 107, 0)", "rgb(255, 225, 77)"],
    ["/dms", "Chats", "rgb(17, 122, 67)", "rgb(85, 219, 135)"],
    ["/notifications", "Alerts", "rgb(162, 28, 118)", "rgb(240, 161, 213)"],
  ];
  await page.goto("/");
  for (const [theme, index] of [["light", 2], ["dark", 3]]) {
    await page.evaluate((value) => localStorage.setItem("intouch:theme", value), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(dock.locator(".mobile-dock-surface")).toHaveCSS("transition-property", "none");
    for (const section of sections) {
      const [path, name] = section;
      const link = dock.getByRole("link", { name: new RegExp(name) });
      await link.click();
      await expect(page).toHaveURL(new URL(path, page.url()).href);
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(link).toHaveCSS("color", section[index]);
      const indicator = dock.locator(".mobile-dock-indicator");
      const fill = await indicator.evaluate((element) => {
        const { backgroundColor, opacity } = getComputedStyle(element, "::before");
        return { backgroundColor, opacity };
      });
      expect(fill.opacity).toBe("1");
      const text = relativeLuminance(section[index]);
      const background = relativeLuminance(fill.backgroundColor);
      const contrast = (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
      expect(contrast, `${theme} ${name} label`).toBeGreaterThanOrEqual(4.5);
      for (const viewport of [{ width: 390, height: 800 }, { width: 844, height: 390 }]) {
        await resizeAndSettle(page, viewport);
        await expect(link).toBeInViewport({ ratio: 1 });
        await expect(indicator).toHaveCSS("color", section[index]);
        const [spot, tab] = await Promise.all([indicator.boundingBox(), link.boundingBox()]);
        expect(Math.abs(spot.x + spot.width / 2 - (tab.x + tab.width / 2))).toBeLessThan(1);
        expect(Math.abs(spot.y + spot.height / 2 - (tab.y + tab.height / 2))).toBeLessThan(1);
        expect(tab.width, `${name} at ${viewport.width}px`).toBeGreaterThanOrEqual(44);
        expect(tab.height).toBeGreaterThanOrEqual(44);
      }
    }
    await expect(dock.getByRole("button", { name: "Open camera", exact: true }))
      .toHaveCSS("background-image", /rgb\(206, 58, 203\)/);
  }
});

test("mobile dock slides through colors and opens only the released destination", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  const bar = nav.locator(".mobile-dock-surface");
  const lens = bar.locator(".mobile-dock-indicator");
  const camera = nav.getByRole("button", { name: "Open camera" });
  const dialog = page.getByRole("dialog", { name: "Camera", exact: true });
  await expect(bar).toBeVisible();
  const bounds = await bar.boundingBox();
  const shutter = await camera.boundingBox();
  expect(shutter.width).toBeGreaterThanOrEqual(58);
  expect(bounds.y - shutter.y).toBeGreaterThan(5);
  expect(bounds.y - shutter.y).toBeLessThan(16);

  const y = bounds.y + bounds.height / 2;
  const x = (index) => bounds.x + (index + 0.5) * bounds.width / 5;
  const grab = async (slot) => {
    await page.mouse.move(x(slot), y);
    await page.mouse.down();
  };
  const drag = async (slot, target) => {
    await page.mouse.move(x(slot), y);
    await expect(bar.locator("[data-preview]")).toHaveCount(1);
    expect(await bar.locator("[data-preview]").evaluate(node => node.getAttribute("href") || "camera")).toBe(target);
    const spot = await lens.boundingBox();
    expect(Math.abs(spot.x + spot.width / 2 - x(slot))).toBeLessThan(2);
    await expect(dialog).toHaveCount(0);
    return lens.evaluate(node => getComputedStyle(node, "::before").backgroundColor);
  };
  await grab(0);
  const colors = new Set();
  for (const [slot, target] of [[0.2, "/"], [0.65, "/snaps"], [1, "/snaps"], [1.35, "/snaps"], [2, "camera"], [2.4, "camera"], [3, "/dms"]]) {
    colors.add(await drag(slot, target));
    await expect(page).toHaveURL(WEB + "/");
  }
  expect(colors.size).toBe(7);
  await page.mouse.up();
  await expect(page).toHaveURL(WEB + "/dms");
  await expect(nav.getByRole("link", { name: /Chats/ })).toHaveAttribute("aria-current", "page");
  await grab(3);
  await drag(1, "/snaps");
  await page.mouse.move(x(1), y - 120);
  await page.mouse.up();
  await expect(bar.locator("[data-preview]")).toHaveCount(0);
  await expect(page).toHaveURL(WEB + "/dms");
  await grab(3);
  await drag(2, "camera");
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close camera", exact: true }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(WEB + "/dms");
  await page.goBack();
  await expect(nav.getByRole("link", { name: /Forum/ })).toHaveAttribute("aria-current", "page");
});

test("primary tabs animate the loaded page in dock order", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    window.__tabOffsets = [];
    document.addEventListener("animationstart", (event) => {
      if (event.animationName !== "route-enter-tab") return;
      window.__tabOffsets.push(getComputedStyle(event.target).getPropertyValue("--route-tab-offset").trim());
    });
  });
  let releaseSnaps;
  const snapsReady = new Promise((resolve) => { releaseSnaps = resolve; });
  await page.route(/\/(?:assets\/SnapsPage-[^/]+\.js|src\/pages\/SnapsPage\.tsx)(?:\?|$)/, async (route) => {
    await snapsReady;
    await route.continue();
  });
  const header = page.locator(".app-page-header");
  const dock = page.getByRole("navigation", { name: "Primary navigation", exact: true });
  const tab = (name) => dock.getByRole("link", { name: new RegExp(name) });

  try {
    await page.goto("/");
    await expect(header.getByRole("heading", { name: "Forum", exact: true })).toBeVisible();
    const mountedDock = await dock.elementHandle();
    const initial = await dock.boundingBox();
    await tab("Snaps").click();
    await expect(page).toHaveURL(/\/snaps$/);
    await expect(page.locator(".app-route > [aria-busy='true']")).toBeVisible();
    expect(await page.evaluate(() => window.__tabOffsets)).toEqual([]);
    releaseSnaps();
    await expect(header.getByRole("heading", { name: "Snaps", exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__tabOffsets)).toEqual(["8px"]);

    await tab("Chats").click();
    await expect(header.getByRole("heading", { name: "Chats", exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__tabOffsets)).toEqual(["8px", "8px"]);
    await tab("Forum").click();
    await expect(header.getByRole("heading", { name: "Forum", exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__tabOffsets)).toEqual(["8px", "8px", "-8px"]);
    expect(await mountedDock.evaluate((element) => element.isConnected)).toBe(true);
    expect(await dock.boundingBox()).toEqual(initial);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await tab("Snaps").click();
    await expect(page.locator(".route-enter-tab")).toHaveCSS("animation-name", "none");
    await expect(dock.locator(".mobile-dock-indicator")).toHaveCSS("transition-property", "none");
  } finally {
    releaseSnaps();
  }
});

test("camera uses one transition across the download and permission prompt", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    window.__cameraOpenings = 0;
    document.addEventListener("animationstart", (event) => {
      if (event.animationName === "camera-reveal") window.__cameraOpenings++;
    });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: () => new Promise((_, reject) => {
        window.__denyCamera = () => reject(new DOMException("Test permission denied", "NotAllowedError"));
      }),
    },
    });
  });
  let releaseCamera;
  const cameraReady = new Promise((resolve) => { releaseCamera = resolve; });
  await page.route(/\/(?:assets\/CameraStudio-[^/]+\.js|src\/components\/camera\/CameraStudio\.tsx)(?:\?|$)/, async (route) => {
    await cameraReady;
    await route.continue();
  });
  const cameraButton = page.getByRole("button", { name: "Open camera", exact: true });
  const camera = page.getByRole("dialog", { name: "Camera", exact: true });
  try {
    await page.goto("/dms");
    await expect(page.locator(".app-page-header").getByRole("heading", { name: "Chats", exact: true })).toBeVisible();
    await cameraButton.focus();
    await page.keyboard.press("Enter");
    await expect(camera).toBeFocused();
    const surface = camera.locator(".camera-surface");
    const mountedSurface = await surface.elementHandle();
    const preparing = camera.getByRole("status", { name: "Preparing camera" });
    await expect(preparing).toBeVisible();
    await expect(camera.getByRole("button", { name: "Close camera" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__cameraOpenings)).toBe(1);
    await expect(surface).toHaveCSS("transform", "none");
    const loadingArea = await preparing.boundingBox();

    releaseCamera();
    await expect.poll(() => page.evaluate(() => typeof window.__denyCamera)).toBe("function");
    await expect(preparing).toBeVisible();
    expect(await preparing.boundingBox()).toEqual(loadingArea);
    await page.evaluate(() => window.__denyCamera());
    await expect(camera.getByRole("heading", { name: "Camera access is off" })).toBeVisible();
    expect(await mountedSurface.evaluate((element) => element.isConnected)).toBe(true);
    expect(await page.evaluate(() => window.__cameraOpenings)).toBe(1);

    await page.keyboard.press("Tab");
    await expect(camera.getByRole("button", { name: "Try again" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(camera).toHaveCount(0);
    await expect(cameraButton).toBeFocused();
    await expect(page).toHaveURL(/\/dms$/);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await cameraButton.click();
    await expect(surface).toHaveCSS("animation-name", "none");
    await camera.getByRole("button", { name: "Close camera" }).click();
    await expect(camera).toHaveCount(0);
  } finally {
    releaseCamera();
  }
});

test("primary navigation and page edges align across laptop and phone layouts", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const webOrigin = WEB;
  await page.route(`${API}/auth/community-rules`, (route) => route.fulfill({
    headers: { "access-control-allow-origin": webOrigin, "access-control-allow-credentials": "true" },
    json: { required: true, version: "2026-12-15" },
  }));
  const widths = [1366, 900, 640, 390, 320];
  const columns = new Map();
  const header = page.locator(".app-page-header");
  const notice = page.getByRole("complementary", { name: "Community rules", exact: true });
  const navigation = page.getByRole("navigation", { name: "Primary navigation", exact: true });

  async function checkLayout(title, width) {
    await resizeAndSettle(page, { width, height: width < 640 ? 680 : 850 });
    await expect(header.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
    await expect(notice).toBeVisible();
    await expect(navigation).toHaveCount(1);
    await expect(navigation.getByRole("button", { name: "Open camera", exact: true })).toBeVisible();
    const [content, rules, nav] = await Promise.all([header.boundingBox(), notice.boundingBox(), navigation.boundingBox()]);
    const sameColumn = (first, second) => Math.abs(first.x - second.x) < 1 && Math.abs(first.width - second.width) < 1;
    expect(sameColumn(content, rules), `${title} at ${width}px aligns with rules`).toBe(true);
    expect(width >= 640 ? nav.x + nav.width <= content.x : nav.y > content.y, `${title} at ${width}px clears the dock`).toBe(true);
    expect(nav.y).toBeGreaterThanOrEqual(-1);
    expect(nav.y + nav.height).toBeLessThanOrEqual(page.viewportSize().height + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (columns.has(width)) expect(sameColumn(content, columns.get(width)), `${title} at ${width}px aligns with Forum`).toBe(true);
    else columns.set(width, content);
  }

  await page.goto("/");
  for (const width of widths) await checkLayout("Forum", width);
  const routes = [
    ["/news", "News"], ["/dms", "Chats"], ["/snaps", "Snaps"],
    ["/notifications", "Notifications"], ["/u/leo", "Profile"], ["/people", "Find people"],
    ["/circles", "Circles"], ["/invitations", "Invite friends"],
    ["/settings/account", "Account"], ["/settings/appearance", "Appearance"],
    ["/settings/notifications", "Notifications"], ["/settings/security", "Security"],
    ["/settings/ai", "AI Tools"], ["/settings/reports", "Reports"],
    ["/settings/moderation", "Moderation"], ["/community", "Community rules"], ["/dashboard", "InTouch in numbers"],
  ];
  for (const [path, title] of routes) {
    await page.goto(path);
    for (const width of widths) await checkLayout(title, width);
  }

  await page.goto("/settings/appearance");
  const settings = page.getByRole("navigation", { name: "Settings sections" });
  await expect(settings.getByRole("link", { name: "Appearance" })).toHaveAttribute("aria-current", "page");
  await settings.getByRole("link", { name: "Account", exact: true }).click();
  await expect(header.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
  await expect(settings.getByRole("link", { name: "Account", exact: true })).toHaveAttribute("aria-current", "page");
  await page.goto("/u/leo");
  await checkLayout("Profile", 320);
  const filters = page.getByRole("group", { name: "Show on this profile" });
  const options = filters.getByRole("button");
  await expect(options).toHaveCount(5);
  const profileColumn = await header.boundingBox();
  for (const option of await options.all()) {
    const box = await option.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(profileColumn.x);
    expect(box.x + box.width).toBeLessThanOrEqual(profileColumn.x + profileColumn.width + 0.1);
  }
});
