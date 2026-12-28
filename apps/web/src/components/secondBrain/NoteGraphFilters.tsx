import {
  groupNoteGraph,
  NO_NOTE_GRAPH_FILTER,
  countNoteGraphFilters,
  noteGraphFolders,
  type NoteGraphFilter,
} from "@t3tools/client-runtime/second-brain-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useId } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { CatalogCombobox } from "../settings/CatalogCombobox";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { NOTE_GROUP_STYLES, NOTE_SHAPE_CORNERS } from "./noteGraphPalette";
import { useNoteGraph, type NoteGraphSettings } from "./noteGraphState";

export function NoteGroupMark({ group }: { readonly group: number }) {
  const appearance = useRenderedAppearance();
  const style = NOTE_GROUP_STYLES[group];
  const shape = style?.shape ?? "circle";
  return (
    <svg aria-hidden viewBox="-1.5 -1.5 3 3" className="size-4 shrink-0 fill-muted-foreground">
      {shape === "circle" ? (
        <circle r={1} fill={style?.[appearance]} />
      ) : (
        <polygon
          fill={style?.[appearance]}
          points={NOTE_SHAPE_CORNERS[shape].map((corner) => corner.join(",")).join(" ")}
        />
      )}
    </svg>
  );
}

function LegendRow({
  mark,
  name,
  count,
}: {
  readonly mark: React.ReactNode;
  readonly name: string;
  readonly count: number;
}) {
  return (
    <li className="flex min-h-7 items-center gap-2 text-sm">
      {mark}
      <span dir="auto" className="min-w-0 flex-1 truncate">
        {name}
      </span>
      <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
    </li>
  );
}

export default function NoteGraphFilters({
  environmentId,
  settings,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: NoteGraphSettings;
  readonly onChange: (settings: NoteGraphSettings) => void;
}) {
  const gt = useGT();
  const folderId = useId();
  const tagId = useId();
  const { source, graph } = useNoteGraph(environmentId);
  const { filter, grouping } = settings;
  const change = (part: Partial<NoteGraphFilter>) =>
    onChange({ ...settings, filter: { ...filter, ...part } });
  if (source === null || graph === null) return null;
  const { groups, otherCount } = groupNoteGraph(graph, grouping);
  const folders = noteGraphFolders(source);
  const tags = source.tags.toSorted((left, right) => left.localeCompare(right));
  const option = (name: string) => ({ id: name, name });
  // One that is gone stays listed, so the filter that hides everything can be seen and undone.
  const withChosen = (names: ReadonlyArray<string>, chosen: string | null) =>
    chosen === null || names.includes(chosen) ? names : [chosen, ...names];
  return (
    <div className="flex flex-col gap-4">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          maxLength={200}
          aria-label={gt`Filter by title or folder`}
          placeholder={gt`Filter by title or folder`}
          value={filter.text}
          onChange={(event) => change({ text: event.currentTarget.value })}
        />
      </InputGroup>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={folderId}>
          <T context="where notes are kept">Folder</T>
        </Label>
        <CatalogCombobox
          id={folderId}
          label={gt({ context: "where notes are kept" })`Folder`}
          placeholder={gt`All folders`}
          empty={gt`No folder matches.`}
          showIds={false}
          items={[
            { id: "", name: gt`All folders` },
            ...withChosen(folders, filter.folder).map(option),
          ]}
          value={filter.folder ?? ""}
          onChange={(next) => change({ folder: next === "" ? null : next })}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={tagId}>
          <T context="a #tag in a note">Tag</T>
        </Label>
        <CatalogCombobox
          id={tagId}
          label={gt({ context: "a #tag in a note" })`Tag`}
          placeholder={gt`All tags`}
          empty={gt`No tag matches.`}
          showIds={false}
          items={[{ id: "", name: gt`All tags` }, ...withChosen(tags, filter.tag).map(option)]}
          value={filter.tag ?? ""}
          onChange={(next) => change({ tag: next === "" ? null : next })}
        />
      </div>
      <div className="flex flex-col gap-2.5">
        <Label className="justify-between">
          <T>Notes without links</T>
          <Switch checked={filter.unlinked} onCheckedChange={(unlinked) => change({ unlinked })} />
        </Label>
        <Label className="justify-between">
          <T>Notes that do not exist yet</T>
          <Switch checked={filter.missing} onCheckedChange={(missing) => change({ missing })} />
        </Label>
      </div>
      {countNoteGraphFilters(filter) === 0 ? null : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => onChange({ ...settings, filter: NO_NOTE_GRAPH_FILTER })}
        >
          <T>Clear filters</T>
        </Button>
      )}
      <section aria-label={gt`Legend`} className="flex flex-col gap-2 border-t pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">
            <T>Color by</T>
          </span>
          <ToggleGroup
            aria-label={gt`Color by`}
            value={[grouping]}
            onValueChange={([next]) => {
              if (next === "folder" || next === "tag") onChange({ ...settings, grouping: next });
            }}
          >
            <Toggle value="folder">
              <T context="where notes are kept">Folder</T>
            </Toggle>
            <Toggle value="tag">
              <T context="a #tag in a note">Tag</T>
            </Toggle>
          </ToggleGroup>
        </div>
        <ul>
          {groups.map((group, index) => (
            <LegendRow
              key={group.name}
              mark={<NoteGroupMark group={index} />}
              name={grouping === "tag" ? `#${group.name}` : group.name || gt`Outside any folder`}
              count={group.count}
            />
          ))}
          {otherCount === 0 ? null : (
            <LegendRow
              mark={<NoteGroupMark group={NOTE_GROUP_STYLES.length} />}
              name={grouping === "tag" ? gt`Other tags or none` : gt`Other folders`}
              count={otherCount}
            />
          )}
          {source.missing.length === 0 ? null : (
            <LegendRow
              mark={
                <svg aria-hidden viewBox="-1.5 -1.5 3 3" className="size-4 shrink-0">
                  <circle
                    r={0.95}
                    fill="none"
                    strokeWidth={0.3}
                    className="stroke-muted-foreground"
                  />
                </svg>
              }
              name={gt`Does not exist yet`}
              count={source.missing.length}
            />
          )}
        </ul>
      </section>
    </div>
  );
}
