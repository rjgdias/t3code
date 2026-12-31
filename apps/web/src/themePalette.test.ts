import { LANDSCAPE_THEMES } from "@t3tools/shared/landscapeThemes";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
} from "@t3tools/shared/themePalettes";
import {
  SIDEBAR_LANDSCAPE_LIFT,
  solveSidebarLandscape,
  solveThemeSidebar,
  solveThemeWallpaper,
} from "@t3tools/shared/themeWallpaper";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  getThemeColorsForMode,
  getThemeModes,
  getCustomThemes,
  getStoredCustomThemeCollection,
  invalidateCustomThemes,
  installCustomTheme,
  parseThemeFile,
  removeCustomTheme,
  replaceCustomThemeCollection,
  resolveDesktopTheme,
  resolveThemeAppearance,
  serializeThemeFile,
  T3_CHAT_THEME,
  updateCustomTheme,
  CUSTOM_THEMES_STORAGE_KEY,
  createVividThemeColors,
  themeColorToHex,
  toCanonicalThemeColor,
  THEME_FILE_VERSION,
  themeIdFromName,
  withInstalledThemeId,
} from "./themePalette";
import { isStillThemeImage, sniffThemeImage } from "./themeImageFile";
import { splitWallpaperData } from "./themeWallpaperFile";

function asHex(value: string): string {
  const hex = themeColorToHex(value);
  if (!hex) throw new Error(`Expected a theme color, received ${value}`);
  return hex.slice(0, 7);
}

function canonical(value: string): string {
  const color = toCanonicalThemeColor(value);
  if (!color) throw new Error(`Expected a theme color, received ${value}`);
  return color;
}

function contrastRatio(first: string, second: string): number {
  const toRgb = (value: string) => {
    const hex = asHex(value).slice(1);
    return [0, 1, 2].map(
      (channel) => Number.parseInt(hex.slice(channel * 2, channel * 2 + 2), 16) / 255,
    );
  };
  const luminance = (value: string) =>
    toRgb(value)
      .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

describe("theme wallpapers", () => {
  const blackToWhite = { darkest: "#000000", lightest: "#ffffff" };
  const full = { intensity: 100, positionX: 50, positionY: 100 };
  it.each([
    ...LANDSCAPE_THEMES.map((theme) => ({
      name: theme.id,
      colors: theme.colors,
      appearance: theme.appearance,
      wallpaper: { ...theme.wallpaper!, intensity: 100 },
    })),
    {
      name: "any image on the stock dark palette",
      colors: T3_CODE_DARK_THEME_COLORS,
      appearance: "dark" as const,
      wallpaper: { ...full, ...blackToWhite, image: "embedded" },
    },
    {
      name: "any image on the stock light palette",
      colors: T3_CODE_LIGHT_THEME_COLORS,
      appearance: "light" as const,
      wallpaper: { ...full, ...blackToWhite, image: "embedded" },
    },
    {
      name: "a palette whose own text is under AA",
      colors: {
        ...T3_CODE_DARK_THEME_COLORS,
        canvas: "#202020",
        text: "#606060",
        textMuted: "#404040",
        messageAction: "#303030",
      },
      appearance: "dark" as const,
      wallpaper: { ...full, ...blackToWhite, image: "embedded" },
    },
  ])("keeps text at AA over the worst pixel: $name", ({ colors, appearance, wallpaper }) => {
    const paint = solveThemeWallpaper(colors, appearance, wallpaper);
    expect(paint.textOpacity).toBeGreaterThan(0.1);
    for (const surface of paint.surfaces) {
      for (const role of [
        "text",
        "textMuted",
        "mutedForeground",
        "placeholder",
        "secondaryLabel",
        "iconMuted",
        "errorForeground",
        "warningForeground",
        "updateForeground",
      ] as const) {
        expect(contrastRatio(paint.colors[role], surface), role).toBeGreaterThanOrEqual(4.5);
      }
      for (const [accent, color] of Object.entries(paint.accents)) {
        expect(contrastRatio(color, surface), accent).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("exports an image inside the file and never a bare local id", () => {
    const image = "0b7e3c52-6f0a-4c58-9a3e-1f7d2b9c4e10";
    const theme = parseThemeFile({
      version: THEME_FILE_VERSION,
      name: "Lake",
      appearance: "dark",
      colors: { canvas: "#101010" },
      wallpaper: { ...full, ...blackToWhite, image },
    });
    expect(JSON.parse(serializeThemeFile(theme))).not.toHaveProperty("wallpaper");
    const { json, data } = splitWallpaperData(
      serializeThemeFile(theme, "data:image/webp;base64,AAAA"),
    );
    expect(data).toBe("data:image/webp;base64,AAAA");
    expect(json).not.toContain("base64");
    expect(json).not.toContain(image);
    expect(parseThemeFile(JSON.parse(json)).wallpaper).toEqual({
      ...full,
      ...blackToWhite,
      image: "embedded",
    });
  });

  it("recognizes an image by its bytes, and refuses SVG and animation", () => {
    const bytes = (values: ReadonlyArray<number>) => {
      const buffer = new Uint8Array(40);
      buffer.set(values);
      return buffer.buffer;
    };
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
    expect(
      sniffThemeImage(bytes([...png, 0x49, 0x48, 0x44, 0x52, 0, 0, 4, 0, 0, 0, 3, 0])),
    ).toEqual({ type: "image/png", size: { width: 1024, height: 768 } });
    expect(sniffThemeImage(bytes([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 3, 0, 4, 0]))).toEqual({
      type: "image/jpeg",
      size: { width: 1024, height: 768 },
    });
    const webp = (flags: number) =>
      bytes([...new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8X"), 10, 0, 0, 0, flags]);
    expect(isStillThemeImage(webp(0x10))).toBe(true);
    expect(isStillThemeImage(webp(0x12))).toBe(false);
    // An animated PNG looks like any other from its header, so no PNG keeps its bytes.
    expect(isStillThemeImage(bytes(png))).toBe(false);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(sniffThemeImage(svg.buffer)).toBeNull();
  });
});

const blend = (over: string, under: string, opacity: number) => {
  const channels = (color: string) =>
    [1, 3, 5].map((at) => Number.parseInt(asHex(color).slice(at, at + 2), 16));
  const below = channels(under);
  return `#${channels(over)
    .map((channel, index) => Math.round(channel * opacity + below[index]! * (1 - opacity)))
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
};

describe("the landscape at the foot of the sidebar", () => {
  it.each(LANDSCAPE_THEMES.map((theme) => ({ ...theme, name: theme.id })))(
    "shows and keeps text at AA on every row: $name",
    ({ colors, appearance, wallpaper }) => {
      const full = { ...wallpaper!, intensity: 100 };
      const opacity = solveSidebarLandscape(colors, appearance, full);
      expect(opacity).toBeGreaterThan(0.1);
      const lifted = (pixel: string) =>
        pixel.replace(/[\da-f]{2}/gi, (channel) =>
          Math.min(
            255,
            Math.round(Number.parseInt(channel, 16) * SIDEBAR_LANDSCAPE_LIFT[appearance]),
          )
            .toString(16)
            .padStart(2, "0"),
        );
      for (const pixel of [full.darkest, full.lightest]) {
        const sidebar = blend(lifted(pixel), colors.sidebar, opacity);
        const rows = (["sidebarRowHover", "sidebarRowActive", "sidebarRowSelected"] as const).map(
          (role) => {
            const hex = themeColorToHex(colors[role])!;
            const alpha = hex.length > 7 ? Number.parseInt(hex.slice(7, 9), 16) / 255 : 1;
            return blend(hex, sidebar, alpha);
          },
        );
        for (const surface of [sidebar, ...rows]) {
          for (const role of [
            "sidebarForeground",
            "sidebarMutedForeground",
            "errorForeground",
            "warningForeground",
          ] as const) {
            expect(contrastRatio(colors[role], surface), role).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    },
  );
});

describe("a sidebar an image can show through", () => {
  it.each([
    { name: "stock dark", appearance: "dark" as const, colors: T3_CODE_DARK_THEME_COLORS },
    { name: "stock light", appearance: "light" as const, colors: T3_CODE_LIGHT_THEME_COLORS },
    {
      name: "faint text and a mid-tone row",
      appearance: "dark" as const,
      colors: {
        ...T3_CODE_DARK_THEME_COLORS,
        sidebar: "#20202040",
        sidebarForeground: "#808080",
        sidebarMutedForeground: "#505050",
        sidebarRowActive: "#808080",
        focus: "#303030",
      },
    },
  ])("keeps text at AA and focus at 3:1 on every row: $name", ({ appearance, colors }) => {
    const { colors: painted, accents, veil } = solveThemeSidebar(colors, appearance);
    for (const image of ["#000000", "#ffffff"]) {
      const sidebar = blend(veil.color, image, veil.opacity);
      const rows = (["sidebarRowHover", "sidebarRowActive", "sidebarRowSelected"] as const).map(
        (role) => {
          const hex = themeColorToHex(painted[role])!;
          const alpha = hex.length > 7 ? Number.parseInt(hex.slice(7, 9), 16) / 255 : 1;
          return blend(hex, sidebar, alpha);
        },
      );
      for (const surface of [sidebar, ...rows]) {
        const { focus, ...text } = accents;
        for (const color of [
          painted.sidebarForeground,
          painted.sidebarMutedForeground,
          ...Object.values(text),
        ]) {
          expect(contrastRatio(color, surface)).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastRatio(focus, surface)).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe("theme files", () => {
  it("gives canonically equivalent names the same id", () => {
    expect(themeIdFromName("Cafe\u0301 Noir")).toBe(themeIdFromName("Caf\u00e9 Noir"));
    expect(themeIdFromName("\u30c6\u3099\u30de")).toBe(themeIdFromName("\u30c7\u30de"));
  });

  it("keeps names that differ only outside Latin script apart", () => {
    expect(themeIdFromName("Caf\u00e9 Noir")).toBe("caf-noir");
    expect(themeIdFromName("Tokyo \u591c")).toMatch(/^theme-[a-z0-9]+-tokyo$/);
    expect(themeIdFromName("Tokyo \u591c")).not.toBe(themeIdFromName("Tokyo \u671d"));
    expect(themeIdFromName("Tokyo Modern High Contrast Midnight Blue \u591c (1)")).toMatch(
      /^[a-z0-9-]{1,48}(?<=-1)$/,
    );
  });

  it("matches a renumbered id to the installed theme only by old id and name", () => {
    const theme = (name: string, id?: string) =>
      parseThemeFile({
        version: THEME_FILE_VERSION,
        ...(id ? { id } : {}),
        name,
        appearance: "dark",
        colors: { accent: "#3366ff" },
      });
    const imported = theme("Tokyo \u591c");
    const installed = theme("Tokyo \u591c", "tokyo");

    expect(withInstalledThemeId(imported, [installed]).id).toBe("tokyo");
    expect(withInstalledThemeId(imported, [theme("Tokyo \u671d", "tokyo")])).toBe(imported);
    expect(withInstalledThemeId(imported, [theme("Tokyo \u591c", "studio")])).toBe(imported);
    expect(withInstalledThemeId(imported, [installed, imported])).toBe(imported);

    const explicit = theme("Tokyo \u591c", "nightfall");
    expect(withInstalledThemeId(explicit, [installed])).toBe(explicit);
    const latin = theme("Nightfall");
    expect(withInstalledThemeId(latin, [theme("Nightfall", "studio-night"), latin])).toBe(latin);

    const reserved = theme("Dark \u591c");
    expect(withInstalledThemeId(reserved, [theme("Dark \u591c", "dark-vscode")]).id).toBe(
      "dark-vscode",
    );
  });

  it("derives readable, distinctive vivid palettes from exact seeds", () => {
    const seeds: ReadonlyArray<["light" | "dark", string, string]> = [
      ["light", "#f4f9f2", "#1d8a4e"],
      ["dark", "#101a2c", "#4f8fe8"],
      ["dark", "#211a23", "#df5398"],
      ["light", "#fdf6ec", "#c2571b"],
      ["light", "#111827", "#8ab4f8"],
      ["dark", "#f5ecf5", "#a84370"],
    ];
    const channels = (value: string) =>
      [1, 3, 5].map((index) => Number.parseInt(asHex(value).slice(index, index + 2), 16)) as [
        number,
        number,
        number,
      ];
    for (const [appearance, canvas, accent] of seeds) {
      const colors = createVividThemeColors(appearance, canvas, accent);
      expect(colors.canvas).toMatch(/^oklch\(/);
      expect(colors.accent).toMatch(/^oklch\(/);
      expect(asHex(colors.canvas)).toBe(canvas);
      expect(asHex(colors.accent)).toBe(accent);
      expect(contrastRatio(colors.text, colors.canvas)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(colors.textMuted, colors.canvas)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.textMuted, colors.canvas)).toBeLessThan(5.5);
      expect(contrastRatio(colors.mutedForeground, colors.muted)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.mutedForeground, colors.muted)).toBeLessThan(
        contrastRatio(colors.text, colors.muted),
      );
      expect(contrastRatio(colors.placeholder, colors.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.placeholder, colors.surfaceRaised)).toBeLessThan(
        contrastRatio(colors.text, colors.surfaceRaised),
      );
      expect(colors.secondaryLabel).toBe(colors.textMuted);
      expect(contrastRatio(colors.accentForeground, colors.accent)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.searchMatchForeground, colors.searchMatchBackground),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.searchMatchActiveForeground, colors.searchMatchActiveBackground),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.messageActionForeground, colors.messageAction),
      ).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.messageForeground, colors.messageSurface)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrastRatio(colors.secondaryForeground, colors.secondary)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrastRatio(colors.sidebarForeground, colors.sidebar)).toBeGreaterThanOrEqual(4.5);
      expect(colors.messageAction).not.toBe(colors.accent);
      expect(asHex(colors.update)).toBe(accent);
      const [errorRed, errorGreen, errorBlue] = channels(colors.error);
      expect(errorRed).toBeGreaterThan(errorGreen * 2);
      expect(errorRed).toBeGreaterThan(errorBlue * 2);
      expect(contrastRatio(colors.error, "#ffffff")).toBeGreaterThanOrEqual(2.5);
      expect(contrastRatio(colors.errorForeground, colors.errorSurface)).toBeGreaterThanOrEqual(
        4.5,
      );
      const [warnRed, warnGreen, warnBlue] = channels(colors.warning);
      expect(warnRed).toBeGreaterThan(warnBlue);
      expect(warnGreen).toBeGreaterThan(warnBlue);
    }
  });

  it("keeps optional light and dark palettes under one theme id", () => {
    const theme = parseThemeFile({
      version: THEME_FILE_VERSION,
      id: "rosewood",
      name: "Rosewood",
      appearance: "light",
      colors: { canvas: "#f8fbff", text: "#10243d" },
      variants: {
        dark: { canvas: "#101827", text: "#eef5ff" },
      },
      css: "[data-chat-header] { border-bottom: 1px solid red; }",
    });

    expect(JSON.parse(serializeThemeFile(theme)).css).toBe(theme.css);
    expect(getThemeModes(theme)).toEqual(["light", "dark"]);
    expect(getThemeColorsForMode(theme, "dark")).toMatchObject({
      canvas: canonical("#101827"),
      text: canonical("#eef5ff"),
    });
    expect(getThemeModes(T3_CHAT_THEME)).toEqual(["light", "dark"]);
    expect(resolveThemeAppearance(T3_CHAT_THEME.id, true, true)).toBe("dark");
    expect(resolveDesktopTheme(T3_CHAT_THEME.id, true)).toBe("system");
    expect(resolveThemeAppearance(T3_CHAT_THEME.id, false, false, "dark")).toBe("dark");
    expect(resolveDesktopTheme(T3_CHAT_THEME.id, false, "dark")).toBe("dark");
    expect(JSON.parse(serializeThemeFile(theme)).variants.dark).toMatchObject({
      canvas: canonical("#101827"),
      text: canonical("#eef5ff"),
    });
  });

  it("atomically replaces an imported collection and removes stale variants", () => {
    const collection = { id: "open-vsx:demo.theme", label: "Demo Theme" };
    const personalTheme = {
      id: "personal",
      label: "Personal",
      appearance: "dark",
      colors: { canvas: "#111111", futureRole: "hsl(10 20% 30%)" },
      futureMetadata: { version: 2 },
    };
    const stored = new Map<string, string>([
      [
        CUSTOM_THEMES_STORAGE_KEY,
        JSON.stringify([
          personalTheme,
          {
            id: "old-light",
            label: "Old Light",
            appearance: "light",
            colors: { canvas: "#ffffff" },
            collection,
          },
          {
            id: "removed-dark",
            label: "Removed Dark",
            appearance: "dark",
            colors: { canvas: "#000000" },
            collection,
          },
        ]),
      ],
    ]);
    const setItem = vi.fn((key: string, value: string) => stored.set(key, value));
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem,
      },
    });

    invalidateCustomThemes();
    const expectedCollection = getStoredCustomThemeCollection(collection.id);
    getCustomThemes();
    const concurrentlyAddedTheme = {
      id: "other-tab",
      label: "Other Tab",
      appearance: "dark",
      colors: { canvas: "#222222" },
    };
    stored.set(
      CUSTOM_THEMES_STORAGE_KEY,
      JSON.stringify([
        ...JSON.parse(stored.get(CUSTOM_THEMES_STORAGE_KEY) ?? "[]"),
        concurrentlyAddedTheme,
      ]),
    );
    const replacement = [
      {
        ...parseThemeFile({
          version: THEME_FILE_VERSION,
          id: "old-light",
          name: "New Light",
          appearance: "light",
          colors: { canvas: "#fafafa" },
        }),
        collection,
      },
      {
        ...parseThemeFile({
          version: THEME_FILE_VERSION,
          id: "new-dark",
          name: "New Dark",
          appearance: "dark",
          colors: { canvas: "#101010" },
        }),
        collection,
      },
    ];

    expect(
      replaceCustomThemeCollection(collection.id, replacement, { expectedCollection }),
    ).toEqual(replacement);
    expect(getCustomThemes().map((theme) => theme.id)).toEqual([
      "personal",
      "old-light",
      "new-dark",
      "other-tab",
    ]);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stored.get(CUSTOM_THEMES_STORAGE_KEY) ?? "[]")[0]).toEqual(personalTheme);

    vi.unstubAllGlobals();
    invalidateCustomThemes();
  });

  it("canonicalizes explicit writes without migrating untouched themes", () => {
    const stored = new Map<string, string>();
    const untouchedTheme = {
      id: "legacy",
      label: "Legacy",
      appearance: "dark",
      colors: { accent: "#5b6cff", futureRole: "hsl(10 20% 30%)" },
      futureMetadata: { version: 2 },
    };
    stored.set(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify([untouchedTheme]));
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    });

    invalidateCustomThemes();
    const createdTheme = installCustomTheme(
      parseThemeFile({
        version: THEME_FILE_VERSION,
        id: "rosewood",
        name: "Rosewood",
        appearance: "light",
        colors: { canvas: "#f8fbff", accent: "#5b6cff" },
        sidebarArtwork: true,
      }),
    );
    const updatedTheme = updateCustomTheme({
      ...createdTheme,
      label: "Rosewood Night",
      colors: { ...createdTheme.colors, accent: "hsl(263 70% 58%)" },
    });

    expect(updatedTheme).toMatchObject({
      id: "rosewood",
      label: "Rosewood Night",
      colors: { accent: canonical("hsl(263 70% 58%)") },
    });
    expect(updatedTheme).not.toHaveProperty("sidebarArtwork");
    const storedThemes = JSON.parse(stored.get(CUSTOM_THEMES_STORAGE_KEY) ?? "[]");
    expect(storedThemes[0]).toEqual(untouchedTheme);
    expect(storedThemes[1]).toMatchObject({
      id: "rosewood",
      label: "Rosewood Night",
      colors: { accent: canonical("hsl(263 70% 58%)") },
    });
    expect(storedThemes[1]).not.toHaveProperty("sidebarArtwork");
    invalidateCustomThemes();
    expect(getCustomThemes().find((theme) => theme.id === "rosewood")).toMatchObject({
      id: "rosewood",
      colors: { accent: canonical("hsl(263 70% 58%)") },
    });
    removeCustomTheme("rosewood");
    expect(JSON.parse(stored.get(CUSTOM_THEMES_STORAGE_KEY) ?? "[]")).toEqual([untouchedTheme]);

    vi.unstubAllGlobals();
    invalidateCustomThemes();
  });

  it("refuses to overwrite a theme library that could not be read", () => {
    const setItem = vi.fn();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("storage unavailable");
        },
        setItem,
      },
    });

    invalidateCustomThemes();
    expect(getCustomThemes()).toEqual([]);
    expect(() =>
      installCustomTheme(
        parseThemeFile({
          version: THEME_FILE_VERSION,
          id: "rosewood",
          name: "Rosewood",
          appearance: "light",
          colors: { accent: "#5b6cff" },
        }),
      ),
    ).toThrow(`Failed to read the theme library from ${CUSTOM_THEMES_STORAGE_KEY}.`);
    expect(setItem).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    invalidateCustomThemes();
  });
});
