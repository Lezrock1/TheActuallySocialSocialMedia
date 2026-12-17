import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const worker = await readFile(new URL("./public/sw.js", import.meta.url), "utf8");
const origin = "https://example.test";

function request(path, destination, { cached, fetch = async () => new Response("live"), put = async () => {} } = {}) {
  const handlers = {};
  const wait = [];
  let response;
  const match = async () => cached;
  runInNewContext(worker, {
    URL, Response, fetch,
    self: { location: { origin }, addEventListener(type, fn) { handlers[type] = fn; } },
    caches: { match, open: async () => ({ match, put }) },
  });
  handlers.fetch({
    request: {
      method: "GET", url: new URL(path, origin).href, destination,
      mode: destination === "document" ? "navigate" : "cors",
    },
    waitUntil(promise) { wait.push(promise); },
    respondWith(promise) { response = promise; },
  });
  return { response, saved: Promise.all(wait) };
}

test("a pending cache write never holds back the page or the first script", { timeout: 2000 }, async () => {
  for (const [path, destination] of [["/", "document"], ["/assets/Forum-abc12345.js", "script"]]) {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    let saved;
    const event = request(path, destination, { put: async (_, copy) => {
      await pending;
      saved = await copy.text();
    } });
    try {
      assert.equal(await (await event.response).text(), "live");
      assert.equal(saved, undefined);
    } finally { finish(); }
    await event.saved;
    assert.equal(saved, "live");
  }
});

test("full storage cannot replace a live response with an outdated page", async () => {
  const event = request("/news", "document", {
    cached: new Response("old"),
    put: async () => { throw new Error("Quota exceeded"); },
  });
  assert.equal(await (await event.response).text(), "live");
  await event.saved;
});

test("a fingerprinted asset is served without a second network request", async () => {
  let requests = 0;
  const event = request("/assets/index-x1a_B-c3.js", "script", {
    cached: new Response("cached"),
    fetch: async () => { requests++; return new Response("live"); },
  });
  assert.equal(await (await event.response).text(), "cached");
  await event.saved;
  assert.equal(requests, 0);
});

test("the manifest revalidates and offline navigation can still read the shell", async () => {
  let saved;
  const manifest = request("/manifest.webmanifest", "manifest", {
    cached: new Response("existing"),
    put: async (_, copy) => { saved = await copy.text(); },
  });
  assert.equal(await (await manifest.response).text(), "existing");
  await manifest.saved;
  assert.equal(saved, "live");
  const offline = request("/snaps", "document", {
    cached: new Response("shell"),
    fetch: async () => { throw new Error("Offline"); },
  });
  assert.equal(await (await offline.response).text(), "shell");
  await offline.saved;
});

test("the shared cache stays out of account data and private photos", () => {
  assert.equal(request("/feed", "").response, undefined);
  assert.equal(request("/media/photo", "image").response, undefined);
  assert.equal(request("https://example.test:444/media/photo", "image").response, undefined);
});

function installShell(addAll) {
  const calls = [];
  let install;
  runInNewContext(worker.replace(
    'const STARTUP = { revision: "dev", files: [] };',
    'const STARTUP = { revision: "demo", files: ["/assets/login-example1.js"] };',
  ), {
    self: {
      addEventListener(type, fn) { if (type === "install") install = fn; },
      skipWaiting: async () => { calls.push("activate"); },
    },
    caches: { open: async (name) => {
      calls.push(name);
      return { addAll };
    } },
  });
  let done;
  install({ waitUntil(promise) { done = promise; } });
  return { calls, done };
}

test("installation waits for the entire versioned login shell before switching workers", async () => {
  let finish;
  const waiting = new Promise((resolve) => { finish = resolve; });
  let signal;
  const started = new Promise((resolve) => { signal = resolve; });
  const result = installShell((paths) => {
    signal(Array.from(paths));
    return waiting;
  });
  const paths = await started;
  assert.ok(paths.includes("/index.html"));
  assert.ok(paths.includes("/assets/login-example1.js"));
  assert.ok(paths.includes("/fonts/instrument-sans-latin.woff2"));
  assert.deepEqual(result.calls, ["intouch-shell-v12-demo"]);
  finish();
  await result.done;
  assert.equal(result.calls.at(-1), "activate");
});

test("a failed shell download keeps the installed worker in control", async () => {
  const result = installShell(async () => { throw new Error("Offline"); });
  await assert.rejects(result.done, /Offline/);
  assert.ok(!result.calls.includes("activate"));
});

test("push only displays successfully opened alerts and ignores unsealed metadata", async () => {
  let onPush;
  const displayed = [];
  runInNewContext(worker, {
    URL,
    self: {
      location: { origin },
      addEventListener(type, fn) { if (type === "push") onPush = fn; },
      registration: { showNotification: (title, options) => displayed.push([title, options.body, options.data.url]) },
      openInTouchAlert: async (bytes) => {
        if (bytes !== "valid") throw new Error("Cannot open notification");
        return { title: "News", body: "Your edition", url: "/news" };
      },
    },
  });
  async function push(value) {
    let pending;
    onPush({ data: { json: () => value }, waitUntil: (promise) => { pending = promise; } });
    await pending;
  }
  await push({ version: 1, sealed: "valid" });
  await push({ version: 1, sealed: "invalid", body: "Do not show" });
  await push({ title: "Do not show", body: "Private", url: "/dms" });
  assert.deepEqual(displayed, [
    ["News", "Your edition", "/news"],
    ["InTouch", "You have a new notification.", "/notifications"],
    ["InTouch", "You have a new notification.", "/notifications"],
  ]);
});
