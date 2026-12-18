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

// Never expose a partially painted row of pixels. A cached image can finish
// before React attaches the load handler, so check it on mount as well.
async function revealAvatar(image: HTMLImageElement, animate: boolean) {
  if (!image.complete || !image.naturalWidth || image.dataset.loaded || image.dataset.decoding) return;
  image.dataset.decoding = "1";
  try {
    await image.decode?.();
  } catch {
    // WebKit can reject decode() for a successfully loaded image.
    if (!image.complete || !image.naturalWidth) return;
  }
  if (!image.isConnected) return;
  delete image.dataset.decoding;
  if (animate) image.dataset.animate = "1";
  image.dataset.loaded = "1";
}

function checkCachedAvatar(image: HTMLImageElement | null) {
  if (image) void revealAvatar(image, false);
}

function Avatar({
  avatarKey,
  username,
  size = 36,
  lazy = false,
}: {
  avatarKey: string | null;
  username: string;
  size?: number;
  lazy?: boolean;
}) {
  const [unavailable, setUnavailable] = useState<string | null>(null);
  if (avatarKey && unavailable !== avatarKey) {
    return (
      <span className="avatar-frame pointer-events-none inline-block shrink-0 select-none overflow-hidden rounded-full"
        style={{ width: size, height: size, WebkitTouchCallout: "none" }}>
        <img
          key={avatarKey}
          ref={checkCachedAvatar}
          onLoad={(event) => void revealAvatar(event.currentTarget, true)}
          onError={() => setUnavailable(avatarKey)}
          src={mediaUrl(avatarKey)}
          alt={username}
          loading={lazy ? "lazy" : "eager"}
          decoding="async"
          fetchPriority={lazy ? "auto" : "high"}
          draggable={false}
          onContextMenu={(event) => event.preventDefault()}
          width={size}
          height={size}
          className="avatar-fade block h-full w-full object-cover"
        />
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
