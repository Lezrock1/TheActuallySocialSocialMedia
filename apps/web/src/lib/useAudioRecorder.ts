import { requestUserMedia } from "./mediaPermissions.js";
import { useCallback, useEffect, useRef, useState } from "react";

export interface AudioRecording {
  blob: Blob;
  durationMs: number;
}

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type));
}

export function isAudioRecordingSupported(): boolean {
  return typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

export function useAudioRecorder({
  maxMs,
  onFinished,
}: {
  maxMs: number;
  onFinished?: (recording: AudioRecording) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const meterRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const starting = useRef(false);
  const startedAtRef = useRef(0);
  const meterTimerRef = useRef(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const mountedRef = useRef(true);

  const teardown = useCallback(() => {
    window.clearInterval(meterTimerRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void audioContextRef.current?.close().catch(() => undefined);
    audioContextRef.current = null;
    recorderRef.current = null;
    setRecording(false);
  }, []);

  // A permission prompt can outlive the chat or the story editor that opened it.
  const cancel = useCallback(() => {
    generation.current++;
    starting.current = false;
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    teardown();
    setError(null);
  }, [teardown]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancel();
    };
  }, [cancel]);

  const start = useCallback(async () => {
    if (starting.current || recorderRef.current) return;
    setError(null);
    if (!isAudioRecordingSupported()) {
      setError("Recording is not supported in this browser.");
      return;
    }
    const request = ++generation.current;
    starting.current = true;
    try {
      const stream = await requestUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (!mountedRef.current || request !== generation.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = () => {
        if (request !== generation.current || recorderRef.current !== recorder) return;
        const durationMs = Date.now() - startedAtRef.current;
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
        teardown();
        if (blob.size > 0) onFinished?.({ blob, durationMs });
      };
      recorderRef.current = recorder;

      const AudioContextClass = window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioContextClass) {
        const context = new AudioContextClass();
        audioContextRef.current = context;
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        context.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        // Updating the meter must not rerender every bubble in a long chat.
        meterTimerRef.current = window.setInterval(() => {
          if (!meterRef.current || document.hidden) return;
          analyser.getByteTimeDomainData(data);
          let peak = 0;
          for (const value of data) peak = Math.max(peak, Math.abs(value - 128));
          meterRef.current.style.setProperty("--voice-level", String(Math.min(1, peak / 64)));
        }, 50);
      }

      startedAtRef.current = Date.now();
      setElapsedMs(0);
      recorder.start(250);
      setRecording(true);
    } catch (caught) {
      if (request !== generation.current) return;
      teardown();
      setError(
        caught instanceof DOMException && caught.name === "NotAllowedError"
          ? "Microphone access is blocked. Allow it for InTouch in your browser or device settings, then try again."
          : caught instanceof DOMException && caught.name === "NotFoundError"
            ? "No microphone was found. You can still send a photo or text."
            : caught instanceof DOMException && caught.name === "NotReadableError"
              ? "The microphone is busy in another app. Close it and try again."
              : "Could not start recording. You can still send a photo or text."
      );
    } finally {
      if (request === generation.current) starting.current = false;
    }
  }, [teardown, onFinished]);

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - startedAtRef.current;
      setElapsedMs(Math.floor(elapsed / 1000) * 1000);
      if (elapsed >= maxMs && recorderRef.current?.state === "recording") {
        recorderRef.current.stop();
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [maxMs, recording]);

  const stop = useCallback(() => {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }, []);

  return { recording, elapsedMs, meterRef, error, start, stop, cancel };
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}
