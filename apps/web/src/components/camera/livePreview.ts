// A full-size <video> box does not guarantee a full-size camera layer on
// WebKit. Paint the sensor crop into a single, stationary mobile viewfinder.
// Neither a still nor a recording is made from this display-sized buffer.
export function paintLivePreview(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  paint: (context: CanvasRenderingContext2D, width: number, height: number) => void,
) {
  const view = canvas.parentElement!;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) {
    canvas.hidden = true;
    return;
  }
  canvas.hidden = false;
  let active = true;
  let callback: number | undefined;
  let animation = 0;
  let lastFrame = 0;
  let resize = true;
  const draw = () => {
    if (!active || document.hidden || !video.videoWidth || !video.videoHeight || video.readyState < 2) return;
    if (resize) {
      const w = view.clientWidth;
      const h = view.clientHeight;
      if (!w || !h) return;
      const scale = Math.min(window.devicePixelRatio || 1, 1600 / Math.max(w, h));
      const width = Math.round(w * scale);
      const height = Math.round(h * scale);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      resize = false;
    }
    try {
      paint(context, canvas.width, canvas.height);
      canvas.hidden = false;
      lastFrame = performance.now();
    } catch {
      // The sensor can briefly become unreadable while the device rotates.
      // Keep the previous frame, or allow native playback if none was drawn.
      if (!lastFrame) canvas.hidden = true;
    }
  };
  const measure = () => { resize = true; draw(); };
  const observer = new ResizeObserver(measure);
  observer.observe(view);
  video.addEventListener("resize", measure);
  function next() {
    if (!active) return;
    draw();
    callback = video.requestVideoFrameCallback(next);
  }
  // An occluded video can stop producing frame callbacks on some devices.
  // Use one display loop in that case, never both at the same time.
  function fallback(now: number) {
    if (!active) return;
    if (now - lastFrame >= 1000 / 30 - 2) draw();
    animation = requestAnimationFrame(fallback);
  }
  draw();
  let watchdog: number | undefined;
  if (typeof video.requestVideoFrameCallback === "function") {
    callback = video.requestVideoFrameCallback(next);
    watchdog = window.setInterval(() => {
      if (document.hidden || performance.now() - lastFrame < 120) return;
      window.clearInterval(watchdog);
      if (callback !== undefined) video.cancelVideoFrameCallback(callback);
      callback = undefined;
      animation = requestAnimationFrame(fallback);
    }, 120);
  } else {
    animation = requestAnimationFrame(fallback);
  }
  return () => {
    active = false;
    window.clearInterval(watchdog);
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    cancelAnimationFrame(animation);
    observer.disconnect();
    video.removeEventListener("resize", measure);
    canvas.width = canvas.height = 0;
  };
}
