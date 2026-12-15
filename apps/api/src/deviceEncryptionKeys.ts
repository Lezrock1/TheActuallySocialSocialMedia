import type { FastifyReply } from "fastify";
import { PQ_DEVICE_KEY_FORMAT } from "@app/shared";
import { prisma } from "./db.js";

export function findPostQuantumKeys(userIds: string[]) {
  return prisma.encryptionKey.findMany({
    where: { userId: { in: userIds }, format: PQ_DEVICE_KEY_FORMAT },
    select: { userId: true, fingerprint: true, publicKey: true },
  });
}

export async function checkEncryptedAudience(
  reply: FastifyReply,
  userIds: string[],
  wrappedKeys: Record<string, string>,
): Promise<boolean> {
  const keys = await findPostQuantumKeys(userIds);
  const coveredUserIds = new Set(keys.map((key) => key.userId));
  if (userIds.some((id) => !coveredUserIds.has(id))) {
    reply.code(409).send({ error: "Everyone needs to open the updated InTouch before you can send this." });
    return false;
  }
  if (keys.length !== Object.keys(wrappedKeys).length || keys.some(({ fingerprint }) => !Object.hasOwn(wrappedKeys, fingerprint))) {
    reply.code(409).send({ error: "The recipient device keys changed. Refresh them and try again." });
    return false;
  }
  return true;
}
