import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "../../apps/api/node_modules/@prisma/client/default.js";
import { API, PASSWORD, email } from "../seed.mjs";
import { testDatabaseUrl } from "../testEnvironment.mjs";

const { io } = createRequire(import.meta.url)("../../apps/web/node_modules/socket.io-client");
const database = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
test.afterAll(async () => database.$disconnect());
test.use({ storageState: { cookies: [], origins: [] } });
test.beforeEach(({}, info) => test.skip(info.project.name !== "iphone", "The API behaves the same for every browser"));

const hour = 60 * 60 * 1000;
let created = 0;

async function newMember(label) {
  const username = `${label}${Date.now().toString(36)}${created}`;
  const address = `198.19.${220 + Math.floor(created / 250)}.${(created % 250) + 1}`;
  created += 1;
  const api = await playwrightRequest.newContext({ baseURL: API, extraHTTPHeaders: { "x-forwarded-for": address } });
  const registered = await api.post("/auth/register", { data: { email: email(username), username, password: PASSWORD, communityRulesVersion: "2026-12-15" } });
  expect(registered.status()).toBe(201);
  const { id } = await database.user.findUniqueOrThrow({ where: { username }, select: { id: true } });
  return { api, username, id, address };
}

async function createGroup(owner, others, name) {
  const response = await owner.api.post("/conversations/group", { data: { name, usernames: others.map((member) => member.username) } });
  expect(response.status()).toBe(201);
  return (await response.json()).conversationId;
}

const summaryOf = async (member, groupId) =>
  (await (await member.api.get("/conversations")).json()).conversations.find((item) => item.id === groupId);

test("a group that shrinks to two people drops its links and a deleted admin hands the group on", async () => {
  const [a, b, c, d] = [await newMember("lca"), await newMember("lcb"), await newMember("lcc"), await newMember("lcd")];
  try {
    // Without a name, two remaining people are just a chat, and old links must not lead into it.
    const plain = await createGroup(a, [b, c]);
    const { code } = await (await a.api.post(`/conversations/${plain}/invite-links`)).json();
    expect((await c.api.delete(`/conversations/${plain}/membership`)).status()).toBe(204);
    expect(await database.invitation.count({ where: { conversationId: plain } })).toBe(0);
    expect((await a.api.post("/invitations/preview", { data: { code } })).status()).toBe(400);

    // Deleting the account of the only admin must not leave the group without one.
    const group = await createGroup(d, [a, b, c], "Admin goes away");
    expect((await summaryOf(a, group)).adminIds).toEqual([d.id]);
    const deleted = await d.api.delete("/auth/account", { data: { currentPassword: PASSWORD, confirmation: "DELETE" } });
    expect(deleted.status()).toBe(204);
    const members = await database.conversationMember.findMany({ where: { conversationId: group }, select: { userId: true, isAdmin: true } });
    expect(members).toHaveLength(3);
    const admins = members.filter((member) => member.isAdmin);
    expect(admins).toHaveLength(1);
    const successor = [a, b, c].find((member) => member.id === admins[0].userId);
    expect((await summaryOf(successor, group)).adminIds).toEqual([successor.id]);
    expect((await successor.api.post(`/conversations/${group}/invite-links`)).status()).toBe(201);
  } finally {
    await Promise.all([a, b, c, d].map((member) => member.api.dispose()));
  }
});

test("read ticks survive new members and exports hide what was said before someone joined", async () => {
  const [a, b, c] = [await newMember("lta"), await newMember("ltb"), await newMember("ltc")];
  const folder = mkdtempSync(join(tmpdir(), "intouch-export-"));
  try {
    const group = await createGroup(a, [b], "Ticks and exports");
    await database.conversationMember.updateMany({ where: { conversationId: group }, data: { joinedAt: new Date(Date.now() - 2 * hour) } });
    const message = await database.message.create({
      data: { conversationId: group, senderId: a.id, text: "said before c joined", isEncrypted: false, createdAt: new Date(Date.now() - hour) },
    });
    await database.notification.create({
      data: { recipientId: b.id, actorId: a.id, type: "message", conversationId: group, dedupeKey: `message:${message.id}:${b.id}`, readAt: new Date() },
    });
    const stateOf = async () => {
      const { messages } = await (await a.api.get(`/conversations/${group}/messages`)).json();
      return messages.find((item) => item.id === message.id).deliveryState;
    };
    expect(await stateOf()).toBe("read");

    const { code } = await (await a.api.post(`/conversations/${group}/invite-links`)).json();
    expect((await c.api.post("/invitations/join", { data: { code } })).status()).toBe(200);
    expect(await stateOf()).toBe("read");

    const exportMessages = async (member) => {
      expect((await member.api.post("/auth/account/export-token", { data: { currentPassword: PASSWORD } })).status()).toBe(204);
      const archive = await member.api.get("/auth/account/export");
      expect(archive.status()).toBe(200);
      const file = join(folder, `${member.username}.zip`);
      writeFileSync(file, await archive.body());
      return execFileSync("unzip", ["-p", file, "data/messages.json"]).toString();
    };
    expect(await exportMessages(a)).toContain("said before c joined");
    expect(await exportMessages(c)).not.toContain("said before c joined");
  } finally {
    rmSync(folder, { recursive: true, force: true });
    await Promise.all([a, b, c].map((member) => member.api.dispose()));
  }
});

async function connect(member) {
  const token = (await member.api.storageState()).cookies.find((cookie) => cookie.name === "auth_token").value;
  const socket = io(API, { transports: ["websocket"], forceNew: true, extraHeaders: { cookie: `auth_token=${token}`, "x-forwarded-for": member.address } });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  return socket;
}

const request = (socket, event, payload) => new Promise((resolve) => socket.emit(event, payload, resolve));

const waitFor = (socket, event, matches = () => true) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`No ${event} arrived`)), 8000);
  socket.on(event, function handler(payload) {
    if (!matches(payload)) return;
    clearTimeout(timer);
    socket.off(event, handler);
    resolve(payload);
  });
});

test("a removed member is dropped from the group's running radio", async () => {
  const [host, guest] = [await newMember("lrh"), await newMember("lrg")];
  const sockets = [];
  try {
    const group = await createGroup(host, [guest], "Radio group");
    const mix = await database.musicMix.create({
      data: { ownerId: host.id, title: "Removal mix", audioKey: `removal-mix-${Date.now()}`, durationMs: 60_000, waveform: [], tracklist: [] },
    });
    const hostSocket = await connect(host);
    const guestSocket = await connect(guest);
    sockets.push(hostSocket, guestSocket);
    const radioId = `radio-${Date.now()}`;
    expect(await request(hostSocket, "radio:start", { radioId, conversationId: group, mixId: mix.id, audience: "everyone", title: "On air" })).toMatchObject({ ok: true });
    expect(await request(guestSocket, "radio:join", { radioId })).toMatchObject({ ok: true });

    const guestEnded = waitFor(guestSocket, "radio:ended", (payload) => payload.radioId === radioId);
    const hostSeesGuestLeave = waitFor(hostSocket, "radio:participants", (payload) => payload.radioId === radioId && payload.participantIds.length === 1);
    expect((await host.api.delete(`/conversations/${group}/members/${guest.id}`)).status()).toBe(204);
    await guestEnded;
    expect((await hostSeesGuestLeave).participantIds).toEqual([host.id]);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await Promise.all([host, guest].map((member) => member.api.dispose()));
  }
});
