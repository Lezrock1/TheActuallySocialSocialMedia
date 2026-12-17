import { createHash } from "node:crypto";
import { Aes256Gcm, CipherSuite, HkdfSha256 } from "@hpke/core";
import { XWing } from "@hpke/hybridkem-x-wing";
import { XWING_FORMAT, PUSH_PADDED_BYTES, XWING_PUBLIC_KEY_BYTES } from "@app/shared/encryption";

const kem = new XWing();
const suite = new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes256Gcm() });
const fallback = JSON.stringify({ title: "InTouch", body: "You have a new notification.", url: "/notifications" });

// Keep the standard browser push transport. Seal the entire alert (including
// names, deep links, counts and tags) for this browser before it leaves the API.
export async function sealPushAlert(payload: string, publicKey: string | null): Promise<string> {
  if (!publicKey) return fallback;
  const bytes = Buffer.from(publicKey, "base64");
  if (bytes.length !== XWING_PUBLIC_KEY_BYTES || bytes.toString("base64") !== publicKey) return fallback;
  // Fixed size hides differences between short alerts and keeps the sealed
  // JSON safely below the Web Push payload ceiling.
  if (Buffer.byteLength(payload) > PUSH_PADDED_BYTES) return fallback;
  const plain = Buffer.from(payload);
  const padded = new Uint8Array(PUSH_PADDED_BYTES).fill(32);
  try {
    padded.set(plain);
    const fingerprint = createHash("sha256").update(bytes).digest("hex");
    const info = new TextEncoder().encode(JSON.stringify(["InTouch", XWING_FORMAT, "push", fingerprint]));
    const recipientPublicKey = await kem.deserializePublicKey(Uint8Array.from(bytes));
    const { enc, ct } = await suite.seal({ recipientPublicKey, info }, padded);
    return JSON.stringify({ version: 1, sealed: Buffer.concat([Buffer.from(enc), Buffer.from(ct)]).toString("base64") });
  } catch {
    // An unavailable or malformed subscriber key must never expose details.
    return fallback;
  } finally {
    padded.fill(0);
    plain.fill(0);
  }
}
