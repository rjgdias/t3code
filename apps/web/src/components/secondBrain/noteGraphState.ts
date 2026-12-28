import {
  makeNoteGraph,
  NO_NOTE_GRAPH_FILTER,
  type NoteGraph,
  type NoteGraphFilter,
  type NoteGrouping,
} from "@t3tools/client-runtime/second-brain-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecondBrainGraph } from "@t3tools/contracts/secondBrain";

import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";

export interface NoteGraphSettings {
  readonly filter: NoteGraphFilter;
  readonly grouping: NoteGrouping;
  readonly show: "graph" | "list";
}

export const INITIAL_NOTE_GRAPH_SETTINGS: NoteGraphSettings = {
  filter: NO_NOTE_GRAPH_FILTER,
  grouping: "folder",
  show: "graph",
};

// The filters and the drawing read the same graph, and numbering 5,000 notes twice is wasted work.
const numbered = new WeakMap<SecondBrainGraph, NoteGraph>();

function numberedNoteGraph(graph: SecondBrainGraph): NoteGraph {
  const known = numbered.get(graph);
  if (known !== undefined) return known;
  const made = makeNoteGraph(graph);
  numbered.set(graph, made);
  return made;
}

export function useNoteGraph(environmentId: EnvironmentId) {
  const query = useEnvironmentQuery(
    secondBrainEnvironment.graph({ environmentId, input: { known: null } }),
  );
  const source = query.data?.graph ?? null;
  return { query, source, graph: source === null ? null : numberedNoteGraph(source) };
}

export interface GraphPoint {
  /** The note's path, or null when it does not exist. */
  readonly path: string | null;
  /** How links name the note. */
  readonly name: string;
  /** A note that links to it. */
  readonly from: string;
}

export const graphPointAt = (graph: NoteGraph, index: number): GraphPoint => ({
  path: index < graph.noteCount ? graph.names[index]! : null,
  name: graph.names[index]!,
  from: graph.names[graph.incoming[index]?.[0] ?? index]!,
});
