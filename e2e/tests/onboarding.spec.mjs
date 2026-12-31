import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { test, expect } from "@playwright/test";
import { API, PASSWORD, email } from "../seed.mjs";
import { WEB } from "../testEnvironment.mjs";

test.use({ actionTimeout: 12_000 });

let testAddress = "198.19.0.1";

test.beforeEach(async ({ context }, info) => {
  // Independent scenarios should not share the API's per-IP request budget.
  const address = createHash("sha256").update(info.testId).digest();
  testAddress = `198.19.${address[0]}.${address[1]}`;
  await context.setExtraHTTPHeaders({ "x-forwarded-for": testAddress });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.origin === API || url.origin === WEB ? route.continue() : route.abort();
  });
});

async function newGuest(browser, options = {}) {
  return browser.newContext({
    baseURL: WEB,
    serviceWorkers: "block",
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { "x-forwarded-for": testAddress },
    ...options,
  });
}

for (const [locale, copy] of [
  ["en-US", { title: "Social media that respects your attention.", create: "Create account", login: "Log in", privacy: "Privacy" }],
  ["de-DE", { title: "Soziale Medien, die deine Aufmerksamkeit respektieren.", create: "Konto erstellen", login: "Anmelden", privacy: "Datenschutz" }],
]) {
  test(`visitors see the public landing page in ${locale} without horizontal scrolling`, async ({ browser }) => {
    const guest = await newGuest(browser, { locale });
    try {
      const page = await guest.newPage();
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1, name: copy.title })).toBeVisible();
      await expect(page).toHaveTitle(/InTouch/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const create = page.getByRole("link", { name: copy.create, exact: true });
      expect((await create.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await expect(page.getByRole("link", { name: copy.privacy, exact: true })).toBeVisible();
      await create.click();
      await expect(page).toHaveURL(`${WEB}/register`);
      await page.goBack();
      await page.getByRole("link", { name: copy.login, exact: true }).first().click();
      await expect(page).toHaveURL(`${WEB}/login`);
    } finally {
      await guest.close();
    }
  });
}

test("visitors see the landing page without waiting for the session check", async ({ browser }) => {
  const guest = await newGuest(browser, { locale: "en-US" });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  try {
    const page = await guest.newPage();
    await page.route("**/auth/me", async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: /respects your attention/ })).toBeVisible();
    release();
    await expect(page.getByRole("link", { name: "Create account", exact: true })).toBeVisible();
  } finally {
    release();
    await guest.close();
  }
});

test("a signed-in member still lands in the Forum and an installed app skips the landing page", async ({ page, browser }) => {
  await page.context().request.post(`${API}/users/me/update-notice/acknowledge`);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /respects your attention/ })).toHaveCount(0);
  await expect(page).toHaveTitle("Forum · InTouch");

  // Once a browser has seen a member, a slow session check must not flash the landing page.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/auth/me", async (route) => {
    await gate;
    await route.continue();
  });
  await page.reload();
  await page.waitForTimeout(500);
  await expect(page.getByRole("heading", { level: 1, name: /respects your attention/ })).toHaveCount(0);
  release();
  await expect(page).toHaveTitle("Forum · InTouch");
  await page.unroute("**/auth/me");

  const installed = await newGuest(browser);
  try {
    await installed.addInitScript(() => {
      const matches = window.matchMedia.bind(window);
      window.matchMedia = (query) => query.includes("standalone")
        ? { ...matches(query), matches: true }
        : matches(query);
    });
    const app = await installed.newPage();
    await app.goto("/");
    await expect(app).toHaveURL(`${WEB}/login`);
  } finally {
    await installed.close();
  }
});

async function createGroup(request, name, usernames) {
  const created = await request.post(`${API}/conversations/group`, { data: { name, usernames } });
  expect(created.status()).toBe(201);
  return (await created.json()).conversationId;
}

async function signUp(page, username, hash) {
  await page.getByLabel("Email", { exact: true }).fill(email(username));
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("checkbox", { name: /at least 16.*community rules/i }).check();
  await page.getByRole("button", { name: "Create account", exact: true }).click();
}

test("a personal invitation shows the inviter, makes the newcomer follow them and keeps group links out of the quota", async ({ page, browser, browserName }) => {
  await page.context().request.post(`${API}/users/me/update-notice/acknowledge`);
  const before = await (await page.context().request.get(`${API}/invitations`)).json();
  const group = await createGroup(page.context().request, `Quota ${browserName}`, ["mia"]);
  expect((await page.context().request.post(`${API}/conversations/${group}/invite-links`)).status()).toBe(201);
  const after = await (await page.context().request.get(`${API}/invitations`)).json();
  expect(after.remaining).toBe(before.remaining);

  const invitation = await (await page.context().request.post(`${API}/invitations`)).json();
  const guest = await newGuest(browser);
  try {
    const signup = await guest.newPage();
    await signup.goto(`/register#invite=${invitation.code}`);
    await expect(signup.getByRole("status")).toContainText(/invited you/i);
    const username = `inv${browserName}${Date.now().toString(36)}`;
    await signUp(signup, username);
    await expect(signup).toHaveURL(`${WEB}/`);
    // Release notes describe changes a newcomer never experienced.
    await expect(signup.getByRole("dialog")).toHaveCount(0);
    expect(await (await guest.request.get(`${API}/users/me/update-notice`)).json()).toEqual({ shouldShow: false });
    const followers = await (await page.context().request.get(`${API}/users/leo/followers`)).json();
    expect(followers.users.map((user) => user.username)).toContain(username);
  } finally {
    await guest.close();
  }
});

test("a group invite link lets newcomers join without seeing earlier messages, and members can leave", async ({ page, browser, browserName }) => {
  await page.context().request.post(`${API}/users/me/update-notice/acknowledge`);
  const name = `Köln ${browserName} ${Date.now().toString(36)}`;
  const groupId = await createGroup(page.context().request, name, ["mia"]);
  const leoId = (await (await page.context().request.get(`${API}/auth/me`)).json()).user.id;
  execFileSync("docker", ["exec", "code-postgres-1", "psql", "-U", "app", "-d", "e2e", "-v", "ON_ERROR_STOP=1", "-c",
    `INSERT INTO "Message" (id, "conversationId", "senderId", text, "isEncrypted", "createdAt") VALUES ('legacy-${groupId}', '${groupId}', '${leoId}', 'legacy secret', false, now())`], { stdio: "ignore" });

  // The link is created from the group sheet in the chat.
  await page.goto(`/dms?conversation=${groupId}`);
  await page.getByRole("button", { name: "Group members and invite link", exact: true }).click();
  const sheet = page.getByRole("dialog", { name });
  await expect(sheet.getByRole("link")).toHaveCount(2);
  await sheet.getByRole("button", { name: "Create invite link", exact: true }).click();
  const link = await sheet.getByLabel("Group invite link").inputValue();
  expect(new URL(link).pathname).toBe("/join");

  const guest = await newGuest(browser);
  try {
    const visitor = await guest.newPage();
    await visitor.goto(link);
    await expect(visitor.getByText(`invited you to ${name}`)).toBeVisible();
    expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await visitor.getByRole("link", { name: "Create account and join", exact: true }).click();
    await expect(visitor.getByRole("status")).toContainText(name);
    const username = `grp${browserName}${Date.now().toString(36)}`;
    await signUp(visitor, username);
    await expect(visitor).toHaveURL(`${WEB}/dms`);
    await guest.request.post(`${API}/users/me/update-notice/acknowledge`);

    const messages = await (await guest.request.get(`${API}/conversations/${groupId}/messages`)).json();
    expect(JSON.stringify(messages)).not.toContain("legacy secret");
    expect(messages.messages.map((message) => message.text)).toEqual([JSON.stringify({ type: "member_joined", username })]);
    const leoMessages = await (await page.context().request.get(`${API}/conversations/${groupId}/messages`)).json();
    expect(JSON.stringify(leoMessages)).toContain("legacy secret");
    const summary = (await (await guest.request.get(`${API}/conversations`)).json()).conversations.find((item) => item.id === groupId);
    expect(summary.members).toHaveLength(3);
    expect(summary.lastMessage.text).not.toContain("legacy secret");

    await visitor.goto(`/dms?conversation=${groupId}`);
    await expect(visitor.getByText("You joined", { exact: true })).toBeVisible();
    await expect(visitor.getByText("legacy secret")).toHaveCount(0);
    await visitor.screenshot({ path: `screenshots/${test.info().project.name}/group-joined.png`, animations: "disabled" });
    await visitor.getByRole("button", { name: "Group members and invite link", exact: true }).click();
    const memberSheet = visitor.getByRole("dialog", { name });
    await expect(memberSheet.getByRole("link")).toHaveCount(3);
    await visitor.screenshot({ path: `screenshots/${test.info().project.name}/group-sheet.png`, animations: "disabled" });
    await memberSheet.getByRole("button", { name: "Leave group", exact: true }).click();
    await visitor.getByRole("dialog", { name: "Leave this group?" }).getByRole("button", { name: "Leave group", exact: true }).click();
    await expect(visitor.getByRole("region", { name: "Conversation", exact: true })).toHaveCount(0);
    const remaining = (await (await guest.request.get(`${API}/conversations`)).json()).conversations;
    expect(remaining.some((item) => item.id === groupId)).toBe(false);
    const leoView = (await (await page.context().request.get(`${API}/conversations`)).json()).conversations.find((item) => item.id === groupId);
    expect(leoView.members).toHaveLength(2);
    // The people who stay see who left.
    await page.goto(`/dms?conversation=${groupId}`);
    const chat = page.getByRole("region", { name: "Conversation", exact: true });
    await expect(chat.getByText(`@${username} left`, { exact: true })).toBeVisible();
    await expect(chat.getByText(`@${username} joined`, { exact: true })).toBeVisible();
  } finally {
    await guest.close();
  }
});

test("existing members join through a link, and revoked links stop working", async ({ page, browser, browserName }) => {
  await page.context().request.post(`${API}/users/me/update-notice/acknowledge`);
  const name = `Join ${browserName} ${Date.now().toString(36)}`;
  const groupId = await createGroup(page.context().request, name, ["mia"]);
  const created = await page.context().request.post(`${API}/conversations/${groupId}/invite-links`);
  const { code } = await created.json();

  const ivy = await browser.newContext({ baseURL: WEB, serviceWorkers: "block", storageState: ".auth/ivy.json" });
  try {
    await ivy.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.77.7" });
    await ivy.request.post(`${API}/users/me/update-notice/acknowledge`);
    const member = await ivy.newPage();
    await member.goto(`/join#code=${code}`);
    await member.getByRole("button", { name: "Join group", exact: true }).click();
    await expect(member).toHaveURL(`${WEB}/dms?conversation=${groupId}`);
    await expect(member.getByText("You joined", { exact: true })).toBeVisible();
    // A second visit does not use up another slot.
    const again = await ivy.request.post(`${API}/invitations/join`, { data: { code } });
    expect(await again.json()).toEqual({ conversationId: groupId, joined: false });
  } finally {
    await ivy.close();
  }

  expect((await page.context().request.delete(`${API}/conversations/${groupId}/invite-links`)).status()).toBe(204);
  const revoked = await page.context().request.post(`${API}/invitations/preview`, { data: { code } });
  expect(revoked.status()).toBe(400);
  expect(await page.context().request.post(`${API}/conversations/${groupId}/invite-links`)).toBeOK();
});

async function memberContext(browser, username, address) {
  const context = await browser.newContext({ baseURL: WEB, serviceWorkers: "block", storageState: `.auth/${username}.json`, extraHTTPHeaders: { "x-forwarded-for": address } });
  await context.request.post(`${API}/users/me/update-notice/acknowledge`);
  return context;
}

const summaryOf = async (context, groupId) =>
  (await (await context.request.get(`${API}/conversations`)).json()).conversations.find((item) => item.id === groupId);

test("a chat names the members who still have to open the updated app", async ({ page, browser, browserName }) => {
  await page.context().request.post(`${API}/users/me/update-notice/acknowledge`);
  const guest = await newGuest(browser);
  try {
    const ghost = `ghost${browserName}${Date.now().toString(36)}`;
    const signup = await guest.request.post(`${API}/auth/register`, {
      data: { email: email(ghost), username: ghost, password: PASSWORD, communityRulesVersion: "2026-12-15" },
    });
    expect(signup.ok(), `Signup returned ${signup.status()}`).toBe(true);
    const groupId = await createGroup(page.context().request, `Keys ${browserName}`, [ghost]);

    // A newcomer who never opened the app has no device key yet.
    await page.goto(`/dms?conversation=${groupId}`);
    await expect(page.getByRole("status").filter({ hasText: "to open the updated InTouch" })).toHaveText(`Waiting for @${ghost} to open the updated InTouch.`);

    await page.getByRole("button", { name: "Group members and invite link" }).click();
    const sheet = page.getByRole("dialog", { name: `Keys ${browserName}` });
    await expect(sheet.getByRole("listitem").filter({ hasText: `@${ghost}` })).toContainText("Needs to open InTouch");
    await expect(sheet.getByText("Needs to open InTouch")).toHaveCount(1);
    await sheet.getByRole("button", { name: "Close" }).click();

    const refused = await page.context().request.post(`${API}/conversations/${groupId}/messages`, {
      data: { encryptedPayload: { version: 2, iv: "a".repeat(16), ciphertext: "b", wrappedKeys: { ["f".repeat(64)]: Buffer.alloc(1168).toString("base64") } } },
    });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error).toBe(`@${ghost} must open the updated InTouch before you can send this.`);
  } finally {
    await guest.close();
  }
});

test("only the group admin manages links and members, and the role passes on when the admin leaves", async ({ page, browser, browserName }, info) => {
  const leo = page.context();
  await leo.request.post(`${API}/users/me/update-notice/acknowledge`);
  const name = `Admin ${browserName} ${Date.now().toString(36)}`;
  const groupId = await createGroup(leo.request, name, ["mia", "ivy", "noah"]);
  const leoId = (await (await leo.request.get(`${API}/auth/me`)).json()).user.id;
  const mia = await memberContext(browser, "mia", "198.19.78.1");
  const ivy = await memberContext(browser, "ivy", "198.19.78.2");
  try {
    expect((await summaryOf(leo, groupId)).adminIds).toEqual([leoId]);
    const miaId = (await (await mia.request.get(`${API}/auth/me`)).json()).user.id;
    // Members created together tie on joinedAt, so make mia clearly the longest-standing one.
    execFileSync("docker", ["exec", "code-postgres-1", "psql", "-U", "app", "-d", "e2e", "-v", "ON_ERROR_STOP=1", "-c",
      `UPDATE "ConversationMember" SET "joinedAt" = now() - interval '1 day' WHERE "conversationId" = '${groupId}' AND "userId" = '${miaId}'`], { stdio: "ignore" });
    const { code } = await (await leo.request.post(`${API}/conversations/${groupId}/invite-links`)).json();

    // Regular members can neither create or turn off links nor remove anyone.
    expect((await mia.request.post(`${API}/conversations/${groupId}/invite-links`)).status()).toBe(403);
    expect((await mia.request.delete(`${API}/conversations/${groupId}/invite-links`)).status()).toBe(403);
    const ivyId = (await summaryOf(leo, groupId)).members.find((member) => member.username === "ivy").id;
    expect((await mia.request.delete(`${API}/conversations/${groupId}/members/${ivyId}`)).status()).toBe(403);
    expect((await leo.request.delete(`${API}/conversations/${groupId}/members/${leoId}`)).status()).toBe(400);

    const miaPage = await mia.newPage();
    await miaPage.goto(`/dms?conversation=${groupId}`);
    await miaPage.getByRole("button", { name: "Group members and invite link", exact: true }).click();
    const miaSheet = miaPage.getByRole("dialog", { name });
    await expect(miaSheet.getByText("Admin", { exact: true })).toHaveCount(1);
    await expect(miaSheet.getByText("Only group admins can invite people with a link.")).toBeVisible();
    await expect(miaSheet.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
    await expect(miaSheet.getByRole("button", { name: "Create invite link", exact: true })).toHaveCount(0);
    await miaPage.screenshot({ path: `screenshots/${info.project.name}/group-sheet-member.png`, animations: "disabled" });
    await miaPage.keyboard.press("Escape");

    const ivyPage = await ivy.newPage();
    await ivyPage.goto(`/dms?conversation=${groupId}`);
    await expect(ivyPage.getByRole("region", { name: "Conversation", exact: true })).toBeVisible();

    // The admin removes a member from the sheet after a confirmation.
    await page.goto(`/dms?conversation=${groupId}`);
    await page.getByRole("button", { name: "Group members and invite link", exact: true }).click();
    const sheet = page.getByRole("dialog", { name });
    await expect(sheet.getByText("Admin", { exact: true })).toHaveCount(1);
    await expect(sheet.getByRole("button", { name: /^Remove/ })).toHaveCount(3);
    await page.screenshot({ path: `screenshots/${info.project.name}/group-sheet-admin.png`, animations: "disabled" });
    await sheet.getByRole("button", { name: "Remove @ivy", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Remove @ivy?" });
    await expect(confirm).toContainText("invite links are turned off");
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sheet.getByRole("link")).toHaveCount(3);
    await expect(sheet.getByRole("button", { name: /^Remove/ })).toHaveCount(2);

    // The removed person is dropped from the open chat, and the saved link no longer lets them back in.
    await expect(ivyPage.getByRole("region", { name: "Conversation", exact: true })).toHaveCount(0);
    const miaChat = miaPage.getByRole("region", { name: "Conversation", exact: true });
    await expect(miaChat.getByText("@leo removed @ivy", { exact: true })).toBeVisible();
    expect(await summaryOf(ivy, groupId)).toBeUndefined();
    expect((await ivy.request.get(`${API}/conversations/${groupId}/messages`)).status()).toBe(404);
    expect((await ivy.request.post(`${API}/invitations/join`, { data: { code } })).status()).toBe(400);

    // Leaving hands the group to the longest-standing remaining member.
    expect((await leo.request.delete(`${API}/conversations/${groupId}/membership`)).status()).toBe(204);
    expect((await summaryOf(mia, groupId)).adminIds).toEqual([miaId]);
    await expect(miaChat.getByText("@leo left", { exact: true })).toBeVisible();
    await expect(miaChat.getByText("@leo removed @ivy", { exact: true })).toBeVisible();
    await miaPage.screenshot({ path: `screenshots/${info.project.name}/group-departures.png`, animations: "disabled" });
    expect((await mia.request.post(`${API}/conversations/${groupId}/invite-links`)).status()).toBe(201);
  } finally {
    await mia.close();
    await ivy.close();
  }
});
