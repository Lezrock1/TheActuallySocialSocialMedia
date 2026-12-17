import { describe, expect, it } from "vitest";
import { createSFrame, createCallTransform } from "../../web/src/lib/sframe.js";

function bytes(hex: string) {
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

function base(raw = crypto.getRandomValues(new Uint8Array(32))) {
  return crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey", "deriveBits"]);
}

describe("call media encryption", () => {
  it("opens the RFC 9605 AES_256_GCM_SHA512_128 example with its authenticated metadata", async () => {
    // Public interoperability vector from the final cipher suite in RFC 9605.
    const key = await base(bytes("000102030405060708090a0b0c0d0e0f"));
    const open = await createSFrame(key, 0x123, "decrypt");
    const a = "990123456794f509d36e9beacb0e261d";
    const b = "99c7d1e972f1fed787d4049f17ca2135";
    const ct = bytes(a + b + "3c1cc24d56ceabced279");
    const metadata = bytes("4945544620534672616d65205747");
    await expect(open(ct.buffer)).rejects.toThrow();
    expect(await open(ct.buffer, metadata)).toEqual(bytes("64726166742d696574662d736672616d652d656e63").buffer);
  });

  it("rejects frame tampering, cross-peer substitution and audio/video swaps", async () => {
    const key = await base();
    const seal = await createSFrame(key, 1, "encrypt");
    const open = await createSFrame(key, 1, "decrypt");
    const media = crypto.getRandomValues(new Uint8Array(700));
    const ct = (await seal(media.buffer))!;
    const wrongPeer = await createSFrame(await base(), 1, "decrypt");
    const wrongTrack = await createSFrame(key, 2, "decrypt");
    await expect(wrongPeer(ct)).rejects.toThrow();
    await expect(wrongTrack(ct)).rejects.toThrow();
    await expect(open(ct.slice(0, 5))).rejects.toThrow();
    const damaged = new Uint8Array(ct.slice(0));
    damaged[50] ^= 1;
    await expect(open(damaged.buffer)).rejects.toThrow();
    const wrongCounter = new Uint8Array(ct.slice(0));
    wrongCounter[0] ^= 1;
    await expect(open(wrongCounter.buffer)).rejects.toThrow();
    expect(await open(ct)).toEqual(media.buffer);
    expect(await open(ct)).toBeNull();
  });

  it.each([["audio", 0xf8, 1], ["video", 0x10, 10], ["video", 0x11, 3]] as const)(
    "authenticates the %s codec header and encrypts the frame body (%i)", async (kind, first, offset) => {
      const key = await base();
      const encrypt = await createCallTransform(key, kind, "encrypt");
      const decrypt = await createCallTransform(key, kind, "decrypt");
      const source = crypto.getRandomValues(new Uint8Array(999));
      source[0] = first;
      const frame = new Uint8Array((await encrypt(source.buffer))!);
      expect(frame.slice(0, offset)).toEqual(source.slice(0, offset));
      expect(frame.slice(-50)).not.toEqual(source.slice(-50));
      const tampered = frame.slice();
      tampered[0] ^= 0x20;
      await expect(decrypt(tampered.buffer)).rejects.toThrow();
      expect(await decrypt(frame.buffer)).toEqual(source.buffer);
      expect(await decrypt(frame.buffer)).toBeNull();
    }
  );

  it("accepts reordered frames inside the window and drops old frames, including across header sizes", async () => {
    const key = await base();
    const seal = await createSFrame(key, 2, "encrypt");
    const open = await createSFrame(key, 2, "decrypt");
    const frame = new Uint8Array([5, 6, 7]).buffer;
    const all = await Promise.all(Array.from({ length: 258 }, () => seal(frame)));
    for (const index of [0, 8, 7, 257, 256, 255]) expect(await open(all[index]!)).toEqual(frame);
    for (const index of [256, 7, 129]) expect(await open(all[index]!)).toBeNull();
    expect(await open(all[130]!)).toEqual(frame);
  });
});
