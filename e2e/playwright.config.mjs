import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { testDatabaseUrl, WEB as web } from "./testEnvironment.mjs";

const root = new URL("..", import.meta.url).pathname;
const localPnpm = join(homedir(), ".pnpm-tool/node_modules/.bin/pnpm");
const pnpm = process.env.PNPM_BIN ?? (existsSync(localPnpm) ? localPnpm : "pnpm");
const api = process.env.E2E_API ?? "http://localhost:4000";
const ci = Boolean(process.env.CI);
export const BOOTSTRAP_INVITE_CODE = "e2e-bootstrap-invite-code-0123456789abcdef";

export default defineConfig({
  testDir: "./tests",
  forbidOnly: ci,
  outputDir: "./test-results",
  timeout: 90_000,
  workers: 1,
  reporter: [["list"]],
  globalSetup: "./global-setup.mjs",
  use: {
    baseURL: web,
    trace: "retain-on-failure",
    storageState: ".auth/leo.json",
    // The app's service worker would answer requests before page.route mocks see them (WebKit).
    serviceWorkers: "block",
    locale: "en-US",
    colorScheme: "light",
  },
  projects: [
    // WebKit with an iPhone profile is the closest match to the real Safari experience.
    { name: "iphone", use: { ...devices["iPhone 14"] } },
    {
      name: "android",
      use: {
        ...devices["Pixel 7"],
        permissions: ["camera", "microphone"],
        launchOptions: {
          // A test audio sink keeps the synthetic track clock running even
          // when the host device is asleep or has no speakers.
          args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--disable-audio-output"],
        },
      },
    },
  ],
  webServer: process.env.E2E_USE_EXTERNAL_SERVERS === "1" ? undefined : [
    {
      // A separate database keeps demo data away from real local data; migrate deploy creates it when missing.
      command: ci ? "node --import=tsx dist/server.js" : "sh -c 'node ../../e2e/reset-db.mjs && ./node_modules/.bin/prisma migrate deploy && ./node_modules/.bin/tsx --env-file=.env src/server.ts'",
      cwd: `${root}apps/api`,
      url: `${api}/ready`,
      reuseExistingServer: !ci,
      timeout: 120_000,
      env: {
        BOOTSTRAP_INVITE_CODE,
        NODE_ENV: "development",
        // Every fresh browser context announces a new device key, far more often than real users do.
        DEVICE_KEY_REGISTRATION_LIMIT: "1000",
        // Keys of earlier test contexts become replaceable within seconds instead of two months.
        DEVICE_KEY_STALE_SECONDS: "5",
        DATABASE_URL: testDatabaseUrl(),
        CORS_ORIGIN: web,
        PATH: process.env.PATH ?? "",
      },
    },
    {
      command: ci
        ? `${pnpm} --filter @app/web exec vite preview --host 127.0.0.1 --port ${new URL(web).port || 5173} --strictPort`
        : `${pnpm} --filter @app/web dev --port 5173 --strictPort`,
      cwd: root,
      url: web,
      reuseExistingServer: !ci,
      timeout: 120_000,
    },
  ],
});
