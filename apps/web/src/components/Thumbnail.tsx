import { useState } from "react";
import { mediaUrl, thumbnailUrl } from "../lib/mediaPreload.js";
import ReadyImage from "./ReadyImage.js";

// A missing derivative (old server, unsupported image, busy renderer)
// falls back once to the authenticated original, then to the caller's icon.
export default function Thumbnail({ mediaKey, alt, lazy, instant, onUnavailable }: {
  mediaKey: string;
  alt: string;
  lazy?: boolean;
  instant?: boolean;
  onUnavailable: () => void;
}) {
  const [failed, setFailed] = useState<string>();
  const original = failed === mediaKey;
  return <ReadyImage src={original ? mediaUrl(mediaKey) : thumbnailUrl(mediaKey)}
    alt={alt} loading={lazy ? "lazy" : "eager"} fetchPriority={lazy ? "auto" : "high"}
    fade={!instant} className="block h-full w-full object-cover"
    onError={() => original ? onUnavailable() : setFailed(mediaKey)} />;
}
