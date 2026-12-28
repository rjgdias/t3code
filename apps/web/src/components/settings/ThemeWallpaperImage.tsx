import { storedWallpaperId } from "@t3tools/shared/themeWallpaper";
import type { ThemeWallpaper } from "@t3tools/shared/themePalettes";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { readThemeImage } from "../../themeImageStore";
import { builtInWallpaperUrl } from "../../themeWallpaperAssets";

export type ThemeWallpaperSource =
  | Readonly<{ status: "loading" | "missing"; url: null }>
  | Readonly<{ status: "ready"; url: string }>;

/** The URL of a wallpaper's image. `missing` means its file is no longer on this device. */
export function useThemeWallpaperSource(
  image: string,
  size: "image" | "thumbnail",
): ThemeWallpaperSource {
  const builtIn = builtInWallpaperUrl(image, size);
  const [stored, setStored] = useState<{ image: string; url: string | null } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the image from IndexedDB and owns its object URL.
  useEffect(() => {
    if (builtIn !== null) return;
    const id = storedWallpaperId(image);
    let url: string | null = null;
    let active = true;
    void (id === null ? Promise.resolve(null) : readThemeImage(id)).then((entry) => {
      if (!active) return;
      if (entry) url = URL.createObjectURL(size === "image" ? entry.blob : entry.thumbnail);
      setStored({ image, url });
    });
    return () => {
      active = false;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [builtIn, image, size]);

  if (builtIn !== null) return { status: "ready", url: builtIn };
  if (stored?.image !== image) return { status: "loading", url: null };
  return stored.url === null
    ? { status: "missing", url: null }
    : { status: "ready", url: stored.url };
}

export function ThemeWallpaperThumbnail({
  wallpaper,
  className,
}: {
  wallpaper: ThemeWallpaper;
  className?: string;
}) {
  const source = useThemeWallpaperSource(wallpaper.image, "thumbnail");
  return source.url === null ? null : (
    <img
      alt=""
      className={cn("pointer-events-none object-cover", className)}
      decoding="async"
      draggable={false}
      loading="lazy"
      src={source.url}
      style={{ objectPosition: `${wallpaper.positionX}% ${wallpaper.positionY}%` }}
    />
  );
}
