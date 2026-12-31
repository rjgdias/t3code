import {
  centralBoard,
  type CentralBoardGroup,
  type CentralJob,
  centralResults,
} from "@t3tools/client-runtime/central";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { MaestroJobState } from "@t3tools/client-runtime/maestro";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { type Msg, msg, T, useGT, useLocale, useMessages } from "gt-react";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export const CENTRAL_TABS = ["board", "rules", "results"] as const;
export type CentralTab = (typeof CENTRAL_TABS)[number];

const TAB_LABELS: Readonly<Record<CentralTab, string | Msg>> = {
  board: msg({ context: "tab, the Maestro's jobs by where they stand" })`Board`,
  rules: msg({ context: "tab, the rules of a project" })`Rules`,
  results: msg({ context: "tab, finished jobs" })`Results`,
};

/** What the work goes through, in order. A step says what it is for even while nothing is in it. */
const STEPS: ReadonlyArray<{
  readonly id: string;
  readonly title: string | Msg;
  readonly description: string | Msg;
  /** What asks for the user comes first. */
  readonly groups: ReadonlyArray<CentralBoardGroup>;
}> = [
  {
    id: "decide",
    title: msg({ context: "step of the work, a verb" })`Decide`,
    description: msg("Nothing here goes on without your answer"),
    groups: ["waiting", "decide"],
  },
  {
    id: "divide",
    title: msg({ context: "step of the work, a verb: split it between teammates" })`Divide`,
    description: msg("Each teammate takes care of one part"),
    groups: ["problem", "doing"],
  },
  {
    id: "deliver",
    title: msg({ context: "step of the work, a verb" })`Deliver`,
    description: msg("What is done, for you to check"),
    groups: ["done"],
  },
];

/** Short, because the job's name shares the line. */
const SITUATIONS: Readonly<Record<MaestroJobState, readonly [string | Msg, string]>> = {
  approval: [msg({ context: "a job, on the board" })`waits for you`, "text-warning-foreground"],
  "needs-you": [msg({ context: "a job, on the board" })`waits for you`, "text-warning-foreground"],
  dependency: [msg({ context: "a job, on the board" })`waits its turn`, "text-muted-foreground"],
  queued: [msg({ context: "a job, on the board" })`in the queue`, "text-muted-foreground"],
  working: [msg({ context: "a job, on the board" })`in progress`, "text-info-foreground"],
  failed: [msg({ context: "a job, on the board" })`failed`, "text-destructive-foreground"],
  done: [msg({ context: "a job, on the board" })`done`, "text-success-foreground"],
  stopped: [msg({ context: "a job, on the board" })`stopped`, "text-muted-foreground"],
  "not-done": [msg({ context: "a job, on the board" })`not done`, "text-muted-foreground"],
};

const DONE_SHOWN = 5;
const RESULTS_STEP = 30;

export function CentralPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly tab: CentralTab;
  readonly onTab: (tab: CentralTab) => void;
  /** Null while they load. */
  readonly jobs: ReadonlyArray<CentralJob> | null;
  readonly rules: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { tab } = props;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const isRtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const index = CENTRAL_TABS.indexOf(tab);
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? CENTRAL_TABS.length - 1
          : step === 0
            ? null
            : (index + (isRtl ? -step : step) + CENTRAL_TABS.length) % CENTRAL_TABS.length;
    if (next === null) return;
    event.preventDefault();
    props.onTab(CENTRAL_TABS[next]!);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="tablist"
        aria-label={gt`Work and rules`}
        onKeyDown={onKeyDown}
        className="mx-5 flex shrink-0 items-center gap-1 border-b py-3 pe-8 @min-[58rem]/area:pe-0"
      >
        {CENTRAL_TABS.map((one) => (
          <button
            key={one}
            type="button"
            role="tab"
            id={`${id}-${one}`}
            aria-selected={one === tab}
            aria-controls={`${id}-panel`}
            tabIndex={one === tab ? 0 : -1}
            onClick={() => props.onTab(one)}
            className={cn(
              "h-8 cursor-pointer rounded-lg px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-11",
              one === tab
                ? "bg-accent font-semibold text-accent-foreground forced-colors:outline-2 forced-colors:outline-solid"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {m(TAB_LABELS[one])}
          </button>
        ))}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-${tab}`}
          className="px-5 pb-6"
        >
          {tab === "rules" ? (
            props.rules
          ) : props.jobs === null ? (
            <p role="status" className="py-4 text-sm text-muted-foreground">
              <T>Loading…</T>
            </p>
          ) : tab === "board" ? (
            <Board
              environmentId={props.environmentId}
              jobs={props.jobs}
              onResults={() => props.onTab("results")}
            />
          ) : (
            <Results environmentId={props.environmentId} jobs={props.jobs} />
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

const jobLink = (environmentId: EnvironmentId, { job, plan }: CentralJob) => ({
  to: "/$environmentId/$threadId" as const,
  params: buildThreadRouteParams(scopeThreadRef(environmentId, job.threadId ?? plan.threadId)),
});

const ROW =
  "-mx-2 flex items-center gap-2.25 rounded-md px-2 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function Board(props: {
  readonly environmentId: EnvironmentId;
  readonly jobs: ReadonlyArray<CentralJob>;
  readonly onResults: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [showNotDone, setShowNotDone] = useState(false);
  const { environmentId } = props;
  const projects = new Map(
    props.jobs.map(({ job }) => [job.projectId as string, job.projectTitle]),
  );
  const chosen = projectId !== null && projects.has(projectId) ? projectId : null;
  const board = centralBoard(
    props.jobs.filter(({ job }) => chosen === null || job.projectId === chosen),
  );
  const notDone = board["not-done"];
  const chosenTitle = chosen === null ? gt`All projects` : projects.get(chosen)!;
  return (
    <>
      {projects.size > 1 ? (
        <div className="pt-3">
          <Select
            value={chosen ?? ""}
            onValueChange={(next) => setProjectId(next === "" ? null : next)}
          >
            <SelectTrigger size="sm" aria-label={gt`Project`}>
              <SelectValue dir={textDirection(chosenTitle)}>{chosenTitle}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="">
                <T>All projects</T>
              </SelectItem>
              {[...projects].map(([key, title]) => (
                <SelectItem key={key} value={key} label={title}>
                  <span className="block truncate" dir={textDirection(title)}>
                    {title}
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      <ol>
        {STEPS.map((step, index) => {
          const jobs = step.groups.flatMap((group) => board[group]);
          const shown = step.id === "deliver" ? jobs.slice(0, DONE_SHOWN) : jobs;
          return (
            <li key={step.id} className="flex gap-3 border-b py-3.5 last:border-b-0">
              <span
                aria-hidden
                className="flex size-5.5 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-bold text-background tabular-nums"
              >
                {index + 1}
              </span>
              <section aria-labelledby={`${id}-${step.id}`} className="min-w-0 flex-1">
                <h3 id={`${id}-${step.id}`} className="text-base leading-5.5 font-semibold">
                  {m(step.title)}
                </h3>
                <p className="text-sm text-muted-foreground">{m(step.description)}</p>
                {shown.length === 0 ? (
                  <p className="pt-1.5 text-sm text-muted-foreground">
                    <T context="a step of the work without any job">Nothing now</T>
                  </p>
                ) : (
                  <ul className="pt-1.5">
                    {shown.map((one) => (
                      <BoardRow key={one.key} environmentId={environmentId} one={one} />
                    ))}
                  </ul>
                )}
                {jobs.length > shown.length ? (
                  <Button size="xs" variant="ghost-muted" onClick={props.onResults}>
                    <T>See all in Results</T>
                  </Button>
                ) : null}
              </section>
            </li>
          );
        })}
      </ol>
      {notDone.length === 0 ? null : (
        <section className="border-t py-3">
          <h3 className="flex items-center gap-2 text-sm text-muted-foreground">
            <T context="group of jobs">Not completed</T>
            <span className="text-xs tabular-nums">{notDone.length}</span>
            <span className="ms-auto">
              <Button
                size="xs"
                variant="ghost-muted"
                aria-expanded={showNotDone}
                onClick={() => setShowNotDone(!showNotDone)}
              >
                {showNotDone ? (
                  <T context="button, folds a list away">Hide</T>
                ) : (
                  <T context="button, unfolds a list">Show</T>
                )}
              </Button>
            </span>
          </h3>
          {showNotDone ? (
            <ul className="pt-1">
              {notDone.map((one) => (
                <BoardRow key={one.key} environmentId={environmentId} one={one} />
              ))}
            </ul>
          ) : null}
        </section>
      )}
    </>
  );
}

function BoardRow(props: { readonly environmentId: EnvironmentId; readonly one: CentralJob }) {
  const m = useMessages();
  const { one } = props;
  const { endedAt } = one.job;
  const [situation, color] = SITUATIONS[one.state];
  return (
    <li>
      <Link
        {...jobLink(props.environmentId, one)}
        title={`${one.job.title} · ${one.job.person.name} · ${one.job.projectTitle}`}
        className={cn(ROW, "h-8 text-sm pointer-coarse:h-11")}
      >
        <TeammateFace
          face={one.job.person.face}
          color={one.job.person.color}
          className="size-5.5"
        />
        <span dir={textDirection(one.job.title)} className="min-w-0 flex-1 truncate">
          {one.job.title}
        </span>
        <span className={cn("max-w-[45%] shrink-0 truncate text-xs", color)}>
          {one.state === "done" && endedAt !== undefined
            ? formatRelativeTimeLabel(endedAt, m)
            : m(situation)}
        </span>
      </Link>
    </li>
  );
}

function Results(props: {
  readonly environmentId: EnvironmentId;
  readonly jobs: ReadonlyArray<CentralJob>;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const now = new Date(useNowMinute());
  const [limit, setLimit] = useState(RESULTS_STEP);
  const { done } = centralBoard(props.jobs);
  if (done.length === 0) {
    return (
      <p className="py-4 text-sm text-muted-foreground">
        <T>Nothing finished yet. What the teammates finish shows up here.</T>
      </p>
    );
  }
  const days = centralResults(done.slice(0, limit), now);
  const planDate = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short" });
  const groups = [
    [gt`Today`, days.today],
    [gt`Yesterday`, days.yesterday],
    [gt({ context: "group of finished jobs, before yesterday" })`Earlier`, days.earlier],
  ] as const;
  return (
    <>
      {groups.map(([title, jobs]) =>
        jobs.length === 0 ? null : (
          <section key={title} className="border-b py-3 last:border-b-0">
            <h3 className="text-base font-semibold">{title}</h3>
            <ul className="pt-1">
              {jobs.map((one) => {
                const { job, plan } = one;
                return (
                  <li key={one.key}>
                    <Link
                      {...jobLink(props.environmentId, one)}
                      className={cn(ROW, "min-h-11 items-start py-2 text-sm")}
                    >
                      <TeammateFace
                        face={job.person.face}
                        color={job.person.color}
                        className="size-5.5"
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          dir={textDirection(job.title)}
                          className="block font-medium wrap-anywhere"
                        >
                          {job.title}
                        </span>
                        {job.result === null ? null : (
                          <span
                            dir={textDirection(job.result)}
                            className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere"
                          >
                            {job.result}
                          </span>
                        )}
                        <span className="block truncate text-xs text-muted-foreground">
                          <bdi>{job.projectTitle}</bdi> · <bdi>{job.person.name}</bdi>
                        </span>
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {job.endedAt === undefined
                          ? gt`Plan of ${{ date: planDate(plan.createdAt) }}`
                          : formatRelativeTimeLabel(job.endedAt, m)}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ),
      )}
      {done.length > limit ? (
        <Button
          size="sm"
          variant="ghost-muted"
          onClick={() => setLimit((current) => current + RESULTS_STEP)}
        >
          {gt`See ${{ count: done.length - limit }} more`}
        </Button>
      ) : null}
    </>
  );
}
