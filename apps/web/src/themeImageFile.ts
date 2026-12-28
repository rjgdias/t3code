import { translatableError } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react";

import type { ThemeImage } from "./themeImageStore";

export const THEME_IMAGE_MAX_BYTES = 16 * 1024 * 1024;
export const THEME_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";

const MAX_PIXELS = 64_000_000;
const MAX_SIDE = 2560;
const THUMBNAIL_SIDE = 480;
const TARGET_BYTES = 3 * 1024 * 1024;
const MAX_KEPT_BYTES = 6 * 1024 * 1024;
// Smooth scaling on screen can overshoot the measured pixels slightly.
const EXTREME_MARGIN = 6;

export interface PreparedThemeImage extends ThemeImage {
  readonly darkest: string;
  readonly lightest: string;
}

type ImageSize = Readonly<{ width: number; height: number }>;

function jpegSize(view: DataView): ImageSize | null {
  let offset = 2;
  while (offset + 9 < view.byteLength) {
    if (view.getUint8(offset) !== 0xff) return null;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // Start-of-frame markers, without the Huffman, JPG and arithmetic tables in the same range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    }
    offset += 2 + view.getUint16(offset + 2);
  }
  return null;
}

function webpSize(view: DataView, ascii: (offset: number, length: number) => string) {
  const chunk = ascii(12, 4);
  if (chunk === "VP8 ") {
    return {
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    };
  }
  if (chunk === "VP8L") {
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    const uint24 = (offset: number) =>
      view.getUint16(offset, true) | (view.getUint8(offset + 2) << 16);
    return { width: uint24(24) + 1, height: uint24(27) + 1 };
  }
  return null;
}

/** Reads the real format from the bytes; the name and declared type can say anything. */
export function sniffThemeImage(bytes: ArrayBuffer): {
  type: "image/jpeg" | "image/png" | "image/webp";
  size: ImageSize | null;
} | null {
  if (bytes.byteLength < 32) return null;
  const view = new DataView(bytes);
  const ascii = (offset: number, length: number) =>
    String.fromCharCode(...new Uint8Array(bytes, offset, length));
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    return {
      type: "image/png",
      size:
        ascii(12, 4) === "IHDR" ? { width: view.getUint32(16), height: view.getUint32(20) } : null,
    };
  }
  if (view.getUint16(0) === 0xffd8 && view.getUint8(2) === 0xff) {
    return { type: "image/jpeg", size: jpegSize(view) };
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    return { type: "image/webp", size: webpSize(view, ascii) };
  }
  return null;
}

/** Whether the bytes are a single picture. PNGs count as moving, which only costs a re-encode. */
export function isStillThemeImage(bytes: ArrayBuffer): boolean {
  const type = sniffThemeImage(bytes)?.type;
  if (type === "image/jpeg") return true;
  if (type !== "image/webp") return false;
  const view = new DataView(bytes);
  const isExtended = view.getUint32(12) === 0x56503858;
  return !isExtended || (view.getUint8(20) & 0x02) === 0;
}

function drawScaled(source: ImageBitmap, maxSide: number): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw unreadableImage();
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  let smallest: Blob | null = null;
  for (const quality of [0.86, 0.74, 0.6, 0.45]) {
    // Browsers without a WebP encoder answer with a PNG.
    const webp = await toBlob(canvas, "image/webp", quality);
    const blob = webp?.type === "image/webp" ? webp : await toBlob(canvas, "image/jpeg", quality);
    if (blob && (smallest === null || blob.size < smallest.size)) smallest = blob;
    if (smallest !== null && smallest.size <= TARGET_BYTES) break;
  }
  if (smallest === null) throw unreadableImage();
  return smallest;
}

function measureExtremes(canvas: HTMLCanvasElement): { darkest: string; lightest: string } {
  const context = canvas.getContext("2d");
  if (!context) throw unreadableImage();
  const low = [255, 255, 255];
  const high = [0, 0, 0];
  for (let top = 0; top < canvas.height; top += 256) {
    const rows = Math.min(256, canvas.height - top);
    const { data } = context.getImageData(0, top, canvas.width, rows);
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] === 0) continue;
      for (let channel = 0; channel < 3; channel += 1) {
        const value = data[index + channel]!;
        if (value < low[channel]!) low[channel] = value;
        if (value > high[channel]!) high[channel] = value;
      }
    }
  }
  const hex = (channels: ReadonlyArray<number>, margin: number) =>
    `#${channels
      .map((value) =>
        Math.min(255, Math.max(0, value + margin))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  return { darkest: hex(low, -EXTREME_MARGIN), lightest: hex(high, EXTREME_MARGIN) };
}

const unreadableImage = (cause?: unknown) =>
  Object.assign(translatableError(msg("This image could not be read. It may be damaged.")), {
    cause,
  });

async function decode(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob);
  } catch (cause) {
    throw unreadableImage(cause);
  }
}

/**
 * Prepares a still copy of the image, with the first frame of an animated one. `keepEncoding` skips
 * a second lossy pass over an image this app already compressed.
 */
export async function prepareThemeImage(
  file: Blob,
  options?: { keepEncoding?: boolean },
): Promise<PreparedThemeImage> {
  if (file.size > THEME_IMAGE_MAX_BYTES) {
    throw translatableError(msg("The image must be 16 MB or smaller."));
  }
  const bytes = await file.arrayBuffer();
  const format = sniffThemeImage(bytes);
  if (format === null) {
    throw translatableError(msg("Choose a JPEG, PNG, or WebP image."));
  }
  if (format.size === null || format.size.width === 0 || format.size.height === 0) {
    throw unreadableImage();
  }
  if (format.size.width * format.size.height > MAX_PIXELS) {
    throw translatableError(msg("This image has too many pixels. Use one of up to 64 megapixels."));
  }

  const source = await decode(new Blob([bytes], { type: format.type }));
  const canvas = drawScaled(source, MAX_SIDE);
  const thumbnailCanvas = drawScaled(source, THUMBNAIL_SIDE);
  const original = new Blob([bytes], { type: format.type });
  const fits = Math.max(source.width, source.height) <= MAX_SIDE && original.size <= MAX_KEPT_BYTES;
  source.close();
  const blob =
    options?.keepEncoding && fits && isStillThemeImage(bytes) ? original : await encode(canvas);
  const thumbnail = await encode(thumbnailCanvas);
  // Measured after compression, which can push pixels past the original ones.
  const encoded = await decode(blob);
  const extremes = measureExtremes(drawScaled(encoded, MAX_SIDE));
  encoded.close();
  return { blob, thumbnail, ...extremes };
}
