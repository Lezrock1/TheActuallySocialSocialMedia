import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { PQ_DEVICE_KEY_FORMAT, XWING_PUBLIC_KEY_BYTES, registerEncryptionKeySchema } from "@app/shared";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";
import { isBlocked } from "../visibility.js";
import { findPostQuantumKeys } from "../deviceEncryptionKeys.js";
import { byUser, createRateLimiter, rateLimitBy, sendRateLimited } from "../rateLimit.js";
import { env } from "../env.js";

const MAX_DEVICE_KEYS = 10;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;
const removalLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 30 });
// A key that no device has announced for this long belongs to cleared browser data or a retired device.
const STALE_KEY_MS = env.deviceKeyStaleSeconds * 1000;
// An active device refreshes its "last seen" time at most this often.
const LAST_SEEN_REFRESH_MS = 6 * 60 * 60_000;
// Only new keys are limited. Announcing a known key again is cheap and happens on every app start.
const newKeyLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: env.deviceKeyRegistrationLimit });

export async function encryptionRoutes(app: FastifyInstance): Promise<void> {
  app.post("/users/me/encryption-keys", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = registerEncryptionKeySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Update InTouch to register a post-quantum device key." });
    }

    const publicKeyBytes = Buffer.from(parsed.data.publicKey, "base64");
    if (publicKeyBytes.length !== XWING_PUBLIC_KEY_BYTES || publicKeyBytes.toString("base64") !== parsed.data.publicKey) {
      return reply.code(400).send({ error: "Invalid encryption key" });
    }
    const fingerprint = createHash("sha256").update(publicKeyBytes).digest("hex");
    const userId = request.userId!;

    const known = await prisma.encryptionKey.findUnique({
      where: { userId_fingerprint: { userId, fingerprint } },
      select: { format: true, lastSeenAt: true },
    });
    if (known) {
      if (known.format !== PQ_DEVICE_KEY_FORMAT) return reply.code(409).send({ error: "Encryption key already registered" });
      const staleBefore = new Date(Date.now() - LAST_SEEN_REFRESH_MS);
      if (known.lastSeenAt < staleBefore) {
        await prisma.encryptionKey.updateMany({
          where: { userId, fingerprint, lastSeenAt: { lt: staleBefore } },
          data: { lastSeenAt: new Date() },
        });
      }
      return reply.send({ fingerprint });
    }

    const limit = newKeyLimiter.hit(userId);
    if (!limit.allowed) return sendRateLimited(reply, limit.retryAfterSeconds);

    try {
      const status = await prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        const existing = await transaction.encryptionKey.findUnique({
          where: { userId_fingerprint: { userId, fingerprint } },
          select: { format: true },
        });
        if (existing) return existing.format === PQ_DEVICE_KEY_FORMAT ? "registered" : "conflict";

        const keyCount = await transaction.encryptionKey.count({ where: { userId, format: PQ_DEVICE_KEY_FORMAT } });
        if (keyCount >= MAX_DEVICE_KEYS) {
          // Only long-unused keys make room automatically so a recently used device is never dropped without the owner's say.
          const stale = await transaction.encryptionKey.findMany({
            where: { userId, format: PQ_DEVICE_KEY_FORMAT, lastSeenAt: { lt: new Date(Date.now() - STALE_KEY_MS) } },
            orderBy: [{ lastSeenAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
            take: keyCount - MAX_DEVICE_KEYS + 1,
            select: { id: true },
          });
          if (stale.length < keyCount - MAX_DEVICE_KEYS + 1) return "limit";
          await transaction.encryptionKey.deleteMany({ where: { id: { in: stale.map((key) => key.id) } } });
        }
        await transaction.encryptionKey.create({
          data: { userId, fingerprint, publicKey: parsed.data.publicKey, format: PQ_DEVICE_KEY_FORMAT },
        });
        return "created";
      });
      if (status === "limit") {
        return reply.code(409).send({ error: `Your account already has ${MAX_DEVICE_KEYS} encrypted devices. Remove one you no longer use in Settings > Security.` });
      }
      if (status === "conflict") return reply.code(409).send({ error: "Encryption key already registered" });
      return reply.code(status === "created" ? 201 : 200).send({ fingerprint });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return reply.code(409).send({ error: "Encryption key already registered" });
      }
      throw error;
    }
  });

  app.get("/users/me/encryption-keys", { preHandler: requireAuth }, async (request, reply) => {
    const keys = await prisma.encryptionKey.findMany({
      where: { userId: request.userId!, format: PQ_DEVICE_KEY_FORMAT },
      select: { userId: true, fingerprint: true, publicKey: true, createdAt: true, lastSeenAt: true },
      orderBy: { createdAt: "desc" },
    });
    return reply.send({ keys, limit: MAX_DEVICE_KEYS });
  });

  // Senders stop encrypting new content for the removed key. Content already sent to it stays
  // readable on that device, and a device that is still signed in registers itself again.
  app.delete<{ Params: { fingerprint: string } }>(
    "/users/me/encryption-keys/:fingerprint",
    { preHandler: [requireAuth, rateLimitBy(removalLimiter, byUser)] },
    async (request, reply) => {
      const { fingerprint } = request.params;
      if (!FINGERPRINT_PATTERN.test(fingerprint)) return reply.code(400).send({ error: "Invalid device key" });
      const { count } = await prisma.encryptionKey.deleteMany({
        where: { userId: request.userId!, fingerprint, format: PQ_DEVICE_KEY_FORMAT },
      });
      if (!count) return reply.code(404).send({ error: "Device not found" });
      return reply.code(204).send();
    }
  );

  // Public keys of another member, used for the security-code comparison.
  app.get<{ Params: { username: string } }>(
    "/users/:username/encryption-keys",
    { preHandler: requireAuth },
    async (request, reply) => {
      const target = await prisma.user.findFirst({
        where: { username: { equals: request.params.username, mode: "insensitive" } },
        select: { id: true },
      });
      if (!target || await isBlocked(request.userId!, target.id)) {
        return reply.code(404).send({ error: "User not found" });
      }
      const keys = await findPostQuantumKeys([target.id]);
      return reply.send({ keys });
    }
  );
}
