import { shownNoteLinks } from "@t3tools/client-runtime/second-brain-graph";
import { T, useGT } from "gt-react";
import { MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { Button } from "../ui/button";
import { NoteGraphScene, type NoteGraphContent, type NoteGraphEvents } from "./NoteGraphScene";

export interface NoteGraphProps extends NoteGraphContent {
  readonly label: string;
  readonly onOpen: (index: number) => void;
  /** Names the place and zoom to come back to. Fixed for as long as the graph shows. */
  readonly cacheKey: string | null;
}

/** The drawing alone: whoever shows it also offers the same notes as a list. */
export default function NoteGraph({ label, onOpen, cacheKey, ...content }: NoteGraphProps) {
  const gt = useGT();
  const helpId = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const scene = useRef<NoteGraphScene | null>(null);
  const [ready, setReady] = useState(false);
  const [point, setPoint] = useState<Parameters<NoteGraphEvents["onReach"]>[0]>(null);
  const open = useEffectEvent(onOpen);
  const { graph, shown, groupOf, center, levels } = content;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the canvas, its worker and its listeners live outside React
  useEffect(() => {
    const created = new NoteGraphScene(
      canvas.current!,
      base.current!,
      { onOpen: (index) => open(index), onReach: setPoint, onReady: () => setReady(true) },
      cacheKey,
    );
    scene.current = created;
    return () => {
      scene.current = null;
      created.dispose();
    };
  }, [cacheKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the canvas what to draw
  useEffect(() => {
    scene.current?.setContent({ graph, shown, groupOf, center, levels });
  }, [graph, shown, groupOf, center, levels]);

  // An index of the graph before names another note in this one.
  const reached = point?.graph === graph ? point.index : null;
  const title = reached === null ? undefined : graph.titles[reached];
  // Notes of one title are told apart by their paths.
  const name =
    reached !== null &&
    title !== undefined &&
    graph.titles.indexOf(title) !== graph.titles.lastIndexOf(title)
      ? `${title} (${graph.names[reached]})`
      : title;
  const { outgoing, incoming } = shownNoteLinks(graph, shown, reached ?? -1);
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <canvas ref={base} aria-hidden className="absolute inset-0 size-full bg-background" />
      <canvas
        ref={canvas}
        tabIndex={0}
        role="application"
        aria-label={label}
        aria-describedby={helpId}
        className="absolute inset-0 size-full cursor-grab touch-none fill-muted-foreground stroke-ring text-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
      <p id={helpId} className="sr-only">
        <T>
          Arrow keys move the graph, plus and minus zoom, and 0 fits it. Page Down and Page Up go
          through the notes, and Enter opens one. The list shows the same links as text.
        </T>
      </p>
      <p role="status" className="sr-only">
        {name === undefined
          ? null
          : gt`${{ name }}, links to ${{ outgoing: outgoing.length }}, linked from ${{ incoming: incoming.length }}`}
      </p>
      {ready ? null : (
        <p
          role="status"
          className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground"
        >
          <T>Preparing the graph…</T>
        </p>
      )}
      <div className="absolute end-3 bottom-3 flex gap-1 rounded-lg border bg-popover p-1">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Zoom out`}
          title={gt`Zoom out`}
          onClick={() => scene.current?.zoomBy(1 / 1.4)}
        >
          <MinusIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Zoom in`}
          title={gt`Zoom in`}
          onClick={() => scene.current?.zoomBy(1.4)}
        >
          <PlusIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Fit the whole graph`}
          title={gt`Fit the whole graph`}
          onClick={() => scene.current?.fit()}
        >
          <MaximizeIcon />
        </Button>
      </div>
    </div>
  );
}
