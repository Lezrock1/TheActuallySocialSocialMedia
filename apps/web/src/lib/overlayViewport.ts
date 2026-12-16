// The keyboard can resize and pan the visual viewport while the layout viewport stays put.
export function fitOverlayToKeyboard(overlay: HTMLElement | null, onlyWhen?: MediaQueryList) {
  const viewport = window.visualViewport;
  if (!overlay || !viewport) return;
  const reset = () => {
    overlay.removeAttribute("data-keyboard");
    overlay.style.removeProperty("top");
    overlay.style.removeProperty("height");
  };
  const fit = () => {
    const keyboard = (!onlyWhen || onlyWhen.matches) && Math.abs(viewport.scale - 1) < 0.01 &&
      window.innerHeight - viewport.height > 100;
    if (!keyboard) {
      if (overlay.hasAttribute("data-keyboard")) reset();
      return;
    }
    overlay.setAttribute("data-keyboard", "");
    overlay.style.top = `${Math.max(0, viewport.offsetTop)}px`;
    overlay.style.height = `${viewport.height}px`;
  };
  fit();
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  window.addEventListener("resize", fit);
  onlyWhen?.addEventListener("change", fit);
  return () => {
    viewport.removeEventListener("resize", fit);
    viewport.removeEventListener("scroll", fit);
    window.removeEventListener("resize", fit);
    onlyWhen?.removeEventListener("change", fit);
    reset();
  };
}
