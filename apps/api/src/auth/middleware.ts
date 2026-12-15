import { COMMUNITY_RULES_VERSION } from "@app/shared";
import { env } from "../env.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { verifyAuthToken } from "./token.js";
import { prisma } from "../db.js";

const COOKIE_NAME = "auth_token";
export const AUTH_COOKIE_NAME = COOKIE_NAME;

const communityWrites = new Set([
  "POST /media",
  "POST /posts",
  "POST /posts/:id/comments",
  "POST /external/reposts",
  "POST /external/reposts/:id/comments",
  "POST /stories",
  "PATCH /stories/:id/meetup",
  "POST /snaps",
  "POST /moments/today/post",
  "POST /conversations/group",
  "POST /conversations/:id/messages",
  "POST /music/now-playing",
  "POST /music/mixes",
  "POST /music/mixes/:mixId/comments",
  "PATCH /users/me",
]);

export async function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const token = request.cookies[COOKIE_NAME];
  if (!token) {
    reply.code(401).send({ error: "Not authenticated" });
    return;
  }
  try {
    const payload = verifyAuthToken(token);
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, authVersion: true, communityRulesVersion: true },
    });
    if (!user) {
      reply.clearCookie(COOKIE_NAME, { path: "/" });
      reply.code(401).send({ error: "Account no longer exists" });
      return;
    }
    if ((payload.authVersion ?? 0) !== user.authVersion) {
      reply.clearCookie(COOKIE_NAME, { path: "/" });
      reply.code(401).send({ error: "Session expired. Please sign in again." });
      return;
    }
    if (env.communityRulesRequired && user.communityRulesVersion !== COMMUNITY_RULES_VERSION &&
        communityWrites.has(`${request.method} ${request.routeOptions.url}`)) {
      reply.code(403).send({ error: "Accept the community rules before sharing content." });
      return;
    }
    request.userId = payload.userId;
  } catch {
    reply.code(401).send({ error: "Invalid or expired session" });
  }
}
