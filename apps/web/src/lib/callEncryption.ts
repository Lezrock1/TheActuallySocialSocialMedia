import { computeSafetyNumber, type CallHello, type CallParticipant } from "@app/shared";
import { apiFetch } from "./api.js";
import { getVerifiedSafetyNumber, type PublicEncryptionKey, fromBase64 } from "./encryption.js";
import { registerDeviceEncryptionKey } from "./encryptionRegistration.js";
import {
  createCallCipher, makeCallKey, sealContentKey, unsealContentKey, type PostQuantumDeviceKey,
} from "./postQuantumEncryption.js";

export interface CallIdentity {
  hello: CallHello;
  privateKey: CryptoKey;
  device: PostQuantumDeviceKey;
  fingerprints: string[];
}

export async function prepareCallIdentity(userId: string): Promise<CallIdentity> {
  const device = await registerDeviceEncryptionKey(userId);
  const [{ keys }, temporary] = await Promise.all([
    apiFetch<{ keys: PublicEncryptionKey[] }>("/users/me/encryption-keys"),
    makeCallKey(),
  ]);
  if (!keys.some((key) => key.userId === userId && key.fingerprint === device.fingerprint)) {
    throw new Error("Open InTouch again to register this device for calls.");
  }
  return {
    hello: { format: "xwing-sframe-v1", fingerprint: device.fingerprint, temporaryKey: temporary.temporaryKey },
    privateKey: temporary.privateKey, device, fingerprints: keys.map((key) => key.fingerprint),
  };
}

function binding(id: string, from: string, sender: CallHello, to: string, receiver: CallHello) {
  return JSON.stringify([sender.format, id, from, sender.fingerprint, sender.temporaryKey,
    to, receiver.fingerprint, receiver.temporaryKey]);
}

async function importMediaBase(bytes: ArrayBuffer) {
  if (bytes.byteLength !== 32) throw new Error("Invalid call media key");
  return crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey", "deriveBits"]);
}

// The relay authenticates membership. Previously verified contacts must also
// match both sets of device fingerprints, just as when sending a message.
export async function secureCallChannel(
  callId: string,
  local: CallIdentity,
  peer: CallParticipant,
  verified: string | null,
) {
  const userId = local.device.userId;
  if (peer.userId === userId || peer.format !== local.hello.format ||
      !peer.fingerprints.includes(peer.fingerprint) || peer.temporaryKey === local.hello.temporaryKey ||
      peer.publicKey === peer.temporaryKey) {
    throw new Error("Invalid call participant");
  }
  if (verified && verified !== await computeSafetyNumber(
    { userId, fingerprints: local.fingerprints }, { userId: peer.userId, fingerprints: peer.fingerprints },
  )) throw new Error("Compare the new security code before calling this person.");

  const outbound = binding(callId, userId, local.hello, peer.userId, peer);
  const inbound = binding(callId, peer.userId, peer, userId, local.hello);
  const cipher = await createCallCipher(local.privateKey, fromBase64(peer.temporaryKey), outbound, inbound);
  const base = crypto.getRandomValues(new Uint8Array(32));
  try {
    const [outgoing, wrapped] = await Promise.all([
      importMediaBase(base.buffer),
      sealContentKey(base.buffer, fromBase64(peer.publicKey), peer.fingerprint, `call-media:${outbound}`),
    ]);
    return {
      outgoing,
      wrapped,
      async incoming(envelope: string) {
        const raw = await unsealContentKey(fromBase64(envelope), local.device, `call-media:${inbound}`);
        try { return await importMediaBase(raw); }
        finally { new Uint8Array(raw).fill(0); }
      },
      seal: (signal: CallData) => cipher.seal(new TextEncoder().encode(JSON.stringify(signal))),
      async open(sealed: string): Promise<CallData> {
        const signal = JSON.parse(new TextDecoder().decode(await cipher.open(fromBase64(sealed))));
        if (signal?.kind === "candidate" && typeof signal.candidate?.candidate === "string") return signal;
        if (signal?.kind === "description" && typeof signal.wrapped === "string" &&
          (signal.description?.type === "offer" || signal.description?.type === "answer") &&
          typeof signal.description.sdp === "string") return signal;
        throw new Error("Invalid encrypted call signal");
      },
    };
  } finally {
    base.fill(0);
  }
}

export type CallData =
  | { kind: "candidate"; candidate: RTCIceCandidateInit }
  | { kind: "description"; description: RTCSessionDescriptionInit; wrapped: string };

export async function openCallChannel(callId: string, local: CallIdentity, peer: CallParticipant) {
  const verified = await getVerifiedSafetyNumber(local.device.userId, peer.userId);
  return secureCallChannel(callId, local, peer, verified);
}
