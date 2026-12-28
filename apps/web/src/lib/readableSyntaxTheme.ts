import { getResolvedOrResolveTheme, registerCustomTheme, type DiffsTheme } from "@pierre/diffs";

/** pierre-light with every syntax color darkened until it reads on every light code surface. */
export const READABLE_LIGHT_THEME_NAME = "t3-light";
/** pierre-dark lightened the same way, for the tinted code surfaces of themes with an image. */
export const READABLE_DARK_THEME_NAME = "t3-dark-readable";

const MIN_CONTRAST = 4.5;
// The darkest light code surface is a changed word on a deleted line (#f8d3d4, luminance
// 0.71), rounded down for margin.
const DARKEST_SURFACE_LUMINANCE = 0.69;
// The lightest dark one is a changed word on an added line of Fiorde, rounded up.
const LIGHTEST_DARK_SURFACE_LUMINANCE = 0.075;

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

type Rgb = [number, number, number];

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(channelLuminance) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Steps a #rrggbb(aa) color along its hue until it reads. */
function stepUntilReadable(
  color: string,
  isReadable: (rgb: Rgb) => boolean,
  stepChannel: (channel: number) => number,
): string {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (!match) return color;
  let rgb = [0, 2, 4].map((start) => Number.parseInt(match[1]!.slice(start, start + 2), 16)) as Rgb;
  if (isReadable(rgb)) return color;
  while (!isReadable(rgb)) rgb = rgb.map(stepChannel) as Rgb;
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}${match[2] ?? ""}`;
}

export function readableOnLightCode(color: string, minContrast = MIN_CONTRAST): string {
  return stepUntilReadable(
    color,
    (rgb) => (DARKEST_SURFACE_LUMINANCE + 0.05) / (luminance(rgb) + 0.05) >= minContrast,
    (channel) => Math.floor(channel * 0.96),
  );
}

export function readableOnDarkCode(color: string, minContrast = MIN_CONTRAST): string {
  return stepUntilReadable(
    color,
    (rgb) => (luminance(rgb) + 0.05) / (LIGHTEST_DARK_SURFACE_LUMINANCE + 0.05) >= minContrast,
    (channel) => Math.ceil(channel + (255 - channel) * 0.04),
  );
}

type ZedTheme = NonNullable<DiffsTheme["zed"]>;

// Pairs that differ only in lightness would merge at one floor. The darker color of each pair
// goes further, keeping pierre-light's order: numbers stay darker than operators, punctuation
// darker than comments, and decorators darker than property names.
const FURTHER_COLORS = new Set(["#1ca1c7", "#636363", "#1a85d4"]);
const FURTHER_MIN_CONTRAST = 6;

/** The t3-light color for a pierre-light syntax color. */
function readableSyntaxColor(color: string): string {
  return readableOnLightCode(
    color,
    FURTHER_COLORS.has(color.toLowerCase()) ? FURTHER_MIN_CONTRAST : MIN_CONTRAST,
  );
}

// pierre-dark's grays, which would merge too: comments stay brighter than punctuation, and
// parameters brighter than both.
const DARK_GRAY_CONTRASTS = new Map([
  ["#737373", 5],
  ["#a3a3a3", 5.8],
]);

function readableDarkSyntaxColor(color: string): string {
  return readableOnDarkCode(color, DARK_GRAY_CONTRASTS.get(color.toLowerCase()));
}

function withReadableSyntax(
  theme: ZedTheme,
  name: string,
  readableColor: (color: string) => string,
): ZedTheme {
  const syntax = Object.fromEntries(
    Object.entries(theme.style.syntax ?? {}).map(([scope, style]) => [
      scope,
      typeof style === "string"
        ? readableColor(style)
        : style.color
          ? { ...style, color: readableColor(style.color) }
          : style,
    ]),
  );
  return { ...theme, name, style: { ...theme.style, syntax } };
}

// Themes resolve on the main thread and reach the diff workers already resolved.
function registerReadableTheme(
  name: string,
  baseName: "pierre-light" | "pierre-dark",
  readableColor: (color: string) => string,
): void {
  registerCustomTheme(
    name,
    async () => {
      const base = await getResolvedOrResolveTheme(baseName, "highlights");
      if (!base.zed) throw new Error(`${baseName} has no Highlights palette`);
      return withReadableSyntax(base.zed, name, readableColor);
    },
    "zed",
  );
}

registerReadableTheme(READABLE_LIGHT_THEME_NAME, "pierre-light", readableSyntaxColor);
registerReadableTheme(READABLE_DARK_THEME_NAME, "pierre-dark", readableDarkSyntaxColor);
