import { createPortal } from "react-dom";
import { mediaUrl } from "../lib/upload.js";
import { usePhotoGestures } from "../lib/usePhotoGestures.js";
import DecodedImage from "./DecodedImage.js";

type Photo = { mediaKey: string } | { localUrl: string };
type Props = Photo & { onClose: () => void };

export default function ImageLightbox(props: Props) {
  const { dialog, plane, zoomed, toggleZoom, handlers } = usePhotoGestures(props.onClose);
  const src = "localUrl" in props ? props.localUrl : mediaUrl(props.mediaKey);
  const label = "localUrl" in props ? "Chat photo" : "Photo";

  return createPortal(
    <dialog
      ref={dialog}
      aria-label={label}
      className="photo-viewer lightbox-enter"
      onCancel={props.onClose}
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
        <DecodedImage key={src} src={src} alt={label} className="h-full w-full" />
      </div>
    </dialog>,
    document.body
  );
}
