import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./db.js";

export const PASSWORD_RESET_MINUTES = 30;

// Only the hash is stored, so the link exists nowhere but in the message that carries it.
// A new request replaces any earlier link for the same account.
export async function createPasswordResetToken(userId: string): Promise<{ token: string; tokenHash: string }> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await prisma.passwordResetToken.deleteMany({ where: { userId } });
  await prisma.passwordResetToken.create({
    data: { tokenHash, userId, expiresAt: new Date(Date.now() + PASSWORD_RESET_MINUTES * 60_000) },
  });
  return { token, tokenHash };
}
