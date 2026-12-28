import {
  graphAroundNote,
  groupNoteGraph,
  makeNoteGraph,
} from "@t3tools/client-runtime/second-brain-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";

import NoteGraph from "./NoteGraph";
import { NoteGraphList } from "./NoteGraphList";
import { graphPointAt, useNoteGraph, type GraphPoint } from "./noteGraphState";
import { useQueryFailureText } from "./useSecondBrainFailure";

/** One note and the notes around it. */
export default function NoteNeighbors({
  environmentId,
  path,
  depth,
  show,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly depth: 1 | 2;
  readonly show: "graph" | "list";
  readonly onOpen: (point: GraphPoint) => void;
}) {
  const gt = useGT();
  const failureText = useQueryFailureText();
  const { query, source, graph: whole } = useNoteGraph(environmentId);
  const around = source === null ? null : graphAroundNote(source, path, depth);
  if (around === null || whole === null) {
    return (
      <p role="status" className="py-4 text-sm text-muted-foreground">
        {source === null && query.error !== null ? (
          failureText(query)
        ) : source?.truncated ? (
          <T>This folder holds more than the graph can show.</T>
        ) : (
          <T>Preparing the graph…</T>
        )}
      </p>
    );
  }
  const graph = makeNoteGraph(around.graph);
  // Colors as in the whole graph, where the legend explains them.
  const { groupOf } = groupNoteGraph(whole, "folder");
  const wholeIndex = new Map(whole.names.map((name, index) => [name, index]));
  if (graph.size === 1) {
    return (
      <p className="py-4 text-sm text-muted-foreground">
        <T>This note has no links yet. Write [[Note name]] to add one.</T>
      </p>
    );
  }
  const shown = new Uint8Array(graph.size).fill(1);
  const center = graph.names.indexOf(path);
  const open = (index: number) => {
    if (index !== center) onOpen(graphPointAt(graph, index));
  };
  if (show === "list") {
    return (
      <div className="border-t">
        <NoteGraphList graph={graph} shown={shown} current={center} onOpen={open} />
      </div>
    );
  }
  return (
    <div className="flex h-70 overflow-hidden rounded-lg border @min-[60rem]:h-90">
      <NoteGraph
        label={gt`Graph of this note and the notes around it`}
        graph={graph}
        shown={shown}
        groupOf={Uint8Array.from(graph.names, (name) => groupOf[wholeIndex.get(name)!]!)}
        center={center}
        levels={around.levels}
        cacheKey={null}
        onOpen={open}
      />
    </div>
  );
}
