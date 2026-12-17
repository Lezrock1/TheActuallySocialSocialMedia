import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  isVideoRecordingSupported,
  MAX_CAMERA_VIDEO_MS,
  MIN_CAMERA_VIDEO_MS,
  pickVideoMimeType,
  videoFileExtension,
} from "../../lib/video.js";
import { formatDuration } from "../../lib/useAudioRecorder.js";
import { requestUserMedia } from "../../lib/mediaPermissions.js";
import CameraPreparing from "./CameraPreparing.js";
import { paintLivePreview } from "./livePreview.js";

type CameraFailure = "denied" | "unavailable" | "unsupported" | "error";
type FacingMode = "environment" | "user";
type TimerSeconds = 0 | 3 | 10;

interface TrackCapabilities {
  torch?: boolean;
  zoom?: { min: number; max: number; step?: number };
}

const TIMERS: TimerSeconds[] = [0, 3, 10];
// Used when the camera has no hardware zoom (front cameras, iOS Safari).
const DIGITAL_ZOOM_RANGE = { min: 1, max: 5 };

function playPreview(video: HTMLVideoElement, stream: MediaStream) {
  // A fast stream can arrive before WebKit has laid out the newly mounted
  // video. Resolve its box once before attaching, or play() can stall at 0×0.
  video.getBoundingClientRect();
  video.srcObject = stream;
  return video.play();
}

// The sensor and the visible, object-cover preview rarely have the same aspect
// ratio. Fit to the viewfinder so no pixels outside it are shared.
function visibleFrame(video: HTMLVideoElement, zoom = 1) {
  const view = video.parentElement!;
  const scale = Math.max(view.clientWidth / video.videoWidth, view.clientHeight / video.videoHeight) * zoom;
  return { width: view.clientWidth / scale, height: view.clientHeight / scale };
}

function IconButton({
  label,
  onClick,
  active = false,
  disabled = false,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={`pressable flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-40 ${active ? "bg-white text-black" : "glass-media-control"}`}
    >
      {children}
    </button>
  );
}

const iconProps = {
  "aria-hidden": true,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className: "h-[22px] w-[22px]",
};

function FailurePanel({
  failure,
  onRetry,
  onPickFile,
}: {
  failure: CameraFailure;
  onRetry: () => void;
  onPickFile: () => void;
}) {
  const copy = {
    denied: {
      title: "Camera access is off",
      text: "Allow camera access for InTouch in your browser’s site settings, then try again.",
    },
    unavailable: { title: "No camera found", text: "This device has no camera available right now. You can still pick a photo." },
    unsupported: { title: "Camera unavailable here", text: "Your browser blocks the camera on this page. Pick a photo instead." },
    error: { title: "The camera could not start", text: "Another app might be using it. Close it and try again." },
  }[failure];
  return (
    <div className="camera-unavailable absolute inset-0 flex flex-col items-center gap-3 overflow-y-auto px-6 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white/10 text-white">
        <svg {...iconProps} className="h-8 w-8">
          <path d="M3 3l18 18M9.5 5h5L16 7h3a2 2 0 0 1 2 2v8M5 7H4a1 1 0 0 0-1 1v10a2 2 0 0 0 2 2h13" />
          <path d="M10 10a3.5 3.5 0 0 0 4 5" />
        </svg>
      </span>
      <h3 className="text-[1.3125rem] font-semibold tracking-tight text-white">{copy.title}</h3>
      <p className="max-w-xs text-sm leading-6 text-white/70">{copy.text}</p>
      <div className="mt-2 flex w-full max-w-[17rem] flex-col gap-2">
        {failure !== "unsupported" && (
          <button type="button" onClick={onRetry} className="pressable min-h-12 rounded-2xl bg-white px-5 text-[0.9375rem] font-semibold text-black">
            Try again
          </button>
        )}
        <button type="button" onClick={onPickFile} className="pressable min-h-12 rounded-2xl bg-white/10 px-5 text-[0.9375rem] font-semibold text-white">
          Choose a photo
        </button>
      </div>
    </div>
  );
}

export default function CameraCapture({
  onCaptured,
  onClose,
  onPickFile,
}: {
  onCaptured: (file: File) => void;
  onClose: () => void;
  onPickFile: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const secondaryVideoRef = useRef<HTMLVideoElement>(null);
  const [dual, setDual] = useState(false);
  const [swapped, setSwapped] = useState(false);
  const dualRef = useRef(false);
  const swappedRef = useRef(false);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pointerStartsRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  const [facing, setFacing] = useState<FacingMode>("environment");
  const [nonce, setNonce] = useState(0);
  const [failure, setFailure] = useState<CameraFailure | null>(null);
  const [readyPreview, setReadyPreview] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<TrackCapabilities>({});
  const [torchOn, setTorchOn] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [timer, setTimer] = useState<TimerSeconds>(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [flashKey, setFlashKey] = useState(0);
  const [focusPoint, setFocusPoint] = useState<{ x: number; y: number; key: number } | null>(null);
  const [flipTurns, setFlipTurns] = useState(0);
  const [useUltraWide, setUseUltraWide] = useState(false);
  const [ultraWideAvailable, setUltraWideAvailable] = useState(false);
  const ultraWideIdRef = useRef<string | null>(null);
  const facingRef = useRef<FacingMode>("environment");
  const [recording, setRecording] = useState(false);
  const [recordMs, setRecordMs] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const holdActiveRef = useRef(false);
  const photoPending = useRef(false);
  const recordStartRef = useRef(0);
  const stopDrawingRef = useRef<(() => void) | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const zoomRef = useRef(1);
  const digitalZoomRef = useRef(true);
  const shutterDragRef = useRef<{ id: number; y: number; zoom: number } | null>(null);
  facingRef.current = facing;
  zoomRef.current = zoom;
  digitalZoomRef.current = !capabilities.zoom;
  dualRef.current = dual;
  swappedRef.current = swapped;

  // WebKit can paint a replacement camera stream at a fraction of its size
  // on a reused video element (WebKit 259364, comment 18). Give each stream
  // its own surface. Zoom and swapping two live views keep their streams.
  const previewKey = `${facing}-${useUltraWide}-${dual}-${nonce}`;
  const ready = readyPreview === previewKey;
  const coverRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const [mobilePreview] = useState(() => navigator.maxTouchPoints > 0 || matchMedia("(pointer: coarse)").matches);
  const [switching, setSwitching] = useState(false);

  const clearCover = useCallback(() => {
    const cover = coverRef.current;
    if (cover) cover.width = cover.height = 0;
    setSwitching(false);
  }, []);

  useLayoutEffect(() => {
    const cover = coverRef.current;
    if (!switching || !cover) return;
    if (!ready) {
      // A stalled permission prompt must not look like a live preview.
      const timeout = window.setTimeout(clearCover, 1500);
      return () => window.clearTimeout(timeout);
    }
    const video = videoRef.current!;
    let fade: Animation | undefined;
    function reveal() {
      if (!cover || !cover.width || document.hidden) return;
      if (!cover.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        clearCover();
        return;
      }
      fade = cover.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 100, easing: "ease-out", fill: "forwards",
      });
      fade.onfinish = clearCover;
    }
    // The incoming layer is already opaque. Wait for a frame to reach the
    // compositor. A covered video can stop delivering callbacks on WebKit.
    const frame = video.requestVideoFrameCallback?.(() => {
      window.clearTimeout(fallback);
      reveal();
    });
    const fallback = window.setTimeout(() => {
      if (frame !== undefined) video.cancelVideoFrameCallback(frame);
      reveal();
    }, frame === undefined ? 0 : 100);
    return () => {
      window.clearTimeout(fallback);
      if (frame !== undefined) video.cancelVideoFrameCallback(frame);
      if (fade) { fade.onfinish = null; fade.cancel(); }
    };
  }, [ready, switching, previewKey, clearCover]);

  useEffect(() => {
    const video = videoRef.current;
    const secondVideo = secondaryVideoRef.current;
    let cancelled = document.hidden;
    let stream: MediaStream | null = null;
    let secondaryStream: MediaStream | null = null;

    function stop() {
      secondaryStream?.getTracks().forEach((track) => track.stop());
      secondaryStream = null;
      if (secondVideo) secondVideo.srcObject = null;
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      trackRef.current = null;
      if (video) video.srcObject = null;
    }

    async function start() {
      if (cancelled || !video) return;
      setFailure(null);
      setReadyPreview(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        clearCover();
        setFailure("unsupported");
        return;
      }
      try {
        const next = await requestUserMedia({
          video: {
            ...(facing === "environment" && useUltraWide && ultraWideIdRef.current
              ? { deviceId: { exact: ultraWideIdRef.current } }
              : { facingMode: { ideal: facing } }),
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (cancelled || document.hidden) {
          next.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = next;
        const playback = playPreview(video, next);
        // Optional lens discovery must never block the first frame.
        if (facing === "environment" && navigator.mediaDevices.enumerateDevices) {
          void navigator.mediaDevices.enumerateDevices().then((devices) => {
            if (cancelled || stream !== next) return;
            const wide = devices.find((device) =>
              device.kind === "videoinput" &&
              /ultra[\s-]?wide|wide[\s-]?angle|0\.5/i.test(device.label) &&
              !/front|user|selfie|facetime/i.test(device.label)
            );
            ultraWideIdRef.current = wide?.deviceId || null;
            setUltraWideAvailable(!!wide?.deviceId);
          }).catch(() => undefined);
        }
        const track = next.getVideoTracks()[0];
        trackRef.current = track;
        const caps = (track.getCapabilities?.() ?? {}) as TrackCapabilities;
        setCapabilities({ torch: !!caps.torch, zoom: caps.zoom });
        setTorchOn(false);
        setZoom(1);
        // Start preview and restore hardware zoom in parallel. Some Android
        // tracks retain the previous zoom. Reapplying 1× can restart a sensor.
        const currentZoom = (track.getSettings?.() as { zoom?: number } | undefined)?.zoom;
        const resetZoom = caps.zoom && currentZoom !== 1
          ? track.applyConstraints({ advanced: [{ zoom: 1 } as MediaTrackConstraintSet] }).catch(() => undefined)
          : undefined;
        await Promise.all([playback, resetZoom]);
        if (cancelled || document.hidden || stream !== next) return;
        if (dual && secondVideo && !cancelled && !document.hidden) {
          try {
            const secondary = await requestUserMedia({
              video: { facingMode: { exact: facing === "environment" ? "user" : "environment" }, width: { ideal: 720 }, height: { ideal: 960 } },
              audio: false,
            });
            if (cancelled || document.hidden || stream !== next) {
              secondary.getTracks().forEach((cameraTrack) => cameraTrack.stop());
              return;
            }
            secondaryStream = secondary;
            const secondTrack = secondary.getVideoTracks()[0];
            const primaryDevice = track.getSettings().deviceId;
            if (!secondTrack || (primaryDevice && primaryDevice === secondTrack.getSettings().deviceId)) {
              throw new Error("Second camera unavailable");
            }
            await playPreview(secondVideo, secondary);
            if (cancelled || document.hidden) return;
            if (track.muted || track.readyState !== "live" || secondTrack.muted) throw new Error("Concurrent cameras unavailable");
            const unavailable = () => {
              if (cancelled || document.hidden) return;
              setNotice("This device or browser cannot use both cameras at once.");
              setDual(false);
            };
            track.addEventListener("mute", unavailable);
            track.addEventListener("ended", unavailable);
            secondTrack.addEventListener("mute", unavailable);
            secondTrack.addEventListener("ended", unavailable);
          } catch {
            if (cancelled || document.hidden) return;
            setNotice("This device or browser cannot use both cameras at once.");
            setDual(false);
            return;
          }
        }
        if (!cancelled && !document.hidden && stream === next) setReadyPreview(previewKey);
      } catch (error) {
        // Detaching a video can reject its pending play() after the next lens starts.
        if (cancelled) return;
        clearCover();
        stop();
        if (document.hidden) return;
        const name = error instanceof DOMException ? error.name : "";
        setFailure(
          name === "NotAllowedError" || name === "SecurityError"
            ? "denied"
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "unavailable"
              : "error"
        );
      }
    }

    function onVisibility() {
      if (document.hidden) {
        cancelled = true;
        if (previewRef.current) previewRef.current.width = previewRef.current.height = 0;
        clearCover();
        cancelShutter();
        setCountdown(null);
        stop();
        setReadyPreview(null);
      } else if (cancelled) {
        // Resume on new video elements, just like a physical lens change.
        setNonce((value) => value + 1);
      }
    }

    void start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [previewKey, facing, useUltraWide, dual, clearCover]);

  const applyAdvanced = useCallback(async (constraint: Record<string, unknown>) => {
    try {
      const track = trackRef.current;
      if (!track) return false;
      await track.applyConstraints({ advanced: [constraint as MediaTrackConstraintSet] });
      return trackRef.current === track;
    } catch {
      return false;
    }
  }, []);

  async function toggleTorch() {
    const next = !torchOn;
    if (await applyAdvanced({ torch: next })) setTorchOn(next);
  }

  async function setZoomLevel(value: number) {
    if (dualRef.current) return;
    const range = capabilities.zoom ?? DIGITAL_ZOOM_RANGE;
    const clamped = Math.min(range.max, Math.max(range.min, value));
    if (!capabilities.zoom) {
      setZoom(clamped);
      return;
    }
    if (await applyAdvanced({ zoom: clamped })) setZoom(clamped);
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !ready || (event.target as HTMLElement).closest("button, input, select, textarea, a")) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pointerStartsRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (event.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
    if (pointersRef.current.size === 2) {
      pointerStartsRef.current.clear();
      lastTapRef.current = null;
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), zoom };
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      void setZoomLevel(pinchRef.current.zoom * (distance / pinchRef.current.distance));
    }
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const wasSingle = pointersRef.current.size === 1 && !pinchRef.current;
    const start = pointerStartsRef.current.get(event.pointerId);
    pointersRef.current.delete(event.pointerId);
    pointerStartsRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (event.type !== "pointerup") {
      lastTapRef.current = null;
      return;
    }
    // A tap focuses at that point and a second quick tap flips the camera.
    if (wasSingle && start && Math.hypot(start.x - event.clientX, start.y - event.clientY) < 8) {
      const now = Date.now();
      const previous = lastTapRef.current;
      if (previous && now - previous.time < 320 && Math.hypot(previous.x - event.clientX, previous.y - event.clientY) < 48) {
        lastTapRef.current = null;
        setFocusPoint(null);
        flipCamera();
        return;
      }
      lastTapRef.current = { time: now, x: event.clientX, y: event.clientY };
      const rect = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      setFocusPoint({ x, y, key: Date.now() });
      const video = videoRef.current;
      if (!video?.videoWidth || (dual && swapped)) return;
      const frame = visibleFrame(video, digitalZoomRef.current ? Math.max(1, zoomRef.current) : 1);
      const u = 0.5 + (x / rect.width - 0.5) * frame.width / video.videoWidth;
      const v = 0.5 + (y / rect.height - 0.5) * frame.height / video.videoHeight;
      void applyAdvanced({
        focusMode: "single-shot",
        pointsOfInterest: [{ x: facing === "user" ? 1 - u : u, y: v }],
      });
    }
  }

  function holdPreview() {
    const cover = coverRef.current;
    const source = dual && swapped ? secondaryVideoRef.current : videoRef.current;
    if (!ready || !cover || !source?.videoWidth || source.readyState < 2 || document.hidden) return;
    setFocusPoint(null);
    const { clientWidth: width, clientHeight: height } = cover;
    if (!width || !height) return;
    // Keep only a display-sized copy of the outgoing crop. The recorder and
    // shutter still read the live videos exclusively.
    const scale = Math.min(1, 720 / Math.max(width, height));
    try {
      const context = cover.getContext("2d");
      if (!context) return;
      cover.width = Math.max(1, Math.round(width * scale));
      cover.height = Math.max(1, Math.round(height * scale));
      drawFrame(context, cover.width, cover.height);
      setSwitching(true);
    } catch {
      clearCover();
    }
  }

  function flipCamera() {
    navigator.vibrate?.(10);
    setFlipTurns((turns) => turns + 1);
    if (dual) {
      setSwapped((value) => !value);
      return;
    }
    holdPreview();
    setUseUltraWide(false);
    setFacing((mode) => (mode === "environment" ? "user" : "environment"));
  }

  function drawFrame(context: CanvasRenderingContext2D, width: number, height: number, includeInset = true) {
    const primary = videoRef.current;
    const secondary = secondaryVideoRef.current;
    const main = dualRef.current && swappedRef.current ? secondary : primary;
    const inset = swappedRef.current ? primary : secondary;
    const mainFacing = dualRef.current && swappedRef.current
      ? facingRef.current === "environment" ? "user" : "environment"
      : facingRef.current;
    function paint(source: HTMLVideoElement, x: number, y: number, targetWidth: number, targetHeight: number, mirror: boolean, crop = 1) {
      if (!source.videoWidth || source.readyState < 2) return;
      const scale = Math.max(targetWidth / source.videoWidth, targetHeight / source.videoHeight) * crop;
      context.save();
      try {
        context.beginPath();
        context.rect(x, y, targetWidth, targetHeight);
        context.clip();
        context.translate(x + (mirror ? targetWidth : 0), y);
        if (mirror) context.scale(-1, 1);
        context.drawImage(source, (targetWidth - source.videoWidth * scale) / 2, (targetHeight - source.videoHeight * scale) / 2,
          source.videoWidth * scale, source.videoHeight * scale);
      } finally {
        context.restore();
      }
    }
    if (main) paint(main, 0, 0, width, height, mainFacing === "user", !dualRef.current && digitalZoomRef.current ? Math.max(1, zoomRef.current) : 1);
    if (includeInset && dualRef.current && inset) {
      const insetWidth = Math.min(width * 0.28, height * 0.42 * 0.75);
      const insetHeight = insetWidth / 0.75;
      const left = width * 0.96 - insetWidth;
      // On phones the shutter sits over the picture. Keep the saved
      // inset in the same position the user saw above those controls.
      const viewHeight = inset.parentElement?.clientHeight;
      const top = viewHeight && inset.offsetHeight ? height * inset.offsetTop / viewHeight : height * 0.84 - insetHeight;
      context.save();
      context.beginPath();
      context.roundRect(left, top, insetWidth, insetHeight, Math.min(8, insetWidth * 0.08));
      context.clip();
      paint(inset, left, top, insetWidth, insetHeight, mainFacing !== "user");
      context.restore();
    }
  }
  const drawFrameRef = useRef(drawFrame);
  drawFrameRef.current = drawFrame;

  useLayoutEffect(() => {
    const canvas = previewRef.current;
    const source = dual && swapped ? secondaryVideoRef.current : videoRef.current;
    if (!ready || !canvas || !source) return;
    // The small picture-in-picture video stays above the main preview.
    return paintLivePreview(canvas, source, (context, w, h) => drawFrameRef.current(context, w, h, false));
  }, [ready, previewKey, dual, swapped]);

  const takePhoto = useCallback(() => {
    const video = dualRef.current && swappedRef.current ? secondaryVideoRef.current : videoRef.current;
    if (!video || !video.videoWidth || photoPending.current || recorderRef.current) return;
    const canvas = document.createElement("canvas");
    const crop = !dualRef.current && digitalZoomRef.current ? Math.max(1, zoomRef.current) : 1;
    const frame = visibleFrame(video, crop);
    canvas.width = Math.max(1, Math.round(frame.width));
    canvas.height = Math.max(1, Math.round(frame.height));
    const context = canvas.getContext("2d");
    if (!context) return;
    drawFrameRef.current(context, canvas.width, canvas.height);
    setFlashKey((key) => key + 1);
    navigator.vibrate?.(15);
    photoPending.current = true;
    canvas.toBlob((blob) => {
      canvas.width = canvas.height = 0;
      if (!photoPending.current) return;
      photoPending.current = false;
      if (blob) onCaptured(new File([blob], "camera-snap.jpg", { type: "image/jpeg" }));
      else setNotice("Could not save this photo. Tap to try again.");
    }, "image/jpeg", 0.92);
  }, [onCaptured]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown === 0) {
      setCountdown(null);
      takePhoto();
      return;
    }
    const timeout = window.setTimeout(() => setCountdown((value) => (value === null ? null : value - 1)), 1000);
    return () => window.clearTimeout(timeout);
  }, [countdown, takePhoto]);

  function onShutter() {
    if (!ready) return;
    if (countdown !== null) {
      setCountdown(null);
      return;
    }
    if (timer > 0) setCountdown(timer);
    else takePhoto();
  }

  const stopRecording = useCallback(() => {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }, []);

  async function startRecording() {
    const video = videoRef.current;
    const press = shutterDragRef.current;
    const mimeType = pickVideoMimeType();
    setNotice(null);
    if (!video || video.videoWidth === 0 || !isVideoRecordingSupported() || !mimeType) {
      setNotice("Video recording isn't supported in this browser.");
      return;
    }
    // The microphone is only requested once the user actually starts a video.
    let audio: MediaStream | null = null;
    try {
      audio = await requestUserMedia({ audio: true });
    } catch {
      if (shutterDragRef.current === press) setNotice("Recording without sound – microphone access is off.");
    }
    if (!press || press !== shutterDragRef.current || document.hidden || !video.videoWidth || recorderRef.current) {
      audio?.getTracks().forEach((track) => track.stop());
      return;
    }
    audioStreamRef.current = audio;

    // Recording from a canvas keeps the clip going when the camera is flipped mid-recording.
    const main = dualRef.current && swappedRef.current ? secondaryVideoRef.current ?? video : video;
    const sensor = visibleFrame(main);
    const ratio = Math.min(1, 1280 / Math.max(sensor.width, sensor.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.round(sensor.width * ratio / 2) * 2);
    canvas.height = Math.max(2, Math.round(sensor.height * ratio / 2) * 2);
    const context = canvas.getContext("2d");
    if (!context || typeof canvas.captureStream !== "function") {
      audio?.getTracks().forEach((track) => track.stop());
      setNotice("Video recording isn't supported in this browser.");
      return;
    }
    const fps = 30;
    let frame = 0;
    let nextDraw = 0;
    const draw = (now: number) => {
      // Avoid drawing 60–120 full-size frames a second for a 30 fps recording.
      if (now >= nextDraw - 1) {
        drawFrameRef.current(context, canvas.width, canvas.height);
        nextDraw = Math.max(nextDraw + 1000 / fps, now + 500 / fps);
      }
      frame = requestAnimationFrame(draw);
    };
    const canvasStream = canvas.captureStream(fps);
    draw(performance.now());
    const stopDrawing = () => {
      cancelAnimationFrame(frame);
      canvasStream.getTracks().forEach((track) => track.stop());
    };
    stopDrawingRef.current = stopDrawing;

    const combined = new MediaStream([...canvasStream.getVideoTracks(), ...(audio?.getAudioTracks() ?? [])]);
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 2_500_000 });
      recorder.start(250);
    } catch {
      stopDrawing();
      audio?.getTracks().forEach((track) => track.stop());
      setNotice("Could not start video recording.");
      return;
    }
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      stopDrawing();
      stopDrawingRef.current = null;
      audioStreamRef.current?.getTracks().forEach((track) => track.stop());
      audioStreamRef.current = null;
      recorderRef.current = null;
      setRecording(false);
      const duration = Date.now() - recordStartRef.current;
      if (duration < MIN_CAMERA_VIDEO_MS || chunks.length === 0) {
        setNotice("Hold the button a bit longer to record a video.");
        return;
      }
      onCaptured(new File(chunks, `camera-video.${videoFileExtension(mimeType)}`, { type: mimeType.split(";")[0] }));
    };
    recorderRef.current = recorder;
    recordStartRef.current = Date.now();
    setRecordMs(0);
    setRecording(true);
    navigator.vibrate?.(20);
  }

  function clearHoldTimer() {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }

  function onShutterPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = shutterDragRef.current;
    if (!drag || drag.id !== event.pointerId || !holdActiveRef.current) return;
    // Sliding the finger up while recording zooms in, down zooms out.
    void setZoomLevel(drag.zoom * Math.exp((drag.y - event.clientY) / 220));
  }

  function onShutterPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!ready || event.button !== 0 || shutterDragRef.current || recorderRef.current || photoPending.current) return;
    shutterDragRef.current = { id: event.pointerId, y: event.clientY, zoom: zoomRef.current };
    if (event.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
    if (countdown !== null) return;
    holdActiveRef.current = false;
    clearHoldTimer();
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      holdActiveRef.current = true;
      void startRecording();
    }, 350);
  }

  function cancelShutter() {
    shutterDragRef.current = null;
    clearHoldTimer();
    holdActiveRef.current = false;
    stopRecording();
  }

  function onShutterPointerEnd(event: ReactPointerEvent<HTMLButtonElement>) {
    if (shutterDragRef.current?.id !== event.pointerId) return;
    const photo = event.type === "pointerup" && !holdActiveRef.current;
    cancelShutter();
    if (photo) onShutter();
  }

  useEffect(() => {
    if (!recording) return;
    const interval = window.setInterval(() => {
      const elapsed = Date.now() - recordStartRef.current;
      setRecordMs(Math.min(elapsed, MAX_CAMERA_VIDEO_MS));
      if (elapsed >= MAX_CAMERA_VIDEO_MS) stopRecording();
    }, 100);
    return () => window.clearInterval(interval);
  }, [recording, stopRecording]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  useEffect(() => () => {
    shutterDragRef.current = null;
    photoPending.current = false;
    clearHoldTimer();
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.onstop = null;
      if (recorder.state === "recording") recorder.stop();
    }
    audioStreamRef.current?.getTracks().forEach((track) => track.stop());
    stopDrawingRef.current?.();
  }, []);

  const zoomRange = capabilities.zoom ?? DIGITAL_ZOOM_RANGE;
  const canZoom = zoomRange.max > zoomRange.min;
  const twoX = Math.min(2, zoomRange.max);
  const digitalZoom = !capabilities.zoom;
  // 0.5x comes from a separate ultra-wide lens or, on some Android phones, from zoom values below 1.
  const hardwareWide = !!capabilities.zoom && capabilities.zoom.min < 0.95;
  const wideAvailable = facing === "environment" && (ultraWideAvailable || hardwareWide);
  const onWideLens = useUltraWide || (hardwareWide && zoom < 0.75);

  function selectLens(value: number) {
    if (value < 1) {
      if (hardwareWide && !useUltraWide) void setZoomLevel(Math.max(capabilities.zoom!.min, value));
      else if (!useUltraWide) { holdPreview(); setUseUltraWide(true); }
      return;
    }
    // Leaving the ultra-wide lens restarts the main camera at 1x.
    if (useUltraWide) {
      holdPreview();
      setUseUltraWide(false);
      return;
    }
    void setZoomLevel(value);
  }
  const lensChips = [...(wideAvailable ? [0.5] : []), 1, twoX].filter((value, index, list) => list.indexOf(value) === index);

  return (
    <div className="camera-capture absolute inset-0 flex flex-col bg-black" data-mobile={mobilePreview && !failure || undefined}>
      <div
        className={`camera-viewfinder relative min-h-0 min-w-0 flex-1 overflow-hidden [container-type:size] ${failure ? "" : "touch-none"}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <video
          key={previewKey}
          ref={videoRef}
          aria-label="Camera preview"
          autoPlay
          muted
          playsInline
          className={`object-cover ${switching ? "" : "transition-opacity duration-150"} ${dual && swapped ? "absolute bottom-[16%] right-[4%] z-10 aspect-[3/4] w-[min(28cqw,31.5cqh)] rounded-xl border border-white/70 shadow-lg" : "absolute inset-0 h-full w-full"} ${ready || switching ? "opacity-100" : "opacity-0"}`}
          style={{ transform: `${facing === "user" ? "scaleX(-1) " : ""}scale(${!dual && digitalZoom ? Math.max(1, zoom) : 1})` }}
        />
        {dual && <>
          <video key={`secondary-${previewKey}`} ref={secondaryVideoRef} aria-label="Second camera preview" autoPlay muted playsInline
            className={`absolute object-cover ${switching ? "" : "transition-opacity duration-150"} ${swapped ? "inset-0 h-full w-full" : "bottom-[16%] right-[4%] z-10 aspect-[3/4] w-[min(28cqw,31.5cqh)] rounded-xl border border-white/70 shadow-lg"} ${ready || switching ? "opacity-100" : "opacity-0"}`}
            style={{ transform: facing === "environment" ? "scaleX(-1)" : undefined }} />
          <button type="button" aria-label="Swap dual camera views" title="Swap camera views" disabled={!ready}
            onClick={flipCamera} className="absolute bottom-[16%] right-[4%] z-20 aspect-[3/4] w-[min(28cqw,31.5cqh)] rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-white" />
        </>}
        {mobilePreview && <canvas ref={previewRef} width={0} height={0} aria-hidden="true"
          className="camera-live-preview pointer-events-none absolute inset-0 h-full w-full bg-black object-cover" />}
        <canvas ref={coverRef} width={0} height={0} aria-hidden="true"
          className="camera-cover pointer-events-none absolute inset-0 h-full w-full object-cover"
          data-active={switching || undefined} />
        {failure && <FailurePanel failure={failure} onRetry={() => setNonce((value) => value + 1)} onPickFile={onPickFile} />}

        {focusPoint && (
          <span
            key={focusPoint.key}
            style={{ left: focusPoint.x - 36, top: focusPoint.y - 36 }}
            className="focus-ring-pulse pointer-events-none absolute h-[72px] w-[72px] rounded-full border-2 border-yellow-300"
          />
        )}
        {flashKey > 0 && <div key={flashKey} className="shutter-flash pointer-events-none absolute inset-0 bg-white" />}
        {recording && (
          <div className="pointer-events-none absolute inset-x-0 top-[max(1rem,env(safe-area-inset-top))] flex justify-center">
            <span className="flex items-center gap-2 rounded-full bg-red-600 px-3.5 py-1.5 text-sm font-semibold tabular-nums text-white shadow-lg">
              <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
              {formatDuration(recordMs)}
            </span>
          </div>
        )}
        {notice && (
          <p role="status" className="camera-notice pointer-events-none absolute inset-x-6 bottom-20 rounded-2xl bg-black/65 px-4 py-2.5 text-center text-xs leading-5 text-white backdrop-blur-md">
            {notice}
          </p>
        )}
        {countdown !== null && countdown > 0 && (
          <div key={countdown} className="countdown-pop pointer-events-none absolute inset-0 flex items-center justify-center text-[8rem] font-bold text-white drop-shadow-lg">
            {countdown}
          </div>
        )}

        <div className="camera-top-controls absolute inset-x-0 top-0 flex items-start justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <IconButton label="Close camera" onClick={onClose} disabled={recording}>
            <svg {...iconProps}><path d="M6 6l12 12M18 6 6 18" /></svg>
          </IconButton>
          <div className={`flex flex-col items-center gap-2 ${recording || failure ? "invisible" : ""}`}>
            <IconButton label="Dual camera" active={dual} disabled={!ready || countdown !== null} onClick={() => {
              holdPreview();
              setUseUltraWide(false);
              setSwapped(false);
              setZoom(1);
              setDual((value) => !value);
            }}>
              <svg {...iconProps}><rect x="3" y="4" width="18" height="16" rx="3" /><rect x="13" y="11" width="6" height="7" rx="1" /></svg>
            </IconButton>
            {capabilities.torch && (
              <IconButton label={torchOn ? "Turn flash off" : "Turn flash on"} onClick={() => void toggleTorch()} active={torchOn}>
                <svg {...iconProps}><path d="M13 3 5 13h6l-1 8 8-10h-6l1-8Z" /></svg>
              </IconButton>
            )}
            <button
              type="button"
              onClick={() => setTimer((value) => TIMERS[(TIMERS.indexOf(value) + 1) % TIMERS.length])}
              aria-label={timer ? `Timer ${timer} seconds` : "Timer off"}
              className={`pressable flex h-11 min-w-11 items-center justify-center gap-1 rounded-full px-3 text-xs font-semibold ${timer ? "bg-white text-black" : "glass-media-control"}`}
            >
              <svg {...iconProps} className="h-[18px] w-[18px]"><circle cx="12" cy="13" r="7.5" /><path d="M12 9.5V13l2.5 1.5M9.5 3h5" /></svg>
              {timer ? `${timer}s` : null}
            </button>
          </div>
        </div>

        {canZoom && (ready || switching) && !dual && (
          <div className="camera-lens-controls absolute inset-x-0 bottom-4 flex justify-center">
            <div className="camera-lenses flex items-center rounded-full bg-black/50 px-0.5 backdrop-blur-md">
              {lensChips.map((value) => {
                const selected = value < 1
                  ? onWideLens
                  : !onWideLens && Math.abs(zoom - value) < 0.15;
                return (
                  <button
                    key={value}
                    type="button"
                    disabled={!ready}
                    onClick={() => selectLens(value)}
                    aria-label={value < 1 ? "Ultra-wide" : `${value}x zoom`}
                    aria-pressed={selected}
                    className="pressable grid h-11 min-w-11 place-items-center rounded-full text-xs font-semibold tabular-nums"
                  >
                    <span>{selected && (value >= 1 || hardwareWide) ? Number(zoom.toFixed(1)) : value}×</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {!failure && <footer className="capture-footer px-8 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3">
        <p className="mb-3 text-center text-[11px] font-medium tracking-wide text-white/60" aria-live="polite">
          {recording ? "Release to finish · Slide up to zoom" : isVideoRecordingSupported() ? "Tap for photo · Hold for video · Pinch to zoom" : "Tap for photo · Pinch to zoom"}
        </p>
        <div className="capture-buttons flex items-center justify-between">
          <button
            type="button"
            onClick={onPickFile}
            disabled={recording}
            aria-label="Choose from photo library"
            className="glass-media-control pressable flex h-12 w-12 items-center justify-center rounded-2xl disabled:opacity-30"
          >
            <svg {...iconProps}><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4.5 3.5 3L15.5 13 20 17" /></svg>
          </button>
          <button
            type="button"
            onPointerDown={onShutterPointerDown}
            onPointerUp={onShutterPointerEnd}
            onPointerCancel={onShutterPointerEnd}
            onLostPointerCapture={onShutterPointerEnd}
            onPointerMove={onShutterPointerMove}
            onContextMenu={(event) => event.preventDefault()}
            onClick={(event) => { if (event.detail === 0) onShutter(); }}
            disabled={!ready && !recording}
            aria-label={countdown !== null ? "Cancel timer" : recording ? "Recording video" : "Take photo, or hold to record video"}
            style={{ WebkitTouchCallout: "none" }}
            className={`group relative flex h-[5rem] w-[5rem] touch-none select-none items-center justify-center rounded-full border-4 transition-transform ${switching ? "" : "disabled:opacity-40"} ${recording ? "scale-110 border-transparent" : "border-white active:scale-95"}`}
          >
            {recording && (
              <svg aria-hidden="true" viewBox="0 0 100 100" className="pointer-events-none absolute -inset-1 h-[calc(100%+8px)] w-[calc(100%+8px)] -rotate-90">
                <circle cx="50" cy="50" r="46" fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="6" />
                <circle
                  cx="50"
                  cy="50"
                  r="46"
                  fill="none"
                  stroke="#ef4444"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={2 * Math.PI * 46}
                  strokeDashoffset={2 * Math.PI * 46 * (1 - recordMs / MAX_CAMERA_VIDEO_MS)}
                />
              </svg>
            )}
            <span
              className={`flex h-[3.7rem] w-[3.7rem] items-center justify-center transition-[transform,background-color,border-radius] duration-150 ${
                recording
                  ? "scale-[.48] rounded-xl bg-red-500"
                  : `rounded-full group-active:scale-[.87] ${countdown !== null ? "bg-fuchsia-500 text-white" : "shutter-core"}`
              }`}
            >
              {countdown !== null && <span className="text-xl font-bold">✕</span>}
            </span>
          </button>
          <button
            type="button"
            onClick={flipCamera}
            aria-label={`Switch to ${facing === "environment" ? "front" : "rear"} camera`}
            className="glass-media-control pressable flex h-12 w-12 items-center justify-center rounded-full"
          >
            <svg {...iconProps} style={{ transform: `rotate(${flipTurns * 180}deg)`, transition: "transform 230ms var(--ease-arrive)" }}>
              <path d="M20 8a8 8 0 0 0-14-2L4 8M4 4v4h4M4 16a8 8 0 0 0 14 2l2-2M20 20v-4h-4" />
            </svg>
          </button>
        </div>
      </footer>}
      {!ready && !switching && !failure && <CameraPreparing />}
    </div>
  );
}
