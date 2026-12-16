export const WEB = process.env.E2E_WEB ?? "http://localhost:5173";

// The browser fixtures can clear chats. Only the local, disposable test databases may be used.
export function testDatabaseUrl() {
  const local = "postgresql://app:app@localhost:5432/e2e";
  if (!process.env.CI) return local;
  const url = new URL(process.env.DATABASE_URL);
  if (!["127.0.0.1", "localhost"].includes(url.hostname) || !["/intouch_ci", "/e2e"].includes(url.pathname) ||
      !["postgres:", "postgresql:"].includes(url.protocol) || url.search || url.hash) {
    throw new Error("The browser fixtures need a local InTouch test database.");
  }
  return url.href;
}
