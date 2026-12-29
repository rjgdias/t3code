import { useAtomValue } from "@effect/atom-react";
import {
  formatPendingCount,
  noteFileName,
  notePathFromLink,
  notePathFromName,
} from "@t3tools/client-runtime/second-brain";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  BrainIcon,
  FileTextIcon,
  FolderCogIcon,
  FolderXIcon,
  PlusIcon,
  Trash2Icon,
  WaypointsIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { isElectron } from "~/env";
import { requestConfirmDialog } from "../../confirmDialog";
import { lazyPanel } from "../../lib/lazyPanel";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  useNoteSyncEnvironmentIds,
  usePrimaryEnvironmentId,
  useSecondBrainEnvironmentIds,
} from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { PageEmptyState } from "../PageEmptyState";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { NoteDocument, type NearbyGraph, type NoteConnections } from "./NoteDocument";
import { NoteFolderDialog } from "./NoteFolderDialog";
import { INITIAL_NOTE_GRAPH_SETTINGS, type GraphPoint } from "./noteGraphState";
import { NoteList } from "./NoteList";
import { NoteNameDialog } from "./NoteNameDialog";
import { NoteRenameDialog } from "./NoteRenameDialog";
import { NoteTrash } from "./NoteTrash";
import { READABLE_MUTED } from "./readableMuted";
import { NoteSyncButton, NoteSyncNotice } from "./sync/NoteSyncButton";
import { SuggestionList, SuggestionReview } from "./SuggestionReview";
import { useAskForLinks } from "./useAskForLinks";
import { useRevisitNotes } from "./useRevisitNotes";
import { useCommandFailureText, useQueryFailureText } from "./useSecondBrainFailure";

export interface SecondBrainSearch {
  readonly env?: string | undefined;
  readonly note?: string | undefined;
  readonly suggestion?: string | undefined;
  readonly view?: "graph" | "suggestions" | "trash";
  readonly edit?: boolean;
  /** Lists only the notes with this tag. */
  readonly tag?: string | undefined;
  /** Shows how the notes sync with their repository, or sets it up. */
  readonly sync?: boolean;
}

const loadingGraph = (
  <p role="status" className="m-auto p-6 text-sm text-muted-foreground">
    <T>Preparing the graph…</T>
  </p>
);
const NoteGraphView = lazyPanel(() => import("./NoteGraphView"), loadingGraph);
const NoteGraphFilters = lazyPanel(() => import("./NoteGraphFilters"));

const PANEL_FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

const Centered = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex min-h-0 flex-1 items-center justify-center scrollbar-gutter-both overflow-auto p-6">
    {children}
  </div>
);

function Workspace({
  environmentId,
  connected,
  hasGraph,
  search,
  go,
  onChooseFolder,
  onSync,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  /** Whether the server knows tags and links, which older ones do not. */
  readonly hasGraph: boolean;
  readonly search: SecondBrainSearch;
  readonly go: (next: SecondBrainSearch, replace?: boolean) => Promise<void>;
  readonly onChooseFolder: () => void;
  /** Null where notes cannot be kept in a repository. */
  readonly onSync: (() => void) | null;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailureText();
  const queryFailure = useQueryFailureText();
  const status = useEnvironmentQuery(secondBrainEnvironment.status({ environmentId, input: {} }));
  const root = useEnvironmentQuery(
    status.data === null || status.data.state === "missing"
      ? null
      : secondBrainEnvironment.list({ environmentId, input: { folder: "", offset: 0 } }),
  );
  const pending =
    useAtomValue(secondBrainEnvironment.activityAtom(environmentId))?.pendingSuggestions ?? 0;
  const canWrite = useAtomValue(secondBrainEnvironment.create.permissionAtom(environmentId));
  const canSetFolder = useAtomValue(secondBrainEnvironment.setFolder.permissionAtom(environmentId));
  const create = useAtomCommand(secondBrainEnvironment.create, { reportFailure: false });
  const [naming, setNaming] = useState(false);
  // These outlive the open note, which a rename or a click in the graph replaces.
  const [renaming, setRenaming] = useState<string | null>(null);
  const [nearby, setNearby] = useState<NearbyGraph>({ open: false, depth: 1, show: "graph" });
  const [graphSettings, setGraphSettings] = useState(INITIAL_NOTE_GRAPH_SETTINGS);
  const askForLinks = useAskForLinks(environmentId);
  useRevisitNotes(environmentId);

  const view = search.view === "graph" && !hasGraph ? "notes" : (search.view ?? "notes");
  const tag = hasGraph ? search.tag : undefined;
  const selected =
    view === "suggestions" ? search.suggestion : view === "notes" ? search.note : undefined;
  const listPanel = useRef<HTMLElement>(null);
  const openPanel = useRef<HTMLElement>(null);
  const lastSelected = useRef(selected);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus lives in the DOM, and the control that held it is hidden or gone only after the commit
  useEffect(() => {
    const previous = lastSelected.current;
    lastSelected.current = selected;
    if (previous === selected) return;
    const focused = document.activeElement;
    // The workspace's own focus recovery may have put it on the list as a whole already.
    if (
      focused !== null &&
      focused !== document.body &&
      focused !== listPanel.current &&
      focused.getClientRects().length > 0
    ) {
      return;
    }
    if (selected !== undefined) {
      openPanel.current?.focus();
      return;
    }
    const row = [...(listPanel.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])].find(
      (candidate) => candidate.dataset.row === previous,
    );
    (row ?? listPanel.current)?.focus();
  }, [selected]);
  const env = { env: environmentId };
  const notes = { ...env, ...(tag === undefined ? {} : { tag }) };
  const openNote = (path: string, options?: { edit?: boolean; replace?: boolean }) =>
    go({ ...notes, note: path, ...(options?.edit ? { edit: true } : {}) }, options?.replace);

  if (status.data === null) {
    return (
      <Centered>
        {status.error === null && connected ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading notes…</T>
          </p>
        ) : (
          <PageEmptyState
            icon={<FolderXIcon />}
            title={connected ? gt`Could not read the notes` : gt`This environment is not connected`}
            description={
              connected ? queryFailure(status) : gt`Its notes show again when it reconnects.`
            }
          />
        )}
      </Centered>
    );
  }
  const { state, directory } = status.data;
  const chooseFolder = canSetFolder ? (
    <Button variant="outline" disabled={!connected} onClick={onChooseFolder}>
      <T>Choose folder</T>
    </Button>
  ) : null;
  // What can hold a draft stays open, so the draft survives a folder that goes away for a moment.
  const canHoldDraft = search.edit === true || (view === "suggestions" && selected !== undefined);
  if ((state === "missing" || state === "unreadable" || state === "refused") && !canHoldDraft) {
    return (
      <Centered>
        <PageEmptyState
          icon={<FolderXIcon />}
          title={gt`The notes folder cannot be used`}
          description={
            state === "missing"
              ? gt`${{ directory }} was not found. Check that the drive is connected, or choose another folder.`
              : state === "unreadable"
                ? gt`T3 Code has no permission to read ${{ directory }}.`
                : gt`${{ directory }} cannot hold notes. Choose a normal folder on this machine, not a whole drive, a network share or a folder T3 Code uses.`
          }
        >
          {chooseFolder}
        </PageEmptyState>
      </Centered>
    );
  }
  const createNamed = async (name: string) => {
    const path = notePathFromName("", name);
    if (path === null) return null;
    const result = await create({ environmentId, input: { path, contents: "" } });
    if (result._tag === "Failure") return commandFailure(result);
    setNaming(false);
    void openNote(result.value.path, { edit: true });
    return null;
  };
  const openPoint = async ({ path, name, from }: GraphPoint) => {
    if (path !== null) return openNote(path);
    const newPath = notePathFromLink(name, from);
    if (newPath === null || !canWrite || !connected) {
      const reason = !connected
        ? gt`This environment is not connected.`
        : canWrite
          ? gt`A note cannot have this name.`
          : gt`This connection cannot create notes.`;
      toastManager.add({
        type: "warning",
        title: gt`${{ name }} does not exist yet`,
        description: reason,
      });
      return;
    }
    const confirmed = await (requestConfirmDialog(
      gt`${{ name }} does not exist yet. Create this note?`,
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    const result = await create({ environmentId, input: { path: newPath, contents: "" } });
    if (result._tag === "Success") return openNote(result.value.path, { edit: true });
    toastManager.add({ type: "error", title: commandFailure(result) });
  };
  const connections: NoteConnections | null = hasGraph
    ? {
        nearby,
        onNearbyChange: setNearby,
        onTag: (next) => {
          // Where only one of the two fits, the list with the tag's notes is what was asked for.
          const listVisible = (listPanel.current?.getClientRects().length ?? 0) > 0;
          void go({ ...env, tag: next, ...(listVisible ? { note: search.note } : {}) });
        },
        onOpenPoint: (point) => void openPoint(point),
        onOpenGraph: () => void go({ ...env, view: "graph" }),
        onAskAgent: () => void askForLinks(search.note ?? null),
      }
    : null;
  const newNoteDialog = naming ? (
    <NoteNameDialog
      title={gt`New note`}
      description={gt`Use / to put it in a folder, as in Projects/Trip.`}
      initialName=""
      action={gt({ context: "verb, create the note" })`Create`}
      onSubmit={createNamed}
      onClose={() => setNaming(false)}
    />
  ) : null;
  const newNote = canWrite ? (
    <Button disabled={!connected} onClick={() => setNaming(true)}>
      <PlusIcon />
      <T>New note</T>
    </Button>
  ) : null;
  const empty = root.data?.total === 0 && pending === 0;
  if (empty && selected === undefined && view === "notes") {
    return (
      <Centered>
        <PageEmptyState
          icon={<BrainIcon />}
          title={state === "not-created" ? gt`Your notes in Markdown` : gt`No notes yet`}
          description={
            state === "not-created"
              ? gt`Notes are plain .md files in a folder you choose, such as an Obsidian vault. Agents can read them and suggest changes, and nothing is written until you approve.`
              : gt`Create the first note, or put .md files in ${{ directory }}.`
          }
        >
          <div className="flex flex-wrap justify-center gap-2">
            {newNote}
            {chooseFolder}
            {onSync === null ? null : (
              <Button variant="outline" disabled={!connected} onClick={onSync}>
                <T>Bring notes from a repository</T>
              </Button>
            )}
            <Button variant="ghost" onClick={() => void go({ ...env, view: "trash" })}>
              <T>Open trash</T>
            </Button>
          </div>
        </PageEmptyState>
        {newNoteDialog}
      </Centered>
    );
  }

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1">
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1",
          view === "graph" && "flex-col @min-[45rem]:flex-row",
        )}
      >
        <aside
          ref={listPanel}
          tabIndex={-1}
          data-workspace-focus-default={selected === undefined ? "" : undefined}
          aria-label={gt`Second Brain`}
          className={cn(
            PANEL_FOCUS,
            "min-h-0 w-full shrink-0 flex-col border-e @min-[45rem]:flex @min-[45rem]:w-60 @min-[60rem]:w-70",
            selected === undefined ? "flex" : "hidden",
            view === "graph" && "min-h-auto border-b @min-[45rem]:min-h-0 @min-[45rem]:border-b-0",
          )}
        >
          <div className="flex shrink-0 items-center gap-2 px-3 py-2.5">
            <ToggleGroup
              aria-label={gt`What to show`}
              className="min-w-0 flex-1 *:flex-auto"
              value={[view]}
              onValueChange={([next]) => {
                if (next === undefined || next === view) return;
                void go(
                  next === "graph" || next === "suggestions" || next === "trash"
                    ? { ...env, view: next }
                    : env,
                );
              }}
            >
              <Toggle value="notes">
                <T>Notes</T>
              </Toggle>
              {hasGraph ? (
                <Toggle value="graph" aria-label={gt`Note graph`} title={gt`Note graph`}>
                  <WaypointsIcon />
                </Toggle>
              ) : null}
              <Toggle value="suggestions">
                <T>Suggestions</T>
                {pending > 0 ? <Badge size="sm">{formatPendingCount(pending)}</Badge> : null}
              </Toggle>
              <Toggle
                value="trash"
                aria-label={gt({ context: "where deleted notes are kept" })`Trash`}
                title={gt({ context: "where deleted notes are kept" })`Trash`}
              >
                <Trash2Icon />
              </Toggle>
            </ToggleGroup>
          </div>
          {view === "graph" ? (
            <ScrollArea className="hidden min-h-0 flex-1 @min-[45rem]:block">
              <div className="px-3 pt-1 pb-6">
                <NoteGraphFilters
                  environmentId={environmentId}
                  settings={graphSettings}
                  onChange={setGraphSettings}
                />
              </div>
            </ScrollArea>
          ) : view === "suggestions" ? (
            <SuggestionList
              environmentId={environmentId}
              selected={search.suggestion}
              onOpen={(id) => void go({ ...env, view: "suggestions", suggestion: id })}
            />
          ) : view === "trash" ? (
            <NoteTrash environmentId={environmentId} onRestored={(path) => void openNote(path)} />
          ) : (
            <>
              {canWrite ? (
                <div className="shrink-0 px-3 pb-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full"
                    disabled={!connected}
                    onClick={() => setNaming(true)}
                  >
                    <PlusIcon />
                    <T>New note</T>
                  </Button>
                </div>
              ) : null}
              <NoteList
                environmentId={environmentId}
                selected={search.note}
                onOpen={(path) => void openNote(path)}
                tag={tag}
                onTag={
                  hasGraph
                    ? (next) =>
                        void go({
                          ...env,
                          note: search.note,
                          ...(search.edit ? { edit: true } : {}),
                          ...(next === undefined ? {} : { tag: next }),
                        })
                    : null
                }
              />
            </>
          )}
        </aside>
        <section
          ref={openPanel}
          tabIndex={-1}
          data-workspace-focus-default={selected === undefined ? undefined : ""}
          aria-label={
            selected === undefined
              ? view === "graph"
                ? gt`Note graph`
                : undefined
              : view === "suggestions"
                ? gt`Suggestions`
                : noteFileName(selected)
          }
          className={cn(
            PANEL_FOCUS,
            "min-h-0 min-w-0 flex-1 flex-col @min-[45rem]:flex",
            selected === undefined && view !== "graph" ? "hidden" : "flex",
          )}
        >
          {selected === undefined ? null : (
            <div className="shrink-0 px-4 pt-2 @min-[45rem]:hidden">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void go(view === "suggestions" ? { ...env, view } : notes)}
              >
                <ArrowLeftIcon className="rtl:-scale-x-100" />
                {view === "suggestions" ? <T>Back to suggestions</T> : <T>Back to notes</T>}
              </Button>
            </div>
          )}
          {view === "graph" ? (
            <NoteGraphView
              environmentId={environmentId}
              connected={connected}
              settings={graphSettings}
              onChange={setGraphSettings}
              onOpen={(point) => void openPoint(point)}
              onAskAgent={() => void askForLinks(null)}
            />
          ) : view === "suggestions" && search.suggestion !== undefined ? (
            <SuggestionReview
              key={`${environmentId}:${search.suggestion}`}
              environmentId={environmentId}
              id={search.suggestion}
              connected={connected}
              onApproved={(path) => void openNote(path, { replace: true })}
              onClosed={() => void go({ ...env, view: "suggestions" }, true)}
            />
          ) : view === "notes" && search.note !== undefined ? (
            <NoteDocument
              key={`${environmentId}:${search.note}`}
              environmentId={environmentId}
              path={search.note}
              editing={search.edit === true}
              connected={connected}
              connections={connections}
              openNote={(path, options) => void openNote(path, options)}
              closeNote={() => void go(notes, true)}
              onRename={() => setRenaming(search.note ?? null)}
            />
          ) : (
            <Centered>
              <PageEmptyState
                icon={<FileTextIcon />}
                title={
                  view === "suggestions"
                    ? gt`Pick a suggestion to review`
                    : view === "trash"
                      ? gt`Deleted notes`
                      : gt`Pick a note to read`
                }
                description={
                  view === "suggestions"
                    ? gt`You see what changes before anything is written.`
                    : view === "trash"
                      ? gt`Restore a note to open it again.`
                      : gt`Or create a new one.`
                }
              />
            </Centered>
          )}
        </section>
      </div>
      {newNoteDialog}
      {renaming === null ? null : (
        <NoteRenameDialog
          environmentId={environmentId}
          path={renaming}
          updatesLinks={hasGraph}
          onRenamed={(path) => openNote(path, { replace: true })}
          onClose={() => setRenaming(null)}
        />
      )}
    </div>
  );
}

export function SecondBrainPage() {
  const search = useSearch({ from: "/_chat/second-brain" });
  const navigate = useNavigate();
  const gt = useGT();
  const { environments } = useEnvironments();
  const supportedIds = useSecondBrainEnvironmentIds();
  const connectedIds = useConnectedEnvironmentIds();
  const primaryId = usePrimaryEnvironmentId();
  const [choosingFolder, setChoosingFolder] = useState(false);
  const supported = environments.filter(({ environmentId }) =>
    supportedIds.includes(environmentId),
  );
  const asked = search.env === undefined ? null : EnvironmentId.make(search.env);
  const environmentId =
    asked ??
    supported.find((environment) => environment.environmentId === primaryId)?.environmentId ??
    supported[0]?.environmentId ??
    null;
  const connected = environmentId !== null && connectedIds.includes(environmentId);
  // An old server is known to lack notes only once it is connected.
  const lacksNotes = connected && !supportedIds.includes(environmentId);
  const status = useEnvironmentQuery(
    environmentId === null || lacksNotes
      ? null
      : secondBrainEnvironment.status({ environmentId, input: {} }),
  );
  const canSetFolder = useAtomValue(secondBrainEnvironment.setFolder.permissionAtom(environmentId));
  const canSync = useAtomValue(secondBrainEnvironment.syncNow.permissionAtom(environmentId));
  const syncs = useNoteSyncEnvironmentIds().includes(environmentId ?? EnvironmentId.make(""));
  const showSync = (sync: boolean) => {
    const { sync: _, ...rest } = search;
    void go({ ...rest, ...(sync ? { sync } : {}) }, true);
  };
  const go = (next: SecondBrainSearch, replace = false) =>
    navigate({ to: "/second-brain", search: next, replace });
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  const label = environment?.label;
  return (
    <SidebarInset
      {...workspaceAreaProps("second-brain", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-background", READABLE_MUTED)}>
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Second Brain breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Second Brain</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {supported.length > 1 || (supported.length === 1 && lacksNotes) ? (
            <Select
              value={environmentId}
              onValueChange={(value) => {
                if (value !== null && value !== environmentId) void go({ env: value });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-72"
                aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
              >
                <SelectValue>{label ?? environmentId}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {supported.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {environmentId !== null && syncs ? (
            <NoteSyncButton
              key={environmentId}
              environmentId={environmentId}
              connected={connected}
              open={search.sync === true}
              onOpenChange={showSync}
              onOpenNote={(note) => void go({ env: environmentId, note })}
            />
          ) : null}
          {status.data !== null && canSetFolder ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!connected}
              aria-label={gt`Notes folder`}
              title={status.data.directory}
              onClick={() => setChoosingFolder(true)}
            >
              <FolderCogIcon />
              <span className="hidden sm:inline">
                <T>Notes folder</T>
              </span>
            </Button>
          ) : null}
        </WorkspacePageHeader>
        {environmentId !== null && syncs ? <NoteSyncNotice environmentId={environmentId} /> : null}
        {environmentId === null || lacksNotes ? (
          <Centered>
            <PageEmptyState
              icon={<BrainIcon />}
              title={gt`No environment here keeps notes`}
              description={gt`Connect one, or update T3 Code on it to use the Second Brain.`}
            />
          </Centered>
        ) : (
          <Workspace
            key={environmentId}
            environmentId={environmentId}
            connected={connected}
            hasGraph={environment?.serverConfig?.environment.capabilities.secondBrainGraph === true}
            search={search}
            go={go}
            onChooseFolder={() => setChoosingFolder(true)}
            onSync={syncs && canSync ? () => showSync(true) : null}
          />
        )}
      </div>
      {choosingFolder && environmentId !== null && status.data !== null ? (
        <NoteFolderDialog
          environmentId={environmentId}
          status={status.data}
          onClose={() => setChoosingFolder(false)}
        />
      ) : null}
    </SidebarInset>
  );
}
