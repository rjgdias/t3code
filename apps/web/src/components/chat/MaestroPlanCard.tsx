import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { maestroJobState, openDependencies } from "@t3tools/client-runtime/maestro";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MaestroJob, MaestroPlan } from "@t3tools/contracts/maestro";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useWaitingJobThreads } from "../../state/maestro";
import { useTeammateRequests } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { MAESTRO_JOB_LOOKS, MAESTRO_REASONS } from "../teammates/maestroText";
import { NotConnected } from "../teammates/NotConnected";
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
