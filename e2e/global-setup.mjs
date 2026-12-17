import { execFileSync, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { request } from "@playwright/test";
import { API, PASSWORD, email, seed } from "./seed.mjs";

// Every fresh browser registers a device key and clears old chat history so screenshots stay clean.
function resetChatData() {
  try {
    execSync(
      `docker exec code-postgres-1 psql -U app -d e2e -c 'DELETE FROM "Message"; DELETE FROM "EncryptionKey"'`,
      { stdio: "ignore" }
    );
  } catch {
    // The tables may not exist yet on the very first run.
  }
}

// Logging in once per run keeps the tests under the API's login rate limit.
async function saveSession(username) {
  const context = await request.newContext({ baseURL: API });
  const response = await context.post("/auth/login", { data: { email: email(username), password: PASSWORD } });
  if (!response.ok()) throw new Error(`Login failed for ${username}: ${response.status()}`);
  await context.storageState({ path: `.auth/${username}.json` });
  await context.dispose();
}

export default async function globalSetup() {
  await seed();
  if (process.env.E2E_MODERATION === "1") {
    const database = new URL(process.env.DATABASE_URL);
    if (!["127.0.0.1", "localhost"].includes(database.hostname) || database.pathname !== "/intouch_ci") {
      throw new Error("The moderation fixture requires the isolated intouch_ci database");
    }
    execFileSync(process.execPath, ["--import=tsx", "src/setModerator.ts", "grant", "mia"], {
      cwd: fileURLToPath(new URL("../apps/api", import.meta.url)),
      stdio: "inherit",
    });
  }
  if (!process.env.CI && process.env.E2E_USE_EXTERNAL_SERVERS !== "1") resetChatData();
  mkdirSync(".auth", { recursive: true });
  await saveSession("leo");
  await saveSession("mia");
  await saveSession("ivy");
  await saveSession("noah");
}
