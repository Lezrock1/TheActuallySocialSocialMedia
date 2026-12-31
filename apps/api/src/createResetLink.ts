import { prisma } from "./db.js";
import { env } from "./env.js";
import { createPasswordResetToken, PASSWORD_RESET_MINUTES } from "./passwordReset.js";

const identifier = process.argv[2]?.trim();
if (!identifier) {
  console.error("Usage: node --import=tsx dist/createResetLink.js <username or email>");
  process.exitCode = 1;
} else {
  try {
    const user = await prisma.user.findFirst({
      where: identifier.includes("@")
        ? { email: { equals: identifier, mode: "insensitive" } }
        : { usernameCanonical: identifier.replace(/^@/, "").toLowerCase() },
      select: { id: true, username: true },
    });
    if (!user) {
      console.error("No account matches that username or email.");
      process.exitCode = 1;
    } else {
      const { token } = await createPasswordResetToken(user.id);
      const link = new URL("/reset-password", env.corsOrigin);
      link.searchParams.set("token", token);
      console.log(`One-time reset link for @${user.username}, valid for ${PASSWORD_RESET_MINUTES} minutes:`);
      console.log(link.toString());
      console.log("Send it only to the person who owns the account, after you have confirmed who they are.");
    }
  } catch {
    console.error("Could not create a reset link. Check the database connection.");
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
