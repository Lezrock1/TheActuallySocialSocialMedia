import { useCallback, useEffect, useRef, useState } from "react";
import type { CallParticipant, LiveRoom, LiveRoomAudience } from "@app/shared";
import { getSocket } from "./socket.js";
import { requestUserMedia } from "./mediaPermissions.js";
import { connectSecurePeer, requireSecureMedia, type SecurePeer } from "./securePeer.js";
import type { CallIdentity } from "./callEncryption.js";

export type CallType = "audio" | "video";

export interface IncomingCall {
  callId: string;
  conversationId: string;
  callType: CallType;
  callerId: string;
}

export interface ActiveCall {
  callId: string;
  conversationId: string;
  callType: CallType;
  hostUserId: string;
  participantIds: string[];
  isRoom: boolean;
  audience: LiveRoomAudience;
}

interface CallAcknowledgement {
  ok: boolean;
  error?: string;
  peers?: CallParticipant[];
}

interface CallSignalMessage {
  callId: string;
  fromUserId: string;
  sealed: string;
}

function emitWithAck<T>(event: string, payload: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const socket = getSocket();
    const timeout = window.setTimeout(() => reject(new Error("Call signaling timed out")), 10_000);
    socket.emit(event, payload, (result: T) => {
      window.clearTimeout(timeout);
      resolve(result);
    });
  });
}

export function useWebRtcCall(userId: string | undefined, ignoreIncomingCalls = false) {
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [microphoneMuted, setMicrophoneMuted] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [remoteMuted, setRemoteMuted] = useState<Record<string, boolean>>({});
  const [remoteCameraOff, setRemoteCameraOff] = useState<Record<string, boolean>>({});
  const cameraEnabledRef = useRef(true);
  const microphoneMutedRef = useRef(false);
  const [callError, setCallError] = useState<string | null>(null);
  const activeCallRef = useRef<ActiveCall | null>(null);
  const incomingCallRef = useRef<IncomingCall | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef(new Map<string, SecurePeer>());
  const identityRef = useRef<CallIdentity | null>(null);
  const openingRef = useRef<symbol | null>(null);

  const updateActiveCall = useCallback((call: ActiveCall | null) => {
    activeCallRef.current = call;
    setActiveCall(call);
  }, []);

  const updateIncomingCall = useCallback((call: IncomingCall | null) => {
    incomingCallRef.current = call;
    setIncomingCall(call);
  }, []);

  const clearCall = useCallback(() => {
    for (const peer of peersRef.current.values()) peer.close();
    peersRef.current.clear();
    openingRef.current = null;
    identityRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    setRemoteStreams({});
    setMicrophoneMuted(false);
    microphoneMutedRef.current = false;
    setRemoteMuted({});
    setRemoteCameraOff({});
    cameraEnabledRef.current = true;
    setCameraEnabled(true);
    updateActiveCall(null);
  }, [updateActiveCall]);

  const createPeer = useCallback((participant: CallParticipant, callId: string, initiator: boolean) => {
    const peerId = participant.userId;
    const local = identityRef.current;
    const stream = localStreamRef.current;
    if (!stream || !local || activeCallRef.current?.callId !== callId || peersRef.current.has(peerId)) return;
    function fail(message: string) {
      if (activeCallRef.current?.callId !== callId) return;
      getSocket().emit("call:leave", { callId });
      clearCall();
      setCallError(message);
    }
    try {
      peersRef.current.set(peerId, connectSecurePeer({
        callId, local, participant, stream, initiator,
        onSignal: (sealed) => getSocket().emit("call:signal", { callId, targetUserId: peerId, sealed }),
        onStream: (remote) => setRemoteStreams((current) => ({ ...current, [peerId]: remote })),
        onFailure: fail,
      }));
    } catch { fail("Your browser could not start a secure connection."); }
  }, [clearCall]);

  function joined(result: CallAcknowledgement, callId: string) {
    if (activeCallRef.current?.callId !== callId) return;
    if (!result.ok || !result.peers) throw new Error(result.error ?? "Could not join this encrypted call.");
    const participants = result.peers.map((peer) => peer.userId);
    setActiveCall((current) => current && current.callId === callId
      ? { ...current, participantIds: [...new Set([...current.participantIds, ...participants])] }
      : current);
    for (const peer of result.peers) createPeer(peer, callId, false);
  }

  async function announce(event: "call:start" | "call:join", payload: {
    callId: string;
    conversationId: string;
    hello: CallIdentity["hello"];
    callType?: CallType;
    isRoom?: boolean;
    audience?: LiveRoomAudience;
  }) {
    try {
      const result = await emitWithAck<CallAcknowledgement>(event, payload);
      if (activeCallRef.current?.callId !== payload.callId) return;
      if (!result.ok) throw new Error(result.error ?? "Could not connect this call.");
      if (event === "call:join") joined(result, payload.callId);
    } catch (error) {
      // A late timeout from an ended call must not close a newer one.
      if (activeCallRef.current?.callId !== payload.callId) return;
      getSocket().emit("call:leave", { callId: payload.callId });
      throw error;
    }
  }

  async function prepareMedia(accountId: string, type: CallType) {
    requireSecureMedia();
    const ticket = Symbol();
    openingRef.current = ticket;
    let granted: MediaStream | undefined;
    try {
      const [stream, identity] = await Promise.all([
        requestUserMedia({ audio: true, video: type === "video" ? { facingMode: { ideal: "user" } } : false })
          .then((media) => {
            granted = media;
            // A decline, an answer in another tab, or a disconnect can occur
            // while permissions or device registration are still pending.
            if (openingRef.current !== ticket) media.getTracks().forEach((track) => track.stop());
            else localStreamRef.current = media;
            return media;
          }),
        import("./callEncryption.js").then(({ prepareCallIdentity }) => prepareCallIdentity(accountId)),
      ]);
      if (openingRef.current !== ticket) return null;
      identityRef.current = identity;
      setLocalStream(stream);
      return identity.hello;
    } catch (error) {
      granted?.getTracks().forEach((track) => track.stop());
      if (openingRef.current !== ticket) return null;
      throw error;
    } finally {
      if (openingRef.current === ticket) openingRef.current = null;
    }
  }

  useEffect(() => {
    if (!userId) {
      setCallError(null);
      return;
    }
    const currentUserId = userId;
    const socket = getSocket();
    function onIncoming(call: IncomingCall) {
      if (ignoreIncomingCalls) return;
      if (incomingCallRef.current?.callId === call.callId || activeCallRef.current?.callId === call.callId) return;
      if (activeCallRef.current || openingRef.current || incomingCallRef.current) {
        socket.emit("call:decline", { callId: call.callId });
        return;
      }
      updateIncomingCall(call);
    }
    function onParticipantJoined(payload: { callId: string; userId: string; participant: CallParticipant }) {
      const call = activeCallRef.current;
      if (!call || call.callId !== payload.callId || payload.userId === currentUserId) return;
      setActiveCall((current) => current && current.callId === payload.callId
        ? { ...current, participantIds: [...new Set([...current.participantIds, payload.userId])] }
        : current);
      createPeer(payload.participant, payload.callId, true);
      // Newcomers can't know who is already muted, so repeat our state for them.
      if (microphoneMutedRef.current || !cameraEnabledRef.current) {
        socket.emit("call:media-state", {
          callId: payload.callId,
          microphoneMuted: microphoneMutedRef.current,
          cameraEnabled: cameraEnabledRef.current,
        });
      }
    }
    function onMediaState(payload: { callId: string; userId: string; microphoneMuted?: boolean; cameraEnabled?: boolean }) {
      if (activeCallRef.current?.callId !== payload.callId) return;
      if (typeof payload.microphoneMuted === "boolean") {
        setRemoteMuted((current) => ({ ...current, [payload.userId]: payload.microphoneMuted === true }));
      }
      if (typeof payload.cameraEnabled === "boolean") {
        setRemoteCameraOff((current) => ({ ...current, [payload.userId]: payload.cameraEnabled === false }));
      }
    }
    function onSignal(message: CallSignalMessage) {
      if (message.callId !== activeCallRef.current?.callId) return;
      peersRef.current.get(message.fromUserId)?.receive(message.sealed);
    }
    function onParticipantLeft(payload: { callId: string; userId: string }) {
      const call = activeCallRef.current;
      if (!call || call.callId !== payload.callId) return;
      peersRef.current.get(payload.userId)?.close();
      peersRef.current.delete(payload.userId);
      setRemoteMuted((current) => {
        const next = { ...current };
        delete next[payload.userId];
        return next;
      });
      setRemoteCameraOff((current) => {
        const next = { ...current };
        delete next[payload.userId];
        return next;
      });
      setRemoteStreams((current) => {
        const next = { ...current };
        delete next[payload.userId];
        return next;
      });
      setActiveCall((current) => current && current.callId === payload.callId
        ? { ...current, participantIds: current.participantIds.filter((id) => id !== payload.userId) }
        : current);
    }
    function onCallEnded(payload: { callId: string }) {
      if (activeCallRef.current?.callId === payload.callId) clearCall();
      if (incomingCallRef.current?.callId === payload.callId) {
        if (openingRef.current) clearCall();
        updateIncomingCall(null);
      }
    }

    socket.on("call:incoming", onIncoming);
    socket.on("call:participant-joined", onParticipantJoined);
    socket.on("call:signal", onSignal);
    socket.on("call:participant-left", onParticipantLeft);
    socket.on("call:media-state", onMediaState);
    socket.on("call:ended", onCallEnded);
    function checkPendingCall() {
      if (ignoreIncomingCalls) return;
      socket.emit("call:pending", (pending: IncomingCall | null) => { if (pending) onIncoming(pending); });
    }
    function onDisconnect() {
      updateIncomingCall(null);
      if (!activeCallRef.current && !openingRef.current) return;
      clearCall();
      setCallError("Connection lost. Start a new encrypted call.");
    }
    socket.on("disconnect", onDisconnect);
    socket.on("connect", checkPendingCall);
    if (socket.connected) checkPendingCall();
    return () => {
      socket.off("call:incoming", onIncoming);
      socket.off("call:participant-joined", onParticipantJoined);
      socket.off("call:signal", onSignal);
      socket.off("call:participant-left", onParticipantLeft);
      socket.off("call:media-state", onMediaState);
      socket.off("call:ended", onCallEnded);
      socket.off("connect", checkPendingCall);
      socket.off("disconnect", onDisconnect);
      if (activeCallRef.current) socket.emit("call:leave", { callId: activeCallRef.current.callId });
      if (activeCallRef.current || openingRef.current) clearCall();
      updateIncomingCall(null);
    };
  }, [clearCall, createPeer, ignoreIncomingCalls, updateIncomingCall, userId]);

  async function startCall(
    conversationId: string,
    callType: CallType,
    isRoom = false,
    audience: LiveRoomAudience = "invited"
  ) {
    if (!userId || activeCallRef.current || openingRef.current) return;
    setCallError(null);
    try {
      const hello = await prepareMedia(userId, callType);
      if (!hello) return;
      const callId = crypto.randomUUID();
      const call: ActiveCall = {
        callId,
        conversationId,
        callType,
        hostUserId: userId,
        participantIds: [userId],
        isRoom,
        audience,
      };
      updateActiveCall(call);
      await announce("call:start", { callId, conversationId, callType, isRoom, audience, hello });
    } catch (error) {
      clearCall();
      setCallError(error instanceof Error ? error.message : "Could not access the microphone or camera.");
    }
  }

  async function joinLiveRoom(room: LiveRoom) {
    if (!userId || activeCallRef.current || openingRef.current) return;
    setCallError(null);
    try {
      const hello = await prepareMedia(userId, "video");
      if (!hello) return;
      updateIncomingCall(null);
      updateActiveCall({
        callId: room.callId,
        conversationId: room.conversationId,
        callType: "video",
        hostUserId: room.hostUserId,
        participantIds: [userId],
        isRoom: true,
        audience: room.audience,
      });
      await announce("call:join", {
        callId: room.callId,
        conversationId: room.conversationId,
        hello,
      });
    } catch (error) {
      clearCall();
      setCallError(error instanceof Error ? error.message : "Could not access the camera or join this room.");
    }
  }

  async function acceptCall() {
    const incoming = incomingCallRef.current;
    if (!userId || !incoming || activeCallRef.current || openingRef.current) return;
    setCallError(null);
    try {
      const hello = await prepareMedia(userId, incoming.callType);
      if (!hello) return;
      updateActiveCall({
        ...incoming,
        hostUserId: incoming.callerId,
        participantIds: [userId],
        isRoom: false,
        audience: "invited",
      });
      updateIncomingCall(null);
      await announce("call:join", {
        callId: incoming.callId,
        conversationId: incoming.conversationId,
        hello,
      });
    } catch (error) {
      clearCall();
      setCallError(error instanceof Error ? error.message : "Could not access the microphone or camera.");
    }
  }

  function declineCall() {
    const incoming = incomingCallRef.current;
    if (incoming && openingRef.current) clearCall();
    if (incoming) getSocket().emit("call:decline", { callId: incoming.callId });
    updateIncomingCall(null);
  }

  function endCall() {
    const call = activeCallRef.current;
    if (call) getSocket().emit("call:leave", { callId: call.callId });
    clearCall();
  }

  function toggleMicrophone() {
    const nextMuted = !microphoneMuted;
    localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !nextMuted; });
    setMicrophoneMuted(nextMuted);
    microphoneMutedRef.current = nextMuted;
    const call = activeCallRef.current;
    if (call) getSocket().emit("call:media-state", { callId: call.callId, microphoneMuted: nextMuted });
  }

  function toggleCamera() {
    const nextEnabled = !cameraEnabled;
    localStreamRef.current?.getVideoTracks().forEach((track) => { track.enabled = nextEnabled; });
    setCameraEnabled(nextEnabled);
    cameraEnabledRef.current = nextEnabled;
    const call = activeCallRef.current;
    if (call) getSocket().emit("call:media-state", { callId: call.callId, cameraEnabled: nextEnabled });
  }

  return {
    activeCall,
    incomingCall,
    localStream,
    remoteStreams,
    microphoneMuted,
    remoteMuted,
    remoteCameraOff,
    cameraEnabled,
    callError,
    startCall,
    joinLiveRoom,
    acceptCall,
    declineCall,
    endCall,
    toggleMicrophone,
    toggleCamera,
    clearCallError: () => setCallError(null),
  };
}