import {
  CENTRAL_BOARD_GROUPS,
  centralBoard,
  type CentralBoardGroup,
  type CentralJob,
  centralResults,
} from "@t3tools/client-runtime/central";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { type Msg, msg, T, useGT, useLocale, useMessages } from "gt-react";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { MAESTRO_JOB_LOOKS } from "../teammates/maestroText";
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

const GROUP_LABELS: Readonly<Record<CentralBoardGroup, string | Msg>> = {
  decide: msg({ context: "group of jobs that need a decision" })`To decide`,
  waiting: msg({ context: "group of jobs" })`Waiting for you`,
  problem: msg({ context: "group of jobs" })`With a problem`,
  doing: msg({ context: "group of jobs" })`In progress`,
  done: msg({ context: "group of jobs" })`Done`,
  "not-done": msg({ context: "group of jobs" })`Not completed`,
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
  if (props.jobs.length === 0) {
    return (
      <p className="py-4 text-sm text-muted-foreground">
        <T>No jobs yet. They show up here once a plan is made.</T>
      </p>
    );
  }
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
              {[...projects].map(([id, title]) => (
                <SelectItem key={id} value={id} label={title}>
                  <span className="block truncate" dir={textDirection(title)}>
                    {title}
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      {CENTRAL_BOARD_GROUPS.map((group) => {
        const jobs = board[group];
        if (jobs.length === 0) return null;
        const isFolded = group === "not-done" && !showNotDone;
        const shown = isFolded ? [] : group === "done" ? jobs.slice(0, DONE_SHOWN) : jobs;
        return (
          <section key={group} className="border-b py-3 last:border-b-0">
            <h3 className="flex items-baseline gap-2 text-base font-semibold">
              {m(GROUP_LABELS[group])}
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {jobs.length}
              </span>
              {group === "not-done" ? (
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
              ) : null}
            </h3>
            {shown.length === 0 ? null : (
              <ul className="pt-1">
                {shown.map((one) => (
                  <BoardRow key={one.key} environmentId={environmentId} one={one} />
                ))}
              </ul>
            )}
            {group === "done" && jobs.length > DONE_SHOWN ? (
              <Button size="xs" variant="ghost-muted" onClick={props.onResults}>
                <T>See all in Results</T>
              </Button>
            ) : null}
          </section>
        );
      })}
    </>
  );
}

function BoardRow(props: { readonly environmentId: EnvironmentId; readonly one: CentralJob }) {
  const m = useMessages();
  const { one } = props;
  const look = MAESTRO_JOB_LOOKS[one.state];
  return (
    <li>
      <Link
        {...jobLink(props.environmentId, one)}
        title={`${one.job.title} · ${one.job.person.name}`}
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
        <span className={cn("flex max-w-[45%] shrink-0 items-center gap-1 text-xs", look.color)}>
          <look.icon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{m(look.label)}</span>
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
