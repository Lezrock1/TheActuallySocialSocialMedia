import { PQ_DEVICE_KEY_FORMAT, computeSafetyNumber } from "@app/shared";
import type { EncryptedMessagePayload, EncryptedSnapPayload } from "@app/shared";
import type { ContentPurpose, PostQuantumDeviceKey } from "./postQuantumEncryption.js";

export type { EncryptedMessagePayload };

export interface PublicEncryptionKey {
  userId: string;
  fingerprint: string;
  publicKey: string;
}

interface LegacyDeviceEncryptionKey {
  format?: "rsa-oaep";
  id: string;
  userId: string;
  fingerprint: string;
  publicKey: string;
  privateKey: CryptoKey;
}

export type DeviceEncryptionKey = LegacyDeviceEncryptionKey | PostQuantumDeviceKey;

const DATABASE_NAME = "intouch-encryption";
const STORE_NAME = "device-keys";
const VERIFIED_STORE_NAME = "verified-peers";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 2);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains(VERIFIED_STORE_NAME)) {
        database.createObjectStore(VERIFIED_STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getStoredKeys(userId: string): Promise<DeviceEncryptionKey[]> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(STORE_NAME).objectStore(STORE_NAME).getAll();
      request.onsuccess = () =>
        resolve((request.result as DeviceEncryptionKey[]).filter((key) => key.userId === userId));
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function storeKey(key: DeviceEncryptionKey): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).add(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export async function ensureDeviceEncryptionKey(userId: string): Promise<PostQuantumDeviceKey> {
  const existing = (await getStoredKeys(userId)).find((key) => key.format === PQ_DEVICE_KEY_FORMAT);
  if (existing) return existing;

  const { generatePostQuantumDeviceKey } = await import("./postQuantumEncryption.js");
  const key = await generatePostQuantumDeviceKey(userId);
  try {
    await storeKey(key);
    return key;
  } catch (error) {
    // Another tab may have registered the same browser while the key was generated.
    const stored = (await getStoredKeys(userId)).find((candidate) => candidate.format === PQ_DEVICE_KEY_FORMAT);
    if (stored) return stored;
    throw error;
  }
}

export async function getDeviceEncryptionKeys(userId: string): Promise<DeviceEncryptionKey[]> {
  return getStoredKeys(userId);
}

interface VerifiedPeer {
  id: string;
  safetyNumber: string;
  verifiedAt: number;
}

// The safety number the user confirmed for this peer, or null if never verified.
export async function getVerifiedSafetyNumber(userId: string, peerId: string): Promise<string | null> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = database
        .transaction(VERIFIED_STORE_NAME)
        .objectStore(VERIFIED_STORE_NAME)
        .get(`${userId}:${peerId}`);
      request.onsuccess = () => resolve((request.result as VerifiedPeer | undefined)?.safetyNumber ?? null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

export async function setVerifiedSafetyNumber(
  userId: string,
  peerId: string,
  safetyNumber: string | null
): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(VERIFIED_STORE_NAME, "readwrite");
      const store = transaction.objectStore(VERIFIED_STORE_NAME);
      if (safetyNumber) {
        const entry: VerifiedPeer = { id: `${userId}:${peerId}`, safetyNumber, verifiedAt: Date.now() };
        store.put(entry);
      } else {
        store.delete(`${userId}:${peerId}`);
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export async function deleteDeviceEncryptionKeys(userId: string): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();
      request.onsuccess = () => {
        for (const key of request.result as DeviceEncryptionKey[]) {
          if (key.userId === userId) store.delete(key.id);
        }
      };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export async function deleteVerifiedPeers(userId: string): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(VERIFIED_STORE_NAME, "readwrite");
      const store = transaction.objectStore(VERIFIED_STORE_NAME);
      const request = store.getAll();
      request.onsuccess = () => {
        for (const entry of request.result as VerifiedPeer[]) {
          if (entry.id.startsWith(`${userId}:`)) store.delete(entry.id);
        }
      };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

async function wrapContentKey(
  rawContentKey: ArrayBuffer,
  recipients: PublicEncryptionKey[],
  senderId: string,
  purpose: ContentPurpose,
): Promise<Record<string, string>> {
  const localKey = (await getStoredKeys(senderId)).find((key) => key.format === PQ_DEVICE_KEY_FORMAT);
  const senderFingerprints = recipients.filter((key) => key.userId === senderId).map((key) => key.fingerprint);
  if (!localKey || !senderFingerprints.includes(localKey.fingerprint)) {
    throw new Error("This device's encryption key is missing. Refresh InTouch and try again.");
  }
  const peerIds = new Set(recipients.map((key) => key.userId).filter((id) => id !== senderId));
  for (const peerId of peerIds) {
    const verified = await getVerifiedSafetyNumber(senderId, peerId);
    if (!verified) continue;
    const current = await computeSafetyNumber(
      { userId: senderId, fingerprints: senderFingerprints },
      { userId: peerId, fingerprints: recipients.filter((key) => key.userId === peerId).map((key) => key.fingerprint) },
    );
    if (verified !== current) throw new Error("A verified security code changed. Compare the new code before sending.");
  }
  const wrappedKeys: Record<string, string> = {};
  const { sealContentKey } = await import("./postQuantumEncryption.js");
  for (const recipient of recipients) {
    wrappedKeys[recipient.fingerprint] = await sealContentKey(
      rawContentKey, fromBase64(recipient.publicKey), recipient.fingerprint, purpose,
    );
  }

  return wrappedKeys;
}

async function unwrapContentKey(
  { version, wrappedKeys }: EncryptedMessagePayload | EncryptedSnapPayload,
  deviceKeys: DeviceEncryptionKey[],
  purpose: ContentPurpose,
): Promise<CryptoKey> {
  for (const deviceKey of deviceKeys) {
    const wrappedKey = wrappedKeys[deviceKey.fingerprint];
    if (!wrappedKey) continue;
    const envelope = fromBase64(wrappedKey);
    let raw: ArrayBuffer;
    if (version === 2 && deviceKey.format === PQ_DEVICE_KEY_FORMAT) {
      const { unsealContentKey } = await import("./postQuantumEncryption.js");
      raw = await unsealContentKey(envelope, deviceKey, purpose);
    } else if (version === 1 && deviceKey.format !== PQ_DEVICE_KEY_FORMAT) {
      raw = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, deviceKey.privateKey, envelope);
    } else {
      continue;
    }
    try {
      return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["decrypt"]);
    } finally {
      new Uint8Array(raw).fill(0);
    }
  }
  throw new Error("This content was not encrypted for a key on this device");
}

export async function encryptSnap(
  image: File,
  text: string,
  recipients: PublicEncryptionKey[],
  senderId: string,
): Promise<{ encryptedImage: File; payload: Extract<EncryptedSnapPayload, { version: 2 }> }> {
  if (text.length > 500) throw new Error("Snap captions must be 500 characters or fewer");
  const contentKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"]
  );
  const imageIv = crypto.getRandomValues(new Uint8Array(12));
  const textIv = crypto.getRandomValues(new Uint8Array(12));
  const [encryptedImageBytes, encryptedTextBytes] = await Promise.all([
    crypto.subtle.encrypt(
      { name: "AES-GCM", iv: imageIv },
      contentKey,
      await image.arrayBuffer()
    ),
    crypto.subtle.encrypt(
      { name: "AES-GCM", iv: textIv },
      contentKey,
      new TextEncoder().encode(text)
    ),
  ]);
  const rawContentKey = await crypto.subtle.exportKey("raw", contentKey);
  const wrappedKeys = await wrapContentKey(rawContentKey, recipients, senderId, "snap").finally(() => new Uint8Array(rawContentKey).fill(0));

  return {
    encryptedImage: new File([encryptedImageBytes], "snap.jpg", {
      type: image.type,
      lastModified: Date.now(),
    }),
    payload: {
      version: 2,
      imageIv: toBase64(imageIv),
      textIv: toBase64(textIv),
      encryptedText: toBase64(new Uint8Array(encryptedTextBytes)),
      wrappedKeys,
    },
  };
}

export async function decryptSnap(
  encryptedImage: Blob,
  payload: EncryptedSnapPayload,
  deviceKeys: DeviceEncryptionKey[]
): Promise<{ image: Blob; text: string }> {
  const contentKey = await unwrapContentKey(payload, deviceKeys, "snap");
  const [imageBytes, textBytes] = await Promise.all([
    crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(payload.imageIv) },
      contentKey,
      await encryptedImage.arrayBuffer()
    ),
    crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(payload.textIv) },
      contentKey,
      fromBase64(payload.encryptedText)
    ),
  ]);
  return {
    image: new Blob([imageBytes], { type: encryptedImage.type }),
    text: new TextDecoder().decode(textBytes),
  };
}

export async function encryptMessage(
  text: string,
  recipients: PublicEncryptionKey[],
  senderId: string,
): Promise<Extract<EncryptedMessagePayload, { version: 2 }>> {
  if (recipients.length === 0) throw new Error("No recipient encryption keys are available");

  const contentKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    contentKey,
    new TextEncoder().encode(text)
  );
  const rawContentKey = await crypto.subtle.exportKey("raw", contentKey);
  const wrappedKeys = await wrapContentKey(rawContentKey, recipients, senderId, "message").finally(() => new Uint8Array(rawContentKey).fill(0));

  return {
    version: 2,
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    wrappedKeys,
  };
}

export async function decryptMessage(
  payload: EncryptedMessagePayload,
  deviceKeys: DeviceEncryptionKey[]
): Promise<string> {
  const contentKey = await unwrapContentKey(payload, deviceKeys, "message");
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(payload.iv) },
    contentKey,
    fromBase64(payload.ciphertext)
  );
  return new TextDecoder().decode(plaintext);
}
