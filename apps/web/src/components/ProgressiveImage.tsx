import { useEffect, useRef, useState } from "react";
import { mediaPreviewUrl, mediaUrl } from "../lib/upload.js";
import { useMediaPreview } from "../lib/useMediaPreview.js";

// Feed media can reserve its space before either image arrives.
export default function ProgressiveImage({ mediaKey, className = "", priority = false, framed = false }: {
  mediaKey: string;
  className?: string;
  priority?: boolean;
  framed?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const fullRef = useRef<HTMLImageElement>(null);
  const preview = useMediaPreview(mediaKey, loaded, !framed || imageFailed);

  useEffect(() => {
    setLoaded(false);
    setPreviewFailed(false);
    setImageFailed(false);
    if (fullRef.current?.complete && fullRef.current.naturalWidth > 0) setLoaded(true);
  }, [mediaKey]);

  if (previewFailed && !framed) {
    return <img draggable={false} src={mediaUrl(mediaKey)} alt="" loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "low"} decoding="async" onLoad={() => setLoaded(true)} className={`${className} w-full object-cover`} />;
  }

  return (
    <div className={`relative overflow-hidden ${framed ? "feed-image-frame" : "bg-gray-100"} ${className}`}>
      {preview && !previewFailed && <img
        draggable={false}
        src={mediaPreviewUrl(mediaKey)}
        alt=""
        aria-hidden="true"
        loading={priority ? "eager" : "lazy"}
        fetchPriority="low"
        decoding="async"
        onError={() => setPreviewFailed(true)}
        className={`block w-full object-cover transition-opacity duration-200 ${framed ? "absolute inset-0 h-full" : "min-h-28 max-h-96"} ${loaded ? "opacity-0" : "scale-105 blur-md opacity-100"}`}
      />}
      <img
        ref={fullRef}
        src={mediaUrl(mediaKey)}
        alt=""
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "low"}
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={() => setImageFailed(true)}
        className={`absolute inset-0 h-full w-full object-cover ${preview ? "transition-opacity duration-150" : ""} ${loaded ? "opacity-100" : "opacity-0"}`}
      />
      {framed && imageFailed && previewFailed && <span className="absolute inset-0 grid place-items-center text-sm text-gray-500">Photo unavailable</span>}
    </div>
  );
}
