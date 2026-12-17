import type { CallParticipant } from "@app/shared";
import type { CallData, CallIdentity } from "./callEncryption.js";

export interface SecurePeer {
  receive(sealed: string): void;
  close(): void;
}

export function requireSecureMedia() {
  if (typeof RTCRtpScriptTransform !== "function" || typeof Worker !== "function" ||
      typeof RTCPeerConnection !== "function" || typeof RTCRtpSender !== "function" ||
      typeof RTCRtpReceiver !== "function" || !("transform" in RTCRtpSender.prototype) ||
      !("transform" in RTCRtpReceiver.prototype)) {
    throw new Error("Update your browser to use encrypted calls.");
  }
}

export function connectSecurePeer(options: {
  callId: string;
  local: CallIdentity;
  participant: CallParticipant;
  stream: MediaStream;
  initiator: boolean;
  onSignal: (sealed: string) => void;
  onStream: (stream: MediaStream) => void;
  onFailure: (message: string) => void;
}): SecurePeer {
  const { callId, local, participant, stream, initiator, onSignal, onStream, onFailure } = options;
  const peer = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  });
  const pending: RTCIceCandidateInit[] = [];
  const receiveKeys: MessagePort[] = [];
  let worker: Worker | undefined;
  let closed = false;
  const timeout = window.setTimeout(() => fail("Encrypted connection timed out. Please try again."), 25_000);
  function close() {
    if (closed) return;
    closed = true;
    window.clearTimeout(timeout);
    peer.onicecandidate = peer.ontrack = peer.onconnectionstatechange = null;
    peer.close();
    for (const port of receiveKeys.splice(0)) port.close();
    worker?.terminate();
    pending.length = 0;
  }
  function fail(message = "Could not protect this call. Check the security code and update InTouch on both devices.") {
    if (closed) return;
    close();
    onFailure(message);
  }

  const channel = import("./callEncryption.js").then(({ openCallChannel }) => openCallChannel(callId, local, participant));
  async function send(signal: CallData) {
    const sealed = await (await channel).seal(signal);
    if (!closed) onSignal(sealed);
  }
  async function describe(description: RTCSessionDescriptionInit) {
    if (closed) return;
    await peer.setLocalDescription(description);
    if (closed || !peer.localDescription) return;
    await send({ kind: "description", description: peer.localDescription.toJSON(), wrapped: (await channel).wrapped });
  }

  peer.onicecandidate = ({ candidate }) => {
    if (!closed && candidate) void send({ kind: "candidate", candidate: candidate.toJSON() }).catch(() => fail());
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === "connected") window.clearTimeout(timeout);
    if (peer.connectionState === "failed") fail("Could not establish an encrypted media connection.");
  };
  peer.ontrack = (event) => {
    if (closed) return;
    if (!event.receiver.transform || !event.streams[0]) return fail();
    onStream(event.streams[0]);
  };

  async function setup() {
    const { outgoing } = await channel;
    if (closed) return;
    worker = new Worker(new URL("./callFrames.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = worker.onerror = worker.onmessageerror = () => fail();
    const kinds = new Set<string>();
    // WebKit and Chromium enumerate camera and microphone tracks in
    // different orders. Keep the two transceivers in a stable order.
    for (const track of [...stream.getAudioTracks(), ...stream.getVideoTracks()]) {
      // Exactly one counter per KID and key. Never reuse a transform key for
      // two tracks of the same kind or negotiate unprotected fallback tracks.
      const kind = track.kind;
      if (kinds.has(kind) || (kind !== "video" && kind !== "audio")) return fail();
      kinds.add(kind);
      const sender = peer.addTrack(track, stream);
      const transceiver = peer.getTransceivers().find((item) => item.sender === sender);
      const codec = kind === "video" ? "video/vp8" : "audio/opus";
      const codecs = RTCRtpSender.getCapabilities(kind)?.codecs.filter((item) => item.mimeType.toLowerCase() === codec);
      if (!transceiver || !codecs?.length) return fail("Your browser does not support the encrypted call codecs.");
      // The transform authenticates the headers of these two codecs.
      transceiver.setCodecPreferences(codecs);
      sender.transform = new RTCRtpScriptTransform(worker, { key: outgoing, direction: "encrypt", kind });
      // Chromium binds the receiver pipeline when setting the first local
      // description. Install it now, but keep it blocked on the remote key.
      const { port1, port2 } = new MessageChannel();
      receiveKeys.push(port1);
      transceiver.receiver.transform = new RTCRtpScriptTransform(worker, {
        port: port2, direction: "decrypt", kind,
      }, [port2]);
      if (!sender.transform || !transceiver.receiver.transform) return fail();
    }
    if (initiator) await describe(await peer.createOffer());
  }

  async function receive(sealed: string) {
    if (closed) return;
    const keys = await channel;
    const signal = await keys.open(sealed);
    if (closed) return;
    if (signal.kind === "candidate") {
      if (peer.remoteDescription) await peer.addIceCandidate(signal.candidate);
      else if (pending.length < 64) pending.push(signal.candidate);
      return;
    }
    // A peer has one offer/answer exchange. A replay must never reset a
    // receiver's authenticated counter window.
    if (peer.remoteDescription || signal.description.type !== (initiator ? "answer" : "offer")) return;
    const key = await keys.incoming(signal.wrapped);
    if (closed || !worker) return;
    for (const port of receiveKeys.splice(0)) {
      port.postMessage(key);
      port.close();
    }
    await peer.setRemoteDescription(signal.description);
    for (const candidate of pending.splice(0)) await peer.addIceCandidate(candidate);
    if (!closed && !initiator) await describe(await peer.createAnswer());
  }

  // ICE may arrive while the browser is still opening its device key.
  let incoming = setup().catch(() => fail());
  return {
    close,
    receive(sealed) {
      if (!closed) incoming = incoming.then(() => receive(sealed)).catch(() => fail());
    },
  };
}
