import { recordQualityRetry } from "../lib/quality.js";
import { useEffect, useState } from "react";

export default function DecodedImage({ src, alt, previewSrc, className = "", imageClassName = "object-contain", referrerPolicy, onReady }: {
  src: string;
  alt: string;
  previewSrc?: string;
  className?: string;
  imageClassName?: string;
  referrerPolicy?: ReferrerPolicy;
  onReady?: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ src: string; ready: boolean; failed: boolean } | null>(null);
  const canBustCache = !src.startsWith("blob:") && !src.startsWith("data:");
  const url = attempt && canBustCache ? `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}` : src;

  // Reuse a decoded thumbnail on the first frame, even when the original
  // is still loading. An explicit retry should always make a new attempt.
  const preloaded = previewSrc === src && !attempt;
  const placeholder = previewSrc !== src ? previewSrc : undefined;
  useEffect(() => {
    if (preloaded) return;
    let cancelled = false;
    const image = new Image();
    image.decoding = "async";
    if (referrerPolicy) image.referrerPolicy = referrerPolicy;
    function finish(ready: boolean) {
      if (!cancelled) setResult({ src: url, ready, failed: !ready });
    }
    image.onload = () => {
      if (typeof image.decode !== "function") {
        finish(image.naturalWidth > 0);
        return;
      }
      // Some WebKit versions reject decode() for a loaded object URL.
      void image.decode().catch(() => undefined).then(() => finish(image.naturalWidth > 0));
    };
    image.onerror = () => finish(false);
    image.src = url;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [url, attempt, referrerPolicy, preloaded]);

  const failed = result?.src === url && result.failed;
  const ready = !failed && (preloaded || (result?.src === url && result.ready));
  return (
    <span className={`relative block overflow-hidden ${className}`} aria-busy={!ready && !failed}>
      {ready ? <img key={url} referrerPolicy={referrerPolicy} src={url} alt={alt} draggable={false} onLoad={onReady}
        onError={() => setResult({ src: url, ready: false, failed: true })}
        className={`h-full w-full motion-safe:animate-[page-header-enter_160ms_ease-out] ${imageClassName}`} /> : (
        <span className="absolute inset-0 flex items-center justify-center bg-black/10">
          {placeholder && <img referrerPolicy={referrerPolicy} src={placeholder} alt="" draggable={false}
            className="absolute inset-0 h-full w-full object-contain" />}
          {failed ? <button type="button" aria-label={`Retry ${alt}`} onClick={(event) => {
            event.stopPropagation();
            recordQualityRetry("media");
            setResult(null);
            setAttempt((value) => value + 1);
          }} className="glass-media-control pressable relative z-20 min-h-11 rounded-full px-4 text-sm">Retry</button>
            : !placeholder && <span role="status" aria-label={`Loading ${alt}`} className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent opacity-50" />}
        </span>
      )}
    </span>
  );
}
