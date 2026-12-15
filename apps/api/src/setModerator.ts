import { prisma } from "./db.js";

const [action, username] = process.argv.slice(2);
if ((action !== "grant" && action !== "revoke") || !username) {
  console.error("Usage: node --import=tsx dist/setModerator.js grant|revoke <username>");
  process.exitCode = 1;
} else {
  try {
    const user = await prisma.user.update({
      where: { usernameCanonical: username.trim().toLowerCase() },
      data: { isModerator: action === "grant" },
      select: { username: true, isModerator: true },
    });
    console.log(`Moderation access for @${user.username}: ${user.isModerator ? "enabled" : "disabled"}`);
  } catch {
    console.error("Could not change moderation access. Check the username and database connection.");
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
