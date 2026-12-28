// Apart from the layout, so the page does not load d3-force for it.
export const HELD_HEAT = 0.12;
export const CHANGED_HEAT = 0.3;

/** A drawing to come back to. */
export interface NoteGraphPlaces {
  readonly names: ReadonlyArray<string>;
  readonly lines: Uint32Array;
  readonly positions: Float32Array;
  /** What the layout had left when it was cut short; 0 once it settled. */
  readonly heat: number;
}

/** Puts the points of a graph where an earlier drawing had them, and says how far that is from done. */
export function resumeNoteGraphLayout(
  { names, lines }: Pick<NoteGraphPlaces, "names" | "lines">,
  known: NoteGraphPlaces | null,
): {
  readonly positions: Float32Array<ArrayBuffer>;
  readonly placed: number;
  readonly heat: number;
} {
  const positions = new Float32Array(names.length * 2).fill(Number.NaN);
  if (known === null) return { positions, placed: 0, heat: 0 };
  const indexes = new Map(known.names.map((name, index) => [name, index]));
  const before = names.map((name) => indexes.get(name));
  let placed = 0;
  for (const [index, from] of before.entries()) {
    if (from === undefined) continue;
    positions[index * 2] = known.positions[from * 2]!;
    positions[index * 2 + 1] = known.positions[from * 2 + 1]!;
    placed += 1;
  }
  const key = (left: number, right: number) =>
    Math.min(left, right) * known.names.length + Math.max(left, right);
  const drawn = new Set<number>();
  for (let at = 0; at < known.lines.length; at += 2) {
    drawn.add(key(known.lines[at]!, known.lines[at + 1]!));
  }
  let changed = lines.length !== known.lines.length;
  for (let at = 0; at < lines.length && !changed; at += 2) {
    const left = before[lines[at]!];
    const right = before[lines[at + 1]!];
    changed = left === undefined || right === undefined || !drawn.has(key(left, right));
  }
  return { positions, placed, heat: Math.max(known.heat, changed ? CHANGED_HEAT : 0) };
}
