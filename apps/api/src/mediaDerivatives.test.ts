import { Readable } from "node:stream";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getMediaDerivative } from "./mediaDerivatives.js";
import { getMedia } from "./storage.js";

vi.mock("./storage.js", () => ({ getMedia: vi.fn() }));
const fetchObject = vi.mocked(getMedia);
const stored = (bytes: Buffer, contentType = "image/png") => ({
  body: Readable.from([bytes]), contentType, contentLength: bytes.length,
});

describe("private photo derivatives", () => {
  beforeEach(() => { fetchObject.mockReset(); });

  it("uses the central square, orients it like the original and strips metadata", async () => {
    // Both side strips should be cropped. EXIF orientation 6 turns the
    // two middle panels into a red upper half and blue lower half.
    const panel = (background: string, left: number) => ({
      input: { create: { width: 120, height: 240, channels: 3 as const, background } }, left, top: 0,
    });
    const input = await sharp({ create: { width: 480, height: 240, channels: 3, background: "green" } })
      .composite([panel("red", 120), panel("blue", 240)])
      .withMetadata({ orientation: 6 }).jpeg().toBuffer();
    fetchObject.mockResolvedValueOnce(stored(input, "image/jpeg"));
    const thumbnail = await getMediaDerivative("rotated", "thumbnail");
    const result = sharp(thumbnail!);
    const metadata = await result.metadata();
    expect(metadata).toMatchObject({ width: 160, height: 160, format: "webp" });
    expect(metadata.exif).toBeUndefined();
    const pixels = await result.raw().toBuffer();
    expect(pixels[3 * (160 * 5 + 80)]).toBeGreaterThan(220);
    expect(pixels[3 * (160 * 154 + 80) + 2]).toBeGreaterThan(220);
  });

  it("keeps transparency and never mixes the feed preview with the thumbnail", async () => {
    const input = await sharp({ create: { width: 24, height: 48, channels: 4, background: "#99ff0080" } }).png().toBuffer();
    fetchObject.mockImplementation(async () => stored(input));
    const [thumb, preview] = await Promise.all([
      getMediaDerivative("alpha", "thumbnail"), getMediaDerivative("alpha", "preview"),
    ]);
    expect(await sharp(thumb!).metadata()).toMatchObject({ width: 160, height: 160, hasAlpha: true });
    expect(await sharp(preview!).metadata()).toMatchObject({ width: 16, height: 32, format: "jpeg" });
    expect(await getMediaDerivative("alpha", "thumbnail")).toBe(thumb);
    expect(fetchObject).toHaveBeenCalledTimes(2);
  });

  it("coalesces repeated requests and serves a full first inbox during a cold burst", async () => {
    const input = await sharp({ create: { width: 300, height: 230, channels: 3, background: "#0864ad" } }).webp().toBuffer();
    let active = 0;
    let peak = 0;
    fetchObject.mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active--;
      return stored(input, "image/webp");
    });
    const results = await Promise.all(Array.from({ length: 36 }, (_, i) =>
      getMediaDerivative("inbox-" + (i % 12), "thumbnail")));
    expect(results.every((result) => result && result.length > 0)).toBe(true);
    expect(fetchObject).toHaveBeenCalledTimes(12);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("does not render non-images and permits a retry after failures", async () => {
    const valid = await sharp({ create: { width: 80, height: 80, channels: 3, background: "blue" } }).gif().toBuffer();
    fetchObject.mockResolvedValueOnce(stored(valid, "video/mp4"))
      .mockResolvedValueOnce(stored(Buffer.from("not an image")))
      .mockResolvedValueOnce(stored(Buffer.from("GIF89a")))
      .mockRejectedValueOnce(new Error("storage busy"))
      .mockResolvedValueOnce(stored(valid, "image/gif"));
    for (let i = 0; i < 4; i++) expect(await getMediaDerivative("retry", "thumbnail")).toBeNull();
    const result = await getMediaDerivative("retry", "thumbnail");
    expect(await sharp(result!).metadata()).toMatchObject({ width: 160, height: 160, format: "webp" });
  });
});
