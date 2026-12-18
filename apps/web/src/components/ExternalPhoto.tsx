import type { ExternalFeedPost } from "@app/shared";
import { useState } from "react";
import { recordQualityRetry } from "../lib/quality.js";
import { PhotoButton } from "./ImageLightbox.js";
import { ProgressivePhoto } from "./ProgressiveImage.js";
import ReadyImage from "./ReadyImage.js";

// Bluesky puts still images in mediaUrl. A video can have a thumbnail alone.
// Mastodon may also supply a video file in mediaUrl.
export function externalPhotoUrl(item: ExternalFeedPost) {
  if (item.platform === "bluesky") return item.mediaUrl;
  if (item.platform === "mastodon" && item.mediaUrl && /\.(avif|gif|jpe?g|png|webp)(?:[?#]|$)/i.test(item.mediaUrl)) {
    return item.mediaUrl;
  }
  return null;
}

export default function ExternalPhoto({ src, thumbnail, author, className, imageClassName, small = false, priority = false, framed = false }: {
  src: string;
  thumbnail: string | null;
  author: string;
  className: string;
  imageClassName: string;
  small?: boolean;
  priority?: boolean;
  framed?: boolean;
}) {
  const [state, setState] = useState<"preview" | "fallback" | "unavailable">("preview");
  const preview = small && thumbnail ? thumbnail : src;
  const fallback = preview === src ? thumbnail : src;
  if (state === "unavailable") return (
    <button type="button" className={className} aria-label={`Retry photo by @${author}`}
      onClick={() => { recordQualityRetry("media"); setState("preview"); }}>
      <span className={`${imageClassName} grid min-h-14 place-items-center bg-gray-100 text-xs text-gray-500`}>
        {small ? "Retry" : "Photo unavailable. Tap to retry."}
      </span>
    </button>
  );
  return (
    <PhotoButton className={className} label={`Enlarge photo by @${author}`}
      externalUrl={src} alt={`Photo by @${author}`}>
      {framed && !small && thumbnail && thumbnail !== src ? (
        <ProgressivePhoto src={src} previewSrc={thumbnail} priority={priority} referrerPolicy="no-referrer"
          kind="feed" onUnavailable={() => setState("unavailable")} />
      ) : (
        <ReadyImage referrerPolicy="no-referrer" loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"} src={state === "fallback" && fallback ? fallback : preview} alt=""
          onError={() => setState(state === "preview" && fallback && fallback !== preview ? "fallback" : "unavailable")}
          className={imageClassName} />
      )}
    </PhotoButton>
  );
}
