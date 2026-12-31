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

/**
 * A dark image is brightened before it is veiled. Its midtones hold the drawing, and the veil that
 * keeps text readable over the brightest pixel would otherwise hide them.
 */
export const SIDEBAR_LANDSCAPE_LIFT = { light: 1, dark: 3.4 } as const satisfies Record<
  ThemeAppearance,
  number
>;

/**
 * How strongly the image can show at the foot of a sidebar in the theme's own colors, which stay as
 * they are: text keeps its contrast over the image's worst pixel, on every row surface.
 */
export function solveSidebarLandscape(
  colors: ThemeColors,
  appearance: ThemeAppearance,
  wallpaper: ThemeWallpaper,
): number {
  const over = (value: string, under: ThemeRgbColor): ThemeRgbColor => {
    const parsed = parseThemeColor(value);
    if (!parsed) return under;
    return mixThemeRgbColors(under, themeOklchToRgb(parsed.color), parsed.alpha);
  };
  const base = over(colors.sidebar, { r: 128, g: 128, b: 128 });
  const fixed = FIXED_TEXT_COLORS[appearance];
  const texts = [
    colors.sidebarForeground,
    colors.sidebarMutedForeground,
    colors.errorForeground,
    colors.warningForeground,
    fixed.info,
    fixed.success,
  ].map((value) => over(value, base));
  const lifted = (channel: number) => Math.min(255, channel * SIDEBAR_LANDSCAPE_LIFT[appearance]);
  const extremes = [wallpaper.darkest, wallpaper.lightest]
    .map((value) => over(value, base))
    .map(({ r, g, b }) => ({ r: lifted(r), g: lifted(g), b: lifted(b) }));
  const isReadable = (opacity: number) =>
    extremes.every((extreme) => {
      const sidebar = mixThemeRgbColors(base, extreme, opacity);
      return [
        sidebar,
        over(colors.sidebarRowHover, sidebar),
        over(colors.sidebarRowActive, sidebar),
        over(colors.sidebarRowSelected, sidebar),
      ].every((surface) =>
        texts.every((color) => themeContrastRatio(color, surface) >= MIN_CONTRAST),
      );
    });
  let opacity = 0;
  while (opacity < 100 && isReadable((opacity + 1) / 100)) opacity += 1;
  return (opacity / 100) * (wallpaper.intensity / 100);
}

/** Roles the sidebar draws with, as text, and the focus ring it draws around them. */
export type ThemeSidebarAccent = "error" | "warning" | "info" | "success" | "focus";

export type ThemeSidebarPaint = Readonly<{
  /** The palette with the sidebar's own roles strengthened where they need it. */
  colors: ThemeColors;
  accents: Readonly<Record<ThemeSidebarAccent, string>>;
  /** The sidebar's color, to lay over whatever a theme lets show there. */
  veil: Readonly<{ color: string; opacity: number }>;
}>;

const FOCUS_CONTRAST = 3.1;
/** Past this, quiet text would lose its place under the main text, so the veil thickens instead. */
const MAX_LIFT = 0.5;

/**
 * For a sidebar that a theme's CSS or a translucent color may let an image show through. The image
 * is unknown, so text must reach WCAG AA over both black and white, on every row surface.
 */
export function solveThemeSidebar(
  colors: ThemeColors,
  appearance: ThemeAppearance,
): ThemeSidebarPaint {
  const parse = (value: string) => {
    const parsed = parseThemeColor(value);
    return parsed
      ? { rgb: themeOklchToRgb(parsed.color), alpha: parsed.alpha }
      : { rgb: { r: 128, g: 128, b: 128 }, alpha: 1 };
  };
  const black = { r: 0, g: 0, b: 0 };
  const white = { r: 255, g: 255, b: 255 };
  const base = parse(colors.sidebar).rgb;
  const pole = themeContrastRatio(white, base) > themeContrastRatio(black, base) ? white : black;
  const rows = (["sidebarRowHover", "sidebarRowActive", "sidebarRowSelected"] as const).map(
    (role) => {
      const { rgb, alpha } = parse(colors[role]);
      let color = rgb;
      // A row in the middle of the scale leaves no readable text on it, so it nears the sidebar.
      for (let step = 1; step <= 20; step += 1) {
        const shown = mixThemeRgbColors(base, color, alpha);
        if (themeContrastRatio(pole, shown) >= LIFTED_CONTRAST) break;
        color = mixThemeRgbColors(rgb, base, step / 20);
      }
      return { role, rgb, color, alpha };
    },
  );
  const fixed = FIXED_TEXT_COLORS[appearance];
  const text = {
    sidebarForeground: colors.sidebarForeground,
    sidebarMutedForeground: colors.sidebarMutedForeground,
    error: colors.errorForeground,
    warning: colors.warningForeground,
    info: fixed.info,
    success: fixed.success,
    focus: colors.focus,
  };
  const solveText = (opacity: number, maxLift: number) => {
    const surfaces = [black, white].flatMap((image) => {
      const sidebar = mixThemeRgbColors(image, base, opacity);
      return [sidebar, ...rows.map(({ color, alpha }) => mixThemeRgbColors(sidebar, color, alpha))];
    });
    const solved: Record<keyof typeof text, string> = { ...text };
    for (const [role, value] of Object.entries(text) as Array<[keyof typeof text, string]>) {
      const { rgb, alpha } = parse(value);
      const own = alpha < 1 ? mixThemeRgbColors(base, rgb, alpha) : rgb;
      const target = role === "focus" ? FOCUS_CONTRAST : MIN_CONTRAST;
      const lift = Array.from({ length: 21 }, (_, step) => step / 20).find((amount) =>
        surfaces.every(
          (surface) => themeContrastRatio(mixThemeRgbColors(own, pole, amount), surface) >= target,
        ),
      );
      if (lift === undefined || lift > maxLift) return null;
      if (lift > 0 || alpha < 1)
        solved[role] = themeRgbToHexColor(mixThemeRgbColors(own, pole, lift));
    }
    return solved;
  };
  let opacity = 0;
  let solved = solveText(0, MAX_LIFT);
  while (solved === null && opacity < 1) {
    opacity = Math.min(1, opacity + 0.02);
    solved = solveText(opacity, opacity === 1 ? 1 : MAX_LIFT);
  }
  const { sidebarForeground, sidebarMutedForeground, ...accents } = solved ?? text;
  const next: Record<ThemeColorRole, string> = {
    ...colors,
    sidebarForeground,
    sidebarMutedForeground,
  };
  for (const { role, rgb, color, alpha } of rows) {
    if (color !== rgb) {
      next[role] = themeRgbToHexColor(mixThemeRgbColors(base, color, alpha));
    }
  }
  return { colors: next, accents, veil: { color: themeRgbToHexColor(base), opacity } };
}
