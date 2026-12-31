import { createSnapSchema } from "@app/shared";
import type { CreateSnapInput } from "@app/shared";

export interface QueuedSnap {
  id: string;
  queuedAt: string;
  recipientUsernames: string[];
  // Older versions only saved the request after uploading.
  recipientIds?: string[];
  body?: CreateSnapInput;
  failure?: { at: string; reason: string };
}

interface SealedDraft {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  type: string;
  size: number;
  ciphertext: ArrayBuffer;
}

const DATABASE = "intouch-snap-outbox";
const QUEUE = "queue";
const DRAFTS = "drafts";
const LIFETIME = 24 * 60 * 60 * 1000;

function transaction<T>(mode: IDBTransactionMode, action: (tx: IDBTransaction) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(QUEUE);
      open.result.createObjectStore(DRAFTS);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction([QUEUE, DRAFTS], mode);
        const request = action(tx);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

// One non-exportable local key per draft. This works offline without loading the
// recipient encryption module or persisting a plaintext File, caption or filename.
function context(userId: string, item: QueuedSnap, type: string, size: number) {
  return new TextEncoder().encode(JSON.stringify([
    DATABASE, userId, item.id, item.queuedAt, item.recipientUsernames, item.recipientIds, type, size,
  ]));
}

export async function sealDraft(userId: string, item: QueuedSnap, file: File, caption: string): Promise<SealedDraft> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { type, size } = file;
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: context(userId, item, type, size) },
    key, await new Blob([file, caption]).arrayBuffer(),
  );
  return { key, iv, type, size, ciphertext };
}

export async function openDraft(userId: string, item: QueuedSnap) {
  const draft = await transaction<SealedDraft | undefined>("readonly", (tx) =>
    tx.objectStore(DRAFTS).get([userId, item.id]));
  if (!draft || expired(item)) throw new Error("This Snap is no longer on this device.");
  const { key, iv, type, size, ciphertext } = draft;
  const bytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: context(userId, item, type, size) }, key, ciphertext,
  );
  return {
    file: new File([new Uint8Array(bytes, 0, size)], "snap", { type }),
    caption: new TextDecoder().decode(new Uint8Array(bytes, size)),
  };
}

export function expired(item: QueuedSnap) {
  return !(Date.parse(item.queuedAt) > Date.now() - LIFETIME);
}

// Only read the small index while rendering or polling. Change the index and
// associated media atomically, even if quota is exhausted or the tab closes.
export async function editQueue(
  userId: string,
  edit?: (items: QueuedSnap[], drafts: IDBObjectStore) => void,
): Promise<QueuedSnap[]> {
  let items: QueuedSnap[] = [];
  let failure: unknown;
  try {
    await transaction("readwrite", (tx) => {
      const queue = tx.objectStore(QUEUE);
      const drafts = tx.objectStore(DRAFTS);
      const read: IDBRequest<QueuedSnap[] | undefined> = queue.get(userId);
      read.onsuccess = () => {
        try {
          const stored = read.result ?? [];
          items = stored.filter((item) => {
            if (!expired(item)) return true;
            drafts.delete([userId, item.id]);
            return false;
          });
          if (!edit && items.length === stored.length) return;
          edit?.(items, drafts);
          if (items.length) queue.put(items, userId);
          else queue.delete(userId);
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
      return read;
    });
  } catch (error) {
    throw failure ?? error;
  }
  return items;
}

export async function saveDraft(userId: string, item: QueuedSnap, draft: SealedDraft) {
  return editQueue(userId, (items, drafts) => {
    if (items.length >= 50) throw new Error("Your Snap queue is full. Send or discard a Snap first.");
    drafts.add(draft, [userId, item.id]);
    items.push(item);
  });
}

const legacyKey = (userId: string) => `intouch:snap-send-queue:pq:${userId}`;

export async function loadQueue(userId: string) {
  const key = legacyKey(userId);
  const raw = localStorage.getItem(key);
  if (!raw) return editQueue(userId);
  let legacy: unknown;
  try {
    legacy = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (!Array.isArray(legacy)) {
    console.warn("Skipped an unreadable legacy Snap queue.");
    return editQueue(userId);
  }
  const result = await editQueue(userId, (items) => {
    for (const entry of legacy) {
      const parsed = createSnapSchema.safeParse(entry?.body);
      if (!parsed.success || typeof entry.id !== "string") continue;
      const id = parsed.data.clientRequestId ?? entry.id;
      const item = {
        id, queuedAt: entry.queuedAt ?? new Date().toISOString(),
        recipientUsernames: parsed.data.recipientUsernames, body: { ...parsed.data, clientRequestId: id },
      };
      if (!expired(item) && !items.some((other) => other.id === id)) items.push(item);
    }
  });
  if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
  return result;
}

export async function clearSnapDrafts(userId: string) {
  await editQueue(userId, (items, drafts) => {
    for (const item of items) drafts.delete([userId, item.id]);
    items.length = 0;
  });
  localStorage.removeItem(legacyKey(userId));
  localStorage.removeItem(`intouch:snap-send-failed:${userId}`);
}
