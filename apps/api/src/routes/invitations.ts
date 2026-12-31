import type { FastifyInstance } from "fastify";
import { MAX_GROUP_MEMBERS, invitationCodeSchema } from "@app/shared";
import type { GroupInviteLink, InvitationPreview } from "@app/shared";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";
import {
  claimInvitation,
  createInvitationCode,
  hashInvitationCode,
  INVITATION_LIFETIME_MS,
  INVITATION_MAX_USES,
  invitationProblem,
  MAX_ACTIVE_INVITATIONS,
} from "../invitations.js";
import {
  GROUP_INVITE_LIFETIME_MS,
  GROUP_INVITE_MAX_USES,
  MAX_ACTIVE_GROUP_LINKS,
  addGroupMember,
  announceMembersChanged,
  isGroupConversation,
} from "../groupInvites.js";
import { byIp, byUser, createRateLimiter, rateLimitBy } from "../rateLimit.js";
import { isBlocked } from "../visibility.js";

const previewLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 60 });
const joinLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 30 });
const groupLinkLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 20 });

class GroupUnavailableError extends Error {}

export async function invitationRoutes(app: FastifyInstance): Promise<void> {
  // Lets the invitee see who invited them before creating an account or joining.
  app.post("/invitations/preview", { preHandler: rateLimitBy(previewLimiter, byIp) }, async (request, reply) => {
    const parsed = invitationCodeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: invitationProblem(null) });
    const invitation = await prisma.invitation.findUnique({
      where: { tokenHash: hashInvitationCode(parsed.data.code) },
      include: {
        inviter: { select: { username: true, displayName: true } },
        conversation: { select: { name: true, _count: { select: { members: true } } } },
      },
    });
    const problem = invitationProblem(invitation);
    if (problem || !invitation) return reply.code(400).send({ error: problem });
    const preview: InvitationPreview = {
      inviter: invitation.inviter,
      group: invitation.conversation
        ? {
            name: invitation.conversation.name,
            memberCount: invitation.conversation._count.members,
            full: invitation.conversation._count.members >= MAX_GROUP_MEMBERS,
          }
        : null,
    };
    return reply.header("Cache-Control", "no-store").send(preview);
  });

  app.post("/invitations/join", { preHandler: [requireAuth, rateLimitBy(joinLimiter, byUser)] }, async (request, reply) => {
    const parsed = invitationCodeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: invitationProblem(null) });
    const tokenHash = hashInvitationCode(parsed.data.code);
    const invitation = await prisma.invitation.findUnique({ where: { tokenHash } });
    const problem = invitationProblem(invitation);
    if (problem || !invitation) return reply.code(400).send({ error: problem });
    const { conversationId } = invitation;
    if (!conversationId) {
      return reply.code(400).send({ error: "This link creates accounts. You already have one." });
    }
    if (invitation.inviterId && await isBlocked(request.userId!, invitation.inviterId)) {
      return reply.code(403).send({ error: "Not available" });
    }

    try {
      const result = await prisma.$transaction(async (tx) => {
        const alreadyMember = await tx.conversationMember.findUnique({
          where: { conversationId_userId: { conversationId, userId: request.userId! } },
          select: { id: true },
        });
        if (alreadyMember) return "already" as const;
        if (!(await claimInvitation(tx, tokenHash))) throw new GroupUnavailableError();
        const joined = await addGroupMember(tx, conversationId, request.userId!);
        if (joined === "full") throw new GroupUnavailableError();
        return joined;
      });
      if (result === "joined") {
        await announceMembersChanged(request.server.io, conversationId)
          .catch(() => request.log.error({ route: "/invitations/join" }, "Group join announcement failed"));
      }
      return reply.send({ conversationId, joined: result === "joined" });
    } catch (error) {
      if (!(error instanceof GroupUnavailableError)) throw error;
      const latest = await prisma.invitation.findUnique({ where: { tokenHash } });
      return reply.code(400).send({ error: invitationProblem(latest) ?? "This group is full." });
    }
  });

  app.post<{ Params: { id: string } }>(
    "/conversations/:id/invite-links",
    { preHandler: [requireAuth, rateLimitBy(groupLinkLimiter, byUser)] },
    async (request, reply) => {
      const conversation = await prisma.conversation.findFirst({
        where: { id: request.params.id, members: { some: { userId: request.userId! } } },
        select: {
          name: true,
          _count: { select: { members: true } },
          members: { where: { userId: request.userId! }, select: { isAdmin: true } },
        },
      });
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      if (!isGroupConversation({ name: conversation.name, memberCount: conversation._count.members })) {
        return reply.code(400).send({ error: "Invite links are only available for group chats." });
      }
      if (!conversation.members[0]?.isAdmin) {
        return reply.code(403).send({ error: "Only group admins can create invite links." });
      }
      const active = await prisma.invitation.count({
        where: { conversationId: request.params.id, redeemedAt: null, expiresAt: { gt: new Date() } },
      });
      if (active >= MAX_ACTIVE_GROUP_LINKS) {
        return reply.code(429).send({ error: "This group already has the maximum number of active links. Reset the links first." });
      }
      const code = createInvitationCode();
      const expiresAt = new Date(Date.now() + GROUP_INVITE_LIFETIME_MS);
      await prisma.invitation.create({
        data: {
          tokenHash: hashInvitationCode(code),
          inviterId: request.userId!,
          conversationId: request.params.id,
          expiresAt,
          maxUses: GROUP_INVITE_MAX_USES,
        },
      });
      const link: GroupInviteLink = { code, expiresAt: expiresAt.toISOString(), maxUses: GROUP_INVITE_MAX_USES };
      return reply.code(201).header("Cache-Control", "no-store").send(link);
    }
  );

  app.delete<{ Params: { id: string } }>(
    "/conversations/:id/invite-links",
    { preHandler: requireAuth },
    async (request, reply) => {
      const membership = await prisma.conversationMember.findUnique({
        where: { conversationId_userId: { conversationId: request.params.id, userId: request.userId! } },
        select: { isAdmin: true },
      });
      if (!membership) return reply.code(404).send({ error: "Conversation not found" });
      if (!membership.isAdmin) return reply.code(403).send({ error: "Only group admins can turn off invite links." });
      await prisma.invitation.deleteMany({ where: { conversationId: request.params.id } });
      return reply.code(204).send();
    }
  );

  app.get("/invitations", { preHandler: requireAuth }, async (request, reply) => {
    const activeCount = await prisma.invitation.count({
      where: {
        inviterId: request.userId!,
        conversationId: null,
        redeemedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    return reply.send({
      activeCount,
      remaining: Math.max(0, MAX_ACTIVE_INVITATIONS - activeCount),
      maxActive: MAX_ACTIVE_INVITATIONS,
      maxUsesPerInvitation: INVITATION_MAX_USES,
    });
  });

  app.post("/invitations", { preHandler: requireAuth }, async (request, reply) => {
    const token = createInvitationCode();
    const expiresAt = new Date(Date.now() + INVITATION_LIFETIME_MS);

    try {
      const invitation = await prisma.$transaction(
        async (tx) => {
          const activeCount = await tx.invitation.count({
            where: {
              inviterId: request.userId!,
              conversationId: null,
              redeemedAt: null,
              expiresAt: { gt: new Date() },
            },
          });
          if (activeCount >= MAX_ACTIVE_INVITATIONS) {
            return null;
          }
          return tx.invitation.create({
            data: {
              tokenHash: hashInvitationCode(token),
              inviterId: request.userId!,
              expiresAt,
              maxUses: INVITATION_MAX_USES,
            },
          });
        },
        { isolationLevel: "Serializable" }
      );
      if (!invitation) {
        return reply.code(429).send({ error: "You already have the maximum number of active invitations" });
      }
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2034"
      ) {
        return reply.code(409).send({ error: "Please retry creating the invitation" });
      }
      throw error;
    }

    return reply.code(201).send({
      code: token,
      expiresAt: expiresAt.toISOString(),
      maxUses: INVITATION_MAX_USES,
    });
  });
}
