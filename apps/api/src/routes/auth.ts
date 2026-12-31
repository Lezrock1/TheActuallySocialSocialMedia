import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import argon2, { verifyAgainstDummy } from "../auth/passwords.js";
import {
  COMMUNITY_RULES_VERSION,
  changePasswordSchema,
  checkUsernameSchema,
  confirmPasswordResetSchema,
  deleteAccountSchema,
  loginSchema,
  registerSchema,
  requestPasswordResetSchema,
  updateAccountSchema,
} from "@app/shared";
import { prisma } from "../db.js";
import { sessionRoom, signAuthToken } from "../auth/token.js";
import { AUTH_COOKIE_NAME, requireAuth } from "../auth/middleware.js";
import { env } from "../env.js";
import { toPublicUser } from "../serializers.js";
import { sendPasswordResetEmail } from "../email.js";
import { claimInvitation, hashInvitationCode, invitationProblem } from "../invitations.js";
import { addGroupMember, announceMembersChanged, settleGroupAfterDeparture } from "../groupInvites.js";
import { createUserNotification } from "../notifications.js";
import { purgeQueuedMediaDeletions } from "../storage.js";
import { byIp, byUser, createRateLimiter, rateLimitBy, sendRateLimited } from "../rateLimit.js";

const registerLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
const loginIpLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 30 });
const loginAccountLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
const accountActionLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 10 });
const usernameCheckLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60 });
const passwordResetRequestLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 8 });
const passwordResetConfirmLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
const accountActionGuard = rateLimitBy(accountActionLimiter, byUser);

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.nodeEnv === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 60 * 60 * 24 * 30,
};

class InvalidInvitationError extends Error {}
class GroupFullError extends Error {}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post("/auth/register", { preHandler: rateLimitBy(registerLimiter, byIp) }, async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const { email, username, password, inviteCode, communityRulesVersion } = parsed.data;
    if (env.communityRulesRequired && communityRulesVersion !== COMMUNITY_RULES_VERSION) {
      return reply.code(400).send({ error: "Accept the community rules to create an account." });
    }
    const usernameCanonical = username.toLowerCase();

    const tokenHash = inviteCode ? hashInvitationCode(inviteCode) : undefined;
    let invitation: { inviterId: string | null; conversationId: string | null } | null = null;
    if (tokenHash) {
      const found = await prisma.invitation.findUnique({ where: { tokenHash } });
      const invitationError = invitationProblem(found);
      if (invitationError) return reply.code(400).send({ error: invitationError });
      invitation = found;
    }

    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          { email: { equals: email.toLowerCase(), mode: "insensitive" } },
          { usernameCanonical },
        ],
      },
    });
    if (existing) {
      return reply.code(409).send({ error: "Email or username already taken" });
    }

    const passwordHash = await argon2.hash(password);
    let user;
    let followId: string | null;
    try {
      ({ user, followId } = await prisma.$transaction(async (tx) => {
        // Claim the invitation in the same transaction that creates the account.
        if (tokenHash && !(await claimInvitation(tx, tokenHash))) throw new InvalidInvitationError();
        const created = await tx.user.create({ data: {
          email, username, usernameCanonical, passwordHash, joinedByInvitation: Boolean(tokenHash),
          ...(communityRulesVersion ? { communityRulesVersion, communityRulesAcceptedAt: new Date() } : {}),
        } });
        // A new member starts with the person who invited them instead of an empty Forum.
        const follow = invitation?.inviterId
          ? await tx.follow.create({
              data: { followerId: created.id, followeeId: invitation.inviterId },
              select: { id: true },
            })
          : null;
        if (invitation?.conversationId && await addGroupMember(tx, invitation.conversationId, created.id) === "full") {
          throw new GroupFullError();
        }
        return { user: created, followId: follow?.id ?? null };
      }));
    } catch (error) {
      if (error instanceof GroupFullError) {
        return reply.code(400).send({ error: "This group is full. Ask for another link or sign up without it." });
      }
      if (error instanceof InvalidInvitationError && tokenHash) {
        const latest = await prisma.invitation.findUnique({ where: { tokenHash } });
        return reply.code(400).send({ error: invitationProblem(latest) ?? "Invitation unavailable. Try signing up without it." });
      }
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        return reply.code(409).send({ error: "Email or username already taken" });
      }
      throw error;
    }

    if (invitation?.inviterId && followId) {
      await createUserNotification({
        recipientId: invitation.inviterId, actorId: user.id, type: "follow", dedupeKey: `follow:${followId}`,
      }).catch(() => request.log.error({ route: "/auth/register" }, "Invitation follow notification failed"));
    }
    if (invitation?.conversationId) {
      await announceMembersChanged(app.io, invitation.conversationId)
        .catch(() => request.log.error({ route: "/auth/register" }, "Group join announcement failed"));
    }

    const token = signAuthToken({ userId: user.id, authVersion: user.authVersion });
    reply.setCookie(AUTH_COOKIE_NAME, token, COOKIE_OPTIONS);
    return reply.code(201).send({ user: toPublicUser(user) });
  });

  app.get("/auth/community-rules", { preHandler: requireAuth }, async (request, reply) => {
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: request.userId! }, select: { communityRulesVersion: true },
    });
    return reply.header("Cache-Control", "no-store").send({
      required: env.communityRulesRequired && user.communityRulesVersion !== COMMUNITY_RULES_VERSION,
      version: COMMUNITY_RULES_VERSION,
    });
  });

  app.post("/auth/community-rules", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z.object({ version: z.literal(COMMUNITY_RULES_VERSION) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Review and accept the current community rules." });
    await prisma.user.updateMany({
      where: { id: request.userId!, OR: [{ communityRulesVersion: null }, { communityRulesVersion: { not: parsed.data.version } }] },
      data: { communityRulesVersion: parsed.data.version, communityRulesAcceptedAt: new Date() },
    });
    return reply.code(204).send();
  });

  app.post("/auth/login", async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const { password } = parsed.data;
    const identifier = (parsed.data.identifier ?? parsed.data.email!).trim();
    const isEmail = identifier.includes("@");
    const accountKey = identifier.toLowerCase();

    const ipResult = loginIpLimiter.hit(request.ip);
    if (!ipResult.allowed) return sendRateLimited(reply, ipResult.retryAfterSeconds);
    const accountResult = loginAccountLimiter.hit(accountKey);
    if (!accountResult.allowed) return sendRateLimited(reply, accountResult.retryAfterSeconds);

    const user = await prisma.user.findFirst({
      where: isEmail
        ? { email: { equals: accountKey, mode: "insensitive" } }
        : { usernameCanonical: accountKey },
    });
    if (!user) {
      await verifyAgainstDummy(password);
      return reply.code(401).send({ error: "Invalid email, username or password" });
    }
    if (!(await argon2.verify(user.passwordHash, password))) {
      return reply.code(401).send({ error: "Invalid email, username or password" });
    }
    loginAccountLimiter.reset(accountKey);

    const token = signAuthToken({ userId: user.id, authVersion: user.authVersion });
    reply.setCookie(AUTH_COOKIE_NAME, token, COOKIE_OPTIONS);
    return reply.send({ user: toPublicUser(user) });
  });

  app.post("/auth/password-reset/request", async (request, reply) => {
    const parsed = requestPasswordResetSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const rate = passwordResetRequestLimiter.hit(request.ip);
    if (!rate.allowed) return sendRateLimited(reply, rate.retryAfterSeconds);
    if (!env.resendApiKey || !env.authEmailFrom) {
      return reply.code(503).send({ error: "Password reset email is not configured yet." });
    }

    const user = await prisma.user.findFirst({
      where: { email: { equals: parsed.data.email, mode: "insensitive" } },
      select: { id: true, email: true },
    });
    if (user) {
      const token = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
      await prisma.passwordResetToken.create({
        data: { tokenHash, userId: user.id, expiresAt: new Date(Date.now() + 30 * 60_000) },
      });
      const resetUrl = new URL("/reset-password", env.corsOrigin);
      resetUrl.searchParams.set("token", token);
      void sendPasswordResetEmail(user.email, resetUrl.toString()).catch(async (error) => {
        await prisma.passwordResetToken.deleteMany({ where: { tokenHash } }).catch(() => undefined);
        request.log.error(error, "Password reset email delivery failed");
      });
    }
    return reply.code(202).send({ message: "If an account exists for this email, a reset link has been sent." });
  });

  app.post("/auth/password-reset/confirm", async (request, reply) => {
    const parsed = confirmPasswordResetSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const rate = passwordResetConfirmLimiter.hit(request.ip);
    if (!rate.allowed) return sendRateLimited(reply, rate.retryAfterSeconds);
    const tokenHash = createHash("sha256").update(parsed.data.token).digest("hex");
    const reset = await prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, expiresAt: true, usedAt: true },
    });
    if (!reset || reset.usedAt || reset.expiresAt <= new Date()) {
      return reply.code(400).send({ error: "This reset link is invalid or expired. Request a new one." });
    }
    const passwordHash = await argon2.hash(parsed.data.newPassword);
    const now = new Date();
    const changed = await prisma.$transaction(async (tx) => {
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: reset.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) return false;
      await tx.user.update({
        where: { id: reset.userId },
        data: { passwordHash, authVersion: { increment: 1 } },
      });
      await tx.passwordResetToken.deleteMany({ where: { userId: reset.userId, id: { not: reset.id } } });
      await tx.webPushSubscription.deleteMany({ where: { userId: reset.userId } });
      return true;
    });
    if (!changed) return reply.code(400).send({ error: "This reset link is invalid or expired. Request a new one." });
    app.io.in(`user:${reset.userId}`).disconnectSockets(true);
    return reply.send({ message: "Password updated. Please sign in with your new password." });
  });

  app.post("/auth/logout", async (request, reply) => {
    const token = request.cookies[AUTH_COOKIE_NAME];
    if (token) app.io.in(sessionRoom(token)).disconnectSockets(true);
    reply.clearCookie(AUTH_COOKIE_NAME, { path: "/" });
    return reply.send({ ok: true });
  });

  app.get(
    "/auth/me",
    { preHandler: requireAuth },
    async (request, reply) => {
      const user = await prisma.user.findUnique({
        where: { id: request.userId },
      });
      if (!user) {
        return reply.code(404).send({ error: "User not found" });
      }
      return reply.send({ user: toPublicUser(user) });
    }
  );

  app.get("/auth/account", { preHandler: requireAuth }, async (request, reply) => {
    const user = await prisma.user.findUnique({
      where: { id: request.userId! },
      select: { email: true, username: true },
    });
    if (!user) return reply.code(404).send({ error: "User not found" });
    return reply.send(user);
  });

  app.get<{ Querystring: { username?: string } }>(
    "/auth/username-availability",
    { preHandler: [requireAuth, rateLimitBy(usernameCheckLimiter, byUser)] },
    async (request, reply) => {
      const parsed = checkUsernameSchema.safeParse(request.query.username);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const existing = await prisma.user.findFirst({
        where: {
          usernameCanonical: parsed.data,
          id: { not: request.userId! },
        },
        select: { id: true },
      });
      return reply.send({ available: !existing });
    }
  );

  app.patch("/auth/account", { preHandler: [requireAuth, accountActionGuard] }, async (request, reply) => {
    const parsed = updateAccountSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const user = await prisma.user.findUnique({ where: { id: request.userId! } });
    if (!user) return reply.code(404).send({ error: "User not found" });
    if (!(await argon2.verify(user.passwordHash, parsed.data.currentPassword))) {
      return reply.code(401).send({ error: "Current password is incorrect" });
    }

    const usernameCanonical = parsed.data.username.toLowerCase();
    const usernameTaken = await prisma.user.findFirst({
      where: { usernameCanonical, id: { not: user.id } },
      select: { id: true },
    });
    if (usernameTaken) return reply.code(409).send({ error: "Username is already taken" });
    const emailTaken = await prisma.user.findFirst({
      where: { email: { equals: parsed.data.email, mode: "insensitive" }, id: { not: user.id } },
      select: { id: true },
    });
    if (emailTaken) return reply.code(409).send({ error: "Email is already taken" });

    try {
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: {
          email: parsed.data.email,
          username: parsed.data.username,
          usernameCanonical,
        },
      });
      return reply.send({ user: toPublicUser(updated), email: updated.email });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
        return reply.code(409).send({ error: "Email or username is already taken" });
      }
      throw error;
    }
  });

  app.patch("/auth/password", { preHandler: [requireAuth, accountActionGuard] }, async (request, reply) => {
    const parsed = changePasswordSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const user = await prisma.user.findUnique({ where: { id: request.userId! } });
    if (!user) return reply.code(404).send({ error: "User not found" });
    if (!(await argon2.verify(user.passwordHash, parsed.data.currentPassword))) {
      return reply.code(401).send({ error: "Current password is incorrect" });
    }
    if (parsed.data.currentPassword === parsed.data.newPassword) {
      return reply.code(400).send({ error: "New password must be different" });
    }
    const [updated] = await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await argon2.hash(parsed.data.newPassword), authVersion: { increment: 1 } },
      }),
      prisma.passwordResetToken.deleteMany({ where: { userId: user.id } }),
      prisma.webPushSubscription.deleteMany({ where: { userId: user.id } }),
    ]);
    app.io.in(`user:${user.id}`).disconnectSockets(true);
    reply.setCookie(AUTH_COOKIE_NAME, signAuthToken({ userId: updated.id, authVersion: updated.authVersion }), COOKIE_OPTIONS);
    return reply.code(204).send();
  });

  app.delete("/auth/account", { preHandler: [requireAuth, accountActionGuard] }, async (request, reply) => {
    const parsed = deleteAccountSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const user = await prisma.user.findUnique({ where: { id: request.userId! } });
    if (!user) return reply.code(404).send({ error: "User not found" });
    if (!(await argon2.verify(user.passwordHash, parsed.data.currentPassword))) {
      return reply.code(401).send({ error: "Current password is incorrect" });
    }

    const [assets, posts, stories, sentSnaps, receivedSnaps, conversations, sharedFactChecks] = await Promise.all([
      prisma.mediaAsset.findMany({ where: { ownerId: user.id }, select: { key: true } }),
      prisma.post.findMany({ where: { authorId: user.id }, select: { imageKey: true } }),
      prisma.story.findMany({ where: { authorId: user.id }, select: { imageKey: true, audioKey: true, videoKey: true } }),
      prisma.snap.findMany({ where: { senderId: user.id }, select: { imageKey: true } }),
      prisma.snapRecipient.findMany({
        where: { userId: user.id },
        select: {
          snap: {
            select: {
              id: true,
              imageKey: true,
              recipients: { select: { userId: true } },
            },
          },
        },
      }),
      prisma.conversation.findMany({
        where: { members: { some: { userId: user.id } } },
        select: { id: true, members: { select: { userId: true } } },
      }),
      prisma.aiConversation.findMany({
        where: { userId: user.id, shared: true },
        select: { postId: true },
      }),
    ]);

    const exclusivelyReceivedSnaps = receivedSnaps
      .filter(({ snap }) => snap.recipients.length === 1)
      .map(({ snap }) => snap);
    const directConversationIds = conversations
      .filter((conversation) => conversation.members.length <= 2)
      .map((conversation) => conversation.id);
    const survivingConversationIds = conversations
      .filter((conversation) => conversation.members.length > 2)
      .map((conversation) => conversation.id);
    const voiceMessages = await prisma.message.findMany({
      where: {
        mediaKey: { not: null },
        OR: [{ senderId: user.id }, { conversationId: { in: directConversationIds } }],
      },
      select: { mediaKey: true },
    });
    const mediaKeys = [...new Set([
      user.avatarKey,
      ...assets.map((asset) => asset.key),
      ...posts.map((post) => post.imageKey),
      ...stories.flatMap((story) => [story.imageKey, story.audioKey, story.videoKey]),
      ...sentSnaps.map((snap) => snap.imageKey),
      ...exclusivelyReceivedSnaps.map((snap) => snap.imageKey),
      ...voiceMessages.map((message) => message.mediaKey),
    ].filter((key): key is string => Boolean(key)))];
    const sharedFactCheckPostIds = [...new Set(
      sharedFactChecks
        .map((conversation) => conversation.postId)
        .filter((postId): postId is string => postId !== null)
    )];

    await prisma.$transaction(async (transaction) => {
      if (mediaKeys.length) {
        await transaction.mediaDeletion.createMany({
          data: mediaKeys.map((key) => ({ key })),
          skipDuplicates: true,
        });
      }
      if (exclusivelyReceivedSnaps.length) {
        await transaction.snap.deleteMany({
          where: { id: { in: exclusivelyReceivedSnaps.map((snap) => snap.id) } },
        });
      }
      if (directConversationIds.length) {
        await transaction.conversation.deleteMany({ where: { id: { in: directConversationIds } } });
      }
      await transaction.report.deleteMany({
        where: { targetType: "user", targetId: { in: [user.id, user.username] } },
      });
      await transaction.user.delete({ where: { id: user.id } });
      for (const conversationId of survivingConversationIds) await settleGroupAfterDeparture(transaction, conversationId);

      for (const postId of sharedFactCheckPostIds) {
        const remainingSharedCount = await transaction.aiConversation.count({
          where: { postId, shared: true },
        });
        await transaction.post.updateMany({
          where: { id: postId },
          data: {
            factCheckCount: remainingSharedCount,
            ...(remainingSharedCount === 0 ? { factCheckSummary: null } : {}),
          },
        });
      }
    });

    app.io.in(`user:${user.id}`).disconnectSockets(true);
    for (const conversationId of survivingConversationIds) {
      await announceMembersChanged(app.io, conversationId)
        .catch(() => request.log.error("Member change announcement after account deletion failed"));
    }
    try {
      await purgeQueuedMediaDeletions();
    } catch {
      request.log.error("Account media purge will be retried by the cleanup job");
    }
    reply.clearCookie(AUTH_COOKIE_NAME, { path: "/" });
    return reply.code(204).send();
  });
}
