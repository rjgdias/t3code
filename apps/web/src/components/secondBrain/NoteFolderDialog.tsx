import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
} from "@t3tools/client-runtime/state/filesystem";
import { appendBrowsePathSegment } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecondBrainStatus } from "@t3tools/contracts/secondBrain";
import { T, useGT, Var } from "gt-react";
import { FolderIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironment } from "../../state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { getEnvironmentBrowsePlatform } from "../CommandPalette.logic";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { useCommandFailureText } from "./useSecondBrainFailure";

const SUGGESTION_LIMIT = 100;
const ROW =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

/** Picks the notes folder on the environment's machine, which is not always this one. */
export function NoteFolderDialog({
  environmentId,
  status,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: SecondBrainStatus;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const createId = useId();
  const failureText = useCommandFailureText();
  const environment = useEnvironment(environmentId);
  const access = useFilesystemReadAccess(environmentId);
  const setFolder = useAtomCommand(secondBrainEnvironment.setFolder, { reportFailure: false });
  const os = environment?.serverConfig?.environment.platform.os;
  const windows = os === "windows";
  const [query, setQuery] = useState(status.isDefault ? "~/" : status.directory);
  const [create, setCreate] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const browsePath = getFilesystemBrowsePath(
    query,
    getEnvironmentBrowsePlatform(os),
    access.canReadFiles,
  );
  const listing = useEnvironmentQuery(
    browsePath.isBrowsing && browsePath.directoryPath.length > 0
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: browsePath.directoryPath },
        })
      : null,
  );
  const { visibleEntries } = filterFilesystemBrowseEntries(
    listing.data?.entries ?? [],
    browsePath.filterQuery,
  );
  const hiddenCount = Math.max(0, visibleEntries.length - SUGGESTION_LIMIT);
  const parentPath = browsePath.canBrowseUp ? browsePath.parentPath : null;
  const edit = (next: string) => {
    setQuery(next);
    setProblem(null);
  };
  const choose = async (directory: string) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const result = await setFolder({ environmentId, input: { directory, create } });
    setBusy(false);
    if (result._tag === "Failure") setProblem(failureText(result));
    else onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (query.trim() !== "") void choose(query.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Notes folder</T>
            </DialogTitle>
            <DialogDescription>
              {gt`Pick a folder on ${{ name: environment?.label ?? environmentId }}. An Obsidian vault works as it is. Changing the folder moves no files.`}
            </DialogDescription>
            <div className="flex flex-col gap-2 pt-1">
              <Label htmlFor={inputId}>
                <T>Folder path</T>
              </Label>
              <Input
                id={inputId}
                font="mono"
                autoComplete="off"
                spellCheck={false}
                placeholder={windows ? String.raw`C:\Notes` : "~/Documents/Notes"}
                value={query}
                aria-invalid={problem !== null}
                onChange={(event) => edit(event.currentTarget.value)}
              />
              <label htmlFor={createId} className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  id={createId}
                  checked={create}
                  onCheckedChange={(checked) => setCreate(checked)}
                />
                <T>Create the folder if it does not exist</T>
              </label>
              {problem === null ? null : (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {problem}
                </p>
              )}
            </div>
          </DialogHeader>
          <DialogPanel>
            <div className="-mx-2 flex min-h-40 flex-col">
              {parentPath === null ? null : (
                <button type="button" className={ROW} onClick={() => edit(parentPath)}>
                  <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                  ..
                </button>
              )}
              {visibleEntries.slice(0, SUGGESTION_LIMIT).map((entry) => (
                <button
                  key={entry.fullPath}
                  type="button"
                  className={ROW}
                  onClick={() =>
                    edit(appendBrowsePathSegment(browsePath.directoryPath, entry.name))
                  }
                >
                  <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate" dir={textDirection(entry.name)}>
                    {entry.name}
                  </span>
                </button>
              ))}
              {listing.error ? (
                <p role="alert" className="px-2 py-1.5 text-sm text-muted-foreground">
                  {listing.error}
                </p>
              ) : listing.isPending && listing.data === null ? (
                <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
                  <T>Loading folders…</T>
                </p>
              ) : hiddenCount > 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                  <T>
                    <Var>{hiddenCount}</Var> more. Keep typing to narrow the list.
                  </T>
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            {status.isDefault ? null : (
              <Button
                type="button"
                variant="ghost"
                className="sm:me-auto"
                disabled={busy}
                onClick={() => void choose("")}
              >
                <T>Use the default folder</T>
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={busy || query.trim() === ""}>
              <T>Use this folder</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
