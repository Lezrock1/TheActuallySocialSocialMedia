// RFC 9605 sections 4.3–4.4, AES_256_GCM_SHA512_128 (0x0005).
// A fresh base key per peer and sending direction. KID 1 is audio, 2 video.
// Our profile supports unsigned 32-bit IDs and fewer than 2^24 frames per key.
const FRAME_LIMIT = 2 ** 24;
const REPLAY_WINDOW = 128;

function compact(value: number) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) throw new Error("Invalid SFrame integer");
  if (value < 8) return { field: value, bytes: new Uint8Array(0) };
  const full = new Uint8Array(4);
  new DataView(full.buffer).setUint32(0, value);
  const bytes = full.subarray(Math.clz32(value) >>> 3);
  return { field: 8 + bytes.length - 1, bytes };
}

export async function createSFrame(baseKey: CryptoKey, keyId: number, direction: "encrypt" | "decrypt") {
  const kid = compact(keyId);
  function params(purpose: "key" | "salt"): HkdfParams {
    const label = new TextEncoder().encode(`SFrame 1.0 Secret ${purpose} `);
    const info = new Uint8Array(label.length + 10);
    info.set(label);
    const view = new DataView(info.buffer);
    view.setBigUint64(label.length, BigInt(keyId));
    view.setUint16(label.length + 8, 5);
    return { name: "HKDF", hash: "SHA-512", salt: new Uint8Array(0), info };
  }
  const [key, salt] = await Promise.all([
    crypto.subtle.deriveKey(params("key"), baseKey, { name: "AES-GCM", length: 256 }, false, [direction]),
    crypto.subtle.deriveBits(params("salt"), baseKey, 96),
  ]);

  function header(counter: number) {
    if (counter >= FRAME_LIMIT) throw new Error("SFrame key exhausted");
    const ctr = compact(counter);
    return new Uint8Array([(kid.field << 4) | ctr.field, ...kid.bytes, ...ctr.bytes]);
  }

  function aead(counter: number, prefix: Uint8Array, metadata?: Uint8Array): AesGcmParams {
    const iv = new Uint8Array(salt.slice(0));
    const view = new DataView(iv.buffer);
    view.setUint32(8, view.getUint32(8) ^ counter);
    const additionalData = new Uint8Array(prefix.length + (metadata?.length ?? 0));
    additionalData.set(prefix);
    if (metadata) additionalData.set(metadata, prefix.length);
    return { name: "AES-GCM", iv, additionalData, tagLength: 128 };
  }

  let next = 0;
  let highest = -1;
  // Within a window each counter owns a distinct slot. This keeps the
  // duplicate check and eviction constant-time even on long video calls.
  const seen = new Int32Array(REPLAY_WINDOW).fill(-1);
  // The encoded-transform stream processes one frame at a time.
  return async (data: ArrayBuffer, metadata?: Uint8Array): Promise<ArrayBuffer | null> => {
    if (direction === "encrypt") {
      const counter = next++;
      const prefix = header(counter);
      const ct = await crypto.subtle.encrypt(aead(counter, prefix, metadata), key, data);
      const frame = new Uint8Array(prefix.length + ct.byteLength);
      frame.set(prefix);
      frame.set(new Uint8Array(ct), prefix.length);
      return frame.buffer;
    }
    const bytes = new Uint8Array(data);
    const field = bytes[0] & 15;
    const length = field < 8 ? 0 : field - 7;
    const offset = 1 + kid.bytes.length;
    if (length > 3 || bytes.length < offset + length + 16) throw new Error("Invalid SFrame length");
    let counter = length ? 0 : field;
    for (let i = 0; i < length; i++) counter = counter * 256 + bytes[offset + i];
    const prefix = header(counter);
    if (prefix.some((byte, i) => byte !== bytes[i])) throw new Error("Invalid SFrame header");
    if (seen[counter % REPLAY_WINDOW] === counter || counter <= highest - REPLAY_WINDOW) return null;
    const plain = await crypto.subtle.decrypt(aead(counter, prefix, metadata), key, bytes.subarray(prefix.length));
    // Only advance the window after authentication succeeds.
    highest = Math.max(highest, counter);
    seen[counter % REPLAY_WINDOW] = counter;
    return plain;
  };
}

// The browser must parse the Opus TOC and VP8 frame header while packetizing
// and reassembling RTP. Authenticate those bytes as SFrame metadata. Encoded
// audio samples and video partitions are always inside the ciphertext.
export async function createCallTransform(base: CryptoKey, kind: "audio" | "video", direction: "encrypt" | "decrypt") {
  const process = await createSFrame(base, kind === "audio" ? 1 : 2, direction);
  return async (data: ArrayBuffer) => {
    const length = kind === "audio" ? 1 : (new Uint8Array(data)[0] & 1) === 0 ? 10 : 3;
    if (data.byteLength < length) throw new Error("Missing codec header");
    const metadata = new Uint8Array(data, 0, length);
    const payload = await process(data.slice(length), metadata);
    if (!payload) return null;
    const frame = new Uint8Array(length + payload.byteLength);
    frame.set(metadata);
    frame.set(new Uint8Array(payload), length);
    return frame.buffer;
  };
}
