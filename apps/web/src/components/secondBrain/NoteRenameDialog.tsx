import { noteFolder, notePathFromName } from "@t3tools/client-runtime/second-brain";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SECOND_BRAIN_RELINK_BATCH_SIZE,
  type SecondBrainLinkUpdate,
  type SecondBrainRelinkResult,
} from "@t3tools/contracts/secondBrain";
import { useBlocker } from "@tanstack/react-router";
import { T, part, plural, useGT } from "gt-react";
import { useId, useState } from "react";

import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toastManager } from "../ui/toast";
import { useCommandFailureText, useQueryFailureText } from "./useSecondBrainFailure";

type FailedUpdate = SecondBrainRelinkResult["failed"][number];

type Step =
  | { readonly kind: "name" }
  | { readonly kind: "updating"; readonly done: number; readonly total: number }
  | {
      readonly kind: "stopped";
      readonly updated: number;
      readonly failed: ReadonlyArray<FailedUpdate>;
      /** Why the update as a whole stopped, when it did. */
      readonly problem: string | null;
    }
  /** The note has its new name, and the user looks at what is left before trying again. */
  | { readonly kind: "review" };

function UpdateList({ notes }: { readonly notes: ReadonlyArray<SecondBrainLinkUpdate> }) {
  const gt = useGT();
  return (
    <ul aria-label={gt`Notes to update`} className="rounded-lg border">
      {notes.map((note) => (
        <li
          key={note.path}
          className="flex min-h-10 items-center gap-3 border-b px-3 py-1.5 text-sm last:border-b-0"
        >
          <span className="min-w-0 flex-1">
            <span dir="auto" className="block truncate">
              {note.title}
            </span>
            <span dir="auto" className="block truncate text-xs text-muted-foreground">
              {noteFolder(note.path)}
            </span>
            {note.blocked ? (
              <span className="block text-xs text-warning-foreground">
                {gt`Its properties cannot hold this name, so its links stay as they are.`}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {gt`${plural({ count: note.links }, { one: part`${{ count: note.links }} link`, other: part`${{ count: note.links }} links` })}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function FailedList({ failed }: { readonly failed: ReadonlyArray<FailedUpdate> }) {
  const gt = useGT();
  const reasonText = (reason: FailedUpdate["reason"]) => {
    switch (reason) {
      case "changed":
        return gt`Changed in the meantime, so it was left as it is.`;
      case "missing":
        return gt`It is no longer there.`;
      case "unsupported":
        return gt`T3 Code cannot edit this file.`;
      case "frontmatter":
        return gt`Its properties cannot hold this name, so its links stay as they are.`;
      case "failed":
        return gt`It could not be saved.`;
    }
  };
  return (
    <ul aria-label={gt`Notes that were not updated`} className="rounded-lg border">
      {failed.map(({ path, reason }) => (
        <li key={path} className="border-b px-3 py-2 text-sm last:border-b-0">
          <span dir="auto" className="block wrap-anywhere">
            {path}
          </span>
          <span className="block text-xs text-muted-foreground">{reasonText(reason)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Renames or moves a note and, when the user confirms it, the links to it in other notes. */
export function NoteRenameDialog({
  environmentId,
  path,
  updatesLinks,
  onRenamed,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  /** False for a server that only renames. */
  readonly updatesLinks: boolean;
  readonly onRenamed: (path: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailureText();
  const queryFailure = useQueryFailureText();
  const inputId = useId();
  const errorId = useId();
  const rename = useAtomCommand(secondBrainEnvironment.rename, { reportFailure: false });
  const check = useAtomCommand(secondBrainEnvironment.checkLinkUpdates, { reportFailure: false });
  const relink = useAtomCommand(secondBrainEnvironment.relink, { reportFailure: false });
  const [name, setName] = useState(path.replace(/\.md$/i, ""));
  const [problem, setProblem] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renamed, setRenamed] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: "name" });

  const note = useEnvironmentQuery(
    renamed === null ? secondBrainEnvironment.note({ environmentId, input: { path } }) : null,
  );
  const typed = notePathFromName("", name);
  const settled = useDebouncedValue(typed, 400);
  const to = renamed ?? settled;
  const asking = step.kind === "review" || (step.kind === "name" && !renaming);
  const preview = useEnvironmentQuery(
    updatesLinks && asking && to !== null && to !== path
      ? secondBrainEnvironment.linkUpdates({ environmentId, input: { from: path, to } })
      : null,
  );
  const current = renamed !== null || typed === settled ? preview.data : null;
  const updating = step.kind === "updating";
  const unchanged = renamed === null && (typed === null || typed === path);
  useBlocker({ shouldBlockFn: () => updating, enableBeforeUnload: () => updating });

  const updateLinks = async (
    target: string,
    confirmed: { readonly notes: ReadonlyArray<SecondBrainLinkUpdate>; readonly total: number },
  ) => {
    const seen = new Set<string>();
    const failed: FailedUpdate[] = [];
    let updated = 0;
    let waiting = confirmed.notes.map((update) => ({
      path: update.path === path ? target : update.path,
      revision: update.revision,
    }));
    const total = confirmed.total;
    const stop = (reason: string | null) =>
      setStep({ kind: "stopped", updated, failed, problem: reason });
    while (waiting.length > 0) {
      setStep({ kind: "updating", done: seen.size, total });
      const notes = waiting.slice(0, SECOND_BRAIN_RELINK_BATCH_SIZE);
      waiting = waiting.slice(notes.length);
      const result = await relink({ environmentId, input: { from: path, to: target, notes } });
      if (result._tag === "Failure") return stop(commandFailure(result));
      for (const each of notes) seen.add(each.path);
      updated += result.value.updated;
      failed.push(...result.value.failed);
      if (waiting.length > 0 || seen.size >= total) continue;
      // More notes were confirmed than one answer holds.
      const more = await check({ environmentId, input: { from: path, to: target } });
      if (more._tag === "Failure") return stop(commandFailure(more));
      waiting = more.value.notes.filter((update) => !seen.has(update.path));
    }
    if (failed.length > 0) return stop(null);
    toastManager.add({
      type: "success",
      title: gt`${plural({ count: updated }, { one: part`Links updated in ${{ count: updated }} note`, other: part`Links updated in ${{ count: updated }} notes` })}`,
    });
    onClose();
  };
  const submit = async (withLinks: boolean) => {
    if (typed === null || unchanged || renaming || note.data === null) return;
    const confirmed = withLinks ? current : null;
    setRenaming(true);
    setProblem(null);
    const result = await rename({
      environmentId,
      input: { path, newPath: typed, revision: note.data.revision },
    });
    if (result._tag === "Failure") {
      setProblem(commandFailure(result));
      setRenaming(false);
      return;
    }
    const target = result.value.path;
    setRenamed(target);
    await onRenamed(target);
    setRenaming(false);
    if (confirmed === null) onClose();
    else await updateLinks(target, confirmed);
  };

  const canUpdate = current !== null && current.linkable && current.total > 0;
  const partial =
    current?.partial === true ? (
      <p className="text-sm text-muted-foreground">
        <T>Some notes are still being read, so there can be more links.</T>
      </p>
    ) : null;
  const affected =
    current === null
      ? null
      : gt`${plural({ count: current.total }, { one: part`${{ count: current.total }} note links here. Its text changes only where it names this note.`, other: part`${{ count: current.total }} notes link here. Their text changes only where it names this note.` })}`;
  const previewText = unchanged
    ? null
    : !updatesLinks
      ? (note.data?.backlinkCount ?? 0) === 0
        ? null
        : gt`Links in other notes keep the old name.`
      : current === null
        ? preview.error === null
          ? gt`Looking for links to this note…`
          : queryFailure(preview)
        : !current.linkable
          ? gt`A [[link]] cannot hold this name, so links to this note would stop working. Leave out #, |, [ and ].`
          : current.total === 0
            ? gt`No links to update in other notes.`
            : affected;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !updating && !renaming) onClose();
      }}
    >
      <DialogPopup className="max-h-[80dvh] max-w-140" showCloseButton={!updating && !renaming}>
        {step.kind === "name" ? (
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault();
              if (canUpdate) void submit(true);
              else if (!updatesLinks || current?.total === 0) void submit(false);
            }}
          >
            <DialogHeader>
              <DialogTitle>
                <T>Rename or move the note</T>
              </DialogTitle>
              <DialogDescription>
                <T>Use / to move it to a folder.</T>
              </DialogDescription>
              <div className="flex flex-col gap-2 pt-1">
                <Label htmlFor={inputId}>
                  <T>Note name</T>
                </Label>
                <Input
                  id={inputId}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  disabled={renaming}
                  value={name}
                  aria-invalid={problem !== null}
                  aria-describedby={problem === null ? undefined : errorId}
                  onChange={(event) => {
                    setName(event.currentTarget.value);
                    setProblem(null);
                  }}
                />
                {problem === null ? null : (
                  <p id={errorId} role="alert" className="text-sm text-destructive-foreground">
                    {problem}
                  </p>
                )}
              </div>
            </DialogHeader>
            {previewText === null ? null : (
              <DialogPanel>
                <div className="flex flex-col gap-3">
                  <p role="status" className="text-sm">
                    {previewText}
                  </p>
                  {partial}
                  {canUpdate ? <UpdateList notes={current.notes} /> : null}
                  {canUpdate && current.total > current.notes.length ? (
                    <p className="text-sm text-muted-foreground">
                      {gt`And ${{ count: current.total - current.notes.length }} more.`}
                    </p>
                  ) : null}
                </div>
              </DialogPanel>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={renaming} onClick={onClose}>
                <T>Cancel</T>
              </Button>
              {updatesLinks && !unchanged && current?.total !== 0 ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={renaming || note.data === null}
                    onClick={() => void submit(false)}
                  >
                    <T>Only rename</T>
                  </Button>
                  <Button type="submit" disabled={renaming || note.data === null || !canUpdate}>
                    <T>Rename and update links</T>
                  </Button>
                </>
              ) : (
                <Button type="submit" disabled={renaming || note.data === null || unchanged}>
                  <T context="verb, rename the note">Rename</T>
                </Button>
              )}
            </DialogFooter>
          </form>
        ) : step.kind === "updating" ? (
          <DialogHeader>
            <DialogTitle>
              <T>Updating links</T>
            </DialogTitle>
            <DialogDescription>
              <T>The note has its new name. Keep this open until its links are updated.</T>
            </DialogDescription>
            <progress
              className="h-2 w-full accent-primary"
              aria-label={gt`Updating links`}
              max={step.total}
              value={step.done}
            />
            <p role="status" className="text-sm text-muted-foreground tabular-nums">
              {gt`${{ done: step.done }} of ${{ total: step.total }}`}
            </p>
          </DialogHeader>
        ) : step.kind === "stopped" ? (
          <>
            <DialogHeader>
              <DialogTitle>
                <T>Some links were not updated</T>
              </DialogTitle>
              <DialogDescription>
                {gt`The note has its new name, and ${plural({ count: step.updated }, { one: part`${{ count: step.updated }} note was updated`, other: part`${{ count: step.updated }} notes were updated` })}. Nothing else was changed.`}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              {step.problem === null ? null : (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {step.problem}
                </p>
              )}
              {step.failed.length === 0 ? null : <FailedList failed={step.failed} />}
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                <T context="button, closes the dialog">Close</T>
              </Button>
              <Button onClick={() => setStep({ kind: "review" })}>
                <T>Review and try again</T>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                <T>Update the remaining links</T>
              </DialogTitle>
              <DialogDescription>
                {current === null
                  ? preview.error === null
                    ? gt`Looking for links to this note…`
                    : queryFailure(preview)
                  : current.total === 0
                    ? gt`No links to update in other notes.`
                    : affected}
              </DialogDescription>
            </DialogHeader>
            {canUpdate ? (
              <DialogPanel>
                {partial}
                <UpdateList notes={current.notes} />
              </DialogPanel>
            ) : null}
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                <T context="button, closes the dialog">Close</T>
              </Button>
              {canUpdate && renamed !== null ? (
                <Button onClick={() => void updateLinks(renamed, current)}>
                  <T>Update links</T>
                </Button>
              ) : null}
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
