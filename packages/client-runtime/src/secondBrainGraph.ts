import type { SecondBrainGraph } from "@t3tools/contracts/secondBrain";
import { isTagWithin, noteTagKey } from "@t3tools/shared/noteTags";
import { foldSearchText } from "@t3tools/shared/path";

import { noteFileName } from "./secondBrain.ts";

/** Groups that get a color and shape of their own; the rest share "other". */
export const NOTE_GROUP_LIMIT = 6;

/** The graph with its points numbered: notes first, then the linked notes that do not exist. */
export interface NoteGraph {
  readonly size: number;
  readonly noteCount: number;
  /** A note's path, or a missing one's name as links write it. */
  readonly names: ReadonlyArray<string>;
  readonly titles: ReadonlyArray<string>;
  /** Pairs of source and target, as the notes link. */
  readonly links: ReadonlyArray<number>;
  /** The same as lines to draw: one for two notes that link to each other. */
  readonly lines: Uint32Array;
  readonly outgoing: ReadonlyArray<ReadonlyArray<number>>;
  readonly incoming: ReadonlyArray<ReadonlyArray<number>>;
  readonly tags: ReadonlyArray<ReadonlyArray<string>>;
}

export function makeNoteGraph(graph: SecondBrainGraph): NoteGraph {
  const noteCount = graph.paths.length;
  const size = noteCount + graph.missing.length;
  const lists = <A>() => Array.from({ length: size }, (): A[] => []);
  const outgoing = lists<number>();
  const incoming = lists<number>();
  const tags = lists<string>();
  const lines: number[] = [];
  const drawn = new Set<number>();
  for (let at = 0; at < graph.links.length; at += 2) {
    const source = graph.links[at]!;
    const target = graph.links[at + 1]!;
    outgoing[source]!.push(target);
    incoming[target]!.push(source);
    const line = Math.min(source, target) * size + Math.max(source, target);
    if (drawn.has(line)) continue;
    drawn.add(line);
    lines.push(source, target);
  }
  for (let at = 0; at < graph.noteTags.length; at += 2) {
    tags[graph.noteTags[at]!]!.push(graph.tags[graph.noteTags[at + 1]!]!);
  }
  return {
    size,
    noteCount,
    names: [...graph.paths, ...graph.missing],
    titles: [
      ...graph.paths.map((path, index) => graph.titles[index] ?? noteFileName(path)),
      ...graph.missing,
    ],
    links: graph.links,
    lines: Uint32Array.from(lines),
    outgoing,
    incoming,
    tags,
  };
}

/** Every point within `depth` links of `center`, in either direction, and how far it is. */
export function noteNeighborhood(
  graph: Pick<NoteGraph, "outgoing" | "incoming">,
  center: number,
  depth: number,
): ReadonlyMap<number, number> {
  const levels = new Map([[center, 0]]);
  let edge = [center];
  for (let level = 1; level <= depth; level += 1) {
    const next: number[] = [];
    for (const index of edge) {
      for (const neighbor of [...graph.outgoing[index]!, ...graph.incoming[index]!]) {
        if (levels.has(neighbor)) continue;
        levels.set(neighbor, level);
        next.push(neighbor);
      }
    }
    edge = next;
  }
  return levels;
}

/** The part of the graph around one note, or null when the graph does not hold it. */
export function graphAroundNote(
  graph: SecondBrainGraph,
  path: string,
  depth: number,
): { readonly graph: SecondBrainGraph; readonly levels: ReadonlyArray<number> } | null {
  const center = graph.paths.indexOf(path);
  if (center === -1) return null;
  const levels = noteNeighborhood(makeNoteGraph(graph), center, depth);
  const kept = [...levels.keys()].sort((left, right) => left - right);
  const position = new Map(kept.map((index, at) => [index, at]));
  const notes = kept.filter((index) => index < graph.paths.length);
  const pairs = (values: ReadonlyArray<number>, second: (value: number) => number | undefined) => {
    const result: number[] = [];
    for (let at = 0; at < values.length; at += 2) {
      const left = position.get(values[at]!);
      const right = second(values[at + 1]!);
      if (left !== undefined && right !== undefined) result.push(left, right);
    }
    return result;
  };
  return {
    levels: kept.map((index) => levels.get(index)!),
    graph: {
      ...graph,
      paths: notes.map((index) => graph.paths[index]!),
      titles: notes.map((index) => graph.titles[index]!),
      missing: kept
        .filter((index) => index >= graph.paths.length)
        .map((index) => graph.missing[index - graph.paths.length]!),
      links: pairs(graph.links, (index) => position.get(index)),
      noteTags: pairs(graph.noteTags, (tag) => tag),
    },
  };
}

export interface NoteGraphFilter {
  readonly text: string;
  /** A folder's path; null for every folder. */
  readonly folder: string | null;
  readonly tag: string | null;
  /** Notes without a link. */
  readonly unlinked: boolean;
  /** Links to notes that do not exist. */
  readonly missing: boolean;
}

export const NO_NOTE_GRAPH_FILTER: NoteGraphFilter = {
  text: "",
  folder: null,
  tag: null,
  unlinked: true,
  missing: true,
};

export const countNoteGraphFilters = (filter: NoteGraphFilter): number =>
  [
    filter.text.trim() !== "",
    filter.folder !== null,
    filter.tag !== null,
    !filter.unlinked,
    !filter.missing,
  ].filter(Boolean).length;

/**
 * 1 for each point the filter shows. A missing note shows with a note that links to it, or by its
 * own name when no folder or tag is chosen, as it has neither.
 */
export function filterNoteGraph(graph: NoteGraph, filter: NoteGraphFilter): Uint8Array {
  const shown = new Uint8Array(graph.size);
  const terms = foldSearchText(filter.text).split(/\s+/).filter(Boolean);
  const matches = (name: string) => {
    const text = foldSearchText(name);
    return terms.every((term) => text.includes(term));
  };
  const tagKey = filter.tag === null ? null : noteTagKey(filter.tag);
  for (let index = 0; index < graph.noteCount; index += 1) {
    const path = graph.names[index]!;
    if (filter.folder !== null && !path.startsWith(`${filter.folder}/`)) continue;
    if (
      tagKey !== null &&
      !graph.tags[index]!.some((tag) => isTagWithin(noteTagKey(tag), tagKey))
    ) {
      continue;
    }
    if (terms.length > 0 && !matches(`${graph.titles[index]}\n${path}`)) continue;
    const linked =
      graph.incoming[index]!.length > 0 ||
      graph.outgoing[index]!.some((target) => filter.missing || target < graph.noteCount);
    if (linked || filter.unlinked) shown[index] = 1;
  }
  if (filter.missing) {
    for (let index = graph.noteCount; index < graph.size; index += 1) {
      const named = terms.length > 0 && filter.folder === null && tagKey === null;
      if (
        graph.incoming[index]!.some((source) => shown[source] === 1) ||
        (named && matches(graph.names[index]!))
      ) {
        shown[index] = 1;
      }
    }
  }
  return shown;
}

/** Where a point of one graph is in the next, or null when it left or the filter hides it. */
export function samePoint(
  from: Pick<NoteGraph, "names">,
  index: number,
  to: Pick<NoteGraph, "names">,
  shown: Uint8Array,
): number | null {
  const next = to.names.indexOf(from.names[index]!);
  return shown[next] === 1 ? next : null;
}

/** What a point links with, without what the filter hides. */
export function shownNoteLinks(
  graph: Pick<NoteGraph, "outgoing" | "incoming">,
  shown: Uint8Array,
  index: number,
) {
  const visible = (other: number) => shown[other] === 1;
  return {
    outgoing: (graph.outgoing[index] ?? []).filter(visible),
    incoming: (graph.incoming[index] ?? []).filter(visible),
  };
}

export type NoteGrouping = "folder" | "tag";

export interface NoteGroups {
  /** Largest first. The name of the notes outside any folder is empty. */
  readonly groups: ReadonlyArray<{ readonly name: string; readonly count: number }>;
  readonly otherCount: number;
  /** By point: its group, or `NOTE_GROUP_LIMIT` for "other" and for missing notes. */
  readonly groupOf: Uint8Array;
}

/** Groups notes by top folder or by tag, from the whole graph, so a filter never recolors them. */
export function groupNoteGraph(graph: NoteGraph, grouping: NoteGrouping): NoteGroups {
  const namesOf = (index: number): ReadonlyArray<string> => {
    if (grouping === "tag") return graph.tags[index]!;
    const path = graph.names[index]!;
    return [path.includes("/") ? path.slice(0, path.indexOf("/")) : ""];
  };
  const keyOf = grouping === "tag" ? noteTagKey : (name: string) => name;
  const sizes = new Map<string, { readonly name: string; size: number }>();
  for (let index = 0; index < graph.noteCount; index += 1) {
    for (const name of namesOf(index)) {
      const group = sizes.get(keyOf(name));
      if (group === undefined) sizes.set(keyOf(name), { name, size: 1 });
      else group.size += 1;
    }
  }
  const ranked = [...sizes]
    .sort(([left, a], [right, b]) => b.size - a.size || (left < right ? -1 : 1))
    .slice(0, NOTE_GROUP_LIMIT);
  const rankOf = new Map(ranked.map(([key], rank) => [key, rank]));
  const groupOf = new Uint8Array(graph.size).fill(NOTE_GROUP_LIMIT);
  const counts = ranked.map(() => 0);
  let otherCount = 0;
  for (let index = 0; index < graph.noteCount; index += 1) {
    const group = Math.min(
      NOTE_GROUP_LIMIT,
      ...namesOf(index).map((name) => rankOf.get(keyOf(name)) ?? NOTE_GROUP_LIMIT),
    );
    groupOf[index] = group;
    if (group === NOTE_GROUP_LIMIT) otherCount += 1;
    else counts[group]! += 1;
  }
  return {
    groups: ranked.map(([, { name }], rank) => ({ name, count: counts[rank]! })),
    otherCount,
    groupOf,
  };
}

/** Every folder that holds notes, at any depth, by name. */
export function noteGraphFolders(graph: SecondBrainGraph): ReadonlyArray<string> {
  const folders = new Set<string>();
  for (const path of graph.paths) {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      folders.add(path.slice(0, at));
    }
  }
  return [...folders].sort((left, right) => left.localeCompare(right));
}

export interface GraphView {
  /** Where the graph's origin is on screen. */
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export const MIN_GRAPH_SCALE = 0.02;
export const MAX_GRAPH_SCALE = 6;

/** Places every shown point inside the area. `positions` holds pairs of x and y. */
export function fitGraphView(
  positions: ArrayLike<number>,
  shown: ArrayLike<number>,
  width: number,
  height: number,
  margin: number,
): GraphView {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let index = 0; index < shown.length; index += 1) {
    if (shown[index] !== 1) continue;
    const x = positions[index * 2]!;
    const y = positions[index * 2 + 1]!;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (left > right) return { x: width / 2, y: height / 2, scale: 1 };
  const scale = Math.max(
    MIN_GRAPH_SCALE,
    Math.min(
      // A few notes would otherwise fill the screen.
      1.5,
      Math.max(1, width - margin * 2) / Math.max(1, right - left),
      Math.max(1, height - margin * 2) / Math.max(1, bottom - top),
    ),
  );
  return {
    x: width / 2 - ((left + right) / 2) * scale,
    y: height / 2 - ((top + bottom) / 2) * scale,
    scale,
  };
}

/** Zooms with the point at `x`, `y` staying in place. */
export function zoomGraphView(view: GraphView, factor: number, x: number, y: number): GraphView {
  const scale = Math.max(MIN_GRAPH_SCALE, Math.min(MAX_GRAPH_SCALE, view.scale * factor));
  const ratio = scale / view.scale;
  return { x: x - (x - view.x) * ratio, y: y - (y - view.y) * ratio, scale };
}
