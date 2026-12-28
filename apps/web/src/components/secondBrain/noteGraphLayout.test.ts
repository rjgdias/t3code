import { expect, it } from "vite-plus/test";

import { createNoteGraphLayout } from "./noteGraphLayout";
import { resumeNoteGraphLayout, type NoteGraphPlaces } from "./noteGraphPlaces";

const names = Array.from({ length: 24 }, (_, index) => `${index}.md`);
const chain = Uint32Array.from(names.slice(1).flatMap((_, index) => [index, index + 1]));

const start = (known: NoteGraphPlaces | null, points = names, lines = chain) => {
  const { positions, heat } = resumeNoteGraphLayout({ names: points, lines }, known);
  const radii = new Float32Array(points.length).fill(4);
  return createNoteGraphLayout({ size: points.length, lines, radii, positions, heat });
};

const settle = (layout: ReturnType<typeof start>) => {
  for (let ticks = 0; ticks < 1000 && !layout.settled; ticks += 1) layout.tick();
  expect(layout.settled).toBe(true);
  return layout;
};

const placesOf = (layout: ReturnType<typeof start>, points = names, lines = chain) => {
  const positions = new Float32Array(points.length * 2);
  layout.write(positions);
  return { names: points, lines, positions, heat: layout.heat };
};

const distance = ({ positions }: NoteGraphPlaces, left: number, right: number) =>
  Math.hypot(
    positions[left * 2]! - positions[right * 2]!,
    positions[left * 2 + 1]! - positions[right * 2 + 1]!,
  );

it("goes on with a drawing left before it settled, and leaves a settled one alone", () => {
  const layout = start(null);
  for (let ticks = 0; ticks < 5; ticks += 1) layout.tick();
  const cut = placesOf(layout);
  expect(cut.heat).toBeGreaterThan(0);

  const resumed = start(cut);
  expect(resumed.settled).toBe(false);
  // Left again before a single step, it still has the same way to go.
  expect(placesOf(resumed).heat).toBeCloseTo(cut.heat);
  const done = placesOf(settle(resumed));
  expect(distance(done, 0, names.length - 1)).toBeGreaterThan(distance(cut, 0, names.length - 1));

  const again = start(done);
  expect(again.settled).toBe(true);
  expect(placesOf(again)).toEqual(done);
});

it("moves the same points again when their links changed, whatever order they come in", () => {
  const done = placesOf(settle(start(null)));
  const last = names.length - 1;

  const added = Uint32Array.from([...chain, 0, last]);
  const closed = placesOf(settle(start(done, names, added)), names, added);
  expect(distance(closed, 0, last)).toBeLessThan(distance(done, 0, last));

  const swapped = Uint32Array.from([...chain.slice(0, -2), 0, last]);
  expect(start(done, names, swapped).settled).toBe(false);

  const reversed = names.toReversed();
  expect(
    start(
      done,
      reversed,
      chain.map((index) => last - index),
    ).settled,
  ).toBe(true);
});
