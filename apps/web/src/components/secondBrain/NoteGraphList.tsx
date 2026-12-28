import { shownNoteLinks, type NoteGraph } from "@t3tools/client-runtime/second-brain-graph";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { NOTE_ROW } from "./NoteList";

const PAGE_SIZE = 100;

interface ListProps {
  readonly graph: NoteGraph;
  /** 1 for each point to list. */
  readonly shown: Uint8Array;
  /** The note already open, which has nothing to open. */
  readonly current?: number | undefined;
  readonly onOpen: (index: number) => void;
}

function More({ left, onMore }: { readonly left: number; readonly onMore: () => void }) {
  const gt = useGT();
  return left <= 0 ? null : (
    <li>
      <Button size="sm" variant="ghost" onClick={onMore}>
        {gt`Show more (${{ count: left }})`}
      </Button>
    </li>
  );
}

/** A title with what tells it from another note of the same title. */
function PointName({
  graph,
  current,
  index,
}: Omit<ListProps, "onOpen" | "shown"> & { readonly index: number }) {
  return (
    <span className="min-w-0 flex-1">
      <span dir="auto" className="block truncate">
        {graph.titles[index]}
      </span>
      <span dir="auto" className="block truncate text-xs text-muted-foreground">
        {index >= graph.noteCount ? (
          <T>Does not exist yet</T>
        ) : (
          <>
            {[graph.names[index], ...graph.tags[index]!.map((tag) => `#${tag}`)].join(" · ")}
            {index === current ? (
              <>
                {" · "}
                <T>The open note</T>
              </>
            ) : null}
          </>
        )}
      </span>
    </span>
  );
}

function Links({
  graph,
  current,
  onOpen,
  title,
  indexes,
}: Omit<ListProps, "shown"> & { readonly title: string; readonly indexes: ReadonlyArray<number> }) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  if (indexes.length === 0) return null;
  return (
    <div>
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <ul>
        {indexes.slice(0, limit).map((index) => (
          <li key={index}>
            {index === current ? (
              <div className="flex min-h-12 items-center px-2 py-1.5 text-sm">
                <PointName graph={graph} current={current} index={index} />
              </div>
            ) : (
              <button
                type="button"
                className={cn(NOTE_ROW, "min-h-12 py-1.5")}
                onClick={() => onOpen(index)}
              >
                <PointName graph={graph} index={index} />
              </button>
            )}
          </li>
        ))}
        <More left={indexes.length - limit} onMore={() => setLimit(limit + PAGE_SIZE)} />
      </ul>
    </div>
  );
}

function Row({ graph, shown, current, onOpen, index }: ListProps & { readonly index: number }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { outgoing, incoming } = shownNoteLinks(graph, shown, index);
  const links = { graph, current, onOpen };
  return (
    <li className="border-b">
      <button
        type="button"
        className={cn(NOTE_ROW, "min-h-12 py-1.5")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground rtl:-scale-x-100",
            open && "rotate-90 rtl:rotate-90",
          )}
        />
        <PointName graph={graph} current={current} index={index} />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {gt`Links to ${{ outgoing: outgoing.length }}, linked from ${{ incoming: incoming.length }}`}
        </span>
      </button>
      {open ? (
        <div className="flex flex-col gap-2 pb-3 ps-8 pe-2">
          {index === current ? null : (
            <div>
              <Button size="sm" variant="outline" onClick={() => onOpen(index)}>
                {index < graph.noteCount ? (
                  <T>Open note</T>
                ) : (
                  gt`Create the note ${{ name: graph.titles[index]! }}`
                )}
              </Button>
            </div>
          )}
          <Links {...links} title={gt`Links to`} indexes={outgoing} />
          <Links {...links} title={gt`Linked from`} indexes={incoming} />
        </div>
      ) : null}
    </li>
  );
}

/** The graph as text, for keyboards, screen readers and whoever prefers to read it. */
export function NoteGraphList(props: ListProps) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const { graph, shown } = props;
  const cites = graph.incoming.map((sources) => sources.filter((from) => shown[from] === 1).length);
  const points = Array.from({ length: graph.size }, (_, index) => index)
    .filter((index) => shown[index] === 1)
    .sort((left, right) => cites[right]! - cites[left]!);
  return (
    <ul>
      {points.slice(0, limit).map((index) => (
        <Row key={graph.names[index]} {...props} index={index} />
      ))}
      <More left={points.length - limit} onMore={() => setLimit(limit + PAGE_SIZE)} />
    </ul>
  );
}
