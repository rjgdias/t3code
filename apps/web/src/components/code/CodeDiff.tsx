import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReviewDiffPreviewInput } from "@t3tools/contracts/review";
import { T, useGT } from "gt-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useRenderedAppearance } from "../../hooks/useTheme";
import {
  buildFileDiffEntries,
  resolveFileDiffPath,
  useDiffThemeName,
} from "../../lib/diffRendering";
import { observeResize } from "../../lib/observeResize";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { useEnvironmentQuery } from "../../state/query";
import { reviewEnvironment } from "../../state/review";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { DiffFilePathCopyButton } from "../DiffFilePathCopyButton";
import { DiffFileCollapseToggle } from "../diffs/DiffFileCollapseToggle";
import { DiffFileLoadingBoundary } from "../diffs/DiffFileLoadingBoundary";
import { DiffFileStatus } from "../diffs/DiffFileStatus";
import { DiffFileTree } from "../diffs/DiffFileTree";
import { diffFileTreeEntries } from "../diffs/diffFileTree.logic";
import { getDiffHeaderClickAction } from "../diffs/diffHeaderClick";
import { StyledDiffCodeView } from "../diffs/StyledDiffCodeView";
import { useCodeViewFileReveal } from "../diffs/useCodeViewFileReveal";
import { useReviewFilePatches } from "../diffs/useReviewFilePatches";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { type CodeSize, CodeStrip } from "./CodeSplit";

export interface CodeDiffTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** Null for what is not in a commit yet. */
  readonly commit: string | null;
}

/** One query per place, which the page's refresh and the diff itself share. */
export function useCodeDiffQuery(target: CodeDiffTarget | null) {
  const ignoreWhitespace = useClientSettings((settings) => settings.diffIgnoreWhitespace);
  const input: ReviewDiffPreviewInput = {
    cwd: target?.cwd ?? ".",
    ...(target?.commit ? { commitSha: target.commit } : { sourceKind: "working-tree" }),
    ignoreWhitespace,
    metadataOnly: true,
    localOnly: true,
  };
  const query = useEnvironmentQuery(
    target === null
      ? null
      : reviewEnvironment.diffPreview({ environmentId: target.environmentId, input }),
  );
  return { ...query, input, ignoreWhitespace };
}

/** A diff's files and its lines, for whoever places them. Mount it once for each target. */
export function useCodeDiff(
  target: CodeDiffTarget,
  file: string | null,
  onFile: (file: string) => void,
) {
  const theme = useRenderedAppearance();
  const { input, ignoreWhitespace, ...query } = useCodeDiffQuery(target);
  const startsFolded = useClientSettings((settings) => settings.diffFilesCollapsed);
  const source =
    query.data?.sources.find(
      ({ kind }) => kind === (target.commit === null ? "working-tree" : "commit"),
    ) ?? null;
  const patches = useReviewFilePatches({
    environmentId: target.environmentId,
    cwd: query.data?.cwd,
    source,
    baseRef: target.commit === null ? (source?.baseRef ?? null) : null,
    ignoreWhitespace,
    theme,
    previewInput: input,
    preview: null,
    startsFolded,
    localOnly: true,
  });
  const reveal = useCodeViewFileReveal();
  // Those that are not as the setting leaves them.
  const [turned, setTurned] = useState<ReadonlySet<string>>(new Set());
  const setFolded = (fileKey: string, isFolded: boolean) =>
    setTurned((current) => {
      const next = new Set(current);
      if (isFolded === startsFolded) next.delete(fileKey);
      else next.add(fileKey);
      return next;
    });
  const entries = buildFileDiffEntries(patches.renderableFiles).map((entry) => ({
    ...entry,
    path: resolveFileDiffPath(entry.fileDiff),
    // The patch can say another kind of change than the list did, so the path names the file.
    fileKey: JSON.stringify([entry.fileDiff.prevName ?? entry.fileDiff.name, entry.fileDiff.name]),
    isPending: entry.fileDiff.cacheKey?.endsWith(":pending") === true,
  }));
  const show = (path: string) => {
    const entry = entries.find((one) => one.path === path);
    if (entry === undefined) return false;
    setFolded(entry.fileKey, false);
    patches.requestFile(path);
    reveal.request(entry.fileKey);
    return true;
  };
  // The files git tracks come first, and the new ones after them. An empty list is only an answer
  // once it is whole and current.
  const isPartial = query.data?.incomplete === true;
  const isLoaded =
    source?.files !== undefined && (entries.length > 0 || (!isPartial && query.error === null));
  const isShort = query.data !== null && (isPartial || !isLoaded);
  return {
    query,
    patches,
    reveal,
    entries,
    isFolded: (fileKey: string) => turned.has(fileKey) !== startsFolded,
    setFolded,
    files: source?.files ?? [],
    isLoaded,
    isPartial,
    hasFailed: query.error !== null || (isShort && !query.isPending),
    cwd: query.data?.cwd ?? target.cwd,
    file,
    show,
    open: (path: string) => {
      show(path);
      onFile(path);
    },
  };
}
export type CodeDiffState = ReturnType<typeof useCodeDiff>;

export function CodeDiffTree({ diff }: { readonly diff: CodeDiffState }) {
  const gt = useGT();
  return (
    <DiffFileTree
      ariaLabel={gt`Changed files`}
      entries={diffFileTreeEntries(diff.entries.map(({ fileDiff }) => fileDiff))}
      selectedPath={diff.file}
      onSelectFile={diff.open}
    />
  );
}

/** Says that new files are still missing from a list that already shows the others. */
export function CodeDiffPartial({ diff }: { readonly diff: CodeDiffState }) {
  if (!diff.isPartial) return null;
  return (
    <CodeStrip>
      {diff.hasFailed ? (
        <T>New files could not be read. Refresh to try again.</T>
      ) : (
        <T>Looking for new files…</T>
      )}
    </CodeStrip>
  );
}

const SPLIT_WIDTH = 760;

/** A list this long would hold the page while it opens. */
const SELECTABLE_FILES = 300;

function CodeDiffSelect({ diff }: { readonly diff: CodeDiffState }) {
  const gt = useGT();
  const count = diff.entries.length;
  const shown = diff.entries.slice(0, SELECTABLE_FILES);
  return (
    <div className="flex shrink-0 border-b border-border/60 px-4 py-1.5">
      <Select
        // It leads to a file rather than keep one chosen, so the same one can be asked for again.
        value={null}
        onValueChange={(path: string | null) => {
          if (path !== null) diff.open(path);
        }}
      >
        <SelectTrigger size="sm" className="w-auto max-w-full" aria-label={gt`Go to a file`}>
          <SelectValue>{gt`Files (${{ count }})`}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {shown.map(({ path, fileKey }) => (
            <SelectItem key={fileKey} value={path} label={path}>
              <span dir="ltr" className="block max-w-96 truncate text-start">
                {path}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export function CodeDiffView(props: {
  readonly diff: CodeDiffState;
  /** Null where no editor can open it. */
  readonly onEditor: ((path: string) => void) | null;
}) {
  const { diff, onEditor } = props;
  const { patches, reveal } = diff;
  const appearance = useRenderedAppearance();
  const themeName = useDiffThemeName(appearance);
  const layout = useClientSettings((settings) => settings.diffLayout);
  const wordWrap = useClientSettings((settings) => settings.wordWrap);
  const hasShownFile = useRef(false);
  const [canSplit, setCanSplit] = useState(false);
  const stats = new Map(diff.files.map((file) => [file.path, file]));
  const entryOf = new Map(diff.entries.map((entry) => [entry.fileKey, entry]));
  const asked = diff.entries.some(({ path }) => path === diff.file) ? diff.file : null;
  const showAsked = useStableCallback((path: string) => {
    if (!hasShownFile.current) hasShownFile.current = diff.show(path);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls the viewer to the file in the address, once, when the list that holds it arrives.
  useEffect(() => {
    if (asked !== null) showAsked(asked);
  }, [asked, showAsked]);
  // From here on the reader decides, even if that file is still on its way.
  const takeOver = () => {
    hasShownFile.current = true;
    reveal.cancel();
  };
  const flush = useStableCallback(() => reveal.flush());
  const loadFile = useStableCallback((path: string) =>
    patches.requestFile(path, new Set(diff.entries.map((entry) => entry.path))),
  );
  const toggle = useStableCallback((fileKey: string) => {
    const isFolded = diff.isFolded(fileKey);
    diff.setFolded(fileKey, !isFolded);
    const entry = entryOf.get(fileKey);
    if (isFolded && entry) patches.requestFile(entry.path);
  });
  return (
    <div
      ref={(element) =>
        element === null
          ? undefined
          : observeResize(element, ([entry]) =>
              setCanSplit((entry?.contentRect.width ?? 0) >= SPLIT_WIDTH),
            )
      }
      className="min-h-0 min-w-0 flex-1"
      onWheelCapture={takeOver}
      onTouchStartCapture={takeOver}
      onPointerDownCapture={takeOver}
      onClickCapture={(event) => {
        const action = getDiffHeaderClickAction(event.nativeEvent);
        if (action?.type === "toggle") toggle(action.fileKey);
        else if (action !== null && onEditor !== null) onEditor(action.filePath);
        else if (action !== null) {
          const entry = diff.entries.find(({ path }) => path === action.filePath);
          if (entry) toggle(entry.fileKey);
        }
      }}
    >
      <StyledDiffCodeView
        className="h-full min-h-0 overflow-auto"
        viewerRef={reveal.attach}
        items={diff.entries.map(({ fileDiff, fileKey, fileVersion, isPending }) => {
          const collapsed = isPending || diff.isFolded(fileKey);
          return {
            id: fileKey,
            type: "diff" as const,
            fileDiff,
            // The viewer draws a file again only when this number is another one.
            version: fileVersion * 2 + Number(collapsed),
            collapsed,
          };
        })}
        // The patch in view can be cut, so the numbers are those of the list.
        unsafeCSSExtra="[data-additions-count], [data-deletions-count] { display: none; }"
        renderHeaderPrefix={(item) => {
          const entry = entryOf.get(item.id);
          return entry === undefined ? null : (
            <DiffFileCollapseToggle
              filePath={entry.path}
              fileKey={entry.fileKey}
              collapsed={item.collapsed === true}
              needsLoad={entry.isPending && !diff.isFolded(entry.fileKey)}
              onToggle={toggle}
              onLoadFile={loadFile}
            />
          );
        }}
        renderHeaderFilenameSuffix={(item) => {
          const path = entryOf.get(item.id)?.path;
          if (path === undefined) return null;
          const state = patches.fileStates.get(path);
          return (
            <>
              <span data-diff-copy-path className="inline-flex">
                <DiffFilePathCopyButton filePath={path} workspaceRoot={diff.cwd} />
              </span>
              {state?.error || state?.truncated ? (
                <DiffFileStatus error={state.error} retry={() => patches.retry(path)} />
              ) : null}
            </>
          );
        }}
        renderHeaderMetadata={(item) => {
          const stat = stats.get(entryOf.get(item.id)?.path ?? "");
          return stat === undefined ? null : (
            <DiffStatLabel additions={stat.additions} deletions={stat.deletions} />
          );
        }}
        renderCodeViewFooter={() =>
          patches.remainingFileCount > 0 ? (
            <DiffFileLoadingBoundary
              load={patches.loadNextFiles}
              count={patches.remainingFileCount}
            />
          ) : null
        }
        options={{
          theme: themeName,
          themeType: appearance,
          preferredHighlighter: PREFERRED_HIGHLIGHTER,
          diffStyle: canSplit && layout === "split" ? "split" : "unified",
          lineDiffType: "none",
          overflow: wordWrap ? "wrap" : "scroll",
          stickyHeaders: true,
          onPostRender: flush,
        }}
      />
    </div>
  );
}

/** The diff under what it belongs to: a commit or a folder. */
export function CodeDiffPane(props: {
  readonly target: CodeDiffTarget;
  readonly size: CodeSize;
  readonly file: string | null;
  readonly onFile: (file: string) => void;
  readonly onEditor: ((path: string) => void) | null;
  readonly loading: ReactNode;
  readonly empty: ReactNode;
  readonly renderError: (retry: () => void) => ReactNode;
}) {
  const diff = useCodeDiff(props.target, props.file, props.onFile);
  if (!diff.isLoaded) {
    return diff.hasFailed ? props.renderError(diff.query.refresh) : props.loading;
  }
  if (diff.entries.length === 0) return props.empty;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <CodeDiffPartial diff={diff} />
      {props.size === "wide" ? null : <CodeDiffSelect diff={diff} />}
      <div className="flex min-h-0 flex-1">
        {props.size === "wide" ? (
          <div className="flex min-h-0 w-64 shrink-0 flex-col border-e border-border/60">
            <CodeDiffTree diff={diff} />
          </div>
        ) : null}
        <CodeDiffView diff={diff} onEditor={props.onEditor} />
      </div>
    </div>
  );
}
