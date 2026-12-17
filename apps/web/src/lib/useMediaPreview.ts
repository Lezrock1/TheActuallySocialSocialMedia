import { useEffect, useState } from "react";

// The original starts immediately. A separate low-resolution derivative can
// require server-side rendering, so skip it when the original is already here.
// Unframed images still need the preview for their intrinsic dimensions.
export function useMediaPreview(key: string, ready: boolean, immediate = false): boolean {
  const [delayedKey, setDelayedKey] = useState<string>();
  const show = immediate || delayedKey === key;
  useEffect(() => {
    if (show || ready) return;
    const timer = window.setTimeout(() => setDelayedKey(key), 160);
    return () => window.clearTimeout(timer);
  }, [key, ready, show]);
  return show;
}
