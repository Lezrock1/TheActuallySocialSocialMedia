import { test, expect, chromium, webkit, devices, request } from "@playwright/test";
import { API, PASSWORD, email } from "../seed.mjs";
import { WEB } from "../testEnvironment.mjs";

// Isolate the media devices from the other suites' ten-key account limit.
// Register one small group per browser project in the disposable test DB.
const accounts = [];
test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async ({}, info) => {
  for (const url of [API, WEB]) expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
  for (let side = 0; side < 3; side++) {
    const username = `rtc${Date.now().toString(36)}${side}`;
    const client = await request.newContext({
      baseURL: API,
      extraHTTPHeaders: { "x-forwarded-for": `198.18.25.${1 + info.workerIndex}` },
    });
    try {
      const result = await client.post("/auth/register", {
        data: { email: email(username), username, password: PASSWORD, communityRulesVersion: "2026-12-15" },
      });
      expect(result.ok(), `Test account signup returned ${result.status()}`).toBe(true);
      if (side) expect((await client.post(`/users/${accounts[0].username}/follow`)).ok()).toBe(true);
      accounts.push({ username, cookies: (await client.storageState()).cookies });
    } finally { await client.dispose(); }
  }
});

// On headless macOS an AudioContext can report "running" while its clock is
// stopped. Feed WebKit the same synthetic Chromium track over a local peer.
// This pair never joins the app call and has no STUN server or device input.
async function feedTestTrack(receiver, sender) {
  const offer = await sender.evaluate(async () => {
    const mic = await window.mediaLab.input({ audio: true });
    const peer = window.testInput = new window.mediaLab.NativePeer({ iceServers: [] });
    peer.ice = [];
    peer.onicecandidate = ({ candidate }) => { if (candidate) peer.ice.push(candidate.toJSON()); };
    peer.addTrack(mic.getAudioTracks()[0], mic);
    await peer.setLocalDescription(await peer.createOffer());
    return peer.localDescription.toJSON();
  });
  const answer = await receiver.evaluate(async (offer) => {
    const peer = window.testInput = new window.mediaLab.NativePeer({ iceServers: [] });
    peer.ice = [];
    peer.onicecandidate = ({ candidate }) => { if (candidate) peer.ice.push(candidate.toJSON()); };
    peer.ontrack = ({ track }) => { window.mediaLab.mic = track; };
    await peer.setRemoteDescription(offer);
    await peer.setLocalDescription(await peer.createAnswer());
    return peer.localDescription.toJSON();
  }, offer);
  await sender.evaluate((answer) => window.testInput.setRemoteDescription(answer), answer);
  await expect.poll(async () => {
    for (const [from, to] of [[receiver, sender], [sender, receiver]]) {
      const candidates = await from.evaluate(() => window.testInput.ice.splice(0));
      for (const item of candidates) {
        item.candidate = item.candidate.replace(/ [\w.-]+\.local /, " 127.0.0.1 ");
        await to.evaluate((item) => window.testInput.addIceCandidate(item), item);
      }
    }
    return receiver.evaluate(() => window.testInput.connectionState === "connected" && window.mediaLab.mic?.muted === false);
  }, { timeout: 8000 }).toBe(true);
}

// Only synthetic tracks are exposed to the application.
function testMedia({ side, unsupported = false }) {
  const calls = window.mediaLab = { peers: [], requests: 0 };
  const Base = calls.NativePeer = window.RTCPeerConnection;
  if (unsupported) Object.defineProperty(window, "RTCRtpScriptTransform", { value: undefined });
  window.RTCPeerConnection = class extends Base {
    constructor(config) {
      super({ ...config, iceServers: [] });
      calls.peers.push(this);
    }
    async addIceCandidate(data) {
      // Both browser processes are on this host. WebKit's local mDNS names
      // may not resolve in a headless test runner.
      return super.addIceCandidate({ ...data, candidate: data.candidate.replace(/ [\w.-]+\.local /, " 127.0.0.1 ") });
    }
  };
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    async getUserMedia({ audio, video }) {
      calls.requests++;
      const stream = new MediaStream();
      if (video) {
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 240;
        const g = canvas.getContext("2d");
        const draw = () => {
          g.fillStyle = side ? "#e76251" : "#577ad8";
          g.fillRect(0, 0, 320, 240);
          g.fillStyle = "white";
          g.fillRect(0, 0, Date.now() % 320, 8);
        };
        draw();
        setInterval(draw, 55);
        stream.addTrack(canvas.captureStream(18).getVideoTracks()[0]);
      }
      if (audio && calls.mic) stream.addTrack(calls.mic.clone());
      else if (audio) {
        const context = new AudioContext();
        const dest = context.createMediaStreamDestination();
        const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = (Math.random() - 0.5) * 0.03;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(dest);
        source.start();
        await context.resume();
        stream.addTrack(dest.stream.getAudioTracks()[0]);
      }
      return stream;
    },
  } });
  calls.input = navigator.mediaDevices.getUserMedia;
  // The actual output is never sent to an audio device.
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function() { this.muted = true; return play.call(this); };
}

async function received(page, video) {
  return page.evaluate(async (video) => {
    const peer = window.mediaLab.peers.find((candidate) => candidate.connectionState === "connected");
    if (!peer || peer.connectionState !== "connected") return null;
    const tracks = [...peer.getSenders(), ...peer.getReceivers()];
    const stats = Array.from((await peer.getStats()).values()).filter((row) => row.type === "inbound-rtp");
    const sound = stats.find((row) => row.kind === "audio");
    const frames = stats.find((row) => row.kind === "video")?.framesDecoded ?? 0;
    return {
      protected: tracks.length === (video ? 4 : 2) && tracks.every((track) => !!track.transform),
      audio: (sound?.packetsReceived ?? 0) > 3 && (sound?.totalSamplesReceived ?? 0) > (sound?.concealedSamples ?? 0),
      video: !video || frames >= 3,
    };
  }, video);
}

async function prepare(context, options) {
  await context.addCookies(accounts[options.side].cookies);
  await context.route("**/*", (route) =>
    [WEB, API].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await context.request.post(`${API}/users/me/update-notice/acknowledge`);
  await context.addInitScript(testMedia, options);
  return context.newPage();
}

test("encrypted calls carry real media and relay only sealed connection data", async ({ context }, info) => {
  // The Linux WebKit build used by CI does not ship encoded transforms.
  const opposite = info.project.name === "iphone" || process.platform === "linux" ? chromium : webkit;
  const browser = await opposite.launch(opposite === chromium ? {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
      "--allow-loopback-in-peer-connection", "--disable-features=WebRtcHideLocalIpsWithMdns", "--disable-audio-output"],
  } : {});
  const other = await browser.newContext({
    ...devices[opposite === chromium ? "Pixel 7" : "iPhone 14"], baseURL: WEB,
    ...(opposite === chromium ? { permissions: ["microphone", "camera"] } : {}),
    serviceWorkers: "block",
  });
  const errors = [];
  const signals = [];
  try {
    const [caller, recipient] = await Promise.all([prepare(context, { side: 0 }), prepare(other, { side: 1 })]);
    const idle = await other.newPage();
    let leaked = false;
    idle.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
      if (typeof payload === "string" && /"call:(signal|participant-joined|media-state)"/.test(payload)) leaked = true;
    }));
    for (const page of [caller, recipient, idle]) {
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
        if (typeof payload !== "string" || !payload.startsWith('42["call:signal",')) return;
        const [, signal] = JSON.parse(payload.slice(2));
        signals.push(Object.keys(signal).sort().join() === "callId,sealed,targetUserId" &&
          typeof signal.sealed === "string" && signal.sealed.length >= 1516 && /^[A-Za-z0-9+/]+=*$/.test(signal.sealed));
      }));
    }
    const { conversationId } = await context.request.post(`${API}/conversations`, { data: { username: accounts[1].username } }).then((res) => res.json());
    await Promise.all([caller.goto(`/dms?conversation=${conversationId}`), recipient.goto("/"), idle.goto("/")]);
    const source = info.project.name === "iphone" ? recipient : caller;
    const receiver = info.project.name === "iphone" ? caller : recipient;
    if (receiver.context().browser().browserType().name() === "webkit") await feedTestTrack(receiver, source);
    await recipient.bringToFront();
    for (const kind of ["video", "audio"]) {
      await caller.getByRole("button", { name: `Start ${kind} call` }).click();
      const secondaryRing = idle.getByRole("dialog", { name: "Incoming call" });
      await expect(secondaryRing).toBeVisible({ timeout: 10000 });
      await recipient.getByRole("button", { name: "Answer", exact: true }).click({ timeout: 10000 });
      await expect(secondaryRing).toHaveCount(0);
      await expect(recipient.getByText(/End-to-end encrypted · 2 participants/)).toBeVisible({ timeout: 12000 });
      for (const [index, page] of [caller, recipient].entries()) {
        await expect.poll(() => received(page, kind === "video"), { timeout: 14000 }).toEqual({ protected: true, video: true, audio: true });
        if (kind === "video") {
          const remote = page.getByLabel("Participant camera", { exact: true });
          await expect.poll(() => remote.evaluate((vid, side) => {
            if (vid.videoWidth !== 320) return false;
            const g = document.createElement("canvas").getContext("2d");
            g.drawImage(vid, 0, 0);
            const [r, , b] = g.getImageData(45, 50, 1, 1).data;
            return side === 0 ? r > 165 && b < 130 : b > 155 && r < 140;
          }, index)).toBe(true);
        }
      }
      await caller.getByRole("button", { name: "End call", exact: true }).first().click();
      await expect(recipient.getByRole("dialog", { name: `${kind} call` })).toHaveCount(0);
      for (const page of [caller, recipient]) {
        await expect.poll(() => page.evaluate(() => window.mediaLab.peers.every((peer) => peer.connectionState === "closed"))).toBe(true);
      }
    }
    expect(signals.length).toBeGreaterThanOrEqual(4);
    expect(signals.every(Boolean)).toBe(true);
    expect(leaked).toBe(false);
    expect(await idle.evaluate(() => window.mediaLab.requests)).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await other.close();
    await browser.close();
  }
});

test("incompatible calls fail before requesting microphone or camera", async ({ context }) => {
  const caller = await prepare(context, { side: 0, unsupported: true });
  const { conversationId } = await context.request.post(`${API}/conversations`, { data: { username: accounts[1].username } }).then((res) => res.json());
  await caller.goto(`/dms?conversation=${conversationId}`);
  await caller.getByRole("button", { name: "Start video call" }).click();
  await expect(caller.getByText("Update your browser to use encrypted calls.").first()).toBeVisible();
  expect(await caller.evaluate(() => window.mediaLab.requests)).toBe(0);
});

test("each Live Room connection gets its own encrypted media in both directions", async ({ context, browser, browserName }) => {
  const others = await Promise.all(accounts.slice(1).map(() => browser.newContext({
    ...(browserName === "chromium" ? { permissions: ["microphone", "camera"] } : {}),
    baseURL: WEB, serviceWorkers: "block",
  })));
  const generator = browserName === "webkit" ? await chromium.launch({
    args: ["--disable-audio-output", "--allow-loopback-in-peer-connection",
      "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  }) : null;
  const pages = await Promise.all([context, ...others].map((participant, side) => prepare(participant, { side })));
  try {
    await Promise.all(pages.map((page) => page.goto("/dms?view=live_rooms")));
    if (generator) {
      await Promise.all(pages.map(async (page, side) => {
        const source = await generator.newPage({ permissions: ["camera", "microphone"] });
        await source.evaluate(testMedia, { side });
        await feedTestTrack(page, source);
      }));
    }
    const host = pages[0];
    await host.getByRole("button", { name: "Start room" }).click();
    await host.getByLabel("Who can join?").filter({ has: host.locator(`option[value="invited"]`) }).selectOption("friends");
    await host.getByRole("button", { name: "Go live" }).click();
    for (const page of pages.slice(1)) {
      await page.getByRole("button", { name: `Join live room hosted by @${accounts[0].username}` }).click({ timeout: 8000 });
      await expect(page.getByRole("dialog", { name: "video call" })).toBeVisible();
    }
    for (const page of pages) {
      await expect.poll(() => page.evaluate(() => {
        const peers = window.mediaLab.peers;
        return peers.filter((peer) => peer.connectionState === "connected" &&
          [...peer.getSenders(), ...peer.getReceivers()].length === 4 &&
          [...peer.getSenders(), ...peer.getReceivers()].every((track) => track.transform)).length;
      }), { timeout: 11000 }).toBe(2);
      await expect.poll(() => page.getByLabel("Participant camera").evaluateAll((videos) =>
        videos.filter((v) => v.videoWidth === 320 && v.readyState >= 2).length
      ), { timeout: 10000 }).toBe(2);
    }
    await pages[2].getByRole("button", { name: "End call", exact: true }).first().click();
    await expect.poll(() => host.getByLabel("Participant camera").count()).toBe(1);
    await pages[1].bringToFront();
    await expect.poll(() => received(pages[1], true)).toEqual({ protected: true, video: true, audio: true });
    await expect(host.getByLabel("Participant camera")).toHaveJSProperty("videoWidth", 320);
    await host.getByRole("button", { name: "End call", exact: true }).first().click();
    await pages[1].getByRole("button", { name: "End call", exact: true }).first().click();
  } finally {
    await generator?.close();
    await Promise.all(others.map((other) => other.close()));
  }
});

test("signing out closes this login and a password change ends old realtime sessions", async ({ context, browser }) => {
  const others = await Promise.all([0, 1].map(() => browser.newContext({ baseURL: WEB, serviceWorkers: "block" })));
  try {
    const pages = await Promise.all([context, ...others].map((ctx) => prepare(ctx, { side: 2 })));
    for (const other of others) {
      const result = await other.request.post(`${API}/auth/login`, {
        data: { email: email(accounts[2].username), password: PASSWORD },
      });
      expect(result.ok()).toBe(true);
    }
    const sockets = await Promise.all(pages.map(async (page) => {
      const ready = page.waitForEvent("websocket", (socket) => socket.url().includes("/socket.io/"));
      await page.goto("/");
      const socket = await ready;
      await page.getByRole("navigation", { name: "Primary navigation" }).waitFor();
      return socket;
    }));
    expect((await context.request.post(`${API}/auth/logout`)).ok()).toBe(true);
    await expect.poll(() => sockets.map((socket) => socket.isClosed())).toEqual([true, false, false]);
    const changed = await others[0].request.patch(`${API}/auth/password`, {
      data: { currentPassword: PASSWORD, newPassword: PASSWORD + "-renewed" },
    });
    expect(changed.ok()).toBe(true);
    await expect.poll(() => sockets.every((socket) => socket.isClosed())).toBe(true);
    expect((await others[0].request.get(`${API}/auth/me`)).status()).toBe(200);
    expect((await others[1].request.get(`${API}/auth/me`)).status()).toBe(401);
  } finally { await Promise.all(others.map((other) => other.close())); }
});
