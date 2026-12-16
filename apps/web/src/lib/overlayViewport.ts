// iOS can resize and pan the visual viewport without resizing the page behind the keyboard.
export function fitOverlayToKeyboard(overlay: HTMLElement | null) {
  const viewport = window.visualViewport;
  if (!overlay || !viewport) return;
  const fit = () => {
    const keyboard = viewport.scale === 1 && window.innerHeight - viewport.height > 100;
    overlay.toggleAttribute("data-keyboard", keyboard);
    overlay.style.top = keyboard ? `${viewport.offsetTop}px` : "";
    overlay.style.height = keyboard ? `${viewport.height}px` : "";
  };
  fit();
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  return () => {
    viewport.removeEventListener("resize", fit);
    viewport.removeEventListener("scroll", fit);
  };
}
