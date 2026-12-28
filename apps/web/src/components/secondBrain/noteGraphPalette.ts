/** One shape and color per group, so the color is never the only difference. */
export const NOTE_GROUP_STYLES = [
  { shape: "circle", light: "#2563eb", dark: "#93c5fd" },
  { shape: "diamond", light: "#7c3aed", dark: "#c4b5fd" },
  { shape: "square", light: "#047857", dark: "#6ee7b7" },
  { shape: "triangle", light: "#b45309", dark: "#fcd34d" },
  { shape: "hexagon", light: "#be185d", dark: "#f9a8d4" },
  { shape: "inverted-triangle", light: "#0e7490", dark: "#67e8f9" },
] as const;

export type NoteShape = (typeof NOTE_GROUP_STYLES)[number]["shape"];

const polygon = (sides: number, start: number, scale: number) =>
  Array.from({ length: sides }, (_, index) => {
    const angle = start + (index * 2 * Math.PI) / sides;
    return [Math.cos(angle) * scale, Math.sin(angle) * scale] as const;
  });

/** The corners around a unit circle, sized so that every shape looks as big. */
export const NOTE_SHAPE_CORNERS: Record<
  Exclude<NoteShape, "circle">,
  ReadonlyArray<readonly [number, number]>
> = {
  diamond: polygon(4, 0, 1.25),
  square: polygon(4, Math.PI / 4, 1.25),
  triangle: polygon(3, -Math.PI / 2, 1.4),
  hexagon: polygon(6, 0, 1.12),
  "inverted-triangle": polygon(3, Math.PI / 2, 1.4),
};
