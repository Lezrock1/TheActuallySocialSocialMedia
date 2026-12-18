import { memo, useState } from "react";
import { mediaUrl, thumbnailUrl } from "../lib/mediaPreload.js";
import { ProgressivePhoto } from "./ProgressiveImage.js";
import Thumbnail from "./Thumbnail.js";

// Initials keep the same contrast and color across every surface, including image failures.
const swatches = [
  ["#dceaff", "#214d83"], ["#f6e1d7", "#7d3e2e"], ["#eee5fd", "#5a3b8f"],
  ["#d7f0e5", "#1a5e48"], ["#fce5ef", "#8c315a"], ["#f7ebc7", "#71500b"],
];

function initialsPalette(username: string) {
  let index = 0;
  for (const letter of username.toLowerCase()) index = (index * 31 + letter.charCodeAt(0)) >>> 0;
  return swatches[index % swatches.length];
}

function Avatar({
  avatarKey,
  username,
  size = 36,
  lazy = false,
  instant = false,
}: {
  avatarKey: string | null;
  username: string;
  size?: number;
  lazy?: boolean;
  instant?: boolean;
}) {
  const [unavailable, setUnavailable] = useState<string | null>(null);
  if (avatarKey && unavailable !== avatarKey) {
    const onUnavailable = () => setUnavailable(avatarKey);
    return (
      <span className="avatar-frame pointer-events-none relative inline-block shrink-0 select-none overflow-hidden rounded-full"
        style={{ width: size, height: size, WebkitTouchCallout: "none" }}>
        {size > 72 ? (
          <ProgressivePhoto src={mediaUrl(avatarKey)} previewSrc={thumbnailUrl(avatarKey)}
            kind="profile" alt={username} priority onUnavailable={onUnavailable} />
        ) : (
          <Thumbnail mediaKey={avatarKey} alt={username} lazy={lazy} instant={instant} onUnavailable={onUnavailable} />
        )}
      </span>
    );
  }
  const [backgroundColor, color] = initialsPalette(username);
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, backgroundColor, color, fontSize: Math.max(10, Math.round(size * 0.37)) }}
      className="inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold tracking-tight"
    >
      {Array.from(username).slice(0, 2).join("").toUpperCase()}
    </span>
  );
}

export default memo(Avatar);
