import { useAtomValue } from "@effect/atom-react";
import {
  draftAfterDiskChange,
  draftAfterSave,
  draftOverConflict,
  isDraftChanged,
  noteFolder,
  notePathFromLink,
  startNoteDraft,
  type NoteDraft,
} from "@t3tools/client-runtime/second-brain";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type SecondBrainNote, SecondBrainNoteNotFoundError } from "@t3tools/contracts/secondBrain";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { frontmatterTags } from "@t3tools/shared/noteTags";
import { useBlocker } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  EllipsisIcon,
  FileXIcon,
  PencilIcon,
  TriangleAlertIcon,
  WaypointsIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { flushSync } from "react-dom";

import { requestConfirmDialog } from "../../confirmDialog";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { lazyPanel } from "../../lib/lazyPanel";
import { cn } from "../../lib/utils";
import type { MarkdownExtensions } from "../../markdown/wordsHast";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { PageEmptyState } from "../PageEmptyState";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { NoteDiff } from "./NoteDiff";
import { NoteEditor } from "./NoteEditor";
import type { GraphPoint } from "./noteGraphState";
import { useCommandFailureText, useQueryFailureText } from "./useSecondBrainFailure";

const NoteNeighbors = lazyPanel(
  () => import("./NoteNeighbors"),
  <p role="status" className="py-4 text-sm text-muted-foreground">
    <T>Preparing the graph…</T>
  </p>,
);

const NOTE_MARKDOWN: MarkdownExtensions = { wikiLinks: true };
const TAGGED_NOTE_MARKDOWN: MarkdownExtensions = { wikiLinks: true, noteTags: true };
const isNoteNotFound = Schema.is(SecondBrainNoteNotFoundError);

export interface NearbyGraph {
  readonly open: boolean;
  readonly depth: 1 | 2;
  readonly show: "graph" | "list";
}

/** What a server that indexes tags and links adds to a note; null for one that does not. */
export interface NoteConnections {
  readonly nearby: NearbyGraph;
  readonly onNearbyChange: (nearby: NearbyGraph) => void;
  readonly onTag: (tag: string) => void;
  readonly onOpenPoint: (point: GraphPoint) => void;
  readonly onOpenGraph: () => void;
  readonly onAskAgent: () => void;
}

export interface NoteNavigation {
  readonly openNote: (path: string, options?: { edit?: boolean; replace?: boolean }) => void;
  readonly closeNote: () => void;
}

const NOTE_TAG =
  "cursor-pointer text-start text-foreground underline-offset-4 outline-none hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function NearbySection({
  environmentId,
  path,
  connections,
  headingId,
}: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly connections: NoteConnections;
  readonly headingId: string;
}) {
  const gt = useGT();
  const { nearby, onNearbyChange } = connections;
  return (
    <section aria-labelledby={headingId} className="mt-10 border-t pt-4">
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-medium text-foreground">
          <button
            type="button"
            id={headingId}
            aria-expanded={nearby.open}
            className="flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md pe-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => onNearbyChange({ ...nearby, open: !nearby.open })}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-muted-foreground rtl:-scale-x-100",
                nearby.open && "rotate-90 rtl:rotate-90",
              )}
            />
            <T>Nearby notes</T>
          </button>
        </h2>
        {nearby.open ? (
          <>
            <ToggleGroup
              aria-label={gt`How far to follow links`}
              value={[String(nearby.depth)]}
              onValueChange={([next]) => {
                if (next === "1" || next === "2") {
                  onNearbyChange({ ...nearby, depth: next === "1" ? 1 : 2 });
                }
              }}
            >
              <Toggle value="1">
                <T>1 link</T>
              </Toggle>
              <Toggle value="2">
                <T>2 links</T>
              </Toggle>
            </ToggleGroup>
            <ToggleGroup
              aria-label={gt`Show the notes as`}
              value={[nearby.show]}
              onValueChange={([next]) => {
                if (next === "graph" || next === "list") onNearbyChange({ ...nearby, show: next });
              }}
            >
              <Toggle value="graph">
                <T>Graph</T>
              </Toggle>
              <Toggle value="list">
                <T context="notes one under the other">List</T>
              </Toggle>
            </ToggleGroup>
            <Button size="sm" variant="ghost" onClick={connections.onOpenGraph}>
              <T>Open the whole graph</T>
            </Button>
          </>
        ) : null}
      </div>
      {nearby.open ? (
        <div className="pt-2">
          <NoteNeighbors
            environmentId={environmentId}
            path={path}
            depth={nearby.depth}
            show={nearby.show}
            onOpen={connections.onOpenPoint}
          />
        </div>
      ) : null}
    </section>
  );
}

function NoteBody({
  environmentId,
  note,
  connections,
  nearbyId,
  canWrite,
  onOpen,
  onCreateFromLink,
}: {
  readonly environmentId: EnvironmentId;
  readonly note: SecondBrainNote;
  readonly connections: NoteConnections | null;
  readonly nearbyId: string;
  readonly canWrite: boolean;
  readonly onOpen: (path: string) => void;
  readonly onCreateFromLink: (target: string) => void;
}) {
  const gt = useGT();
  const text = maskMarkdownFrontmatter(note.contents);
  // Most notes start with their own title; the others show the file's name in its place.
  const titled = /^#[ \t]/.test(text.trimStart());
  const targets = new Map(note.links.map((link) => [link.target, link.path]));
  const tags = connections === null ? [] : frontmatterTags(note.contents);
  return (
    <article className="mx-auto w-full max-w-190 px-6 pb-12 @min-[60rem]:px-10">
      {titled ? null : (
        <h1 dir="auto" className="pb-4 text-2xl font-semibold text-foreground">
          {note.title}
        </h1>
      )}
      {connections === null || tags.length === 0 ? null : (
        <ul aria-label={gt`Tags`} className="flex flex-wrap gap-x-3 gap-y-1 pb-4 text-sm">
          {tags.map((tag) => (
            <li key={tag}>
              <button
                type="button"
                className={NOTE_TAG}
                aria-label={gt`Show the notes with the tag ${{ tag }}`}
                onClick={() => connections.onTag(tag)}
              >
                #{tag}
              </button>
            </li>
          ))}
        </ul>
      )}
      {text.trim() === "" ? (
        <p className="text-sm text-muted-foreground">
          <T>This note is empty.</T>
        </p>
      ) : (
        <ChatMarkdown
          text={text}
          cwd={undefined}
          environmentId={environmentId}
          extensions={connections === null ? NOTE_MARKDOWN : TAGGED_NOTE_MARKDOWN}
          readableCode
          renderNoteTag={(tag) => (
            <button
              type="button"
              className={NOTE_TAG}
              aria-label={gt`Show the notes with the tag ${{ tag }}`}
              onClick={() => connections?.onTag(tag)}
            >
              #{tag}
            </button>
          )}
          className="text-base/[1.65]"
          renderWikiLink={(target, label) => {
            const path = targets.get(target) ?? null;
            if (path !== null) {
              return (
                <button
                  type="button"
                  className="cursor-pointer text-start text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  onClick={() => onOpen(path)}
                >
                  {label}
                </button>
              );
            }
            return canWrite ? (
              <button
                type="button"
                className="cursor-pointer text-start text-muted-foreground underline decoration-dashed underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                aria-label={gt`Create the note ${{ name: label }}`}
                onClick={() => onCreateFromLink(target)}
              >
                {label}
              </button>
            ) : (
              <span className="text-muted-foreground underline decoration-dashed underline-offset-4">
                {label}
              </span>
            );
          }}
        />
      )}
      {connections === null ? null : (
        <NearbySection
          environmentId={environmentId}
          path={note.path}
          connections={connections}
          headingId={nearbyId}
        />
      )}
      <section aria-labelledby="note-backlinks" className="mt-10 border-t pt-4">
        <h2 id="note-backlinks" className="text-sm font-medium text-foreground">
          {gt`Linked from (${{ count: note.backlinkCount }})`}
        </h2>
        {note.backlinks.length === 0 && !note.backlinksPartial ? (
          <p className="pt-1 text-sm text-muted-foreground">
            <T>No other note links here yet.</T>
          </p>
        ) : (
          <ul className="-mx-2 pt-1">
            {note.backlinks.map((source) => (
              <li key={source.path}>
                <button
                  type="button"
                  className="flex min-h-9 w-full cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => onOpen(source.path)}
                >
                  <span dir="auto" className="min-w-0 truncate">
                    {source.title}
                  </span>
                  <span dir="auto" className="min-w-0 truncate text-xs text-muted-foreground">
                    {noteFolder(source.path)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {note.backlinksPartial ? (
          <p role="status" className="pt-1 text-xs text-muted-foreground">
            <T>Some notes are still being read, so there can be more.</T>
          </p>
        ) : null}
      </section>
    </article>
  );
}

export function NoteDocument({
  environmentId,
  path,
  editing,
  connected,
  connections,
  openNote,
  closeNote,
  onRename,
}: NoteNavigation & {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly editing: boolean;
  readonly connected: boolean;
  readonly connections: NoteConnections | null;
  readonly onRename: () => void;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailureText();
  const queryFailure = useQueryFailureText();
  const note = useEnvironmentQuery(secondBrainEnvironment.note({ environmentId, input: { path } }));
  const canWrite = useAtomValue(secondBrainEnvironment.save.permissionAtom(environmentId));
  const create = useAtomCommand(secondBrainEnvironment.create, { reportFailure: false });
  const save = useAtomCommand(secondBrainEnvironment.save, { reportFailure: false });
  const nearbyId = useId();
  const remove = useAtomCommand(secondBrainEnvironment.remove, { reportFailure: false });

  const gone = isNoteNotFound(note.failure);
  const disk = gone || note.data === null ? null : note.data;
  const diskVersion = gone ? null : note.data?.revision;
  const [seenVersion, setSeenVersion] = useState(diskVersion);
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  // Counts the times the editor has to take a text the user did not type.
  const [editorKey, setEditorKey] = useState(0);
  const [comparing, setComparing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (diskVersion !== seenVersion) {
    setSeenVersion(diskVersion);
    if (draft !== null && diskVersion !== undefined) {
      const next = draftAfterDiskChange(draft, disk);
      setDraft(next);
      if (next.text !== draft.text) setEditorKey((key) => key + 1);
    }
  }
  if (editing && draft === null && disk !== null) setDraft(startNoteDraft(disk));
  if (!editing && draft !== null) {
    setDraft(null);
    setComparing(false);
    setProblem(null);
  }

  const dirty = draft !== null && isDraftChanged(draft);
  const conflict = saving ? undefined : draft?.conflict;
  useBlocker({
    shouldBlockFn: async ({ current, next }) =>
      dirty &&
      // A dialog over the note changes the address too, and the draft stays under it.
      !(
        current.routeId === "/_chat/second-brain" &&
        next.routeId === current.routeId &&
        next.search.edit === true &&
        next.search.note === path &&
        next.search.view === current.search.view &&
        (next.search.env === environmentId || next.search.env === current.search.env)
      ) &&
      !(await (requestConfirmDialog(gt`Leave without saving? Your changes to this note are lost.`, {
        variant: "destructive",
      }) ?? Promise.resolve(false))),
    enableBeforeUnload: () => dirty,
  });

  const replaceDraft = (next: NoteDraft) => {
    setDraft(next);
    setEditorKey((key) => key + 1);
    setComparing(false);
    setProblem(null);
  };
  const saveNow = async (typed?: string) => {
    if (draft === null || saving || !connected || !canWrite) return;
    const deleted = draft.conflict === null;
    const text = typed ?? draft.text;
    if (!deleted && (!isDraftChanged({ ...draft, text }) || draft.conflict !== undefined)) return;
    setSaving(true);
    setProblem(null);
    const result = deleted
      ? await create({ environmentId, input: { path, contents: text } })
      : await save({
          environmentId,
          input: { path, contents: text, revision: draft.base.revision },
        });
    setSaving(false);
    if (result._tag === "Failure") {
      setProblem(commandFailure(result));
      note.refresh();
      return;
    }
    const written = { contents: text, revision: result.value.revision };
    setDraft((current) =>
      current === null
        ? null
        : draftAfterSave(deleted ? { ...current, conflict: undefined } : current, written),
    );
  };
  const copyDraft = () => {
    if (draft === null) return;
    void writeTextToClipboard(draft.text).catch(() => setProblem(gt`Could not copy the text.`));
  };
  const createFromLink = async (target: string) => {
    const newPath = notePathFromLink(target, path);
    if (newPath === null) return;
    const result = await create({ environmentId, input: { path: newPath, contents: "" } });
    if (result._tag === "Success") openNote(result.value.path, { edit: true });
    else setProblem(commandFailure(result));
  };
  const deleteNow = async () => {
    if (disk === null) return;
    const confirmed = await (requestConfirmDialog(
      gt`Move ${{ name: disk.title }} to the trash? You can restore it from there.`,
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    const result = await remove({ environmentId, input: { path, revision: disk.revision } });
    if (result._tag === "Success") closeNote();
    else setProblem(commandFailure(result));
  };

  if (draft === null && note.data === null && !gone) {
    return note.error === null ? (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        <T>Loading the note…</T>
      </p>
    ) : (
      <div className="flex flex-1 items-center justify-center p-6">
        <PageEmptyState
          icon={<FileXIcon />}
          title={gt`Could not open the note`}
          description={connected ? queryFailure(note) : gt`This environment is not connected.`}
        />
      </div>
    );
  }
  if (draft === null && gone) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <PageEmptyState
          icon={<FileXIcon />}
          title={gt`This note is no longer here`}
          description={gt`It was moved, renamed or deleted. Notes deleted in T3 Code are in the trash.`}
        />
      </div>
    );
  }

  const status = !connected
    ? gt`Not connected`
    : saving
      ? gt`Saving…`
      : dirty
        ? gt`Unsaved changes`
        : draft !== null
          ? gt`Saved`
          : canWrite
            ? null
            : gt`Read-only`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-12 shrink-0 items-center gap-2 px-6 @min-[60rem]:px-10">
        <p dir="auto" className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {path}
        </p>
        <span role="status" className="shrink-0 text-xs text-muted-foreground">
          {status}
        </span>
        {draft === null && connections !== null ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Show nearby notes`}
            title={gt`Show nearby notes`}
            onClick={() => {
              flushSync(() => connections.onNearbyChange({ ...connections.nearby, open: true }));
              const heading = document.getElementById(nearbyId);
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView({ block: "start" });
            }}
          >
            <WaypointsIcon />
          </Button>
        ) : null}
        {draft !== null ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => openNote(path, { replace: true })}
            >
              <T context="verb, stop editing the note">Close editor</T>
            </Button>
            <Button
              size="sm"
              disabled={!dirty || saving || !connected || !canWrite || conflict !== undefined}
              onClick={() => void saveNow()}
            >
              <T context="verb, save the note">Save</T>
            </Button>
          </>
        ) : canWrite ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={!connected}
              onClick={() => openNote(path, { edit: true, replace: true })}
            >
              <PencilIcon />
              <T context="verb, edit the note">Edit</T>
            </Button>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    disabled={!connected}
                    aria-label={gt`More note actions`}
                  />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={onRename}>
                  <T>Rename or move…</T>
                </MenuItem>
                {connections === null ? null : (
                  <MenuItem onClick={connections.onAskAgent}>
                    <T>Ask for link suggestions…</T>
                  </MenuItem>
                )}
                <MenuItem variant="destructive" onClick={() => void deleteNow()}>
                  <T>Move to trash</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        ) : null}
      </div>
      {problem === null ? null : (
        <div className="shrink-0 px-6 pb-3 @min-[60rem]:px-10">
          <Alert variant="error" role="alert">
            <TriangleAlertIcon />
            <AlertDescription>
              <span className="text-foreground">{problem}</span>
            </AlertDescription>
          </Alert>
        </div>
      )}
      {draft === null || conflict === undefined ? null : (
        <div className="shrink-0 px-6 pb-3 @min-[60rem]:px-10">
          <Alert variant="warning" role="alert">
            <TriangleAlertIcon />
            <AlertTitle>
              {conflict === null
                ? gt`Another program deleted this note`
                : gt`Another program changed this note`}
            </AlertTitle>
            <AlertDescription>
              <span className="text-foreground">
                {conflict === null
                  ? gt`Your text is still here. Save it as a new note to keep it.`
                  : gt`Your text is still here and nothing was overwritten. Compare the two before you choose.`}
              </span>
            </AlertDescription>
            <AlertAction>
              <Button size="xs" variant="outline" onClick={copyDraft}>
                <T>Copy my text</T>
              </Button>
              {conflict === null ? (
                <Button size="xs" disabled={!connected} onClick={() => void saveNow()}>
                  <T>Save as a new note</T>
                </Button>
              ) : (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => replaceDraft(startNoteDraft(conflict))}
                  >
                    <T>Use the new version</T>
                  </Button>
                  {comparing ? (
                    <Button
                      size="xs"
                      onClick={() => {
                        setDraft(draftOverConflict(draft));
                        setComparing(false);
                      }}
                    >
                      <T>Keep my text</T>
                    </Button>
                  ) : (
                    <Button size="xs" onClick={() => setComparing(true)}>
                      <T context="verb, compare two versions of a note">Compare</T>
                    </Button>
                  )}
                </>
              )}
            </AlertAction>
          </Alert>
        </div>
      )}
      {draft === null ? (
        <ScrollArea className="min-h-0 flex-1">
          {note.data === null ? null : (
            <NoteBody
              environmentId={environmentId}
              note={note.data}
              connections={connections}
              nearbyId={nearbyId}
              canWrite={canWrite && connected}
              onOpen={openNote}
              onCreateFromLink={(target) => void createFromLink(target)}
            />
          )}
        </ScrollArea>
      ) : comparing && conflict != null ? (
        <NoteDiff path={path} before={conflict.contents} after={draft.text} />
      ) : (
        <NoteEditor
          key={editorKey}
          path={path}
          initialText={draft.text}
          onChange={(text) =>
            setDraft((current) => (current === null ? null : { ...current, text }))
          }
          onSave={(text) => void saveNow(text)}
        />
      )}
    </div>
  );
}
