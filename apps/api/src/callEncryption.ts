import { callHelloSchema, type CallParticipant } from "@app/shared";
import { findPostQuantumKeys } from "./deviceEncryptionKeys.js";

export interface ConnectedDevice {
  socketId: string;
  participant: CallParticipant;
}

export async function callDevice(userId: string, socketId: string, input: unknown): Promise<ConnectedDevice | null> {
  const hello = callHelloSchema.safeParse(input);
  if (!hello.success) return null;
  const keys = await findPostQuantumKeys([userId]);
  const active = keys.find(({ fingerprint }) => fingerprint === hello.data.fingerprint);
  if (!active || active.publicKey === hello.data.temporaryKey) return null;
  return { socketId, participant: { ...hello.data, userId, publicKey: active.publicKey, fingerprints: keys.map((key) => key.fingerprint) } };
}
