import {
  SECOND_BRAIN_GRAPH_LINK_LIMIT,
  SECOND_BRAIN_GRAPH_NOTE_LIMIT,
  type SecondBrainGraph,
} from "@t3tools/contracts/secondBrain";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import { noteTagKey } from "@t3tools/shared/noteTags";

import { nameKey } from "./notePaths.ts";
import { fileTitle, linkedNoteName, type makeLinkResolver } from "./noteText.ts";

export interface GraphNote {
  readonly path: string;
  readonly title: string;
  readonly targets: ReadonlyArray<string>;
  readonly tags: ReadonlyArray<string>;
}

/** The same for the same graph, also after the server restarts. */
export const graphRevision = (graph: SecondBrainGraph): string =>
  fileContentRevision(JSON.stringify(graph));

/** The notes as points and their links as lines. Two notes share one line for each direction. */
export function buildNoteGraph(
  notes: Iterable<GraphNote>,
  resolve: ReturnType<typeof makeLinkResolver>,
  partial: boolean,
): SecondBrainGraph {
  // In one order, so the same folder always gives the same revision.
  const sorted = [...notes].sort((left, right) => (left.path < right.path ? -1 : 1));
  const indexOf = new Map(sorted.map((note, index) => [note.path, index]));
  const missing: string[] = [];
  const missingByKey = new Map<string, number>();
  let links: Array<readonly [source: number, target: number]> = [];
  for (const [source, note] of sorted.entries()) {
    const targets = new Set<number>();
    for (const target of note.targets) {
      const path = resolve(target, note.path);
      if (path !== null) {
        targets.add(indexOf.get(path)!);
        continue;
      }
      const name = linkedNoteName(target);
      let index = missingByKey.get(nameKey(name));
      if (index === undefined) {
        index = missing.push(name) - 1;
        missingByKey.set(nameKey(name), index);
      }
      targets.add(sorted.length + index);
    }
    targets.delete(source);
    for (const target of targets) links.push([source, target]);
  }

  const total = sorted.length + missing.length;
  const truncated =
    total > SECOND_BRAIN_GRAPH_NOTE_LIMIT || links.length > SECOND_BRAIN_GRAPH_LINK_LIMIT;
  let kept = Array.from({ length: total }, (_, index) => index);
  if (truncated) {
    const degrees = new Uint32Array(total);
    for (const [source, target] of links) {
      degrees[source]! += 1;
      degrees[target]! += 1;
    }
    kept = kept
      .sort((left, right) => degrees[right]! - degrees[left]! || left - right)
      .slice(0, SECOND_BRAIN_GRAPH_NOTE_LIMIT)
      .sort((left, right) => left - right);
    const shown = new Set(kept);
    links = links
      .filter(([source, target]) => shown.has(source) && shown.has(target))
      .sort((left, right) => degrees[right[1]]! - degrees[left[1]]!)
      .slice(0, SECOND_BRAIN_GRAPH_LINK_LIMIT);
  }
  const position = new Map(kept.map((index, at) => [index, at]));
  const shownNotes = kept.filter((index) => index < sorted.length).map((index) => sorted[index]!);

  const tags: string[] = [];
  const tagByKey = new Map<string, number>();
  const noteTags: number[] = [];
  for (const [index, note] of shownNotes.entries()) {
    for (const tag of note.tags) {
      const key = noteTagKey(tag);
      let at = tagByKey.get(key);
      if (at === undefined) {
        at = tags.push(tag) - 1;
        tagByKey.set(key, at);
      }
      noteTags.push(index, at);
    }
  }
  return {
    paths: shownNotes.map((note) => note.path),
    titles: shownNotes.map((note) => (note.title === fileTitle(note.path) ? null : note.title)),
    missing: kept
      .filter((index) => index >= sorted.length)
      .map((index) => missing[index - sorted.length]!),
    links: links.flatMap(([source, target]) => [position.get(source)!, position.get(target)!]),
    tags,
    noteTags,
    partial,
    truncated,
  };
}
