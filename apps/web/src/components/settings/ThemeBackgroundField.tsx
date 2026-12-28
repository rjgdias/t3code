import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { ThemeAppearance, ThemeColors, ThemeWallpaper } from "@t3tools/shared/themePalettes";
import { LANDSCAPE_THEMES } from "@t3tools/shared/landscapeThemes";
import { DEFAULT_WALLPAPER_INTENSITY, solveThemeWallpaper } from "@t3tools/shared/themeWallpaper";
import { ImagePlusIcon, RefreshCwIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useId, useRef, useState, type CSSProperties, type DragEvent } from "react";

import { cn } from "../../lib/utils";
import { prepareThemeImage, THEME_IMAGE_ACCEPT } from "../../themeImageFile";
import { holdThemeImage } from "../../themeImageStore";
import { Button } from "../ui/button";
import { useThemeWallpaperSource } from "./ThemeWallpaperImage";

const DEFAULT_ADJUSTMENTS = {
  intensity: DEFAULT_WALLPAPER_INTENSITY,
  positionX: 50,
  positionY: 100,
} as const;

/** What Reset goes back to: an image that ships with the app has its own adjustments. */
function originalAdjustments(image: string) {
  const own = LANDSCAPE_THEMES.find((theme) => theme.wallpaper?.image === image)?.wallpaper;
  if (!own) return DEFAULT_ADJUSTMENTS;
  return { intensity: own.intensity, positionX: own.positionX, positionY: own.positionY };
}

/** Theme files can hold any percentage; the grid shows the closest of its nine points. */
const gridPosition = (percent: number) => Math.round(percent / 50) * 50;

const POSITIONS = [
  { x: 0, y: 0, label: msg("Top left") },
  { x: 50, y: 0, label: msg({ context: "where an image is anchored" })`Top` },
  { x: 100, y: 0, label: msg("Top right") },
  { x: 0, y: 50, label: msg({ context: "where an image is anchored" })`Left` },
  { x: 50, y: 50, label: msg({ context: "where an image is anchored" })`Center` },
  { x: 100, y: 50, label: msg({ context: "where an image is anchored" })`Right` },
  { x: 0, y: 100, label: msg("Bottom left") },
  { x: 50, y: 100, label: msg({ context: "where an image is anchored" })`Bottom` },
  { x: 100, y: 100, label: msg("Bottom right") },
] as const;

/** Reads an image into a wallpaper whose bytes stay in memory until the theme is saved. */
export async function holdWallpaper(file: Blob): Promise<ThemeWallpaper> {
  const { darkest, lightest, ...image } = await prepareThemeImage(file);
  return { ...DEFAULT_ADJUSTMENTS, image: holdThemeImage(image), darkest, lightest };
}

function WallpaperPreview({
  wallpaper,
  colors,
  appearance,
}: {
  wallpaper: ThemeWallpaper;
  colors: ThemeColors;
  appearance: ThemeAppearance;
}) {
  const source = useThemeWallpaperSource(wallpaper.image, "image");
  if (source.status === "missing") {
    return (
      <p className="flex h-28 items-center justify-center px-4 text-center text-sm text-muted-foreground">
        <T>This image is no longer on this device. Choose it again or remove it.</T>
      </p>
    );
  }
  const paint = solveThemeWallpaper(colors, appearance, wallpaper);
  const veil = (opacity: number) =>
    `color-mix(in srgb, ${colors.canvas} ${(1 - opacity) * 100}%, transparent)`;
  const edge = veil(paint.edgeOpacity);
  const text = veil(paint.textOpacity);
  return (
    <div
      aria-hidden
      className="flex h-28 flex-col items-center justify-center gap-1 text-sm"
      style={{
        backgroundColor: colors.canvas,
        backgroundImage: [
          `linear-gradient(to right, ${edge} 8%, ${text} 28%, ${text} 72%, ${edge} 92%)`,
          ...(source.url === null ? [] : [`url("${source.url}")`]),
        ].join(", "),
        backgroundPosition: `0 0, ${wallpaper.positionX}% ${wallpaper.positionY}%`,
        backgroundSize: "auto, cover",
      }}
    >
      <span className="font-medium" style={{ color: paint.colors.text }}>
        <T>Conversation text</T>
      </span>
      <span className="text-xs" style={{ color: paint.colors.textMuted }}>
        <T>Quieter text</T>
      </span>
    </div>
  );
}

export function ThemeBackgroundField({
  wallpaper,
  onChange,
  colors,
  appearance,
  cssPlacesImage,
}: {
  wallpaper: ThemeWallpaper | null;
  onChange: (wallpaper: ThemeWallpaper | null) => void;
  colors: ThemeColors;
  appearance: ThemeAppearance;
  cssPlacesImage: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef(0);
  const [isReading, setIsReading] = useState(false);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readImage = (file: File | undefined) => {
    if (!file) return;
    const request = ++requestRef.current;
    setIsReading(true);
    setError(null);
    void holdWallpaper(file).then(
      (next) => {
        if (request !== requestRef.current) return;
        setIsReading(false);
        onChange(
          wallpaper
            ? { ...wallpaper, image: next.image, darkest: next.darkest, lightest: next.lightest }
            : next,
        );
      },
      (cause: unknown) => {
        if (request !== requestRef.current) return;
        setIsReading(false);
        setError(
          (cause instanceof Error ? errorDisplayMessage(cause, messages) : null) ??
            gt`This image could not be read. It may be damaged.`,
        );
      },
    );
  };

  const removeImage = () => {
    requestRef.current += 1;
    setIsReading(false);
    setError(null);
    onChange(null);
  };

  // The conversation behind the panel also takes dropped files.
  const acceptDrag = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDropTarget(true);
  };
  const dropHandlers = {
    onDragEnter: acceptDrag,
    onDragOver: acceptDrag,
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setIsDropTarget(false);
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setIsDropTarget(false);
      readImage(event.dataTransfer.files[0]);
    },
  };

  const chooseImage = () => inputRef.current?.click();
  const intensityRatio = (wallpaper?.intensity ?? 0) / 100;
  const original = originalAdjustments(wallpaper?.image ?? "");
  const isAdjusted =
    wallpaper !== null &&
    (wallpaper.intensity !== original.intensity ||
      wallpaper.positionX !== original.positionX ||
      wallpaper.positionY !== original.positionY);

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">
        <T>Background image</T>
      </h3>
      <input
        ref={inputRef}
        accept={THEME_IMAGE_ACCEPT}
        aria-label={gt`Background image`}
        className="sr-only"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          readImage(file);
        }}
        tabIndex={-1}
        type="file"
      />
      <div
        className={cn(
          "overflow-hidden rounded-xl border transition-colors",
          wallpaper === null && "border-dashed",
          isDropTarget ? "border-ring bg-accent/20" : "border-border/80 bg-muted/20",
        )}
        {...dropHandlers}
      >
        {wallpaper === null ? (
          <div className="flex min-h-26 flex-col items-center justify-center gap-2 px-4 py-3 text-center">
            <Button disabled={isReading} size="sm" variant="outline" onClick={chooseImage}>
              <ImagePlusIcon />
              {isReading ? gt`Reading…` : gt`Choose image`}
            </Button>
            <p className="text-xs text-muted-foreground">
              <T>Or drop a JPEG, PNG, or WebP here, up to 16 MB.</T>
            </p>
          </div>
        ) : (
          <WallpaperPreview appearance={appearance} colors={colors} wallpaper={wallpaper} />
        )}
      </div>
      {error ? (
        <p aria-live="polite" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {wallpaper === null ? null : (
        <>
          <div className="flex flex-wrap items-center gap-1">
            <Button disabled={isReading} size="xs" variant="outline" onClick={chooseImage}>
              <RefreshCwIcon />
              {isReading ? gt`Reading…` : gt`Change image`}
            </Button>
            <Button size="xs" variant="ghost-destructive" onClick={removeImage}>
              <Trash2Icon />
              <T>Remove image</T>
            </Button>
            {isAdjusted ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => onChange({ ...wallpaper, ...original })}
              >
                <RotateCcwIcon />
                <T>Reset adjustments</T>
              </Button>
            ) : null}
          </div>
          {cssPlacesImage ? (
            <p className="text-xs text-muted-foreground">
              <T>This theme’s custom CSS places the image, so these adjustments don’t apply.</T>
            </p>
          ) : (
            <>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-3">
                <label className="text-sm font-medium" htmlFor={`${id}-intensity`}>
                  <T>Intensity</T>
                </label>
                <div className="flex items-center gap-3">
                  <input
                    className="settings-slider min-w-0 flex-1"
                    id={`${id}-intensity`}
                    max={100}
                    min={0}
                    onChange={(event) =>
                      onChange({ ...wallpaper, intensity: Number(event.currentTarget.value) })
                    }
                    step={5}
                    style={
                      {
                        "--settings-slider-progress": `${intensityRatio * 100}%`,
                        "--settings-slider-fill-offset": `${0.5 - intensityRatio}rem`,
                      } as CSSProperties
                    }
                    type="range"
                    value={wallpaper.intensity}
                  />
                  <output
                    className="min-w-10 text-right text-xs tabular-nums text-muted-foreground"
                    htmlFor={`${id}-intensity`}
                  >
                    {wallpaper.intensity}%
                  </output>
                </div>
              </div>
              <fieldset className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-3">
                <legend className="sr-only">
                  <T>Image position</T>
                </legend>
                <span aria-hidden className="text-sm font-medium">
                  <T context="where a background image is anchored">Position</T>
                </span>
                <div className="grid w-24 grid-cols-3 overflow-hidden rounded-lg border border-border">
                  {POSITIONS.map((position) => (
                    <label
                      className="group relative flex h-6 cursor-pointer items-center justify-center hover:bg-accent/40 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-solid has-focus-visible:outline-ring"
                      key={`${position.x}-${position.y}`}
                    >
                      <input
                        aria-label={messages(position.label)}
                        checked={
                          gridPosition(wallpaper.positionX) === position.x &&
                          gridPosition(wallpaper.positionY) === position.y
                        }
                        className="absolute inset-0 cursor-pointer appearance-none opacity-0"
                        name={`${id}-position`}
                        onChange={() =>
                          onChange({ ...wallpaper, positionX: position.x, positionY: position.y })
                        }
                        type="radio"
                      />
                      <span className="size-1.5 rounded-full bg-muted-foreground group-has-checked:size-3 group-has-checked:bg-primary forced-colors:group-has-checked:bg-[Highlight]" />
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}
          <p className="text-xs text-muted-foreground">
            <T>
              The image is stored on this device and goes with the theme when you export it. Its
              strength is limited so text stays readable.
            </T>
          </p>
        </>
      )}
    </section>
  );
}
