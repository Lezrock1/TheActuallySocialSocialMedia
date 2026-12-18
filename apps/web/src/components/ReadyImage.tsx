import { useMemo, type ImgHTMLAttributes } from "react";
import { rememberDecoded, wasDecoded } from "../lib/mediaPreload.js";

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "onLoad"> & {
  src: string;
  fade?: boolean;
  onReady?: () => void;
};

// Keep the real image in layout. Never expose a progressive scan or an
// incomplete row of pixels, including while WebKit is switching tabs.
export default function ReadyImage({ src, fade = true, onReady, className = "", ...props }: Props) {
  // An in-flight preload may finish during this image's decode. Only skip
  // the fade if the picture was already ready when this row first appeared.
  const cached = useMemo(() => wasDecoded(src), [src]);
  async function reveal(image: HTMLImageElement, animate: boolean) {
    if (!image.complete || !image.naturalWidth || image.dataset.loaded || image.dataset.decoding) return;
    image.dataset.decoding = "1";
    try {
      await image.decode?.();
    } catch {
      // Some WebKit releases reject decode() for a successfully loaded image.
      if (!image.complete || !image.naturalWidth) return;
    }
    if (!image.isConnected) return;
    delete image.dataset.decoding;
    if (animate && !cached) image.dataset.animate = "1";
    rememberDecoded(src);
    image.dataset.loaded = "1";
    onReady?.();
  }

  return <img {...props} key={src} src={src} draggable={false} decoding="async"
    ref={(image) => { if (image?.complete) void reveal(image, false); }}
    onLoad={(event) => void reveal(event.currentTarget, fade)}
    className={`ready-image ${className}`} />;
}
