import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationNodeDatum,
} from "d3-force";

import { CHANGED_HEAT, HELD_HEAT } from "./noteGraphPlaces";

export interface NoteGraphLayoutInput {
  readonly size: number;
  /** Pairs of points. */
  readonly lines: Uint32Array;
  readonly radii: Float32Array;
  /** Pairs of x and y; NaN for a point that has no place yet. */
  readonly positions: Float32Array;
  /** The least heat to start with. Without any, points that all have a place stay where they are. */
  readonly heat: number;
}

export type LayoutRequest =
  | ({
      readonly type: "load";
      readonly id: number;
      readonly animate: boolean;
    } & NoteGraphLayoutInput)
  | { readonly type: "hold"; readonly index: number; readonly x: number; readonly y: number }
  | { readonly type: "release" }
  | { readonly type: "pause"; readonly paused: boolean }
  /** Gives a buffer back. Without one the worker posts nothing, so it never outruns the drawing. */
  | { readonly type: "drawn"; readonly buffer: Float32Array<ArrayBuffer> };

export interface LayoutResponse {
  /** The load it answers: one from before the graph was replaced can still be on its way. */
  readonly id: number;
  readonly positions: Float32Array<ArrayBuffer>;
  /** 0 once the layout settled. */
  readonly heat: number;
}

const SETTLED_HEAT = 0.006;

export function createNoteGraphLayout({
  size,
  lines,
  radii,
  positions,
  heat,
}: NoteGraphLayoutInput) {
  const nodes: SimulationNodeDatum[] = Array.from({ length: size }, () => ({}));
  let placed = 0;
  for (const [index, node] of nodes.entries()) {
    const x = positions[index * 2]!;
    if (Number.isNaN(x)) continue;
    node.x = x;
    node.y = positions[index * 2 + 1]!;
    placed += 1;
  }
  const known = placed;
  // A new note starts next to one it links with, so the rest of the graph hardly moves.
  if (placed > 0) {
    for (let at = 0; at < lines.length; at += 2) {
      const source = nodes[lines[at]!]!;
      const target = nodes[lines[at + 1]!]!;
      if ((source.x === undefined) === (target.x === undefined)) continue;
      const [from, to] = source.x === undefined ? [target, source] : [source, target];
      to.x = from.x! + 20 * Math.cos(at);
      to.y = from.y! + 20 * Math.sin(at);
      placed += 1;
    }
  }
  const links = Array.from({ length: lines.length / 2 }, (_, index) => ({
    source: lines[index * 2]!,
    target: lines[index * 2 + 1]!,
  }));
  const simulation = forceSimulation(nodes)
    .stop()
    .alphaDecay(0.035)
    .alpha(
      size === 0 ? 0 : Math.max(heat, known === size ? 0 : known > size / 2 ? CHANGED_HEAT : 1),
    )
    .force("charge", forceManyBody().strength(-70).distanceMax(700).theta(1.3))
    .force("link", forceLink(links).distance(46))
    .force(
      "collide",
      forceCollide<SimulationNodeDatum>((_, index) => radii[index]! + 3),
    )
    .force("x", forceX(0).strength(0.06))
    .force("y", forceY(0).strength(0.06));
  let held: SimulationNodeDatum | null = null;
  const release = () => {
    if (held === null) return;
    held.fx = null;
    held.fy = null;
    held = null;
    simulation.alphaTarget(0);
  };
  const settled = () => held === null && simulation.alpha() < SETTLED_HEAT;
  return {
    get settled() {
      return settled();
    },
    get heat() {
      return settled() ? 0 : simulation.alpha();
    },
    get held() {
      return held !== null;
    },
    tick: () => void simulation.tick(),
    hold: (index: number, x: number, y: number) => {
      const node = nodes[index];
      if (node === undefined) return;
      if (node !== held) release();
      held = node;
      node.fx = x;
      node.fy = y;
      simulation.alphaTarget(HELD_HEAT);
    },
    release,
    write: (into: Float32Array) => {
      for (const [index, node] of nodes.entries()) {
        into[index * 2] = node.x!;
        into[index * 2 + 1] = node.y!;
      }
    },
  };
}
