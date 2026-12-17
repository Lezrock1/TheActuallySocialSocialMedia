import { openPushAlert } from "./postQuantumEncryption.js";
import { readPushKey } from "./pushKey.js";

async function openAlert(sealed: string) {
  const key = await readPushKey();
  if (!key) throw new Error("Missing push enrollment");
  const bytes = Uint8Array.from(atob(sealed), (character) => character.charCodeAt(0));
  return openPushAlert(bytes, key);
}

Object.assign(self, { openInTouchAlert: openAlert });
