import {
  countNoteGraphFilters,
  filterNoteGraph,
  groupNoteGraph,
} from "@t3tools/client-runtime/second-brain-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, part, plural, useGT } from "gt-react";
import { BotIcon, FilterIcon, WaypointsIcon } from "lucide-react";

import { PageEmptyState } from "../PageEmptyState";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import NoteGraph from "./NoteGraph";
import NoteGraphFilters from "./NoteGraphFilters";
import { NoteGraphList } from "./NoteGraphList";
import {
  graphPointAt,
  useNoteGraph,
  type GraphPoint,
  type NoteGraphSettings,
} from "./noteGraphState";
import { useQueryFailureText } from "./useSecondBrainFailure";

const Message = ({ children }: { readonly children: React.ReactNode }) => (
  <div className="flex min-h-0 flex-1 items-center justify-center p-6">{children}</div>
);

/** Every note and link of the folder. */
export default function NoteGraphView({
  environmentId,
  connected,
  settings,
  onChange,
  onOpen,
  onAskAgent,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly settings: NoteGraphSettings;
  readonly onChange: (settings: NoteGraphSettings) => void;
  readonly onOpen: (point: GraphPoint) => void;
  readonly onAskAgent: () => void;
}) {
  const gt = useGT();
  const failureText = useQueryFailureText();
  const { query, source, graph } = useNoteGraph(environmentId);
  if (source === null || graph === null) {
    return (
      <Message>
        {query.error === null && connected ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Preparing the graph…</T>
          </p>
        ) : (
          <PageEmptyState
            icon={<WaypointsIcon />}
            title={gt`Could not load the graph`}
            description={connected ? failureText(query) : gt`This environment is not connected.`}
          >
            <Button variant="outline" disabled={!connected} onClick={query.refresh}>
              <T>Try again</T>
            </Button>
          </PageEmptyState>
        )}
      </Message>
    );
  }
  if (graph.noteCount === 0) {
    return (
      <Message>
        <PageEmptyState
          icon={<WaypointsIcon />}
          title={gt`No notes yet`}
          description={gt`Create a note to start your graph.`}
        />
      </Message>
    );
  }
  const shown = filterNoteGraph(graph, settings.filter);
  const { groupOf } = groupNoteGraph(graph, settings.grouping);
  const filters = countNoteGraphFilters(settings.filter);
  let noteCount = 0;
  for (let index = 0; index < graph.noteCount; index += 1) noteCount += shown[index]!;
  let linkCount = 0;
  for (let at = 0; at < graph.links.length; at += 2) {
    linkCount += shown[graph.links[at]!]! & shown[graph.links[at + 1]!]!;
  }
  const open = (index: number) => onOpen(graphPointAt(graph, index));
  const notice = !connected
    ? gt`Not connected. Showing the last graph.`
    : source.truncated
      ? gt`This folder holds more than the graph can show.`
      : source.partial
        ? gt`Some notes are still being read, so there can be more links.`
        : graph.links.length === 0
          ? gt`Your notes have no links yet. Write [[Note name]] in one to link it.`
          : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2.5">
        <div className="min-w-40 flex-1">
          <h2 className="text-sm font-medium">
            <T>Note graph</T>
          </h2>
          <p role="status" className="text-xs text-muted-foreground tabular-nums">
            {gt`${plural({ count: noteCount }, { one: part`${{ count: noteCount }} note`, other: part`${{ count: noteCount }} notes` })}`}
            {" · "}
            {gt`${plural({ count: linkCount }, { one: part`${{ count: linkCount }} link`, other: part`${{ count: linkCount }} links` })}`}
          </p>
        </div>
        <Popover>
          <PopoverTrigger
            render={<Button size="sm" variant="outline" className="@min-[45rem]:hidden" />}
          >
            <FilterIcon />
            {filters === 0 ? <T>Filters</T> : gt`Filters (${{ count: filters }})`}
          </PopoverTrigger>
          <PopoverPopup align="end" className="w-80 max-w-[90vw]">
            <NoteGraphFilters
              environmentId={environmentId}
              settings={settings}
              onChange={onChange}
            />
          </PopoverPopup>
        </Popover>
        <Button size="sm" variant="outline" disabled={!connected} onClick={onAskAgent}>
          <BotIcon />
          <T>Ask for link suggestions</T>
        </Button>
        <ToggleGroup
          aria-label={gt`Show the notes as`}
          value={[settings.show]}
          onValueChange={([next]) => {
            if (next === "graph" || next === "list") onChange({ ...settings, show: next });
          }}
        >
          <Toggle value="graph">
            <T>Graph</T>
          </Toggle>
          <Toggle value="list">
            <T context="notes one under the other">List</T>
          </Toggle>
        </ToggleGroup>
      </div>
      {notice === null ? null : (
        <p role="status" className="shrink-0 px-4 pb-2 text-xs text-muted-foreground">
          {notice}
        </p>
      )}
      {!shown.includes(1) ? (
        <Message>
          <p role="status" className="text-sm text-muted-foreground">
            <T>No notes match the filters.</T>
          </p>
        </Message>
      ) : settings.show === "list" ? (
        <ScrollArea className="min-h-0 flex-1">
          <div className="border-t px-3 pb-6">
            <NoteGraphList graph={graph} shown={shown} onOpen={open} />
          </div>
        </ScrollArea>
      ) : (
        <div className="flex min-h-0 flex-1 border-t">
          <NoteGraph
            label={gt`Graph of the notes and their links`}
            graph={graph}
            shown={shown}
            groupOf={groupOf}
            center={null}
            levels={null}
            cacheKey={environmentId}
            onOpen={open}
          />
        </div>
      )}
    </div>
  );
}
