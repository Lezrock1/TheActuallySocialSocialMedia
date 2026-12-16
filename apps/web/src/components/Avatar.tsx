import { memo, useState } from "react";
import { mediaUrl } from "../lib/upload.js";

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

// Images are protected from drag/save/long-press (deterrent only; the browser still receives the file).
function Avatar({
  avatarKey,
  username,
  size = 36,
}: {
  avatarKey: string | null;
  username: string;
  size?: number;
}) {
  const [unavailable, setUnavailable] = useState<string | null>(null);
  if (avatarKey && unavailable !== avatarKey) {
    return (
      <img
        ref={(image) => { if (image?.complete && image.naturalWidth > 0) image.dataset.loaded = "1"; }}
        onLoad={(event) => { event.currentTarget.dataset.loaded = "1"; event.currentTarget.dataset.animate = "1"; }}
        key={avatarKey}
        onError={() => setUnavailable(avatarKey)}
        src={mediaUrl(avatarKey)}
        alt={username}
        loading="eager"
        decoding="async"
        fetchPriority="high"
        draggable={false}
        onContextMenu={(event) => event.preventDefault()}
        width={size}
        height={size}
        style={{ width: size, height: size, WebkitTouchCallout: "none" }}
        className="avatar-fade pointer-events-none shrink-0 select-none rounded-full bg-gray-200 object-cover"
      />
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
