import { measureQualityRequest } from "./quality.js";
import { apiFetch } from "./api.js";

export { preloadMediaKeys, preloadMediaUrl } from "./mediaPreload.js";

export interface MediaUploadInfo {
  key: string;
  compressed: boolean;
  originalSize: number;
  storedSize: number;
}

const nativeImages = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const nativeVideos = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const MB = 1024 * 1024;
const maxMediaSize = 50 * MB;
const maxRawVideoSize = 500 * MB;
// AES-GCM adds a 128-bit tag. Encrypted bytes cannot be transcoded on the server.
const maxSnapSize = maxMediaSize - 16;
export const unreadablePhoto = "This photo can’t be opened here. Choose a JPEG, PNG or WebP photo.";

export function cameraMediaIssue(file: File, snap: boolean) {
  if (!file.size) return "This file is empty. Choose a different photo or video.";
  if (file.type.startsWith("video/")) {
    if (!nativeVideos.has(file.type)) return "Choose an MP4, MOV or WebM video.";
    if (snap && file.size > maxSnapSize) return "Choose a shorter video. Encrypted Snaps must be under 50 MB.";
    if (file.size > maxRawVideoSize) return "Choose a video of 500 MB or less.";
  } else {
    if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return unreadablePhoto;
    if (file.size > (snap ? maxSnapSize : maxMediaSize) && file.type === "image/gif") return "Choose a GIF under 50 MB.";
  }
  return null;
}

export async function resizeImageForUpload(file: File, maxDimension = 2048): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  if (file.type === "image/svg+xml") throw new Error(unreadablePhoto);
  const supported = nativeImages.has(file.type);
  const source = URL.createObjectURL(file);
  const img = new Image();
  try {
    img.src = source;
    await img.decode().catch(() => undefined);
    const largestSide = Math.max(img.naturalWidth, img.naturalHeight);
    if (!largestSide) throw new Error(unreadablePhoto);
    if (supported && largestSide <= maxDimension) return file;

    // Photos from the device library can be HEIF or AVIF even for small files.
    // Convert locally when the browser can read them, before encrypting any Snap.
    const scale = Math.min(1, maxDimension / largestSide);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    try {
      const context = canvas.getContext("2d");
      if (!context) throw new Error(unreadablePhoto);
      context.drawImage(img, 0, 0, canvas.width, canvas.height);
      const type = ["image/png", "image/webp", "image/avif"].includes(file.type) ? "image/png" : "image/jpeg";
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.88));
      if (!blob) throw new Error(unreadablePhoto);
      if (supported && blob.size >= file.size) return file;
      return new File([blob], type === "image/png" ? "photo.png" : "photo.jpg", { type, lastModified: file.lastModified });
    } finally {
      canvas.width = canvas.height = 0;
    }
  } catch {
    // A failed optimisation must never pass an unsupported format to the API.
    if (supported && img.naturalWidth > 0) return file;
    throw new Error(unreadablePhoto);
  } finally {
    URL.revokeObjectURL(source);
  }
}

export async function prepareSnap(file: File) {
  const issue = cameraMediaIssue(file, true);
  if (issue) throw new Error(issue);
  const prepared = await resizeImageForUpload(file);
  if (prepared.size > maxSnapSize) throw new Error("Choose a smaller photo. Encrypted Snaps must be under 50 MB.");
  return prepared;
}

export async function uploadMediaWithInfo(
  file: File,
  options: { resize?: boolean } = {}
): Promise<MediaUploadInfo> {
  const preparedFile = options.resize === false ? file : await resizeImageForUpload(file);
  if (preparedFile.type.startsWith("image/") && preparedFile.size > maxMediaSize) {
    throw new Error("Choose a photo of 50 MB or less.");
  }
  if (preparedFile.type.startsWith("video/")) {
    const issue = cameraMediaIssue(preparedFile, false);
    if (issue) throw new Error(issue);
  }
  const form = new FormData();
  form.append("file", preparedFile);
  return measureQualityRequest("upload", async (received) => {
    const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:4000";
    const res = await fetch(`${API_BASE}/media`, {
      method: "POST",
      credentials: "include",
      body: form,
    });
    received(res);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (res.status === 401) throw new Error("Sign in again to upload this file.");
      if (res.status === 429) throw new Error("Too many uploads. Wait a moment and try again.");
      if (typeof body?.error === "string" && body.error.length > 0) throw new Error(body.error);
      if (res.status === 413) throw new Error("This file is too large. Choose a smaller file.");
      throw new Error("Upload failed. Check your connection and try again.");
    }
    return (await res.json()) as MediaUploadInfo;
  });
}

export async function uploadMedia(file: File, options: { resize?: boolean } = {}): Promise<string> {
  return (await uploadMediaWithInfo(file, options)).key;
}

export function mediaUrl(key: string): string {
  const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:4000";
  return `${API_BASE}/media/${key}`;
}

// Tiny blurred stand-in that arrives long before the full image.
export function mediaPreviewUrl(key: string): string {
  return `${mediaUrl(key)}?preview=1`;
}

// First frame of a video.
export function mediaPosterUrl(key: string): string {
  return `${mediaUrl(key)}?poster=1`;
}

export async function downloadMediaObjectUrl(key: string): Promise<string> {
  return URL.createObjectURL(await downloadMediaBlob(key));
}

export async function downloadMediaBlob(key: string, signal?: AbortSignal): Promise<Blob> {
  return measureQualityRequest("media", async (received) => {
    const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:4000";
    const res = await fetch(`${API_BASE}/media/${key}`, {
      credentials: "include",
      signal,
    });
    received(res);
    if (!res.ok) {
      throw new Error("Media could not be loaded");
    }
    return await res.blob();
  });
}

export { apiFetch };
