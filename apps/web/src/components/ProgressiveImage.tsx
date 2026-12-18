import { useEffect, useState } from "react";
import { mediaPreviewUrl, mediaUrl } from "../lib/upload.js";
import { wasDecoded } from "../lib/mediaPreload.js";
import { useMediaPreview } from "../lib/useMediaPreview.js";
import ReadyImage from "./ReadyImage.js";

type PhotoProps = {
  src: string;
  previewSrc: string;
  alt?: string;
  className?: string;
  priority?: boolean;
  kind: "feed" | "inline" | "profile";
  referrerPolicy?: ReferrerPolicy;
  onUnavailable?: () => void;
};

// A keyed pair keeps late decode completions tied to the correct photo.
export function ProgressivePhoto(props: PhotoProps) {
  return <PhotoLayers key={props.src} {...props} />;
}

function PhotoLayers({ src, previewSrc, alt = "", className = "", priority = false, kind,
  referrerPolicy, onUnavailable }: PhotoProps) {
  const [loaded, setLoaded] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const profile = kind === "profile";
  const framed = kind === "feed";
  const [previewImmediately] = useState(() => profile && !wasDecoded(src));
  const preview = useMediaPreview(src, loaded, previewImmediately || imageFailed);
  const unavailable = imageFailed && previewFailed;

  useEffect(() => {
    if (unavailable) onUnavailable?.();
  }, [unavailable, onUnavailable]);

  const container = profile ? "absolute inset-0" : framed ? "feed-image-frame relative" : "relative bg-gray-100";
  const Frame = profile ? "span" : "div";
  const fit = profile || framed ? "absolute inset-0 h-full" : "min-h-28 max-h-96";
  const loading = priority ? "eager" : "lazy";
  return (
    <Frame className={`block overflow-hidden ${container} ${className}`}>
      {preview && !previewFailed && (
        <ReadyImage src={previewSrc} alt={imageFailed ? alt : ""} aria-hidden={!imageFailed || undefined}
          referrerPolicy={referrerPolicy} loading={loading} fetchPriority={profile ? "high" : "low"}
          fade={false} onError={() => setPreviewFailed(true)}
          data-replaced={loaded || undefined}
          className={`block w-full object-cover ${imageFailed ? fit : "photo-preview absolute inset-0 h-full"}`} />
      )}
      {!imageFailed && (
        <ReadyImage src={src} alt={alt} referrerPolicy={referrerPolicy} loading={loading}
          fetchPriority={priority ? "high" : "auto"} fade={preview && !previewFailed}
          onReady={() => setLoaded(true)} onError={() => setImageFailed(true)}
          className={`photo-detail block w-full object-cover ${fit}`} />
      )}
      {unavailable && !onUnavailable && (
        <span className="grid h-full min-h-14 place-items-center text-sm text-gray-500">Photo unavailable</span>
      )}
    </Frame>
  );
}

export default function ProgressiveImage({ mediaKey, className, priority, framed = false }: {
  mediaKey: string;
  className?: string;
  priority?: boolean;
  framed?: boolean;
}) {
  return <ProgressivePhoto src={mediaUrl(mediaKey)} previewSrc={mediaPreviewUrl(mediaKey)}
    className={className} priority={priority} kind={framed ? "feed" : "inline"} />;
}
