import { createHash, randomBytes } from "node:crypto";
import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "../../apps/api/node_modules/@prisma/client/default.js";
import { API, PASSWORD, email } from "../seed.mjs";
import { testDatabaseUrl } from "../testEnvironment.mjs";

const database = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
test.afterAll(async () => database.$disconnect());

const XWING_PUBLIC_KEY_BYTES = 1216;
const newKey = () => {
  const bytes = randomBytes(XWING_PUBLIC_KEY_BYTES);
  return { publicKey: bytes.toString("base64"), fingerprint: createHash("sha256").update(bytes).digest("hex") };
};

test("a new device only replaces keys unused for two months, and known keys can be announced freely", async ({}, info) => {
  test.skip(info.project.name !== "iphone", "The API behaves the same for every browser");
  const username = `keys${Date.now().toString(36)}`;
  const api = await playwrightRequest.newContext({ baseURL: API, extraHTTPHeaders: { "x-forwarded-for": "198.19.200.1" } });
  try {
    const registered = await api.post("/auth/register", { data: { email: email(username), username, password: PASSWORD } });
    expect(registered.status()).toBe(201);
    const user = await database.user.findUniqueOrThrow({ where: { username } });
    const announce = (key) => api.post("/users/me/encryption-keys", { data: { format: "hpke-xwing-v1", publicKey: key.publicKey } });

    const devices = Array.from({ length: 10 }, newKey);
    for (const device of devices) expect((await announce(device)).status()).toBe(201);

    // Every device is in use, so a new one waits until the owner removes one. The test server shortens "unused" to seconds.
    await database.encryptionKey.updateMany({ where: { userId: user.id }, data: { lastSeenAt: new Date(Date.now() + 60 * 60_000) } });
    const added = newKey();
    const refused = await announce(added);
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error).toContain("Remove one you no longer use");
    expect(await database.encryptionKey.count({ where: { userId: user.id } })).toBe(10);

    const day = 24 * 60 * 60 * 1000;
    await database.encryptionKey.update({ where: { userId_fingerprint: { userId: user.id, fingerprint: devices[0].fingerprint } }, data: { lastSeenAt: new Date(Date.now() - 90 * day) } });
    await database.encryptionKey.update({ where: { userId_fingerprint: { userId: user.id, fingerprint: devices[1].fingerprint } }, data: { lastSeenAt: new Date(Date.now() - 70 * day) } });

    // The oldest device is still in use, so opening the app protects its key.
    const again = await announce(devices[0]);
    expect(again.status()).toBe(200);
    const refreshed = await database.encryptionKey.findUniqueOrThrow({ where: { userId_fingerprint: { userId: user.id, fingerprint: devices[0].fingerprint } } });
    expect(Date.now() - refreshed.lastSeenAt.getTime()).toBeLessThan(60_000);

    expect((await announce(added)).status()).toBe(201);
    expect((await announce(newKey())).status()).toBe(409);
    const stored = (await database.encryptionKey.findMany({ where: { userId: user.id }, select: { fingerprint: true } })).map((key) => key.fingerprint);
    expect(stored).toHaveLength(10);
    expect(stored).toContain(added.fingerprint);
    expect(stored).toContain(devices[0].fingerprint);
    expect(stored).not.toContain(devices[1].fingerprint);

    const listed = await (await api.get("/users/me/encryption-keys")).json();
    expect(listed.keys.map((key) => key.fingerprint).sort()).toEqual(stored.sort());
  } finally {
    await api.dispose();
    await database.user.deleteMany({ where: { username } });
  }
});
