import { noteFileName } from "@t3tools/client-runtime/second-brain";
import { noteSyncSkipText } from "@t3tools/client-runtime/second-brain-sync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  NoteSyncConflict,
  NoteSyncSkipped,
  NoteSyncState,
  NoteSyncWithheld,
} from "@t3tools/contracts/secondBrainSync";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../../state/query";
import { secondBrainEnvironment } from "../../../state/secondBrain";
import { useAtomCommand } from "../../../state/use-atom-command";
import { textDirection } from "../../../textDirection";
import { Button } from "../../ui/button";
import { NoteDiff } from "../NoteDiff";
import { useQueryFailureText } from "../useSecondBrainFailure";
import { useNoteSyncFailureText } from "./useNoteSyncFailure";

/** The note's path, or where it is when the path itself looks like it holds a secret. */
export function useWithheldName() {
  const gt = useGT();
  return ({ path, folder }: NoteSyncWithheld) =>
    path ?? (folder === "" ? gt`A note in the notes folder` : gt`A note in ${{ folder }}`);
}

/** What waits for the user: two versions of a note, notes held back, and files that do not sync. */
export function NoteSyncIssues(props: {
  readonly environmentId: EnvironmentId;
  readonly state: NoteSyncState;
  readonly onFailure: (text: string | null) => void;
  readonly onOpenNote: (path: string) => void;
}) {
  const { environmentId, state } = props;
  const gt = useGT();
  const failureText = useNoteSyncFailureText();
  const nameOf = useWithheldName();
  const release = useAtomCommand(secondBrainEnvironment.syncRelease, { reportFailure: false });
  const [releasing, setReleasing] = useState(false);
  const send = async (id: string) => {
    setReleasing(true);
    const result = await release({ environmentId, input: { ids: [id] } });
    setReleasing(false);
    props.onFailure(result._tag === "Failure" ? failureText(result) : null);
  };
  return (
    <>
      {state.conflicts.length > 0 ? (
        <section className="space-y-2">
          <h3 className="font-medium text-sm">
            <T>Two versions of the same note</T>
          </h3>
          <p className="text-muted-foreground text-sm">
            <T>
              Two computers changed the same part, so both versions were kept. Copy what you want
              into one of them and delete the other.
            </T>
          </p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {state.conflicts.map((conflict) => (
              <ConflictRow key={conflict.id} conflict={conflict} {...props} />
            ))}
          </ul>
        </section>
      ) : null}
      {state.withheld.length > 0 ? (
        <section className="space-y-2">
          <h3 className="font-medium text-sm">
            <T>Notes that stay on this computer</T>
          </h3>
          <p className="text-muted-foreground text-sm">
            <T>
              They look like they hold a password or key. Remove it from the note, or send the note
              anyway.
            </T>
          </p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {state.withheld.map((note) => {
              const name = nameOf(note);
              return (
                <li key={note.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="min-w-0 flex-1 text-sm wrap-anywhere" dir={textDirection(name)}>
                    {name}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={releasing}
                    aria-label={gt`Send ${{ name }} anyway`}
                    onClick={() => void send(note.id)}
                  >
                    <T>Send anyway</T>
                  </Button>
                </li>
              );
            })}
          </ul>
          <MoreCount shown={state.withheld.length} total={state.withheldTotal} />
        </section>
      ) : null}
      <SkippedFiles skipped={state.skipped} total={state.skippedTotal} />
    </>
  );
}

export function MoreCount({ shown, total }: { readonly shown: number; readonly total: number }) {
  const gt = useGT();
  return total > shown ? (
    <p className="text-muted-foreground text-xs">{gt`And ${{ count: total - shown }} more.`}</p>
  ) : null;
}

export function SkippedFiles(props: {
  readonly skipped: ReadonlyArray<NoteSyncSkipped>;
  readonly total: number;
}) {
  const gt = useGT();
  const m = useMessages();
  if (props.total === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        {gt`Files that do not sync: ${{ count: props.total }}`}
      </summary>
      <ul className="space-y-1 pt-2">
        {props.skipped.map(({ path, reason }) => (
          <li key={`${path}:${reason}`} className="wrap-anywhere">
            <span dir={textDirection(path)}>{path}</span>
            <span className="text-muted-foreground"> · {noteSyncSkipText(reason, m)}</span>
          </li>
        ))}
      </ul>
      <MoreCount shown={props.skipped.length} total={props.total} />
    </details>
  );
}

function ConflictRow({
  environmentId,
  conflict,
  onFailure,
  onOpenNote,
}: {
  readonly environmentId: EnvironmentId;
  readonly conflict: NoteSyncConflict;
  readonly onFailure: (text: string | null) => void;
  readonly onOpenNote: (path: string) => void;
}) {
  const gt = useGT();
  const failureText = useNoteSyncFailureText();
  const dismiss = useAtomCommand(secondBrainEnvironment.syncDismiss, { reportFailure: false });
  const [comparing, setComparing] = useState(false);
  const name = noteFileName(conflict.path);
  const copyName = noteFileName(conflict.copy);
  return (
    <li className="space-y-2 px-3 py-2">
      <p className="text-sm wrap-anywhere" dir={textDirection(name)}>
        {name}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          aria-expanded={comparing}
          aria-label={gt`Compare the versions of ${{ name }}`}
          onClick={() => setComparing(!comparing)}
        >
          {comparing ? <T>Hide comparison</T> : <T>Compare</T>}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-label={gt`Open ${{ name: copyName }}`}
          onClick={() => onOpenNote(conflict.copy)}
        >
          <T>Open this computer's version</T>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={gt`Remove the notice about ${{ name }}`}
          onClick={() => {
            void dismiss({ environmentId, input: { id: conflict.id } }).then((result) =>
              onFailure(result._tag === "Failure" ? failureText(result) : null),
            );
          }}
        >
          <T>Already sorted out</T>
        </Button>
      </div>
      {comparing ? <Comparison environmentId={environmentId} conflict={conflict} /> : null}
    </li>
  );
}

function Comparison({
  environmentId,
  conflict,
}: {
  readonly environmentId: EnvironmentId;
  readonly conflict: NoteSyncConflict;
}) {
  const queryFailure = useQueryFailureText();
  const theirs = useEnvironmentQuery(
    secondBrainEnvironment.note({ environmentId, input: { path: conflict.path } }),
  );
  const ours = useEnvironmentQuery(
    secondBrainEnvironment.note({ environmentId, input: { path: conflict.copy } }),
  );
  if (theirs.data !== null && ours.data !== null) {
    return (
      <>
        <p className="text-muted-foreground text-xs">
          <T>Removed lines are the repository's version. Added lines are this computer's.</T>
        </p>
        <div className="flex h-72 overflow-hidden rounded-md border border-border">
          <NoteDiff path={conflict.path} before={theirs.data.contents} after={ours.data.contents} />
        </div>
      </>
    );
  }
  const failed = [theirs, ours].find(({ error }) => error !== null);
  return failed === undefined ? (
    <p role="status" className="text-muted-foreground text-sm">
      <T>Loading notes…</T>
    </p>
  ) : (
    <p role="alert" className="text-destructive-foreground text-sm">
      {queryFailure(failed)}
    </p>
  );
}
