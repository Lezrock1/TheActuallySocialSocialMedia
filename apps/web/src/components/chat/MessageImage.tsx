import { recordQualityRetry } from "../../lib/quality.js";
import ImageLightbox from "../ImageLightbox.js";
import { useEffect, useState } from "react";
import type { ImageContent } from "../../lib/messageContent.js";
import { downloadMediaBlob } from "../../lib/upload.js";
import { decryptMediaBlob } from "../../lib/voice.js";

export default function MessageImage({ image, suppressOpen = false }: { image: ImageContent; suppressOpen?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setUrl(null);
    setError(false);
    void downloadMediaBlob(image.mediaKey, controller.signal)
      .then((ciphertext) => decryptMediaBlob(ciphertext, image.key, image.iv, image.mimeType))
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attempt, image.iv, image.key, image.mediaKey, image.mimeType]);

  if (error) return (
    <div role="alert" className="text-sm">
      Could not load photo.
      <button type="button" className="pressable min-h-11 px-2 font-semibold" onClick={() => {
        recordQualityRetry("media");
        setAttempt((value) => value + 1);
      }}>Try again</button>
    </div>
  );
  if (!url) return <span aria-label="Loading encrypted photo" className="skeleton block h-40 w-48 max-w-full rounded-xl" />;

  return (
    <>
      <button type="button" aria-label="Open photo" onClick={() => { if (!suppressOpen) setOpen(true); }} className="mt-1 block max-w-full overflow-hidden rounded-xl">
        <img src={url} alt={image.replyTo ? `Photo reply to @${image.replyTo.senderUsername}` : "Chat photo"} className="max-h-72 max-w-full object-cover" />
      </button>
      {image.replyTo && <p className="mt-1 text-[11px] opacity-70">Selfie reply to @{image.replyTo.senderUsername}</p>}
      {image.caption && <p className="mt-1 whitespace-pre-wrap">{image.caption}</p>}
      {open && <ImageLightbox localUrl={url} onClose={() => setOpen(false)} />}
    </>
  );
}
