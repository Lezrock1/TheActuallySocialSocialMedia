import { useEffect, useState } from "react";
import { recordQualityRetry } from "../../lib/quality.js";
import AudioPlayer from "../AudioPlayer.js";
import { decryptAudioBlob } from "../../lib/voice.js";
import { downloadMediaBlob } from "../../lib/upload.js";
import type { VoiceContent } from "../../lib/messageContent.js";

// Fetches and decrypts a voice message on first play, then keeps the object URL.
export default function VoiceMessage({
  voice,
  tone,
}: {
  voice: VoiceContent;
  tone: "light" | "dark";
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    let url: string | undefined;
    setError(null);
    void (async () => {
      try {
        const ciphertext = await downloadMediaBlob(voice.mediaKey, controller.signal);
        const audio = await decryptAudioBlob(ciphertext, voice.key, voice.iv, ciphertext.type || "audio/webm");
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(audio);
        setSrc(url);
      } catch {
        if (!controller.signal.aborted) {
          setError("Could not play");
          setRequested(false);
        }
      }
    })();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [requested, voice.iv, voice.key, voice.mediaKey]);

  return (
    <AudioPlayer
      src={src}
      durationMs={voice.durationMs}
      peaks={voice.peaks}
      tone={tone}
      autoPlay={requested}
      loading={requested && !src}
      error={error}
      onRequestLoad={() => {
        if (error) recordQualityRetry("media");
        setRequested(true);
      }}
    />
  );
}
