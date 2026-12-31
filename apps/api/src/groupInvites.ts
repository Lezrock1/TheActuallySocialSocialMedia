import type { Prisma } from "@prisma/client";
import type { Server } from "socket.io";
import { MAX_GROUP_MEMBERS } from "@app/shared";
import { prisma } from "./db.js";
import { emitToUsers } from "./realtime.js";

export const GROUP_INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export const GROUP_INVITE_MAX_USES = 25;
export const MAX_ACTIVE_GROUP_LINKS = 10;

export type GroupJoinResult = "joined" | "already" | "full";

// One lock per group keeps joins and departures from judging the same stale member list.
export async function lockGroup(tx: Prisma.TransactionClient, conversationId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`group:${conversationId}`}, 0))`;
}

// New members see only what is said after they join. The join itself is
// recorded in the chat so nobody joins a group unnoticed.
export async function addGroupMember(
  tx: Prisma.TransactionClient,
  conversationId: string,
  userId: string
): Promise<GroupJoinResult> {
  await lockGroup(tx, conversationId);
  const members = await tx.conversationMember.findMany({ where: { conversationId }, select: { userId: true } });
  if (members.some((member) => member.userId === userId)) return "already";
  if (members.length >= MAX_GROUP_MEMBERS) return "full";
  const joiner = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
  const joinedAt = new Date();
  await tx.conversationMember.create({ data: { conversationId, userId, joinedAt } });
  await tx.message.create({
    data: { conversationId, senderId: userId, text: JSON.stringify({ type: "member_joined", username: joiner.username }), createdAt: joinedAt },
  });
  return "joined";
}

// The remaining members see who left or was removed. Joins, departures and removals store the
// username because the person may no longer be a member and may rename their account later.
export function departureMessage(
  conversationId: string,
  senderId: string,
  event: { type: "member_left"; username: string } | { type: "member_removed"; username: string; by: string },
) {
  return { data: { conversationId, senderId, text: JSON.stringify(event) } };
}

// Runs after anyone leaves, is removed or deletes their account. A group always keeps
// someone who can manage it, and a group that shrinks to a plain chat between two
// people must not stay reachable through old links.
export async function settleGroupAfterDeparture(tx: Prisma.TransactionClient, conversationId: string): Promise<void> {
  await lockGroup(tx, conversationId);
  const conversation = await tx.conversation.findUnique({
    where: { id: conversationId },
    select: { name: true, members: { orderBy: [{ joinedAt: "asc" }, { id: "asc" }], select: { id: true, isAdmin: true } } },
  });
  if (!conversation || conversation.members.length === 0) return;
  if (!isGroupConversation({ name: conversation.name, memberCount: conversation.members.length })) {
    await tx.invitation.deleteMany({ where: { conversationId } });
    return;
  }
  if (!conversation.members.some((member) => member.isAdmin)) {
    await tx.conversationMember.update({ where: { id: conversation.members[0].id }, data: { isAdmin: true } });
  }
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
