import { Aes256Gcm, CipherSuite, HkdfSha256 } from "@hpke/core";
import { XWing } from "@hpke/hybridkem-x-wing";
import { PQ_DEVICE_KEY_FORMAT, PQ_WRAPPED_KEY_BYTES, XWING_ENCAPSULATION_BYTES } from "@app/shared";

const kem = new XWing();
const suite = new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes256Gcm() });
const encoder = new TextEncoder();

export interface PostQuantumDeviceKey {
  format: typeof PQ_DEVICE_KEY_FORMAT;
  id: string;
  userId: string;
  fingerprint: string;
  publicKey: string;
  vaultKey: CryptoKey;
  vaultIv: Uint8Array<ArrayBuffer>;
  sealedPrivateKey: ArrayBuffer;
}

export type ContentPurpose = "message" | "snap";

function encodeContext(...fields: string[]) {
  return encoder.encode(JSON.stringify(["InTouch", PQ_DEVICE_KEY_FORMAT, ...fields]));
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function fingerprintFor(publicKey: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", publicKey));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function generatePostQuantumDeviceKey(userId: string): Promise<PostQuantumDeviceKey> {
  const pair = await kem.generateKeyPair();
  const publicBytes = new Uint8Array(await kem.serializePublicKey(pair.publicKey));
  const fingerprint = await fingerprintFor(publicBytes);
  const privateBytes = new Uint8Array(await kem.serializePrivateKey(pair.privateKey));
  const vaultKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const vaultIv = crypto.getRandomValues(new Uint8Array(12));
  try {
    const sealedPrivateKey = await crypto.subtle.encrypt({
      name: "AES-GCM", iv: vaultIv, additionalData: encodeContext("device", userId, fingerprint),
    }, vaultKey, privateBytes);
    return {
      format: PQ_DEVICE_KEY_FORMAT, id: `${userId}:${PQ_DEVICE_KEY_FORMAT}`, userId, fingerprint,
      publicKey: toBase64(publicBytes), vaultKey, vaultIv, sealedPrivateKey,
    };
  } finally {
    privateBytes.fill(0);
  }
}

export async function sealContentKey(rawKey: ArrayBuffer, publicBytes: Uint8Array<ArrayBuffer>, fingerprint: string, purpose: ContentPurpose) {
  if (rawKey.byteLength !== 32) throw new Error("Invalid AES-256 content key");
  if (await fingerprintFor(publicBytes) !== fingerprint) throw new Error("A recipient public key does not match its fingerprint");
  const recipientPublicKey = await kem.deserializePublicKey(publicBytes);
  const { enc, ct } = await suite.seal({ recipientPublicKey, info: encodeContext(purpose, fingerprint) }, rawKey);
  const envelope = new Uint8Array(PQ_WRAPPED_KEY_BYTES);
  envelope.set(new Uint8Array(enc), 0);
  envelope.set(new Uint8Array(ct), XWING_ENCAPSULATION_BYTES);
  return toBase64(envelope);
}

export async function unsealContentKey(envelope: Uint8Array<ArrayBuffer>, key: PostQuantumDeviceKey, purpose: ContentPurpose) {
  if (envelope.byteLength !== PQ_WRAPPED_KEY_BYTES) throw new Error("Invalid wrapped content key");
  const privateBytes = new Uint8Array(await crypto.subtle.decrypt({
    name: "AES-GCM", iv: key.vaultIv, additionalData: encodeContext("device", key.userId, key.fingerprint),
  }, key.vaultKey, key.sealedPrivateKey));
  try {
    const recipientKey = await kem.deserializePrivateKey(privateBytes);
    return await suite.open({
      recipientKey,
      enc: envelope.subarray(0, XWING_ENCAPSULATION_BYTES),
      info: encodeContext(purpose, key.fingerprint),
    }, envelope.subarray(XWING_ENCAPSULATION_BYTES));
  } finally {
    privateBytes.fill(0);
  }
}
