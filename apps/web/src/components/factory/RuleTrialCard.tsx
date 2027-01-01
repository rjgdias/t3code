import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PairReviewer, PairWriter } from "@t3tools/contracts/maestroPair";
import type { RuleTrial, RuleTrialTask } from "@t3tools/contracts/ruleTrial";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useFactoryActions, useFactoryState } from "../../state/factory";
import { useProjectRules } from "../../state/projectRules";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { followAnswer } from "../chat/useMaestroActions";
import { NotConnected } from "../teammates/NotConnected";
import { openTeammateDialog } from "../teammates/teammateDialogStore";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import { type DiffPlace, FactoryDiffDialog } from "./FactoryDiffDialog";
import { PAIR_PHASES } from "./factoryText";
import { PairVersionColumn } from "./PairDecisionCard";
import { TRIAL_CHOICES, useTrialProblem } from "./ruleTrialText";

type View = "with" | "without" | "between";

const viewOf = (version: 1 | 2): View => (version === 1 ? "with" : "without");

/** How a rule did in its blind trial, for the person to keep it or not. */
export function RuleTrialCard(props: {
  readonly environmentId: EnvironmentId;
  readonly trial: RuleTrial;
  readonly embedded?: boolean;
  /** Where the focus goes once its button is gone. */
  readonly onLeft?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const titleId = useId();
  const { environmentId, trial } = props;
  const actions = useFactoryActions(environmentId);
  const [shown, setShown] = useState<{
    readonly task: RuleTrialTask;
    readonly view: View;
    readonly place: DiffPlace | null;
  } | null>(null);
  const problemText = useTrialProblem();
  const total = trial.tasks.length;
  const count = (outcome: RuleTrialTask["outcome"]) =>
    trial.tasks.filter((task) => task.outcome === outcome).length;
  const ended = trial.tasks.filter(({ writers }) => writers.length > 0);
  const title =
    trial.status === "suggested"
      ? gt`A teammate suggests trying this rule`
      : trial.status === "running"
        ? gt`The rule is being tried`
        : trial.status === "failed"
          ? gt`The trial did not finish, so there is no winner`
          : trial.status === "stopped"
            ? gt`You stopped the trial, so there is no winner`
            : trial.result === "won"
              ? total === 1
                ? gt`The rule won`
                : gt`The rule won in ${{ count: count("with") }} of ${{ total }} tasks`
              : trial.result === "lost"
                ? total === 1
                  ? gt`The rule lost`
                  : gt`The rule lost in ${{ count: count("without") }} of ${{ total }} tasks`
                : trial.result === "tie"
                  ? gt`It was a tie`
                  : gt`The trial ended`;
  const isUnsure =
    trial.result === "tie" ||
    (trial.result !== null && count(trial.result === "won" ? "with" : "without") === 1);
  return (
    <section
      data-result
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cn(
        "@container/pair overflow-hidden bg-card text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.embedded ? "rounded-b-xl" : "rounded-xl border",
      )}
    >
      <header className="space-y-1 px-3.5 py-2.5">
        <h3 id={titleId} className="text-sm font-semibold wrap-anywhere">
          {title}
        </h3>
        <p dir={textDirection(trial.rule)} className="text-sm wrap-anywhere">
          “{trial.rule}”
        </p>
        {trial.several ? (
          <p className="text-xs text-muted-foreground">
            <T>The suggestion changes more than one rule, and the trial is of all of it.</T>
          </p>
        ) : null}
        {isUnsure ? (
          <p className="text-xs text-warning-foreground">
            <T>It is little to be sure.</T>
          </p>
        ) : null}
        {trial.reason === null ? null : (
          <p
            dir={textDirection(trial.reason)}
            className="text-xs text-muted-foreground wrap-anywhere"
          >
            {trial.reason}
          </p>
        )}
        {trial.problem === null ? null : (
          <p dir="auto" className="text-xs text-destructive-foreground wrap-anywhere">
            {problemText(trial.problem)}
          </p>
        )}
      </header>
      {trial.status === "running" ? <Running environmentId={environmentId} trial={trial} /> : null}
      {ended.map((task) => (
        <TaskResult
          key={task.id}
          task={task}
          number={trial.tasks.indexOf(task) + 1}
          onCode={(view, place) => setShown({ task, view, place })}
        />
      ))}
      <Footer {...props} actions={actions} />
      {trial.decidedAt === null || trial.status === "deciding" ? null : (
        <p className="border-t px-3.5 py-2.5 text-xs text-muted-foreground">
          {trial.status === "kept"
            ? gt`You kept the rule ${{ time: formatRelativeTimeLabel(trial.decidedAt, m) }}`
            : trial.status === "discarded"
              ? gt`You discarded the rule ${{ time: formatRelativeTimeLabel(trial.decidedAt, m) }}`
              : gt`You ended it without changing the notes ${{ time: formatRelativeTimeLabel(trial.decidedAt, m) }}`}
        </p>
      )}
      {shown === null ? null : (
        <FactoryDiffDialog
          environmentId={environmentId}
          title={shown.task.title}
          initialView={shown.view}
          place={shown.place}
          views={(
            [
              ["with", gt`With the rule`],
              ["without", gt`Without the rule`],
              ["between", gt`Between the two`],
            ] as const
          ).map(([view, label]) => ({
            key: view,
            label,
            input: { kind: "trial" as const, trialId: trial.id, taskId: shown.task.id, view },
          }))}
          onClose={() => setShown(null)}
        />
      )}
    </section>
  );
}

function Running(props: { readonly environmentId: EnvironmentId; readonly trial: RuleTrial }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, trial } = props;
  const factory = useFactoryState(environmentId);
  const index = trial.tasks.findIndex(({ outcome }) => outcome === null);
  const task = trial.tasks[index];
  if (task === undefined) return null;
  const pair = factory?.pairs.find(({ id }) => id === task.pairId) ?? null;
  const phase = PAIR_PHASES[pair?.phase ?? "preparing"];
  const people: ReadonlyArray<PairWriter | PairReviewer> = [
    ...(pair?.writers ?? []),
    ...(pair?.phase === "reviewing" ? pair.reviewers : []),
  ];
  return (
    <div className="space-y-1.5 border-t px-3.5 py-2.5 text-sm">
      <p className="wrap-anywhere">
        <span className="font-medium">
          {gt`Task ${{ number: index + 1 }} of ${{ total: trial.tasks.length }}`}
        </span>{" "}
        <bdi>{task.title}</bdi>
      </p>
      <p role="status" className={cn("flex items-center gap-1.5 text-xs", phase.look.color)}>
        <phase.look.icon aria-hidden className="size-3.5 shrink-0" />
        {m(phase.label)}
      </p>
      <ul>
        {people.map((one) => {
          const role =
            "version" in one
              ? one.version === 1
                ? gt({ context: "who does a task in the trial of a rule" })`with the rule`
                : gt({ context: "who does a task in the trial of a rule" })`without the rule`
              : gt({ context: "who does a task in the trial of a rule" })`reviews blind`;
          const content = (
            <>
              <TeammateFace face={one.person.face} color={one.person.color} className="size-5.5" />
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {one.person.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{role}</span>
            </>
          );
          const row = "flex h-8 items-center gap-2.25 pointer-coarse:h-11";
          return (
            <li key={"version" in one ? `writer:${one.version}` : one.person.teammateId}>
              {one.threadId === null ? (
                <span className={row}>{content}</span>
              ) : (
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(environmentId, one.threadId))}
                  className={cn(
                    row,
                    "-mx-2 rounded-md px-2 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  )}
                >
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function TaskResult(props: {
  readonly task: RuleTrialTask;
  readonly number: number;
  readonly onCode: (view: View, place: DiffPlace | null) => void;
}) {
  const gt = useGT();
  const { task } = props;
  const headingId = useId();
  const outcome =
    task.outcome === "with"
      ? gt`The one with the rule was preferred`
      : task.outcome === "without"
        ? gt`The one without the rule was preferred`
        : task.outcome === "tie"
          ? gt`The reviewers did not agree on one`
          : gt`It did not finish`;
  const canCompare = task.writers.every(({ commit }) => commit !== null);
  return (
    <section aria-labelledby={headingId} className="border-t">
      <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
        <div className="min-w-48 flex-1">
          <h4 id={headingId} className="text-sm font-medium wrap-anywhere">
            {props.number}. <bdi>{task.title}</bdi>
          </h4>
          <p className="text-xs text-muted-foreground">{outcome}</p>
        </div>
        {canCompare ? (
          <Button size="sm" variant="secondary" onClick={() => props.onCode("with", null)}>
            <T>Compare the code</T>
          </Button>
        ) : null}
      </div>
      <ul className="grid border-t @min-[40rem]/pair:grid-cols-2">
        {task.writers.map((writer) => (
          <PairVersionColumn
            key={writer.version}
            pair={task}
            writer={writer}
            title={writer.version === 1 ? gt`With the rule` : gt`Without the rule`}
            onDefect={(defect) =>
              props.onCode(viewOf(defect.version), { file: defect.file, line: defect.line })
            }
          >
            {null}
          </PairVersionColumn>
        ))}
      </ul>
      <div className="space-y-3 border-t px-3.5 py-3 empty:hidden">
        {task.reviewers.flatMap(({ person, vote }) =>
          vote === null
            ? []
            : [
                <div key={person.teammateId} className="flex gap-2.5">
                  <TeammateFace face={person.face} color={person.color} className="size-5.5" />
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium wrap-anywhere">
                      {vote.preferred === null
                        ? gt`${{ name: person.name }} prefers neither`
                        : vote.preferred === 1
                          ? gt`${{ name: person.name }} prefers the one with the rule`
                          : gt`${{ name: person.name }} prefers the one without the rule`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {vote.letterA === 1
                        ? gt`In this text, A is the version with the rule.`
                        : gt`In this text, A is the version without the rule.`}
                    </p>
                    <p
                      dir={textDirection(vote.reason)}
                      className="mt-1 whitespace-pre-wrap wrap-anywhere"
                    >
                      {vote.reason}
                    </p>
                  </div>
                </div>,
              ],
        )}
      </div>
    </section>
  );
}

function Footer(props: {
  readonly environmentId: EnvironmentId;
  readonly trial: RuleTrial;
  readonly actions: ReturnType<typeof useFactoryActions>;
  readonly onLeft?: () => void;
}) {
  const m = useMessages();
  const { environmentId, trial, actions } = props;
  const row = "flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5";
  if (trial.status === "deciding") {
    return (
      <p role="status" className="border-t px-3.5 py-2.5 text-xs text-info-foreground">
        <T>Applying your choice…</T>
      </p>
    );
  }
  if (trial.status === "running") {
    return !actions.canOperate ? null : (
      <footer className={row}>
        <Button
          size="sm"
          variant="outline"
          disabled={actions.disabled}
          onClick={async () => {
            if (await actions.actOnTrial({ action: "stop", id: trial.id })) props.onLeft?.();
          }}
        >
          <T>Stop the trial</T>
        </Button>
        {actions.connected ? null : <NotConnected />}
      </footer>
    );
  }
  if (trial.status === "suggested") {
    return !actions.canOperate ? null : (
      <footer className={row}>
        <Button
          size="sm"
          onClick={() =>
            openTeammateDialog({
              kind: "rule-trial",
              project: { environmentId, projectId: trial.projectId },
              start: { trial },
            })
          }
        >
          <T context="button, opens what the trial of a rule would take">See the trial</T>
        </Button>
        <span className="ms-auto">
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={actions.disabled}
            onClick={(event) =>
              void followAnswer(
                event.currentTarget,
                actions.actOnTrial({ action: "dismiss", id: trial.id }),
              )
            }
          >
            <T context="button, puts this aside without doing anything">Dismiss</T>
          </Button>
        </span>
        {actions.connected ? null : <NotConnected />}
      </footer>
    );
  }
  if (trial.status !== "ready" && trial.status !== "failed") return null;
  const end = (
    <Button
      size="sm"
      variant={trial.status === "failed" ? "outline" : "ghost-muted"}
      disabled={actions.disabled}
      onClick={(event) =>
        void followAnswer(
          event.currentTarget,
          actions.decideTrial({ id: trial.id, choice: "close" }),
        )
      }
    >
      <T>End without changing</T>
    </Button>
  );
  if (!actions.canDecideTrial) return null;
  if (trial.status === "failed" || trial.noteChanged) {
    return (
      <footer className="space-y-2 border-t px-3.5 py-2.5">
        {trial.noteChanged ? (
          <p role="status" className="text-xs text-warning-foreground">
            <T>
              The note changed since the trial began, so nothing was written. Change it by hand if
              you want to.
            </T>
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {trial.noteChanged ? <OpenNote {...props} /> : null}
          {end}
          {actions.connected ? null : <NotConnected />}
        </div>
      </footer>
    );
  }
  const suggested = trial.result === "won" ? "keep" : trial.result === "lost" ? "discard" : null;
  const choices = TRIAL_CHOICES[trial.origin];
  return (
    <footer className="space-y-2 border-t px-3.5 py-2.5">
      <p className="text-xs text-muted-foreground">
        {suggested === null ? (
          <T>The trial does not favor either. You choose.</T>
        ) : suggested === "keep" ? (
          <T>The trial suggests keeping it.</T>
        ) : (
          <T>The trial suggests not keeping it.</T>
        )}{" "}
        {suggested === null ? null : m(choices[suggested].effect)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {(["keep", "discard"] as const).map((choice) => (
          <Button
            key={choice}
            size="sm"
            variant={suggested === choice ? "default" : "outline"}
            disabled={actions.disabled}
            onClick={(event) =>
              void followAnswer(event.currentTarget, actions.decideTrial({ id: trial.id, choice }))
            }
          >
            {m(choices[choice].action)}
          </Button>
        ))}
        {actions.connected ? null : <NotConnected />}
      </div>
    </footer>
  );
}

function OpenNote(props: { readonly environmentId: EnvironmentId; readonly trial: RuleTrial }) {
  const navigate = useNavigate();
  const { environmentId, trial } = props;
  const { rules } = useProjectRules(environmentId, trial.projectId);
  const path = rules?.notes.find(({ kind }) => kind === "principles")?.path ?? null;
  return path === null ? null : (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        void navigate({ to: "/second-brain", search: { env: environmentId, note: path } })
      }
    >
      <T>Open the note</T>
    </Button>
  );
}
