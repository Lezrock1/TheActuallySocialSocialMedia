import { describe, expect, it } from "vitest";
import { sealPushAlert } from "../src/sealPush.js";
import { generatePostQuantumDeviceKey, openPushAlert } from "../../web/src/lib/postQuantumEncryption.js";

describe("notification privacy", () => {
  const details = { title: "InTouch", body: "@alice sent a message", url: "/dms?conversation=demo", tag: "local-1" };
  const decode = (body: string) => Uint8Array.from(Buffer.from(JSON.parse(body).sealed, "base64"));

  it("only lets the enrolled installation recover the details and routing information", async () => {
    const [alice, bob] = await Promise.all([generatePostQuantumDeviceKey("alice"), generatePostQuantumDeviceKey("bob")]);
    const body = await sealPushAlert(JSON.stringify(details), alice.publicKey);
    const small = await sealPushAlert("{}", alice.publicKey);
    expect(Buffer.byteLength(body)).toBeLessThan(3993);
    expect(body.length).toBe(small.length);
    expect(Object.keys(JSON.parse(body)).sort()).toEqual(["sealed", "version"]);
    for (const value of [...Object.values(details), alice.fingerprint]) expect(body).not.toContain(value);
    const bytes = decode(body);
    expect(await openPushAlert(bytes, alice)).toEqual(details);
    await expect(openPushAlert(bytes, bob)).rejects.toThrow();
    bytes[bytes.length - 1] ^= 1;
    await expect(openPushAlert(bytes, alice)).rejects.toThrow();
  });

  it("uses a generic alert when a client has no usable key or details are too long", async () => {
    const { publicKey } = await generatePostQuantumDeviceKey("alice");
    const generic = { title: "InTouch", body: "You have a new notification.", url: "/notifications" };
    for (const key of [null, "", "invalid"]) {
      expect(JSON.parse(await sealPushAlert(JSON.stringify(details), key))).toEqual(generic);
    }
    expect(JSON.parse(await sealPushAlert("x".repeat(1025), publicKey))).toEqual(generic);
  });
});
