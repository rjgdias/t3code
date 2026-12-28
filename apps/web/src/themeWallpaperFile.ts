import { translatableError } from "@t3tools/client-runtime/errors";
import { isRecord } from "@t3tools/shared/themeFile";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import {
  builtInWallpaperId,
  EMBEDDED_WALLPAPER_IMAGE,
  storedWallpaperId,
} from "@t3tools/shared/themeWallpaper";
import { msg } from "gt-react";

import { prepareThemeImage } from "./themeImageFile";
import { holdThemeImage, readThemeImage } from "./themeImageStore";
import { serializeThemeFile } from "./themePalette";

const DATA_URL = /^data:image\/(?:jpeg|png|webp);base64,/;

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(blob);
  });
}

/** `missingImage` is true when the theme's image is gone from this device and could not be added. */
export async function exportThemeFile(
  theme: ThemeDefinition,
): Promise<{ contents: string; missingImage: boolean }> {
  const id = theme.wallpaper ? storedWallpaperId(theme.wallpaper.image) : null;
  if (id === null) return { contents: serializeThemeFile(theme), missingImage: false };
  const image = await readThemeImage(id);
  return image === null
    ? { contents: serializeThemeFile(theme), missingImage: true }
    : { contents: serializeThemeFile(theme, await toDataUrl(image.blob)), missingImage: false };
}

/** Takes the image out of a theme file, so its megabytes never reach the JSON editor. */
export function splitWallpaperData(source: string): { json: string; data: string | null } {
  if (!source.includes('"wallpaperData"')) return { json: source, data: null };
  try {
    const value: unknown = JSON.parse(source);
    if (!isRecord(value) || typeof value.wallpaperData !== "string") {
      return { json: source, data: null };
    }
    const { wallpaperData, ...file } = value;
    return { json: `${JSON.stringify(file, null, 2)}\n`, data: wallpaperData as string };
  } catch {
    return { json: source, data: null };
  }
}

function decodeDataUrl(data: string): Blob | null {
  const prefix = DATA_URL.exec(data)?.[0];
  if (!prefix) return null;
  try {
    const binary = atob(data.slice(prefix.length));
    return new Blob([Uint8Array.from(binary, (character) => character.charCodeAt(0))]);
  } catch {
    return null;
  }
}

/** Holds the image that came in a theme file. Ids from another device's storage mean nothing here. */
export async function importThemeWallpaper(
  theme: ThemeDefinition,
  data: string | null,
): Promise<ThemeDefinition> {
  const { wallpaper, ...rest } = theme;
  if (!wallpaper || builtInWallpaperId(wallpaper.image) !== null) return theme;
  if (wallpaper.image !== EMBEDDED_WALLPAPER_IMAGE) return rest;
  const blob = data === null ? null : decodeDataUrl(data);
  if (blob === null) {
    throw translatableError(msg("This theme file is missing its background image."));
  }
  const { darkest, lightest, ...image } = await prepareThemeImage(blob, { keepEncoding: true });
  return {
    ...rest,
    wallpaper: { ...wallpaper, image: holdThemeImage(image), darkest, lightest },
  };
}
