import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { noteFileName, notePathFromName } from "@t3tools/client-runtime/second-brain";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecondBrainTrashItem } from "@t3tools/contracts/secondBrain";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { SecondBrainNoteExistsError } from "@t3tools/contracts/secondBrain";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { NoteNameDialog } from "./NoteNameDialog";
import { useCommandFailureText, useQueryFailureText } from "./useSecondBrainFailure";

const isNoteExists = Schema.is(SecondBrainNoteExistsError);

export function NoteTrash({
  environmentId,
  onRestored,
}: {
  readonly environmentId: EnvironmentId;
  readonly onRestored: (path: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailureText();
  const queryFailure = useQueryFailureText();
  const trash = useEnvironmentQuery(secondBrainEnvironment.trash({ environmentId, input: {} }));
  const canWrite = useAtomValue(secondBrainEnvironment.restore.permissionAtom(environmentId));
  const restore = useAtomCommand(secondBrainEnvironment.restore, { reportFailure: false });
  const [renaming, setRenaming] = useState<SecondBrainTrashItem | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const restoreTo = async (item: SecondBrainTrashItem, path?: string) => {
    const result = await restore({
      environmentId,
      input: { id: item.id, ...(path === undefined ? {} : { path }) },
    });
    if (result._tag === "Success") {
      setRenaming(null);
      onRestored(result.value.path);
      return null;
    }
    if (path === undefined && isNoteExists(squashAtomCommandFailure(result))) {
      setRenaming(item);
      return null;
    }
    return commandFailure(result);
  };
  const items = trash.data?.items ?? [];
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-3 pb-4">
        {problem === null ? null : (
          <div className="pb-2">
            <Alert variant="error" size="compact" role="alert">
              <TriangleAlertIcon />
              <AlertDescription>
                <span className="text-foreground">{problem}</span>
              </AlertDescription>
            </Alert>
          </div>
        )}
        {trash.data === null ? (
          <p role="status" className="py-2 text-sm text-muted-foreground">
            {trash.error === null ? <T>Loading the trash…</T> : queryFailure(trash)}
          </p>
        ) : items.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            <T>The trash is empty. Notes you delete stay here until you restore them.</T>
          </p>
        ) : (
          <ul className="space-y-1">
            {items.map((item) => (
              <li key={item.id} className="flex min-h-14 items-center gap-2 rounded-md px-2">
                <span className="min-w-0 flex-1">
                  <span dir="auto" className="block truncate text-sm">
                    {noteFileName(item.path)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {gt`Deleted ${{ time: formatRelativeTimeLabel(item.deletedAt, m) }}`}
                  </span>
                </span>
                {canWrite ? (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={gt`Restore ${{ name: noteFileName(item.path) }}`}
                    onClick={() => void restoreTo(item).then(setProblem)}
                  >
                    <T context="verb, put a deleted note back">Restore</T>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {trash.data?.truncated ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            <T>
              Only the most recently deleted notes are listed. The others are in the .trash folder.
            </T>
          </p>
        ) : null}
      </div>
      {renaming === null ? null : (
        <NoteNameDialog
          title={gt`Restore with another name`}
          description={gt`Another note took the old name. Both are kept.`}
          initialName={renaming.path.replace(/\.md$/i, "")}
          action={gt({ context: "verb, put a deleted note back" })`Restore`}
          onSubmit={(name) => restoreTo(renaming, notePathFromName("", name) ?? renaming.path)}
          onClose={() => setRenaming(null)}
        />
      )}
    </ScrollArea>
  );
}
