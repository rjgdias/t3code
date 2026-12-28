import { LANDSCAPE_THEMES } from "@t3tools/shared/landscapeThemes";
import { describe, expect, it } from "vite-plus/test";

import { readableOnDarkCode, readableOnLightCode } from "./readableSyntaxTheme";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [low, high] = [luminance(background), luminance(foreground)].toSorted((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
}

// pierre-light's faintest syntax colors: yellow, cyan, orange, teal, green, pink.
const PIERRE_LIGHT_FAINT = ["#d5a910", "#08c0ef", "#d5901c", "#1ca1c7", "#199f43", "#d32a61"];
// Light code surfaces: the code background, added and deleted lines, and changed words on each.
const LIGHT_CODE_SURFACES = ["#fcfcfc", "#ecf9f4", "#fef0f0", "#ccecdf", "#f8d3d4"];

describe("readableOnDarkCode", () => {
  it("brings pierre-dark's faint colors to 4.5:1 on the code surfaces of dark landscape themes", () => {
    const words = { added: "#00bc7d", deleted: "#fb2c36" };
    const mix = (from: string, to: string, amount: number) =>
      `#${[1, 3, 5]
        .map((start) => {
          const [a, b] = [from, to].map((hex) => Number.parseInt(hex.slice(start, start + 2), 16));
          return Math.round(a! + (b! - a!) * amount)
            .toString(16)
            .padStart(2, "0");
        })
        .join("")}`;
    for (const { colors } of LANDSCAPE_THEMES.filter((theme) => theme.appearance === "dark")) {
      const surfaces = Object.values(words).flatMap((tint) => {
        const line = mix(colors.codeBackground, tint, 0.15);
        return [colors.codeBackground, line, mix(line, tint, 0.15)];
      });
      // Punctuation, comments, functions, minus signs, and keywords.
      for (const color of ["#636363", "#737373", "#9d6afb", "#ff2e3f", "#ff678d"]) {
        for (const surface of surfaces) {
          expect(contrast(readableOnDarkCode(color), surface)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

describe("readableOnLightCode", () => {
  it("brings pierre-light's faint colors to 4.5:1 on every light code surface", () => {
    for (const color of PIERRE_LIGHT_FAINT) {
      for (const surface of LIGHT_CODE_SURFACES) {
        expect(contrast(readableOnLightCode(color), surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
