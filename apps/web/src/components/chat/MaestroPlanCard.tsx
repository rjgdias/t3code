import { CODE_TEAM_ROLES } from "@t3tools/client-runtime/code-team";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { missingPairRoles, pairOfJob } from "@t3tools/client-runtime/factory";
import { maestroJobState, openDependencies } from "@t3tools/client-runtime/maestro";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MaestroJob, MaestroPlan } from "@t3tools/contracts/maestro";
import { MAESTRO_PAIR_MAX_ROUNDS } from "@t3tools/contracts/maestroPair";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon, CircleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useFactoryActions, useFactoryState, useFactorySupported } from "../../state/factory";
import { useWaitingJobThreads } from "../../state/maestro";
import { useTeammateRequests, useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { PAIR_PHASES } from "../factory/factoryText";
import { MAESTRO_JOB_LOOKS, MAESTRO_REASONS } from "../teammates/maestroText";
import { NotConnected } from "../teammates/NotConnected";
import { openTeammateDialog } from "../teammates/teammateDialogStore";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import { TeammateDecisionPanel } from "./TeammateRequestCard";
import { followAnswer, useMaestroActions } from "./useMaestroActions";

const SHOWN_JOBS = 5;

/** One plan of the Maestro: who does what, how it goes, and the answer it waits for. */
export function MaestroPlanCard(props: {
  readonly environmentId: EnvironmentId;
  readonly plan: MaestroPlan;
  /** Takes the user to the composer, to say what should be different. */
  readonly onRevise: ((plan: MaestroPlan) => void) | undefined;
  /** Inside a row that already says what it is. */
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const { environmentId, plan } = props;
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const actions = useMaestroActions(environmentId);
  const requests = useTeammateRequests(scopeThreadRef(environmentId, plan.threadId));
  const isReplaced = plan.status === "replaced";
  const count = plan.jobs.length;
  const jobs = all ? plan.jobs : plan.jobs.slice(0, SHOWN_JOBS);
  const more = count - SHOWN_JOBS;
  const title = gt`${plural({ count }, { one: part`Plan with ${{ count }} job`, other: part`Plan with ${{ count }} jobs` })}`;
  const isOpen = plan.status === "pending" || plan.status === "running";
  return (
    <section
      data-result
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cn(
        "overflow-hidden bg-card text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.embedded ? "rounded-b-xl" : "rounded-xl border border-border",
      )}
    >
      <header className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
        <h3 id={titleId} className="font-semibold text-sm">
          {title}
        </h3>
        {isReplaced ? (
          <>
            <span className="text-muted-foreground text-xs">
              <T>Plan replaced</T>
            </span>
            <span className="ms-auto">
              <Button
                size="xs"
                variant="ghost-muted"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                {open ? <T>Hide jobs</T> : <T>See jobs</T>}
              </Button>
            </span>
          </>
        ) : plan.status === "stopped" ? (
          <span className="text-muted-foreground text-xs">
            <T>You stopped this plan</T>
          </span>
        ) : null}
      </header>
      {isReplaced && !open ? null : (
        <ul className="m-0 p-0">
          {jobs.map((job) => (
            <JobRow
              key={job.id}
              environmentId={environmentId}
              plan={plan}
              job={job}
              request={requests.find(({ id }) => id === job.requestId)}
              canAnswer={actions.canOperate && actions.connected}
            />
          ))}
          {more > 0 ? (
            <li className="list-none border-t px-2 py-1.5">
              <Button
                size="xs"
                variant="ghost-muted"
                aria-expanded={all}
                onClick={() => setAll(!all)}
              >
                {all ? (
                  <T>Show less</T>
                ) : (
                  gt`${plural({ count: more }, { one: part`See ${{ count: more }} more job`, other: part`See ${{ count: more }} more jobs` })}`
                )}
              </Button>
            </li>
          ) : null}
        </ul>
      )}
      {isOpen && actions.canOperate ? (
        <div className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
          {plan.status === "pending" ? (
            <>
              <Button
                size="sm"
                disabled={actions.disabled}
                onClick={(event) =>
                  void followAnswer(event.currentTarget, actions.decidePlan(plan.id, "start"))
                }
              >
                <T context="button, approves the Maestro's plan">You can start</T>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={actions.disabled}
                onClick={() => props.onRevise?.(plan)}
              >
                <T>Change the plan</T>
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={actions.disabled}
              onClick={(event) =>
                void followAnswer(event.currentTarget, actions.decidePlan(plan.id, "stop"))
              }
            >
              <T>Stop the plan</T>
            </Button>
          )}
          {actions.connected ? null : <NotConnected />}
        </div>
      ) : null}
    </section>
  );
}

function JobRow(props: {
  readonly environmentId: EnvironmentId;
  readonly plan: MaestroPlan;
  readonly job: MaestroJob;
  readonly request: TeammateRequest | undefined;
  readonly canAnswer: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const detailId = useId();
  const [open, setOpen] = useState(false);
  const { environmentId, plan, job, request } = props;
  const waiting = useWaitingJobThreads(environmentId);
  const state = maestroJobState(plan, job, (threadId) => waiting.has(threadId));
  const look = MAESTRO_JOB_LOOKS[state];
  const dependencies = (
    state === "dependency"
      ? openDependencies(plan, job)
      : state === "approval"
        ? plan.jobs.filter(({ id }) => job.after.includes(id))
        : []
  ).map(({ title }) => title);
  const { name } = job.person;
  const needsDecision =
    request?.status === "needs-decision" && request.decision?.reason !== "approval";
  return (
    <li className="list-none border-t">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? detailId : undefined}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer flex-wrap items-center gap-x-2.5 gap-y-1 px-3.5 py-2.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <TeammateFace face={job.person.face} color={job.person.color} className="size-5.5" />
        <span className="min-w-40 flex-1">
          <span
            dir={textDirection(job.title)}
            className="block font-semibold text-sm wrap-anywhere"
          >
            {job.title}
          </span>
          <span className="block text-muted-foreground text-xs wrap-anywhere">
            {job.lead
              ? gt`${{ project: job.projectTitle }}. Lead: ${{ name }}`
              : `${job.projectTitle}. ${name}`}
          </span>
          {dependencies.length > 0 ? (
            <span className="block text-muted-foreground text-xs wrap-anywhere">
              {gt`After ${{ jobs: formatConjunctionList(dependencies, locale, m) }}`}
            </span>
          ) : null}
        </span>
        <span className="ms-auto flex items-center gap-2.5">
          <span aria-live="polite" className={cn("flex items-center gap-1.5 text-xs", look.color)}>
            <look.icon aria-hidden className="size-3.5 shrink-0" />
            {m(look.label)}
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-180")}
          />
        </span>
      </button>
      {job.mode === "pair" ? (
        <PairStrip environmentId={environmentId} plan={plan} job={job} />
      ) : null}
      {open ? (
        <div id={detailId} className="space-y-3 px-3.5 pb-3 text-sm">
          <div>
            <p className="font-medium text-muted-foreground text-xs">
              <T>What was asked</T>
            </p>
            <p
              dir={textDirection(job.instruction)}
              className="max-h-60 overflow-y-auto whitespace-pre-wrap wrap-anywhere"
            >
              {job.instruction}
            </p>
          </div>
          {job.result === null ? null : (
            <div>
              <p className="font-medium text-muted-foreground text-xs">
                <T>What came back</T>
              </p>
              <p
                dir={textDirection(job.result)}
                className="max-h-60 overflow-y-auto whitespace-pre-wrap wrap-anywhere"
              >
                {job.result}
              </p>
            </div>
          )}
          {job.reason === null ? null : (
            <p className="text-muted-foreground">{m(MAESTRO_REASONS[job.reason])}</p>
          )}
          {job.error === null ? null : (
            <p className="text-destructive-foreground wrap-anywhere">{job.error}</p>
          )}
          {job.mode === undefined && state === "approval" && plan.status === "pending" ? (
            <AskForTwo environmentId={environmentId} plan={plan} job={job} />
          ) : null}
          {job.threadId === null ? null : (
            <Button
              size="xs"
              variant="outline"
              render={
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(environmentId, job.threadId))}
                />
              }
            >
              <T>Open conversation</T>
            </Button>
          )}
        </div>
      ) : null}
      {request !== undefined && needsDecision ? (
        <div className="px-3.5 pb-3">
          <TeammateDecisionPanel
            environmentId={environmentId}
            request={request}
            disabled={!props.canAnswer}
          />
        </div>
      ) : null}
    </li>
  );
}

interface JobOfPlan {
  readonly environmentId: EnvironmentId;
  readonly plan: MaestroPlan;
  readonly job: MaestroJob;
}

/** Always in sight, because it says what a yes will cost. */
function PairStrip({ environmentId, plan, job }: JobOfPlan) {
  const gt = useGT();
  const m = useMessages();
  const actions = useFactoryActions(environmentId);
  const factory = useFactoryState(environmentId);
  const pair = factory === null ? null : pairOfJob(factory, plan, job);
  const canSwitch =
    (plan.status === "pending" || plan.status === "running") && job.status === "waiting";
  const phase = pair === null ? null : PAIR_PHASES[pair.phase];
  return (
    <div className="flex flex-wrap items-start gap-x-2.5 gap-y-2 px-3.5 pb-3">
      <span className="flex w-5.5 shrink-0 justify-center pt-0.5">
        <CircleAlertIcon aria-hidden className="size-3.5 text-warning-foreground" />
      </span>
      <div className="min-w-40 flex-1 text-xs">
        <p className="font-semibold">
          <T>Two do it, two review it blind</T>
        </p>
        {job.modeReason ? (
          <p dir={textDirection(job.modeReason)} className="wrap-anywhere">
            {job.modeReason}
          </p>
        ) : null}
        {phase === null ? (
          <p className="text-muted-foreground">
            <T>It costs almost twice as much, or more if something needs correcting.</T>
          </p>
        ) : (
          <p className={cn("flex items-center gap-1.5", phase.look.color)}>
            <phase.look.icon aria-hidden className="size-3.5 shrink-0" />
            {pair!.round > 0
              ? gt`Round ${{ round: pair!.round }} of ${{ total: MAESTRO_PAIR_MAX_ROUNDS }}. ${{ phase: m(phase.label) }}`
              : m(phase.label)}
          </p>
        )}
      </div>
      {canSwitch && actions.canOperate ? (
        <Button
          size="xs"
          variant="outline"
          disabled={actions.disabled}
          onClick={(event) =>
            void followAnswer(
              event.currentTarget,
              actions.setJobMode({ planId: plan.id, jobId: job.id, mode: "single" }),
            )
          }
        >
          <T>Use only one</T>
        </Button>
      ) : null}
    </div>
  );
}

function AskForTwo({ environmentId, plan, job }: JobOfPlan) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const actions = useFactoryActions(environmentId);
  const isSupported = useFactorySupported(environmentId);
  const missing = missingPairRoles(
    useTeammates().filter((entry) => entry.environmentId === environmentId),
    job.projectId,
  );
  if (!isSupported || !actions.canOperate) return null;
  if (missing.length > 0) {
    const names = CODE_TEAM_ROLES.flatMap(({ role, name }) =>
      missing.includes(role) ? [m(name)] : [],
    );
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="wrap-anywhere">
          {gt`To ask for two, the team still needs: ${{ names: formatConjunctionList(names, locale, m) }}`}
        </span>
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            openTeammateDialog({
              kind: "team",
              project: { environmentId, projectId: job.projectId },
              include: missing,
            })
          }
        >
          <T>Complete the team</T>
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Button
        size="xs"
        variant="outline"
        disabled={actions.disabled}
        onClick={(event) =>
          void followAnswer(
            event.currentTarget,
            actions.setJobMode({ planId: plan.id, jobId: job.id, mode: "pair" }),
          )
        }
      >
        <T>Ask for two</T>
      </Button>
      <T>Two do it and two review it. It costs almost twice as much.</T>
    </div>
  );
}
