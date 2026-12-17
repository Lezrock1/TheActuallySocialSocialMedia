import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { mediaUrl } from "../lib/upload.js";
import { usePhotoGestures } from "../lib/usePhotoGestures.js";
import DecodedImage from "./DecodedImage.js";

type Photo = { mediaKey: string } | { localUrl: string } | { externalUrl: string; alt: string };
type Preview = { src: string; rect: DOMRect; width: number; height: number };
type Props = Photo & { preview?: Preview; onClose: () => void };

function snapshot(button: HTMLButtonElement): Preview | undefined {
  // A native post can have both a small preview and its full-resolution layer.
  const image = Array.from(button.querySelectorAll("img")).reverse().find((img) => img.complete && img.naturalWidth);
  if (!image) return;
  return { src: image.getAttribute("src") ?? image.src, rect: button.getBoundingClientRect(),
    width: image.naturalWidth, height: image.naturalHeight };
}

export function PhotoButton({ label, className, children, suppressOpen, ...photo }: Photo & {
  label: string;
  className: string;
  children: ReactNode;
  suppressOpen?: boolean;
}) {
  const [viewer, setViewer] = useState<{ preview?: Preview } | null>(null);
  return <>
    <button type="button" className={`photo-trigger ${className}`} aria-label={label} aria-haspopup="dialog"
      onClick={(event) => {
        if (suppressOpen) return;
        // A dialog restores focus when dismissed. Don't leave a focus ring on
        // a tapped photo, but keep the return target for keyboard users.
        if (event.detail > 0) event.currentTarget.blur();
        setViewer({ preview: snapshot(event.currentTarget) });
      }}>
      {children}
    </button>
    {viewer && <ImageLightbox {...photo} preview={viewer.preview} onClose={() => setViewer(null)} />}
  </>;
}

function ImageLightbox(props: Props) {
  const { dialog, plane, zoomed, toggleZoom, handlers } = usePhotoGestures(props.onClose);
  const src = "externalUrl" in props ? props.externalUrl : "localUrl" in props ? props.localUrl : mediaUrl(props.mediaKey);
  const label = "localUrl" in props ? "Chat photo" : "Photo";
  const { preview } = props;
  const entrance = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const layer = plane.current?.firstElementChild;
    if (!layer?.animate || !preview || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const { width, height } = layer.getBoundingClientRect();
    const { rect } = preview;
    if (!rect.width || !rect.height || !width || !height) return;
    // Match the cover crop, then reveal the full image without stretching it.
    // The parent plane stays available for pinch, double-tap and swipe gestures.
    const fit = Math.min(width / preview.width, height / preview.height);
    const scale = Math.max(rect.width / preview.width, rect.height / preview.height) / fit;
    const x = rect.left + (rect.width - width) / 2;
    const y = rect.top + (rect.height - height) / 2;
    const insetX = Math.max(0, (width - rect.width / scale) / 2);
    const insetY = Math.max(0, (height - rect.height / scale) / 2);
    const animation = layer.animate([
      { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`, clipPath: `inset(${insetY}px ${insetX}px)` },
      { transform: "none", clipPath: "inset(0px 0px)" },
    ], { duration: 245, easing: "cubic-bezier(.2,.8,.22,1)" });
    entrance.current = animation;
    return () => { animation.cancel(); entrance.current = null; };
  }, [plane, preview]);

  return createPortal(
    <dialog
      ref={dialog}
      aria-label={label}
      className="photo-viewer lightbox-enter"
      onCancel={props.onClose}
      onPointerDownCapture={() => entrance.current?.cancel()}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onPointerCancel={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (zoomed ? event.key === "-" || event.key === "0" : event.key === "+" || event.key === "=") toggleZoom();
      }}
    >
      <div className="photo-actions">
        <button type="button" className="glass-media-control pressable" aria-label="Close photo" onClick={props.onClose}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
        <button type="button" className="glass-media-control pressable" aria-label={zoomed ? "Zoom out" : "Zoom in"} onClick={() => toggleZoom()}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="7" />
            <path d="m16 16 5 5M7.5 10.5h6" />
            {!zoomed && <path d="M10.5 7.5v6" />}
          </svg>
        </button>
      </div>
      <div ref={plane} className="photo-plane h-full w-full touch-none" {...handlers}>
        <DecodedImage key={src} src={src} previewSrc={preview?.src} alt={"externalUrl" in props ? props.alt : label}
          referrerPolicy={"externalUrl" in props ? "no-referrer" : undefined} className="h-full w-full" />
      </div>
    </dialog>,
    document.body
  );
}
