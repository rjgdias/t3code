import { builtInWallpaperId } from "@t3tools/shared/themeWallpaper";

import dawn from "./assets/themes/landscape-dawn.webp";
import dawnThumbnail from "./assets/themes/landscape-dawn-thumb.webp";
import dusk from "./assets/themes/landscape-dusk.webp";
import duskThumbnail from "./assets/themes/landscape-dusk-thumb.webp";
import fjord from "./assets/themes/landscape-fjord.webp";
import fjordThumbnail from "./assets/themes/landscape-fjord-thumb.webp";
import rio from "./assets/themes/landscape-rio.webp";
import rioThumbnail from "./assets/themes/landscape-rio-thumb.webp";
import ruins from "./assets/themes/landscape-ruins.webp";
import ruinsThumbnail from "./assets/themes/landscape-ruins-thumb.webp";

const BUILT_IN_WALLPAPERS: Readonly<Record<string, { image: string; thumbnail: string }>> = {
  "landscape-rio": { image: rio, thumbnail: rioThumbnail },
  "landscape-ruins": { image: ruins, thumbnail: ruinsThumbnail },
  "landscape-fjord": { image: fjord, thumbnail: fjordThumbnail },
  "landscape-dusk": { image: dusk, thumbnail: duskThumbnail },
  "landscape-dawn": { image: dawn, thumbnail: dawnThumbnail },
};

export function builtInWallpaperUrl(image: string, size: "image" | "thumbnail"): string | null {
  const id = builtInWallpaperId(image);
  return id === null ? null : (BUILT_IN_WALLPAPERS[id]?.[size] ?? null);
}
