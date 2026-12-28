import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { notePathFromName } from "@t3tools/client-runtime/second-brain";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import {
  type SecondBrainStatus,
  type SecondBrainSuggestion,
  TEAMMATE_MEMORY_ARCHIVE,
} from "@t3tools/contracts/secondBrain";
import type { TeammateMemory, TeammateMemoryNote } from "@t3tools/contracts/teammate";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronRightIcon,
  FolderCogIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { useEnvironmentConnected } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { NoteFolderDialog } from "../secondBrain/NoteFolderDialog";
import { NoteNameDialog } from "../secondBrain/NoteNameDialog";
import { useRevisitNotes } from "../secondBrain/useRevisitNotes";
import { useCommandFailureText, useQueryFailureText } from "../secondBrain/useSecondBrainFailure";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { TeammateMemorySuggestions } from "./TeammateMemorySuggestions";
import { PageSection, PageSectionEmpty } from "./TeammatePageSection";

function MemoryAlert({
  children,
  action,
}: {
  readonly children: string;
  readonly action?: ReactNode;
}) {
  return (
    <Alert variant="warning" size="compact" role="note">
      <TriangleAlertIcon color="var(--warning-foreground)" />
      <AlertDescription>
        <span className="text-foreground">{children}</span>
        {action}
      </AlertDescription>
    </Alert>
  );
}

function MemoryUsage({ memory }: { readonly memory: TeammateMemory }) {
  const gt = useGT();
  const { mode, sentBytes, totalBytes, limitBytes, partial } = memory;
  const sent = formatBytes(sentBytes);
  const total = formatBytes(totalBytes);
  const limit = formatBytes(limitBytes);
  const percent = Math.round((sentBytes / limitBytes) * 100);
  return (
    <div className="space-y-3">
      <div className="max-w-md space-y-1.5">
        <p className="flex flex-wrap justify-between gap-x-4 text-xs tabular-nums">
          <span>{gt`${{ sent }} of ${{ limit }} used in each message`}</span>
          <span className="text-muted-foreground">{`${percent}%`}</span>
        </p>
        <div
          role="meter"
          aria-label={gt`How much of the memory limit is used`}
          aria-valuemin={0}
          aria-valuemax={limitBytes}
          aria-valuenow={sentBytes}
          aria-valuetext={gt`${{ sent }} of ${{ limit }}`}
          className="h-2 overflow-hidden rounded-full border border-foreground/50"
        >
          <span
            className={cn("block h-full", mode === "index" ? "bg-warning" : "bg-foreground/72")}
            style={{ width: `${Math.min(100, percent)}%` }}
          />
        </div>
      </div>
      {mode === "index" ? (
        <MemoryAlert>{gt`Index mode: the notes take ${{ total }}, more than fits. The teammate gets a list of them instead and opens the ones it needs. Archive or shorten notes to send them in full again.`}</MemoryAlert>
      ) : null}
      {partial ? (
        <MemoryAlert>{gt`This folder holds more notes than a teammate's memory reads, so some are left out.`}</MemoryAlert>
      ) : null}
    </div>
  );
}

function MemoryNotes({
  entry,
  notes,
  archived,
  onMoved,
}: {
  readonly entry: TeammateEntry;
  readonly notes: ReadonlyArray<TeammateMemoryNote>;
  readonly archived: boolean;
  /** After a note leaves this list, whose button had the focus. */
  readonly onMoved: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, teammate } = entry;
  const commandFailure = useCommandFailureText();
  const connected = useEnvironmentConnected(environmentId);
  const canWrite = useAtomValue(
    secondBrainEnvironment.setMemoryArchived.permissionAtom(environmentId),
  );
  const setArchived = useAtomCommand(secondBrainEnvironment.setMemoryArchived, {
    reportFailure: false,
  });
  const [moving, setMoving] = useState<string | null>(null);

  const move = async (path: string, revision: string, to: boolean) => {
    const result = await setArchived({
      environmentId,
      input: { id: teammate.id, path, revision, archived: to },
    });
    if (result._tag === "Success") return result.value;
    const problem = commandFailure(result);
    if (problem !== null) toastManager.add({ type: "error", title: problem });
    return null;
  };
  const moveNote = async (note: TeammateMemoryNote) => {
    if (moving !== null) return;
    setMoving(note.path);
    const moved = await move(note.path, note.revision, !archived);
    setMoving(null);
    if (moved === null) return;
    onMoved();
    toastManager.add({
      type: "success",
      title: archived
        ? gt`${{ title: note.title }} was restored`
        : gt`${{ title: note.title }} was archived`,
      ...(archived
        ? {}
        : {
            description: gt`The teammate no longer gets it. Its text is kept.`,
            actionProps: {
              children: gt`Undo`,
              onClick: () => void move(moved.path, moved.revision, false),
            },
          }),
    });
  };
  return (
    <ul className="divide-y rounded-lg border">
      {notes.map((note) => (
        <li key={note.path} className="flex min-h-12 items-center gap-2 py-1 pe-2">
          <Link
            to="/second-brain"
            search={{ env: environmentId, note: note.path }}
            className="min-w-0 flex-1 rounded-md px-3 py-1.5 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="flex items-baseline gap-3">
              <span dir="auto" className="min-w-0 flex-1 truncate text-sm font-medium">
                {note.title}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatRelativeTimeLabel(note.updatedAt, m)}
              </span>
            </span>
            {note.excluded === undefined ? (
              <span dir="auto" className="block truncate text-xs text-muted-foreground">
                {note.excerpt}
              </span>
            ) : (
              <span className="flex items-start gap-1.5 text-xs text-warning-foreground">
                <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
                {note.excluded === "secret" ? (
                  <T>
                    Left out: it looks like it holds a password or key. Remove it from the note.
                  </T>
                ) : (
                  <T>Left out: this file could not be read as a note.</T>
                )}
              </span>
            )}
          </Link>
          {canWrite ? (
            <SharedTooltipTrigger
              label={archived ? gt`Restore` : gt`Archive`}
              render={
                <Button
                  size="icon"
                  variant="ghost-muted"
                  aria-label={
                    archived
                      ? gt`Restore ${{ title: note.title }}`
                      : gt`Archive ${{ title: note.title }}`
                  }
                  disabled={!connected || moving !== null}
                  onClick={() => void moveNote(note)}
                />
              }
            >
              {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
            </SharedTooltipTrigger>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function MemoryWorkspace({
  entry,
  suggestions,
  openSuggestion,
}: {
  readonly entry: TeammateEntry;
  readonly suggestions: ReadonlyArray<SecondBrainSuggestion> | null;
  readonly openSuggestion: string | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, teammate } = entry;
  const commandFailure = useCommandFailureText();
  const queryFailure = useQueryFailureText();
  const connected = useEnvironmentConnected(environmentId);
  const query = useEnvironmentQuery(
    secondBrainEnvironment.teammateMemory({ environmentId, input: { id: teammate.id } }),
  );
  const status = useEnvironmentQuery(secondBrainEnvironment.status({ environmentId, input: {} }));
  const canWrite = useAtomValue(secondBrainEnvironment.create.permissionAtom(environmentId));
  const canSetFolder = useAtomValue(secondBrainEnvironment.setFolder.permissionAtom(environmentId));
  const create = useAtomCommand(secondBrainEnvironment.create, { reportFailure: false });
  const [naming, setNaming] = useState(false);
  const [choosingFolder, setChoosingFolder] = useState<SecondBrainStatus | null>(null);
  const activeHeading = useRef<HTMLHeadingElement>(null);
  useRevisitNotes(environmentId);

  const folderStatus = status.data;
  const chooseFolder =
    canSetFolder && folderStatus !== null ? (
      <Button
        size="sm"
        variant="outline"
        disabled={!connected}
        onClick={() => setChoosingFolder(folderStatus)}
      >
        <FolderCogIcon />
        <T>Choose folder</T>
      </Button>
    ) : undefined;
  const folderDialog =
    choosingFolder === null ? null : (
      <NoteFolderDialog
        environmentId={environmentId}
        status={choosingFolder}
        onClose={() => setChoosingFolder(null)}
      />
    );
  const title = gt({ context: "what a teammate remembers, not a computer's memory" })`Memory`;
  const memory = query.data;
  if (memory === null) {
    return (
      <PageSection title={title}>
        {query.error === null && connected ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading memory…</T>
          </p>
        ) : (
          <p role="alert" className="text-sm text-muted-foreground">
            {connected ? queryFailure(query) : gt`This environment is not connected.`}
          </p>
        )}
      </PageSection>
    );
  }
  const usable = memory.folderState === "ready" || memory.folderState === "not-created";
  if (!usable) {
    return (
      <PageSection title={title}>
        <PageSectionEmpty action={chooseFolder}>
          <T>
            The notes folder cannot be used right now, so the teammate works without its memory. The
            notes are not touched. Check that the folder's drive is connected, or choose another
            folder.
          </T>
        </PageSectionEmpty>
        {folderDialog}
      </PageSection>
    );
  }
  const createNamed = async (name: string) => {
    const path = notePathFromName(memory.folder, name);
    if (path === null) return null;
    // A note in a folder of its own is not one the teammate is given.
    if (name.includes("/")) return gt`Use a name without /.`;
    const result = await create({ environmentId, input: { path, contents: "" } });
    if (result._tag === "Failure") return commandFailure(result);
    setNaming(false);
    void navigate({
      to: "/second-brain",
      search: { env: environmentId, note: result.value.path, edit: true },
    });
    return null;
  };
  const newMemory = canWrite ? (
    <Button variant="outline" disabled={!connected} onClick={() => setNaming(true)}>
      <PlusIcon />
      <T>New memory</T>
    </Button>
  ) : undefined;
  return (
    <div className="space-y-8">
      <PageSection
        title={title}
        description={
          <>
            <T>
              Notes the teammate keeps between messages. Its main conversation and its team get
              them.
            </T>{" "}
            <Link
              to="/second-brain"
              search={{ env: environmentId }}
              dir="ltr"
              className="text-foreground rounded-sm underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {memory.folder}
            </Link>
          </>
        }
        action={newMemory}
      >
        {memory.isDefaultFolder ? (
          <PageSectionEmpty action={chooseFolder}>
            <T>
              You have not chosen a notes folder for the Second Brain, so T3 Code keeps these notes
              in its own. Choose a folder, such as an Obsidian vault, to have them with yours.
            </T>
          </PageSectionEmpty>
        ) : null}
        <MemoryUsage memory={memory} />
        {canWrite ? null : (
          <p className="text-sm text-muted-foreground">
            <T>This connection can read the notes, but not change them or answer suggestions.</T>
          </p>
        )}
      </PageSection>
      <TeammateMemorySuggestions
        entry={entry}
        suggestions={suggestions}
        openSuggestion={openSuggestion}
      />
      <PageSection
        title={gt({ context: "notes a teammate is given" })`In use`}
        count={memory.active.length}
        headingRef={activeHeading}
      >
        {memory.active.length === 0 ? (
          <PageSectionEmpty action={newMemory}>
            <T>
              Nothing yet. Notes you write, and suggestions you approve, show here and go with each
              message.
            </T>
          </PageSectionEmpty>
        ) : (
          <MemoryNotes
            entry={entry}
            notes={memory.active}
            archived={false}
            onMoved={() => activeHeading.current?.focus()}
          />
        )}
      </PageSection>
      {memory.archived.length === 0 ? null : (
        <Collapsible>
          <CollapsibleTrigger
            render={<Button size="sm" variant="ghost" className="group/archived -ms-2.5" />}
          >
            <ChevronRightIcon className="group-data-panel-open/archived:rotate-90 rtl:-scale-x-100" />
            <T>Archived</T>
            <span className="text-muted-foreground tabular-nums">{memory.archived.length}</span>
          </CollapsibleTrigger>
          <CollapsiblePanel animate={false}>
            <div className="space-y-3 pt-3">
              <p className="max-w-[75ch] text-sm text-muted-foreground">
                {gt`Kept in ${{ folder: `${memory.folder}/${TEAMMATE_MEMORY_ARCHIVE}` }}. The teammate does not get these.`}
              </p>
              <MemoryNotes
                entry={entry}
                notes={memory.archived}
                archived
                onMoved={() => activeHeading.current?.focus()}
              />
            </div>
          </CollapsiblePanel>
        </Collapsible>
      )}
      {naming ? (
        <NoteNameDialog
          title={gt`New memory`}
          description={gt`Write one subject per note. You write its text next.`}
          initialName=""
          action={gt({ context: "verb, create the note" })`Create`}
          onSubmit={createNamed}
          onClose={() => setNaming(false)}
        />
      ) : null}
      {folderDialog}
    </div>
  );
}

export function TeammateMemorySection({
  canRead,
  keepsMemory,
  ...props
}: {
  readonly entry: TeammateEntry;
  readonly canRead: boolean;
  readonly keepsMemory: boolean;
  readonly suggestions: ReadonlyArray<SecondBrainSuggestion> | null;
  readonly openSuggestion: string | undefined;
}) {
  const gt = useGT();
  const connected = useEnvironmentConnected(props.entry.environmentId);
  if (canRead && keepsMemory) return <MemoryWorkspace {...props} />;
  return (
    <PageSection
      title={gt({ context: "what a teammate remembers, not a computer's memory" })`Memory`}
    >
      <PageSectionEmpty>
        {!connected ? (
          <T>This environment is not connected.</T>
        ) : keepsMemory ? (
          <T>This connection cannot read the notes on that machine.</T>
        ) : (
          <T>This environment runs an older T3 Code. Update it to give its teammates memory.</T>
        )}
      </PageSectionEmpty>
    </PageSection>
  );
}
