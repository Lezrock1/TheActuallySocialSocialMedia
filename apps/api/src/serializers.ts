import type { User } from "@prisma/client";
import type { PublicUser } from "@app/shared";

// Feed and story joins need only these fields, even when a profile has
// substantial private settings and recommendation history.
export const publicUserSelect = {
  id: true,
  joinedByInvitation: true,
  username: true,
  displayName: true,
  avatarKey: true,
  createdAt: true,
} as const;

export function toPublicUser(user: Pick<User, keyof typeof publicUserSelect>): PublicUser {
  return {
    id: user.id,
    joinedByInvitation: user.joinedByInvitation,
    username: user.username,
    displayName: user.displayName,
    avatarKey: user.avatarKey,
    createdAt: user.createdAt.toISOString(),
  };
}
