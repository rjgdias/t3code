import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { noteFileName } from "@t3tools/client-runtime/second-brain";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import {
  batchBlocker,
  changePreview,
  nextAfterAnswer,
} from "@t3tools/client-runtime/teammate-memory";
import type { SecondBrainSuggestion } from "@t3tools/contracts/secondBrain";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentConnected } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { KindBadge, SuggestionReview } from "../secondBrain/SuggestionReview";
import { useCommandFailureText } from "../secondBrain/useSecondBrainFailure";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { teammatePageParams } from "./TeammateMenu";
import { PageSection, PageSectionEmpty } from "./TeammatePageSection";

// Every row reads its comparison, so the list grows in steps.
const STEP = 20;

const detailAtom = (environmentId: TeammateEntry["environmentId"], id: string) =>
  secondBrainEnvironment.suggestion({ environmentId, input: { id } });

function SuggestionRow({
  entry,
  suggestion,
  selectable,
  selected,
  expanded,
  problem,
  onSelect,
  onToggle,
  onAnswered,
}: {
  readonly entry: TeammateEntry;
  readonly suggestion: SecondBrainSuggestion;
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly expanded: boolean;
  readonly problem: string | undefined;
  readonly onSelect: (selected: boolean) => void;
  readonly onToggle: () => void;
  readonly onAnswered: (approved: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, teammate } = entry;
  const { id, path } = suggestion;
  const detail = useEnvironmentQuery(detailAtom(environmentId, id)).data;
  const connected = useEnvironmentConnected(environmentId);
  const blocker = batchBlocker(suggestion, detail);
  const name = noteFileName(path);
  const panelId = `memory-suggestion-${id}`;
  const preview =
    detail === null
      ? null
      : changePreview(
          detail.current?.contents ?? "",
          suggestion.archives === true ? "" : detail.proposed,
        );
  return (
    <li>
      <div className="flex min-h-12 items-start gap-1 ps-3 pe-1">
        {selectable ? (
          <span className="flex h-12 items-center pe-1">
            <Checkbox
              checked={selected}
              disabled={blocker !== null || expanded}
              aria-label={gt`Select ${{ name }}`}
              onCheckedChange={(next) => onSelect(next)}
            />
          </span>
        ) : null}
        <button
          type="button"
          data-suggestion={id}
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          onClick={onToggle}
          className="my-1 flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-md p-2 text-start outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1 space-y-1">
            <span className="flex items-center gap-2">
              <span dir="auto" className="min-w-0 truncate text-sm font-medium">
                {name}
              </span>
              <KindBadge {...suggestion} />
              <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatRelativeTimeLabel(suggestion.createdAt, m)}
              </span>
            </span>
            {expanded ? null : (
              <span dir="auto" className="line-clamp-2 text-xs text-muted-foreground">
                {suggestion.reason}
              </span>
            )}
            {expanded || preview === null ? null : (
              <span className="block space-y-0.5 text-xs">
                {preview.before === "" ? null : (
                  <span className="block truncate">
                    <span className="text-muted-foreground">
                      <T context="the note as it is, before a suggested change">Before:</T>
                    </span>{" "}
                    <bdi>{preview.before}</bdi>
                  </span>
                )}
                {preview.after === "" ? null : (
                  <span className="block truncate">
                    <span className="text-muted-foreground">
                      <T context="the note with a suggested change">After:</T>
                    </span>{" "}
                    <bdi>{preview.after}</bdi>
                  </span>
                )}
              </span>
            )}
            {detail?.withheld === true ? (
              <span className="flex items-start gap-1.5 text-xs text-warning-foreground">
                <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
                <T>It looks like it holds a password or key, so the text is not shown.</T>
              </span>
            ) : null}
            {blocker === "origin" || blocker === "changed" ? (
              <span className="flex items-start gap-1.5 text-xs text-warning-foreground">
                <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
                {blocker === "changed" ? (
                  <T>The note changed since. Review this one on its own.</T>
                ) : suggestion.source?.kind === "external" ? (
                  <T>It comes from somewhere else. Review this one on its own.</T>
                ) : (
                  <T>Its origin is not known. Review this one on its own.</T>
                )}
              </span>
            ) : null}
            {problem === undefined ? null : (
              <span className="block text-xs text-destructive-foreground">{problem}</span>
            )}
          </span>
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "mt-0.5 size-4 shrink-0 text-icon-muted rtl:-scale-x-100",
              expanded && "rotate-90",
            )}
          />
        </button>
      </div>
      {expanded ? (
        <div
          id={panelId}
          role="region"
          aria-label={gt`Suggestion for ${{ name }}`}
          className="flex h-[min(34rem,75dvh)] flex-col overflow-hidden border-t bg-background"
        >
          <SuggestionReview
            environmentId={environmentId}
            id={id}
            connected={connected}
            embedded
            outsideTeam={
              suggestion.threadId !== teammate.mainThreadId &&
              !teammate.teamThreadIds.includes(suggestion.threadId)
            }
            onApproved={() => onAnswered(true)}
            onClosed={() => onAnswered(false)}
          />
        </div>
      ) : null}
    </li>
  );
}

/** What the teammate wants to remember, correct or forget, answered one by one or together. */
export function TeammateMemorySuggestions({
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
  const { environmentId } = entry;
  const commandFailure = useCommandFailureText();
  const connected = useEnvironmentConnected(environmentId);
  const canWrite = useAtomValue(secondBrainEnvironment.approve.permissionAtom(environmentId));
  const approve = useAtomCommand(secondBrainEnvironment.approve, { reportFailure: false });
  const reject = useAtomCommand(secondBrainEnvironment.reject, { reportFailure: false });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  const [outcome, setOutcome] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(STEP);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const all = suggestions ?? [];
  const openIndex = all.findIndex(({ id }) => id === openSuggestion);
  const shown = all.slice(0, Math.max(limit, openIndex + 1));
  const chosen = shown.filter(({ id }) => selected.has(id) && id !== openSuggestion);
  const failed = shown.filter(({ id }) => problems[id] !== undefined).length;

  const show = (suggestion: string | undefined, replace = false) =>
    navigate({
      to: "/teammates/$environmentId/$teammateId",
      params: teammatePageParams(entry),
      search: { tab: "memory", suggestion },
      resetScroll: false,
      replace,
    });
  const answered = (id: string, approved: boolean) => {
    const next = nextAfterAnswer(
      shown.map((suggestion) => suggestion.id),
      id,
    );
    const row = [...(list.current?.querySelectorAll<HTMLElement>("[data-suggestion]") ?? [])].find(
      (candidate) => candidate.dataset.suggestion === next,
    );
    (row ?? heading.current)?.focus();
    setOutcome(approved ? gt`Suggestion approved.` : gt`Suggestion rejected.`);
    void show(undefined, true);
  };

  const answerChosen = async (action: "approve" | "reject") => {
    if (busy || chosen.length === 0) return;
    // Read before anything is written: these are the versions the user is looking at.
    const batch = chosen.map((suggestion) => ({
      suggestion,
      detail: AsyncResult.getOrElse(
        appAtomRegistry.get(detailAtom(environmentId, suggestion.id)),
        () => null,
      ),
    }));
    const count = batch.length;
    if (action === "reject") {
      const confirmed = await (requestConfirmDialog(
        gt`${plural({ count }, { one: part`Reject ${{ count }} suggestion? The notes stay as they are.`, other: part`Reject ${{ count }} suggestions? The notes stay as they are.` })}`,
        { variant: "destructive" },
      ) ?? Promise.resolve(false));
      if (!confirmed) return;
    }
    setBusy(true);
    const failures: Record<string, string> = {};
    for (const { suggestion, detail } of batch) {
      const { id } = suggestion;
      if (action === "approve" && (detail === null || batchBlocker(suggestion, detail) !== null)) {
        failures[id] = gt`The note changed since you selected this. Review it on its own.`;
        continue;
      }
      const result =
        action === "approve"
          ? await approve({
              environmentId,
              input: { id, revision: detail?.current?.revision ?? null },
            })
          : await reject({ environmentId, input: { id } });
      if (result._tag === "Failure") {
        failures[id] = commandFailure(result) ?? gt`This suggestion was not answered.`;
      }
    }
    const done = count - Object.keys(failures).length;
    setBusy(false);
    setSelected(new Set());
    setProblems(failures);
    setOutcome(
      action === "approve"
        ? gt`${plural({ count: done }, { one: part`${{ count: done }} suggestion approved.`, other: part`${{ count: done }} suggestions approved.` })}`
        : gt`${plural({ count: done }, { one: part`${{ count: done }} suggestion rejected.`, other: part`${{ count: done }} suggestions rejected.` })}`,
    );
    heading.current?.focus();
  };

  return (
    <PageSection
      title={gt`Suggestions waiting for you`}
      count={all.length}
      headingRef={heading}
      description={gt`Nothing changes in the notes until you approve it.`}
    >
      <p role="status" className="text-sm empty:hidden">
        {outcome}
      </p>
      {failed === 0 ? null : (
        <Alert variant="warning" size="compact" role="alert">
          <TriangleAlertIcon color="var(--warning-foreground)" />
          <AlertDescription>
            <span className="text-foreground">
              {gt`${plural({ count: failed }, { one: part`${{ count: failed }} suggestion was not answered and still waits.`, other: part`${{ count: failed }} suggestions were not answered and still wait.` })}`}
            </span>
          </AlertDescription>
        </Alert>
      )}
      {suggestions !== null &&
      openSuggestion !== undefined &&
      openIndex === -1 &&
      outcome === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          <T>The suggestion you opened was already answered.</T>
        </p>
      ) : null}
      {suggestions === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          <T>Loading suggestions…</T>
        </p>
      ) : all.length === 0 ? (
        <PageSectionEmpty>
          <T>
            None waiting. When the teammate wants to remember, correct or forget something, it asks
            here first.
          </T>
        </PageSectionEmpty>
      ) : (
        <>
          {chosen.length === 0 ? null : (
            <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-background p-2">
              <span className="me-auto ps-1 text-sm tabular-nums">
                {gt`${plural({ count: chosen.length }, { one: part`${{ count: chosen.length }} selected`, other: part`${{ count: chosen.length }} selected` })}`}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setSelected(new Set())}
              >
                <T>Clear selection</T>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !connected}
                onClick={() => void answerChosen("reject")}
              >
                <T>Reject selected</T>
              </Button>
              <Button
                size="sm"
                disabled={busy || !connected}
                onClick={() => void answerChosen("approve")}
              >
                <T>Approve selected</T>
              </Button>
            </div>
          )}
          <ul ref={list} className="divide-y rounded-lg border">
            {shown.map((suggestion) => (
              <SuggestionRow
                key={suggestion.id}
                entry={entry}
                suggestion={suggestion}
                selectable={canWrite}
                selected={selected.has(suggestion.id) && suggestion.id !== openSuggestion}
                expanded={suggestion.id === openSuggestion}
                problem={problems[suggestion.id]}
                onSelect={(next) =>
                  setSelected((current) => {
                    const ids = new Set(current);
                    if (next) ids.add(suggestion.id);
                    else ids.delete(suggestion.id);
                    return ids;
                  })
                }
                onToggle={() => {
                  setOutcome(null);
                  void show(suggestion.id === openSuggestion ? undefined : suggestion.id);
                }}
                onAnswered={(approved) => answered(suggestion.id, approved)}
              />
            ))}
          </ul>
          {all.length > shown.length ? (
            <Button size="sm" variant="ghost" onClick={() => setLimit((current) => current + STEP)}>
              <T>
                Show more (<Var>{all.length - shown.length}</Var>)
              </T>
            </Button>
          ) : null}
        </>
      )}
    </PageSection>
  );
}
