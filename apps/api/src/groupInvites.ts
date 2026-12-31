import type { Prisma } from "@prisma/client";
import type { Server } from "socket.io";
import { MAX_GROUP_MEMBERS } from "@app/shared";
import { prisma } from "./db.js";
import { emitToUsers } from "./realtime.js";

export const GROUP_INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export const GROUP_INVITE_MAX_USES = 25;
export const MAX_ACTIVE_GROUP_LINKS = 10;

export type GroupJoinResult = "joined" | "already" | "full";

// New members see only what is said after they join. The join itself is
// recorded in the chat so nobody joins a group unnoticed.
export async function addGroupMember(
  tx: Prisma.TransactionClient,
  conversationId: string,
  userId: string
): Promise<GroupJoinResult> {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`group:${conversationId}`}, 0))`;
  const members = await tx.conversationMember.findMany({ where: { conversationId }, select: { userId: true } });
  if (members.some((member) => member.userId === userId)) return "already";
  if (members.length >= MAX_GROUP_MEMBERS) return "full";
  const joinedAt = new Date();
  await tx.conversationMember.create({ data: { conversationId, userId, joinedAt } });
  await tx.message.create({
    data: { conversationId, senderId: userId, text: JSON.stringify({ type: "member_joined" }), createdAt: joinedAt },
  });
  return "joined";
}

export async function announceMembersChanged(io: Server, conversationId: string): Promise<void> {
  const members = await prisma.conversationMember.findMany({ where: { conversationId }, select: { userId: true } });
  const userIds = members.map((member) => member.userId);
  emitToUsers(io, userIds, "conversation:members-changed", { conversationId });
  emitToUsers(io, userIds, "message:updated", { conversationId });
}

export function isGroupConversation(conversation: { name: string | null; memberCount: number }): boolean {
  return conversation.memberCount > 2 || conversation.name !== null;
}
