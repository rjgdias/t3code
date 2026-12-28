import { msg } from "gt-react";

// Original 12×12 drawings. `#` is the teammate's color, `o` the dark ink and `w` the light one.
const FACE_GRIDS = {
  smile: [
    "............",
    "...######...",
    "..########..",
    ".##########.",
    ".##########.",
    ".##o####o##.",
    ".##o####o##.",
    ".##########.",
    ".###o##o###.",
    ".####oo####.",
    "..########..",
    "...######...",
  ],
  glasses: [
    "............",
    "...######...",
    "..########..",
    ".##########.",
    ".oooo##oooo.",
    ".owwoooowwo.",
    ".oowo##owoo.",
    ".oooo##oooo.",
    ".##########.",
    ".###oooo###.",
    "..########..",
    "...######...",
  ],
  cap: [
    "............",
    "...oooooo...",
    "..oooooooo..",
    ".oooooooooo.",
    ".ooooooooooo",
    ".##########.",
    ".##o####o##.",
    ".##o####o##.",
    ".##########.",
    ".####oo####.",
    "..########..",
    "...######...",
  ],
  sprout: [
    "...oo..oo...",
    "....oooo....",
    ".....oo.....",
    "...######...",
    "..########..",
    ".##########.",
    ".##o####o##.",
    ".##o####o##.",
    ".##########.",
    ".###oooo###.",
    "..########..",
    "...######...",
  ],
  star: [
    ".....##.....",
    ".....##.....",
    "....####....",
    "############",
    ".##########.",
    "..##o##o##..",
    "..##o##o##..",
    "..########..",
    "..###oo###..",
    ".##########.",
    ".####..####.",
    ".##......##.",
  ],
  cat: [
    ".#........#.",
    ".##......##.",
    ".###....###.",
    ".##########.",
    ".##########.",
    ".##o####o##.",
    ".##o####o##.",
    ".##########.",
    ".####oo####.",
    ".#w#o##o#w#.",
    "..########..",
    "...######...",
  ],
  robot: [
    ".....oo.....",
    ".....##.....",
    "..########..",
    ".##########.",
    ".#wwwwwwww#.",
    ".#wowwwwow#.",
    ".#wowwwwow#.",
    ".#wwwwwwww#.",
    ".##########.",
    ".##o#oo#o##.",
    "..########..",
    "............",
  ],
  curls: [
    "...##.##....",
    ".##########.",
    "############",
    "############",
    ".##wwwwww##.",
    ".#wowwwwow#.",
    ".#wowwwwow#.",
    ".#wwwwwwww#.",
    ".#wwwoowww#.",
    ".##wwwwww##.",
    "..########..",
    "...######...",
  ],
} as const;

export type TeammateFaceId = keyof typeof FACE_GRIDS;
export type TeammateColorId = keyof typeof TEAMMATE_COLORS;

export const TEAMMATE_FACE_LABELS: Readonly<Record<TeammateFaceId, string>> = {
  smile: msg("Smiling face"),
  glasses: msg("Face with glasses"),
  cap: msg("Face with a cap"),
  sprout: msg("Face with a sprout"),
  star: msg("Star face"),
  cat: msg("Cat face"),
  robot: msg("Robot face"),
  curls: msg("Face with curly hair"),
};

export const TEAMMATE_COLORS = {
  blue: { value: "#4f8ff7", label: msg("Blue") },
  violet: { value: "#9b7bf7", label: msg("Violet") },
  teal: { value: "#25b8a6", label: msg("Teal") },
  coral: { value: "#f47c68", label: msg("Coral") },
  amber: { value: "#e8a427", label: msg("Amber") },
  pink: { value: "#e871ad", label: msg("Pink") },
} as const;

/** One path per ink: adjacent cells of a row join, so a face is at most three elements. */
function facePath(grid: ReadonlyArray<string>, ink: string) {
  let path = "";
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      if (row[x] !== ink) continue;
      const start = x;
      while (row[x + 1] === ink) x += 1;
      path += `M${start} ${y}h${x - start + 1}v1h-${x - start + 1}z`;
    }
  });
  return path;
}

const FACE_PATHS = Object.fromEntries(
  Object.entries(FACE_GRIDS).map(([id, grid]) => [
    id,
    { color: facePath(grid, "#"), dark: facePath(grid, "o"), light: facePath(grid, "w") },
  ]),
) as Record<TeammateFaceId, { color: string; dark: string; light: string }>;

export const TEAMMATE_FACE_IDS = Object.keys(FACE_GRIDS) as TeammateFaceId[];
export const TEAMMATE_COLOR_IDS = Object.keys(TEAMMATE_COLORS) as TeammateColorId[];

/** A face or color this version does not know, such as one from a newer client, gets the first. */
export const teammateFacePaths = (face: string) =>
  FACE_PATHS[face as TeammateFaceId] ?? FACE_PATHS.smile;
export const teammateColor = (color: string) =>
  (TEAMMATE_COLORS[color as TeammateColorId] ?? TEAMMATE_COLORS.blue).value;
