import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  hidesNewerNote,
  noteFileName,
  noteFolder,
  type SuggestionEdit,
} from "@t3tools/client-runtime/second-brain";
import { isInMemoryFolder, suggestionOrigin } from "@t3tools/client-runtime/teammate-memory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type SecondBrainSuggestion,
  TEAMMATE_MEMORY_ARCHIVE,
  TEAMMATE_MEMORY_ROOT,
} from "@t3tools/contracts/secondBrain";
import { Link, useBlocker } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { InboxIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";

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

export function KindBadge({ kind, archives }: Pick<SecondBrainSuggestion, "kind" | "archives">) {
  return (
    <Badge variant="outline" size="sm">
      {archives === true ? (
        <T context="a suggestion that archives a note">Forget</T>
      ) : kind === "create" ? (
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
                      <KindBadge {...suggestion} />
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

/** Where a change to a teammate's memory comes from, as far as anyone can tell. */
function SuggestionOrigin({
  suggestion,
  outsideTeam,
}: {
  readonly suggestion: SecondBrainSuggestion;
  readonly outsideTeam: boolean;
}) {
  const gt = useGT();
  if (suggestion.source === undefined && !isInMemoryFolder(TEAMMATE_MEMORY_ROOT, suggestion.path)) {
    return null;
  }
  const origin = suggestionOrigin(suggestion);
  const stated =
    origin === "user"
      ? gt`According to the agent, you told it this.`
      : origin === "work"
        ? gt`According to the agent, it found this while working.`
        : null;
  return (
    <>
      {stated === null ? null : <p className="text-xs text-muted-foreground">{stated}</p>}
      {stated !== null && !outsideTeam ? null : (
        <Alert variant="warning" size="compact" role="note">
          <TriangleAlertIcon />
          <AlertDescription>
            <span className="text-foreground">
              {origin === "external"
                ? gt`The agent read this somewhere else, so approve it only if you trust the source.`
                : origin === "unknown"
                  ? gt`The agent did not say where this comes from. Check it before you approve.`
                  : null}
              {outsideTeam ? (
                <span className="block">
                  <T>It was suggested in a thread outside this teammate's team.</T>
                </span>
              ) : null}
              {suggestion.source?.detail ? (
                <span dir="auto" className="block break-all">
                  {gt`Source: ${{ source: suggestion.source.detail }}`}
                </span>
              ) : null}
            </span>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** One suggestion against the note as it is now. Mount it with the suggestion's id as `key`. */
export function SuggestionReview({
  environmentId,
  id,
  connected,
  outsideTeam = false,
  embedded = false,
  trial,
  onApproved,
  onClosed,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly connected: boolean;
  /** Whether a thread that is not the teammate's or its team's made it. */
  readonly outsideTeam?: boolean;
  /** Inside a page that has its own `h1` and already names the note. */
  readonly embedded?: boolean;
  /** Between the two answers. `held` takes their place while something else decides. */
  readonly trial?: { readonly action: ReactNode; readonly held: boolean } | undefined;
  readonly onApproved: (path: string) => void;
  readonly onClosed: () => void;
}) {
  const gt = useGT();
  const originId = useId();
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
  const { suggestion, current, proposed, changedSince, withheld = false } = detail;
  const revision = current?.revision ?? null;
  const archives = suggestion.archives === true;
  const nothingToArchive = archives && current === null;
  const text = archives ? "" : (edited?.text ?? proposed);
  const Heading = embedded ? "h3" : "h1";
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
      input: { id, revision, ...(edited === null || archives ? {} : { contents: edited.text }) },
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
      archives
        ? gt`Reject this suggestion? The note stays as it is.`
        : gt`Reject this suggestion? Its text is discarded and the note stays as it is.`,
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
    <div className={cn("flex min-h-0 flex-1 flex-col", embedded && "overflow-y-auto")}>
      <div
        className={cn(
          "shrink-0 space-y-3 border-b",
          embedded ? "p-4" : "px-6 py-4 @min-[60rem]:px-10",
        )}
      >
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <div className="flex items-center gap-2">
              <Heading
                dir="auto"
                className={cn("min-w-0 truncate font-semibold", embedded ? "text-sm" : "text-lg")}
              >
                {noteFileName(suggestion.path)}
              </Heading>
              <KindBadge {...suggestion} />
            </div>
            <p dir="auto" className="truncate text-xs text-muted-foreground">
              {suggestion.path}
            </p>
          </div>
          {trial?.held ? (
            trial.action
          ) : canWrite ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void rejectNow()}
              >
                <T context="verb, reject an agent's suggestion">Reject</T>
              </Button>
              {trial?.action}
              {archives ? null : editing ? (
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
              <Button
                size="sm"
                aria-describedby={originId}
                disabled={disabled || unseen || nothingToArchive}
                onClick={() => void approveNow()}
              >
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
            className="min-w-0 truncate text-foreground rounded-sm underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {suggestion.threadTitle || gt`Open the thread`}
          </Link>
          <span>{formatRelativeTimeLabel(suggestion.createdAt, m)}</span>
        </p>
        <div id={originId} className="empty:hidden">
          <SuggestionOrigin suggestion={suggestion} outsideTeam={outsideTeam} />
        </div>
        {archives ? (
          <p className="text-sm">
            {gt`Approving moves the note to ${{ folder: `${noteFolder(suggestion.path)}/${TEAMMATE_MEMORY_ARCHIVE}` }}. Its text is kept and you can restore it.`}
          </p>
        ) : null}
        {problem === null ? null : (
          <Alert variant="error" size="compact" role="alert">
            <TriangleAlertIcon />
            <AlertDescription>
              <span className="text-foreground">{problem}</span>
            </AlertDescription>
          </Alert>
        )}
        {withheld ? (
          <Alert variant="warning" size="compact" role="note">
            <TriangleAlertIcon />
            <AlertDescription>
              <span className="text-foreground">
                <T>
                  This note looks like it holds a password or key, so that text is not shown here.
                  Open the note itself to see it.
                </T>
              </span>
            </AlertDescription>
          </Alert>
        ) : null}
        {changedSince || unseen ? (
          <Alert variant="warning" size="compact" role="status">
            <TriangleAlertIcon />
            <AlertDescription>
              <span className="text-foreground">
                {nothingToArchive
                  ? gt`This note was deleted since the suggestion. Reject the suggestion to clear it.`
                  : current === null && suggestion.kind === "change"
                    ? gt`This note was deleted since the suggestion. Approving creates it again.`
                    : unseen
                      ? gt`This note changed while you were editing. Compare with the current version before you approve.`
                      : gt`This note changed since the suggestion. Review the current version before you approve the changes.`}
              </span>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
      <div className={cn("flex min-h-0 flex-1 flex-col", embedded && "min-h-56")}>
        {editing ? (
          <NoteEditor
            path={suggestion.path}
            initialText={text}
            onChange={(next) =>
              setEdited((now) => ({ text: next, revision: now === null ? revision : now.revision }))
            }
            onSave={() => setEditing(false)}
          />
        ) : withheld && text === "" ? null : (
          <NoteDiff path={suggestion.path} before={current?.contents ?? ""} after={text} />
        )}
      </div>
    </div>
  );
}
