import { createWriteStream } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";
import { getMedia } from "./storage.js";
import { run } from "./videoCompression.js";

export type MediaDerivativeKind = "thumbnail" | "preview" | "poster";

const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_CONCURRENT_JOBS = 3;
const MAX_WAITING_JOBS = 64;
const waiting: Array<() => void> = [];
const cache = new Map<string, Buffer>();
const inflight = new Map<string, Promise<Buffer | null>>();
let cacheBytes = 0;
let activeJobs = 0;

function remember(cacheKey: string, buffer: Buffer): void {
  cache.set(cacheKey, buffer);
  cacheBytes += buffer.byteLength;
  for (const [oldKey, value] of cache) {
    if (cacheBytes <= MAX_CACHE_BYTES) break;
    cache.delete(oldKey);
    cacheBytes -= value.byteLength;
  }
}

// An upload can declare an image MIME type without containing an image
// (e.g. encrypted media). Only hand the supported raster formats to libvips.
async function isRaster(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(12);
    await file.read(header);
    return header.readUIntBE(0, 3) === 0xffd8ff
      || header.toString("hex", 0, 8) === "89504e470d0a1a0a"
      || ["GIF87a", "GIF89a"].includes(header.toString("latin1", 0, 6))
      || (header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8) === "WEBP");
  } finally {
    await file.close();
  }
}

async function render(key: string, kind: MediaDerivativeKind): Promise<Buffer | null> {
  const media = await getMedia(key);
  if (!media) return null;
  const expectedPrefix = kind === "poster" ? "video/" : "image/";
  if (!media.contentType.startsWith(expectedPrefix)) {
    media.body.resume();
    return null;
  }
  const directory = await mkdtemp(join(tmpdir(), "intouch-derivative-"));
  try {
    const inputPath = join(directory, "input");
    await pipeline(media.body, createWriteStream(inputPath));
    if (kind !== "poster") {
      if (!await isRaster(inputPath)) return null;
      // Match object-fit: cover after applying camera orientation. The
      // original keeps its aspect ratio and animation in the full viewer.
      const image = sharp(inputPath, { limitInputPixels: 50_000_000 })
        .autoOrient().timeout({ seconds: 5 });
      if (kind === "thumbnail") {
        return await image.resize(160, 160, { fit: "cover", position: "centre" })
          .webp({ quality: 82, effort: 3 }).toBuffer();
      }
      return await image.resize(32, 32, { fit: "inside" }).jpeg({ quality: 48 }).toBuffer();
    }
    const outputPath = join(directory, "output.jpg");
    await run("ffmpeg", [
      "-nostdin", "-y",
      "-i", inputPath,
      "-frames:v", "1",
      "-vf", "scale='min(960,iw)':-2",
      "-q:v", "5",
      outputPath,
    ], 20_000);
    return await readFile(outputPath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Reserve a slot before opening the object stream. A cold inbox often
// requests a dozen photos at once, all of which should get a small image.
async function scheduledRender(key: string, kind: MediaDerivativeKind): Promise<Buffer | null> {
  if (activeJobs < MAX_CONCURRENT_JOBS) activeJobs++;
  else {
    if (waiting.length >= MAX_WAITING_JOBS) return null;
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await render(key, kind);
  } catch {
    return null;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else activeJobs--;
  }
}

export async function getMediaDerivative(key: string, kind: MediaDerivativeKind): Promise<Buffer | null> {
  const cacheKey = `${kind}:${key}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    cache.delete(cacheKey);
    cache.set(cacheKey, cached);
    return cached;
  }
  const pending = inflight.get(cacheKey);
  if (pending) return pending;
  const job = scheduledRender(key, kind)
    .then((buffer) => {
      if (buffer) remember(cacheKey, buffer);
      return buffer;
    })
    .finally(() => inflight.delete(cacheKey));
  inflight.set(cacheKey, job);
  return job;
}
