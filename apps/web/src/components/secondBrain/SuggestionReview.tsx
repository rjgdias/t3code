import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  hidesNewerNote,
  noteFileName,
  type SuggestionEdit,
} from "@t3tools/client-runtime/second-brain";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecondBrainSuggestion } from "@t3tools/contracts/secondBrain";
import { Link, useBlocker } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { InboxIcon, TriangleAlertIcon } from "lucide-react";
import { useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { PageEmptyState } from "../PageEmptyState";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { NoteDiff } from "./NoteDiff";
import { NoteEditor } from "./NoteEditor";
import { NOTE_ROW } from "./NoteList";
import { useCommandFailureText, useQueryFailureText } from "./useSecondBrainFailure";

function KindBadge({ kind }: Pick<SecondBrainSuggestion, "kind">) {
  return (
    <Badge variant="outline" size="sm">
      {kind === "create" ? (
        <T context="a suggestion that adds a note">New</T>
      ) : (
        <T context="a suggestion that changes a note">Change</T>
      )}
    </Badge>
  );
}

export function SuggestionList({
  environmentId,
  selected,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly selected: string | undefined;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const failureText = useQueryFailureText();
  const query = useEnvironmentQuery(
    secondBrainEnvironment.suggestions({ environmentId, input: {} }),
  );
  const suggestions = query.data?.suggestions ?? [];
  return (
    <ScrollArea className="min-h-0 flex-1">
      <nav aria-label={gt`Suggestions`} className="px-2 pb-4">
        {query.data === null ? (
          <p role="status" className="px-2 py-2 text-sm text-muted-foreground">
            {query.error === null ? <T>Loading suggestions…</T> : failureText(query)}
          </p>
        ) : suggestions.length === 0 ? (
          <p className="px-2 py-2 text-sm text-muted-foreground">
            <T>No suggestions waiting. Ask an agent to note something down and it shows up here.</T>
          </p>
        ) : (
          <ul>
            {suggestions.map((suggestion) => (
              <li key={suggestion.id}>
                <button
                  type="button"
                  data-row={suggestion.id}
                  className={cn(NOTE_ROW, "min-h-14 py-1.5")}
                  aria-current={suggestion.id === selected ? "page" : undefined}
                  onClick={() => onOpen(suggestion.id)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span dir="auto" className="min-w-0 flex-1 truncate">
                        {noteFileName(suggestion.path)}
                      </span>
                      <KindBadge kind={suggestion.kind} />
                    </span>
                    <span dir="auto" className="block truncate text-xs text-muted-foreground">
                      {`${formatRelativeTimeLabel(suggestion.createdAt, m)} · ${suggestion.reason}`}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>
    </ScrollArea>
  );
}

/** One suggestion against the note as it is now. Mount it with the suggestion's id as `key`. */
export function SuggestionReview({
  environmentId,
  id,
  connected,
  onApproved,
  onClosed,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly connected: boolean;
  readonly onApproved: (path: string) => void;
  readonly onClosed: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailureText();
  const queryFailure = useQueryFailureText();
  const query = useEnvironmentQuery(
    secondBrainEnvironment.suggestion({ environmentId, input: { id } }),
  );
  const canWrite = useAtomValue(secondBrainEnvironment.approve.permissionAtom(environmentId));
  const approve = useAtomCommand(secondBrainEnvironment.approve, { reportFailure: false });
  const reject = useAtomCommand(secondBrainEnvironment.reject, { reportFailure: false });
  const [edited, setEdited] = useState<SuggestionEdit | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState(false);
  // The blocker still sees the render from before the answer when the page moves on.
  const released = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const detail = query.data;
  const dirty = !answered && edited !== null && edited.text !== detail?.proposed;
  useBlocker({
    shouldBlockFn: async () =>
      dirty &&
      !released.current &&
      !(await (requestConfirmDialog(
        gt`Leave without answering? Your changes to this suggestion are lost.`,
        { variant: "destructive" },
      ) ?? Promise.resolve(false))),
    enableBeforeUnload: () => dirty && !released.current,
  });

  if (detail === null || (query.failure !== null && edited === null && !busy)) {
    return query.error === null ? (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        <T>Loading the suggestion…</T>
      </p>
    ) : (
      <div className="flex flex-1 items-center justify-center p-6">
        <PageEmptyState
          icon={<InboxIcon />}
          title={gt`Could not open the suggestion`}
          description={connected ? queryFailure(query) : gt`This environment is not connected.`}
        />
      </div>
    );
  }
  const { suggestion, current, proposed, changedSince } = detail;
  const revision = current?.revision ?? null;
  const text = edited?.text ?? proposed;
  const unseen = hidesNewerNote(edited, editing, revision);
  const disabled = busy || answered || !connected || !canWrite;
  const showComparison = () => {
    setEditing(false);
    setProblem(null);
  };
  const approveNow = async () => {
    if (disabled || unseen) return;
    setBusy(true);
    setProblem(null);
    const result = await approve({
      environmentId,
      input: { id, revision, ...(edited === null ? {} : { contents: edited.text }) },
    });
    if (result._tag === "Failure") {
      setBusy(false);
      setProblem(commandFailure(result));
      query.refresh();
      return;
    }
    released.current = true;
    setAnswered(true);
    onApproved(result.value.path);
  };
  const rejectNow = async () => {
    const confirmed = await (requestConfirmDialog(
      gt`Reject this suggestion? Its text is discarded and the note stays as it is.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    setProblem(null);
    const result = await reject({ environmentId, input: { id } });
    if (result._tag === "Failure") {
      setBusy(false);
      setProblem(commandFailure(result));
      return;
    }
    released.current = true;
    setAnswered(true);
    onClosed();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-3 border-b px-6 py-4 @min-[60rem]:px-10">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <div className="flex items-center gap-2">
              <h1 dir="auto" className="min-w-0 truncate text-lg font-semibold">
                {noteFileName(suggestion.path)}
              </h1>
              <KindBadge kind={suggestion.kind} />
            </div>
            <p dir="auto" className="truncate text-xs text-muted-foreground">
              {suggestion.path}
            </p>
          </div>
          {canWrite ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void rejectNow()}
              >
                <T context="verb, reject an agent's suggestion">Reject</T>
              </Button>
              {editing ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={showComparison}>
                  <T context="verb, compare two versions of a note">Compare</T>
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    setEdited({ text, revision });
                    setEditing(true);
                  }}
                >
                  <T context="verb, edit an agent's suggestion">Edit</T>
                </Button>
              )}
              <Button size="sm" disabled={disabled || unseen} onClick={() => void approveNow()}>
                {dirty ? (
                  <T>Approve and save</T>
                ) : (
                  <T context="verb, approve an agent's suggestion">Approve</T>
                )}
              </Button>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              <T>Read-only</T>
            </span>
          )}
        </div>
        <p dir="auto" className="text-sm whitespace-pre-wrap">
          {suggestion.reason}
        </p>
        <p className="flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground">
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams({ environmentId, threadId: suggestion.threadId })}
            className="min-w-0 truncate text-foreground underline underline-offset-4"
          >
            {suggestion.threadTitle || gt`Open the thread`}
          </Link>
          <span>{formatRelativeTimeLabel(suggestion.createdAt, m)}</span>
        </p>
        {problem === null ? null : (
          <Alert variant="error" size="compact" role="alert">
            <TriangleAlertIcon />
            <AlertDescription>
              <span className="text-foreground">{problem}</span>
            </AlertDescription>
          </Alert>
        )}
        {changedSince || unseen ? (
          <Alert variant="warning" size="compact" role="status">
            <TriangleAlertIcon />
            <AlertDescription>
              <span className="text-foreground">
                {current === null && suggestion.kind === "change"
                  ? gt`This note was deleted since the suggestion. Approving creates it again.`
                  : unseen
                    ? gt`This note changed while you were editing. Compare with the current version before you approve.`
                    : gt`This note changed since the suggestion. Review the current version before you approve the changes.`}
              </span>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
      {editing ? (
        <NoteEditor
          path={suggestion.path}
          initialText={text}
          onChange={(next) =>
            setEdited((now) => ({ text: next, revision: now === null ? revision : now.revision }))
          }
          onSave={() => setEditing(false)}
        />
      ) : (
        <NoteDiff path={suggestion.path} before={current?.contents ?? ""} after={text} />
      )}
    </div>
  );
}
