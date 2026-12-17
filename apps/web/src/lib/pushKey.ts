import type { PostQuantumDeviceKey } from "./postQuantumEncryption.js";

// A separate, replaceable installation key. The service worker never needs
// access to the device keys for conversations, calls or Snaps.
const DATABASE = "intouch-push-key";
const STORE = "enrollment";

function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(STORE, mode);
        const request = action(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        // Some installations allow IndexedDB but cannot persist a CryptoKey.
        reject(error);
      } finally {
        db.close(); // Existing transactions finish before the connection closes.
      }
    };
  });
}

export function readPushKey() {
  return transaction<PostQuantumDeviceKey | undefined>("readonly", (store) => store.get("current"));
}

// The page may be open in two tabs when an installation is enrolled. Keep
// both tabs on the same key and queue a sign-out behind ongoing enrollment.
let pending = Promise.resolve();
async function update<T>(action: () => Promise<T>): Promise<T> {
  const run = pending.then(() => navigator.locks?.request(DATABASE, action) ?? action());
  pending = run.then(() => undefined, () => undefined);
  return await run;
}

export function forgetPushKey() {
  return update(() => transaction("readwrite", (store) => store.delete("current")));
}

export function provisionPushKey(ownerId: string) {
  return update(async () => {
    const existing = await readPushKey();
    if (existing?.userId === ownerId) return existing.publicKey;
    const { generatePostQuantumDeviceKey } = await import("./postQuantumEncryption.js");
    const key = await generatePostQuantumDeviceKey(ownerId);
    await transaction("readwrite", (store) => store.put(key, "current"));
    return key.publicKey;
  });
}
