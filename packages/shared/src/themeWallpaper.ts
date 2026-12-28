import {
  mixThemeRgbColors,
  parseThemeColor,
  themeContrastRatio,
  themeOklchToRgb,
  themeRgbToHexColor,
  type ThemeRgbColor,
} from "./themeColors.ts";
import {
  LANDSCAPE_THEME_IDS,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeWallpaper,
} from "./themePalettes.ts";

export const EMBEDDED_WALLPAPER_IMAGE = "embedded";
export const DEFAULT_WALLPAPER_INTENSITY = 65;

const BUILT_IN_WALLPAPER_PREFIX = "builtin:";
const STORED_IMAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function builtInWallpaperId(image: string): string | null {
  if (!image.startsWith(BUILT_IN_WALLPAPER_PREFIX)) return null;
  const id = image.slice(BUILT_IN_WALLPAPER_PREFIX.length);
  return (LANDSCAPE_THEME_IDS as ReadonlyArray<string>).includes(id) ? id : null;
}

/** The id of an image stored on this device, or null when the image ships with the app. */
export function storedWallpaperId(image: string): string | null {
  return STORED_IMAGE_ID.test(image) ? image : null;
}

export function parseThemeWallpaper(value: unknown): ThemeWallpaper | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { image, intensity, positionX, positionY, darkest, lightest } = value as Record<
    string,
    unknown
  >;
  const isPercent = (number: unknown): number is number =>
    typeof number === "number" && number >= 0 && number <= 100;
  if (
    typeof image !== "string" ||
    (image !== EMBEDDED_WALLPAPER_IMAGE &&
      builtInWallpaperId(image) === null &&
      storedWallpaperId(image) === null) ||
    !isPercent(intensity) ||
    !isPercent(positionX) ||
    !isPercent(positionY) ||
    typeof darkest !== "string" ||
    !HEX_COLOR.test(darkest) ||
    typeof lightest !== "string" ||
    !HEX_COLOR.test(lightest)
  ) {
    return undefined;
  }
  return { image, intensity, positionX, positionY, darkest, lightest };
}

// Above AA's 4.5, because browsers round the blended pixels.
const MIN_CONTRAST = 4.6;
const LIFTED_CONTRAST = 7;
const EDGE_OPACITY = 0.7;
const TEXT_ROLES = [
  "textMuted",
  "mutedForeground",
  "placeholder",
  "secondaryLabel",
  "iconMuted",
  "errorForeground",
  "warningForeground",
  "updateForeground",
] as const satisfies ReadonlyArray<ThemeColorRole>;

/** Colors index.css puts on text outside the palette, lifted like the palette's own. */
const FIXED_TEXT_COLORS = {
  light: {
    info: "#193cb8",
    success: "#006045",
    orange: "#9f2d00",
    purple: "#6e11b0",
    guest: "#8a0194",
  },
  dark: {
    info: "#8ec5ff",
    success: "#5ee9b5",
    orange: "#ffb86a",
    purple: "#dab2ff",
    guest: "#f4a8ff",
  },
} as const satisfies Record<ThemeAppearance, Record<string, string>>;

/** `primary` is the action color as text; buttons keep the palette's. */
export type ThemeWallpaperAccent = "primary" | keyof (typeof FIXED_TEXT_COLORS)["light"];

export type ThemeWallpaperPaint = Readonly<{
  /** The palette with its quieter text strengthened, which is what leaves room for the image. */
  colors: ThemeColors;
  accents: Readonly<Record<ThemeWallpaperAccent, string>>;
  /** How much of the image shows where text sits, and beside it. */
  textOpacity: number;
  edgeOpacity: number;
  /** The darkest and lightest canvas text can land on. */
  surfaces: ReadonlyArray<string>;
}>;

/** Finds how strongly an image can show with text still at WCAG AA over its worst pixel. */
export function solveThemeWallpaper(
  colors: ThemeColors,
  appearance: ThemeAppearance,
  wallpaper: ThemeWallpaper,
): ThemeWallpaperPaint {
  const toRgb = (value: string, under?: ThemeRgbColor): ThemeRgbColor => {
    const parsed = parseThemeColor(value);
    if (!parsed) return { r: 128, g: 128, b: 128 };
    const rgb = themeOklchToRgb(parsed.color);
    return under && parsed.alpha < 1 ? mixThemeRgbColors(under, rgb, parsed.alpha) : rgb;
  };
  const canvas = toRgb(colors.canvas);
  const contrast = (color: ThemeRgbColor) => themeContrastRatio(color, canvas);
  const lift = (color: ThemeRgbColor, toward: ThemeRgbColor): ThemeRgbColor => {
    let best = color;
    for (let step = 1; step <= 20 && contrast(best) < LIFTED_CONTRAST; step += 1) {
      const candidate = mixThemeRgbColors(color, toward, step / 20);
      if (contrast(candidate) > contrast(best)) best = candidate;
    }
    return best;
  };

  const foregrounds: Array<ThemeRgbColor> = [];
  const liftValue = (value: string, toward: ThemeRgbColor): string => {
    const color = toRgb(value, canvas);
    const next = lift(color, toward);
    foregrounds.push(next);
    return next === color ? value : themeRgbToHexColor(next);
  };

  const black = { r: 0, g: 0, b: 0 };
  const white = { r: 255, g: 255, b: 255 };
  const pole = contrast(white) > contrast(black) ? white : black;
  const ownText = toRgb(colors.text, canvas);
  const text = contrast(ownText) < MIN_CONTRAST ? lift(ownText, pole) : ownText;
  foregrounds.push(text);
  const lifted: Record<ThemeColorRole, string> = { ...colors };
  if (text !== ownText) lifted.text = themeRgbToHexColor(text);
  for (const role of TEXT_ROLES) lifted[role] = liftValue(colors[role], text);
  const fixed = FIXED_TEXT_COLORS[appearance];
  const accents = {
    primary: liftValue(colors.messageAction, text),
    info: liftValue(fixed.info, text),
    success: liftValue(fixed.success, text),
    orange: liftValue(fixed.orange, text),
    purple: liftValue(fixed.purple, text),
    guest: liftValue(fixed.guest, text),
  };

  const extremes = [toRgb(wallpaper.darkest), toRgb(wallpaper.lightest)];
  const isReadable = (opacity: number) =>
    extremes.every((extreme) => {
      const surface = mixThemeRgbColors(canvas, extreme, opacity);
      return foregrounds.every((color) => themeContrastRatio(color, surface) >= MIN_CONTRAST);
    });

  let safeOpacity = 0;
  while (safeOpacity < 100 && isReadable((safeOpacity + 1) / 100)) safeOpacity += 1;
  const textOpacity = (safeOpacity / 100) * (wallpaper.intensity / 100);
  return {
    colors: lifted,
    accents,
    textOpacity,
    edgeOpacity: Math.max(textOpacity, EDGE_OPACITY * (wallpaper.intensity / 100)),
    surfaces: extremes.map((extreme) =>
      themeRgbToHexColor(mixThemeRgbColors(canvas, extreme, textOpacity)),
    ),
  };
}
