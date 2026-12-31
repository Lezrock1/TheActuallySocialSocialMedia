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
  const missing = userIds.filter((id) => !coveredUserIds.has(id));
  if (missing.length > 0) {
    const people = await prisma.user.findMany({
      where: { id: { in: missing } },
      select: { username: true },
      orderBy: { username: "asc" },
      take: 3,
    });
    const names = people.map(({ username }) => `@${username}`);
    const others = missing.length - names.length;
    const who = new Intl.ListFormat("en", { type: "conjunction" }).format(others > 0 ? [...names, `${others} more`] : names);
    reply.code(409).send({ error: `${who || "Someone"} must open the updated InTouch before you can send this.` });
    return false;
  }
  if (keys.length !== Object.keys(wrappedKeys).length || keys.some(({ fingerprint }) => !Object.hasOwn(wrappedKeys, fingerprint))) {
    reply.code(409).send({ error: "The recipient device keys changed. Refresh them and try again." });
    return false;
  }
  return true;
}
