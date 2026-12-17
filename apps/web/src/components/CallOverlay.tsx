import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { PublicUser } from "@app/shared";
import type { ActiveCall, CallType, IncomingCall } from "../lib/useWebRtcCall.js";
import Avatar from "./Avatar.js";

function MediaTile({
  user,
  stream,
  showVideo,
  muted,
  micMuted,
  mirrored = false,
}: {
  user: PublicUser | null;
  stream: MediaStream | null;
  showVideo: boolean;
  muted: boolean;
  micMuted: boolean;
  mirrored?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoVisible = showVideo && !!stream?.getVideoTracks().some((track) => track.enabled);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
    if (audioRef.current) {
      audioRef.current.srcObject = stream;
      if (stream) void audioRef.current.play().catch(() => undefined);
    }
    return () => {
      if (videoRef.current) videoRef.current.srcObject = null;
      if (audioRef.current) audioRef.current.srcObject = null;
    };
    // The <video> element is remounted when the camera is switched back on, so it needs the stream again.
  }, [stream, videoVisible]);

  return (
    <div className="relative flex aspect-video min-h-36 items-center justify-center overflow-hidden rounded-lg bg-gray-900">
      <audio ref={audioRef} autoPlay muted={muted} className="hidden" />
      {videoVisible ? (
        <video ref={videoRef} aria-label={mirrored ? "Your camera preview" : "Participant camera"} autoPlay playsInline muted className="h-full w-full object-cover" style={{ transform: mirrored ? "scaleX(-1)" : undefined }} />
      ) : (
        <Avatar avatarKey={user?.avatarKey ?? null} username={user?.username ?? "Call"} size={64} />
      )}
      <span className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/70 to-transparent px-3 pb-2 pt-5 text-xs font-medium text-white">
        {micMuted && (
          <span role="img" aria-label="Muted" title="Muted" className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-red-600 text-white shadow">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-3 w-3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.9-.8M5 11a7 7 0 0 0 11.2 5.6M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18" />
            </svg>
          </span>
        )}
        <span className="min-w-0 truncate">{user?.displayName || (user ? `@${user.username}` : "You")}</span>
        {micMuted && <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-red-300">Muted</span>}
      </span>
    </div>
  );
}

export default function CallOverlay({
  incomingCall,
  activeCall,
  currentUserId,
  users,
  localStream,
  remoteStreams,
  microphoneMuted,
  remoteMuted = {},
  remoteCameraOff = {},
  cameraEnabled,
  error,
  onAccept,
  onDecline,
  onEnd,
  onToggleMicrophone,
  onToggleCamera,
  onClearError,
}: {
  incomingCall: IncomingCall | null;
  activeCall: ActiveCall | null;
  currentUserId: string;
  users: PublicUser[];
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  microphoneMuted: boolean;
  remoteMuted?: Record<string, boolean>;
  remoteCameraOff?: Record<string, boolean>;
  cameraEnabled: boolean;
  error: string | null;
  onAccept: () => void;
  onDecline: () => void;
  onEnd: () => void;
  onToggleMicrophone: () => void;
  onToggleCamera: () => void;
  onClearError: () => void;
}) {
  if (!incomingCall && !activeCall && !error) return null;
  const callType: CallType = activeCall?.callType ?? incomingCall?.callType ?? "audio";
  const caller = incomingCall ? users.find((person) => person.id === incomingCall.callerId) : null;
  const callUsers = activeCall?.participantIds ?? [];
  const remoteUserIds = callUsers.filter((id) => id !== currentUserId);
  const ready = remoteUserIds.length > 0 && remoteUserIds.every((id) => remoteStreams[id]);
  const remoteTileIds = [...new Set([...remoteUserIds, ...Object.keys(remoteStreams)])];

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 px-4 py-6">
      {incomingCall && !activeCall ? (
        <section role="dialog" aria-modal="true" aria-label="Incoming call" className="w-full max-w-sm rounded-xl bg-white p-5 text-center shadow-2xl">
          <p className="text-xs font-semibold uppercase text-gray-500">Incoming {callType} call</p>
          <div className="my-5 flex flex-col items-center gap-3">
            <Avatar avatarKey={caller?.avatarKey ?? null} username={caller?.username ?? "?"} size={72} />
            <h2 className="text-lg font-semibold text-gray-900">
              {caller?.displayName || `@${caller?.username ?? "Someone"}`}
            </h2>
          </div>
          {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={onDecline} className="min-h-11 flex-1 rounded-lg border border-gray-200 px-3 text-sm font-semibold text-gray-700 hover:bg-gray-50">Decline</button>
            <button type="button" onClick={onAccept} className="min-h-11 flex-1 rounded-lg bg-green-600 px-3 text-sm font-semibold text-white hover:bg-green-700">Answer</button>
          </div>
        </section>
      ) : activeCall ? (
        <section role="dialog" aria-modal="true" aria-label={`${callType} call`} className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
          <header className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-gray-900">
                {activeCall?.isRoom ? "Live room" : callType === "video" ? "Video call" : "Audio call"}
              </h2>
              <p className="flex items-center gap-1 text-xs text-gray-500">
                {ready ? (
                  <>
                    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.5">
                      <rect x="3" y="7" width="10" height="7.5" rx="2" />
                      <path d="M5 7V5a3 3 0 0 1 6 0v2" />
                    </svg>
                    End-to-end encrypted · {remoteUserIds.length + 1} participants
                  </>
                ) : remoteUserIds.length ? "Securing call…" : "Calling..."}
              </p>
            </div>
            <button type="button" onClick={onEnd} aria-label="End call" className="flex h-9 w-9 items-center justify-center rounded-full text-xl text-gray-500 hover:bg-gray-100">×</button>
          </header>
          <div className="grid min-h-0 flex-1 auto-rows-fr grid-cols-1 gap-2 overflow-y-auto bg-gray-950 p-3 sm:grid-cols-2">
            <MediaTile
              user={users.find((person) => person.id === currentUserId) ?? null}
              stream={localStream}
              showVideo={callType === "video" && cameraEnabled}
              muted
              micMuted={microphoneMuted}
              mirrored
            />
            {remoteTileIds.map((id) => (
              <MediaTile
                key={id}
                user={users.find((person) => person.id === id) ?? null}
                stream={remoteStreams[id] ?? null}
                showVideo={callType === "video" && remoteCameraOff[id] !== true}
                muted={false}
                micMuted={remoteMuted[id] === true}
              />
            ))}
          </div>
          <footer className="flex items-center justify-center gap-3 border-t border-gray-100 px-4 py-3">
            <button type="button" onClick={onToggleMicrophone} aria-pressed={!microphoneMuted} className="min-h-10 rounded-lg border border-gray-200 px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50">
              {microphoneMuted ? "Unmute" : "Mute"}
            </button>
            {callType === "video" && (
              <button type="button" onClick={onToggleCamera} aria-pressed={cameraEnabled} className="min-h-10 rounded-lg border border-gray-200 px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50">
                {cameraEnabled ? "Camera off" : "Camera on"}
              </button>
            )}
            <button type="button" onClick={onEnd} className="min-h-10 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white hover:bg-red-700">End call</button>
          </footer>
          {error && (
            <button type="button" onClick={onClearError} className="border-t border-amber-200 bg-amber-50 px-3 py-2 text-left text-xs text-amber-900">
              {error} · Dismiss
            </button>
          )}
        </section>
      ) : (
        <section role="alertdialog" aria-modal="true" className="w-full max-w-sm rounded-xl bg-white p-5 shadow-2xl">
          <h2 className="text-sm font-semibold text-gray-900">Call unavailable</h2>
          <p className="mt-2 text-sm text-gray-600">{error}</p>
          <button type="button" onClick={onClearError} className="mt-4 min-h-10 w-full rounded-lg bg-black px-3 text-sm font-semibold text-white">Close</button>
        </section>
      )}
    </div>,
    document.body
  );
}