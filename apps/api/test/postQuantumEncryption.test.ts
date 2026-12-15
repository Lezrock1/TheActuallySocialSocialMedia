import { describe, expect, it } from "vitest";
import {
  createSnapSchema, encryptedMessagePayloadSchema, registerEncryptionKeySchema, sendMessageSchema,
} from "@app/shared";
import { decryptMessage } from "../../web/src/lib/encryption.js";
import {
  generatePostQuantumDeviceKey, sealContentKey, toBase64, unsealContentKey,
} from "../../web/src/lib/postQuantumEncryption.js";

const bytes = (encoded: string) => Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));

describe("post-quantum messaging", () => {
  it("wraps an AES key for a device and rejects a different device, purpose or modified ciphertext", async () => {
    const [recipient, anotherDevice] = await Promise.all([
      generatePostQuantumDeviceKey("recipient"),
      generatePostQuantumDeviceKey("another-device"),
    ]);
    expect(registerEncryptionKeySchema.safeParse(recipient).success).toBe(true);
    expect(recipient.vaultKey.extractable).toBe(false);
    const key = crypto.getRandomValues(new Uint8Array(32));
    const encoded = await sealContentKey(key.buffer, bytes(recipient.publicKey), recipient.fingerprint, "message");
    const envelope = bytes(encoded);
    expect(new Uint8Array(await unsealContentKey(envelope, recipient, "message"))).toEqual(key);
    await expect(unsealContentKey(envelope, anotherDevice, "message")).rejects.toThrow();
    await expect(unsealContentKey(envelope, recipient, "snap")).rejects.toThrow();
    envelope[envelope.length - 1] ^= 1;
    await expect(unsealContentKey(envelope, recipient, "message")).rejects.toThrow();
  });

  it("keeps historical RSA envelopes readable while rejecting them for new messages and Snaps", async () => {
    const key = await crypto.subtle.generateKey({
      name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
    }, false, ["encrypt", "decrypt"]);
    const aes = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode("Previously sent"));
    const raw = await crypto.subtle.exportKey("raw", aes);
    const legacyEnvelope = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, key.publicKey, raw);
    const fingerprint = "1".repeat(64);
    const history = {
      version: 1 as const, iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)),
      wrappedKeys: { [fingerprint]: toBase64(new Uint8Array(legacyEnvelope)) },
    };
    expect(encryptedMessagePayloadSchema.safeParse(history).success).toBe(true);
    expect(sendMessageSchema.safeParse({ encryptedPayload: history }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ text: "Plaintext" }).success).toBe(false);
    expect(createSnapSchema.safeParse({ imageKey: "photo", recipientUsernames: ["reader"], text: "Plaintext" }).success).toBe(false);
    expect(createSnapSchema.safeParse({
      imageKey: "photo", recipientUsernames: ["reader"],
      encryptedPayload: { ...history, imageIv: history.iv, textIv: history.iv, encryptedText: history.ciphertext },
    }).success).toBe(false);
    expect(await decryptMessage(history, [{ id: "legacy", userId: "reader", publicKey: "", fingerprint, privateKey: key.privateKey }]))
      .toBe("Previously sent");
  });
});
