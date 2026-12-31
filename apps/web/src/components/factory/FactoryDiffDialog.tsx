import type { CodeViewHandle } from "@pierre/diffs/react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDiffInput } from "@t3tools/contracts/factory";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import {
  buildFileDiffEntries,
  getRenderablePatch,
  resolveFileDiffPath,
  useDiffThemeName,
} from "../../lib/diffRendering";
import { observeResize } from "../../lib/observeResize";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { DiffFileTree } from "../diffs/DiffFileTree";
import { diffFileTreeEntries } from "../diffs/diffFileTree.logic";
import { StyledDiffCodeView } from "../diffs/StyledDiffCodeView";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export interface DiffPlace {
  readonly file: string;
  readonly line: number | null;
}

export interface FactoryDiffView {
  readonly key: string;
  readonly label: string;
  readonly input: FactoryDiffInput;
}

const TREE_WIDTH = 760;

/** The code of one or several views, one at a time, with the files beside it where there is room. */
export function FactoryDiffDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly views: ReadonlyArray<FactoryDiffView>;
  readonly initialView: string;
  /** Where the first view opens. */
  readonly place: DiffPlace | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [viewKey, setViewKey] = useState(props.initialView);
  const view = props.views.find(({ key }) => key === viewKey) ?? props.views[0]!;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="h-[85dvh] w-[min(92vw,72rem)] max-w-none">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          {props.views.length > 1 ? (
            <ToggleGroup
              aria-label={gt`What to compare`}
              value={[view.key]}
              onValueChange={([next]) => {
                if (typeof next === "string") setViewKey(next);
              }}
            >
              {props.views.map(({ key, label }) => (
                <Toggle key={key} value={key}>
                  {label}
                </Toggle>
              ))}
            </ToggleGroup>
          ) : null}
        </DialogHeader>
        <Diff
          key={view.key}
          environmentId={props.environmentId}
          input={view.input}
          place={view.key === props.initialView ? props.place : null}
        />
      </DialogPopup>
    </Dialog>
  );
}

function Diff(props: {
  readonly environmentId: EnvironmentId;
  readonly input: FactoryDiffInput;
  readonly place: DiffPlace | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState(props.place?.file ?? null);
  const viewerRef = useRef<CodeViewHandle<undefined, undefined> | null>(null);
  const hasOpenedPlace = useRef(false);
  const query = useEnvironmentQuery(
    serverEnvironment.factoryDiff({ environmentId: props.environmentId, input: props.input }),
  );
  if (query.data === null) {
    return (
      <div className="flex flex-1 flex-col items-start gap-2 p-6 text-sm text-muted-foreground">
        {query.error === null ? (
          <p role="status">
            <T>Loading…</T>
          </p>
        ) : (
          <>
            <p role="alert">
              <T>This code could not be read. Its folder may be gone.</T>
            </p>
            <Button size="sm" variant="outline" onClick={query.refresh}>
              <T>Try again</T>
            </Button>
          </>
        )}
      </div>
    );
  }
  const patch = getRenderablePatch(query.data.diff, "factory", undefined, m);
  if (patch === null) {
    return (
      <p className="flex-1 p-6 text-sm text-muted-foreground">
        <T>There is no difference.</T>
      </p>
    );
  }
  if (patch.kind === "raw") {
    return (
      <pre dir="ltr" className="min-h-0 flex-1 overflow-auto p-6 font-mono text-xs">
        {patch.text}
      </pre>
    );
  }
  const entries = buildFileDiffEntries(patch.files);
  const idOf = (path: string) =>
    entries.find(({ fileDiff }) => resolveFileDiffPath(fileDiff) === path)?.fileKey;
  const show = (handle: CodeViewHandle<undefined, undefined> | null, place: DiffPlace) => {
    const id = idOf(place.file);
    if (id === undefined) return;
    handle?.scrollTo(
      place.line === null || place.line < 1
        ? { type: "item", id, align: "start" }
        : { type: "line", id, lineNumber: place.line, side: "additions", align: "center" },
    );
  };
  return (
    <div
      ref={(element) =>
        element === null
          ? undefined
          : observeResize(element, ([entry]) => setWidth(entry?.contentRect.width ?? 0))
      }
      className="flex min-h-0 flex-1 flex-col border-t"
    >
      {query.data.truncated ? (
        <p className="shrink-0 border-b px-4 py-2 text-xs text-warning-foreground">
          <T>This is too large to show whole. The end is left out.</T>
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        {width >= TREE_WIDTH ? (
          <div className="flex min-h-0 w-64 shrink-0 flex-col border-e">
            <DiffFileTree
              entries={diffFileTreeEntries(patch.files)}
              selectedPath={selected}
              ariaLabel={gt`Changed files`}
              onSelectFile={(file) => {
                setSelected(file);
                show(viewerRef.current, { file, line: null });
              }}
            />
          </div>
        ) : null}
        <StyledDiffCodeView
          className="min-h-0 min-w-0 flex-1 overflow-auto"
          viewerRef={(handle: CodeViewHandle<undefined, undefined> | null) => {
            // The viewer makes a new handle on each render.
            viewerRef.current = handle;
            if (handle === null || hasOpenedPlace.current) return;
            hasOpenedPlace.current = true;
            if (props.place !== null) show(handle, props.place);
          }}
          items={entries.map(({ fileDiff, fileKey, fileVersion }) => ({
            id: fileKey,
            type: "diff" as const,
            fileDiff,
            version: fileVersion,
          }))}
          options={{
            theme,
            themeType: appearance,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
            overflow: "wrap",
            diffStyle: "unified",
          }}
        />
      </div>
    </div>
  );
}
