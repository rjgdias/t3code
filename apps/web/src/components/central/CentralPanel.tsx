import {
  centralBoard,
  type CentralBoardGroup,
  type CentralJob,
  centralResults,
} from "@t3tools/client-runtime/central";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isBatchWaiting,
  isGatekeeper,
  isPairWaiting,
  openNeeds,
  type ProjectQueue,
} from "@t3tools/client-runtime/factory";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { MaestroJobState } from "@t3tools/client-runtime/maestro";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  GATEKEEPER_MAX_RETURNS,
  type GatekeeperBatch,
  type GatekeeperChange,
} from "@t3tools/contracts/gatekeeper";
import {
  isMaestroPairOver,
  MAESTRO_PAIR_MAX_ROUNDS,
  type MaestroPair,
  type PairWriter,
} from "@t3tools/contracts/maestroPair";
import { Link } from "@tanstack/react-router";
import { type Msg, msg, part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { SettingsIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useProject } from "../../state/entities";
import { useFactorySupported, useProjectQueues } from "../../state/factory";
import { useEnvironmentScope } from "../../state/session";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { type Look, LOOKS, PAIR_PHASES } from "../factory/factoryText";
import { openTeammateDialog } from "../teammates/teammateDialogStore";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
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
  readonly entries: ReadonlyArray<TeammateEntry>;
  /** Leads to its card in the list of what waits. */
  readonly onNeed: (key: string) => void;
  /** The step to scroll to and focus. */
  readonly step: "deliver" | null;
  readonly onStepShown: () => void;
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
              entries={props.entries}
              onNeed={props.onNeed}
              step={props.step}
              onStepShown={props.onStepShown}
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
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly onNeed: (key: string) => void;
  readonly step: "deliver" | null;
  readonly onStepShown: () => void;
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
  const waiting = new Set<string>(
    props.entries.flatMap(({ waitingJobThreads }) => waitingJobThreads.map((thread) => thread.id)),
  );
  const deliverRef = useRef<HTMLHeadingElement>(null);
  const { step: wantedStep, onStepShown } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to and focuses the DOM heading that the URL names
  useEffect(() => {
    if (wantedStep === null) return;
    deliverRef.current?.scrollIntoView({ block: "start" });
    deliverRef.current?.focus({ preventScroll: true });
    onStepShown();
  }, [wantedStep, onStepShown]);
  const lines = useDeliveryLines(environmentId, props.entries).filter(
    ({ projectId: own }) => chosen === null || own === chosen,
  );
  const hasPair = board.doing.some(({ pair, job }) => pair?.kind === "pair" && job.mode === "pair");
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
          const isDeliver = step.id === "deliver";
          const shown = isDeliver ? jobs.slice(0, DONE_SHOWN) : jobs;
          const hasLines = isDeliver && lines.length > 0;
          return (
            <li key={step.id} className="flex gap-3 border-b py-3.5 last:border-b-0">
              <span
                aria-hidden
                className="flex size-5.5 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-bold text-background tabular-nums"
              >
                {index + 1}
              </span>
              <section aria-labelledby={`${id}-${step.id}`} className="min-w-0 flex-1">
                <h3
                  id={`${id}-${step.id}`}
                  ref={isDeliver ? deliverRef : undefined}
                  tabIndex={isDeliver ? -1 : undefined}
                  className="rounded-sm text-base leading-5.5 font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {m(step.title)}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {step.id === "divide" && hasPair ? (
                    <T>In important work, two do it and two review without knowing who did it</T>
                  ) : hasLines ? (
                    <T>The Gatekeeper checks, and nothing enters without your yes</T>
                  ) : (
                    m(step.description)
                  )}
                </p>
                {hasLines
                  ? lines.map((line) => (
                      <DeliveryLineSection
                        key={line.projectId}
                        environmentId={environmentId}
                        line={line}
                        namesProject={lines.length > 1}
                        onNeed={props.onNeed}
                      />
                    ))
                  : null}
                {shown.length === 0 ? (
                  hasLines ? null : (
                    <p className="pt-1.5 text-sm text-muted-foreground">
                      <T context="a step of the work without any job">Nothing now</T>
                    </p>
                  )
                ) : (
                  <ul className="pt-1.5">
                    {shown.map((one) =>
                      one.pair?.kind === "pair" && !isMaestroPairOver(one.pair) ? (
                        <PairRows
                          key={one.key}
                          environmentId={environmentId}
                          one={one}
                          pair={one.pair}
                          waiting={waiting}
                          onNeed={props.onNeed}
                        />
                      ) : (
                        <BoardRow
                          key={one.key}
                          environmentId={environmentId}
                          one={one}
                          onResults={props.onResults}
                        />
                      ),
                    )}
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
                <BoardRow
                  key={one.key}
                  environmentId={environmentId}
                  one={one}
                  onResults={props.onResults}
                />
              ))}
            </ul>
          ) : null}
        </section>
      )}
    </>
  );
}

function BoardRow(props: {
  readonly environmentId: EnvironmentId;
  readonly one: CentralJob;
  readonly onResults: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const timeOf = useEntryTime();
  const { one } = props;
  const { endedAt } = one.job;
  const [situation, color] = SITUATIONS[one.state];
  const title = one.job.title;
  if (one.delivery !== null) {
    return (
      <li>
        <RowButton
          hint={`${title} · ${one.job.person.name} · ${one.job.projectTitle}`}
          onClick={props.onResults}
        >
          <TeammateFace
            face={one.job.person.face}
            color={one.job.person.color}
            className="size-5.5"
          />
          <span dir={textDirection(title)} className="min-w-0 flex-1 truncate">
            {title}
          </span>
          <span className="shrink-0 text-xs text-success-foreground tabular-nums">
            {gt`entered ${{ time: timeOf(one.delivery.deliveredAt) }}`}
          </span>
        </RowButton>
      </li>
    );
  }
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

/** The hour for today, how long ago for the days before. */
function useEntryTime() {
  const m = useMessages();
  const locale = useLocale();
  const today = new Date(useNowMinute()).toDateString();
  return (iso: string) => {
    const at = new Date(iso);
    return at.toDateString() === today
      ? at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
      : formatRelativeTimeLabel(iso, m);
  };
}

const PARTICIPANT_STATES: Readonly<
  Record<
    PairWriter["state"],
    { readonly writer: string | Msg; readonly reviewer: string | Msg; readonly look: Look }
  >
> = {
  waiting: {
    writer: msg({ context: "someone in a job for two, on the board" })`waits`,
    reviewer: msg({ context: "someone in a job for two, on the board" })`waits`,
    look: LOOKS.idle,
  },
  working: {
    writer: msg({ context: "someone in a job for two, on the board" })`doing it`,
    reviewer: msg({ context: "someone in a job for two, on the board" })`reviewing`,
    look: LOOKS.working,
  },
  done: {
    writer: msg({ context: "someone in a job for two, on the board" })`finished`,
    reviewer: msg({ context: "someone in a job for two, on the board" })`answered`,
    look: LOOKS.passed,
  },
  failed: {
    writer: msg({ context: "someone in a job for two, on the board" })`failed`,
    reviewer: msg({ context: "someone in a job for two, on the board" })`failed`,
    look: LOOKS.failed,
  },
};

/** A row that leads somewhere in this page. */
function RowButton(props: {
  readonly hint: string;
  readonly label?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            onClick={props.onClick}
            className={cn(
              ROW,
              "h-8 w-[calc(100%+--spacing(4))] cursor-pointer text-start text-sm pointer-coarse:h-11",
            )}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup>{props.hint}</TooltipPopup>
    </Tooltip>
  );
}

/** One job for two: its title once, then everyone who works on it. */
function PairRows(props: {
  readonly environmentId: EnvironmentId;
  readonly one: CentralJob;
  readonly pair: MaestroPair;
  /** Conversations where a question or an approval waits. */
  readonly waiting: ReadonlySet<string>;
  readonly onNeed: (key: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, one, pair } = props;
  const { title } = one.job;
  const phase = PAIR_PHASES[pair.phase];
  const round = gt`round ${{ round: Math.max(1, pair.round) }} of ${{ total: MAESTRO_PAIR_MAX_ROUNDS }}`;
  const heading = (
    <>
      <span dir={textDirection(title)} className="min-w-0 flex-1 truncate font-medium">
        {title}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{round}</span>
    </>
  );
  const isReviewing = pair.phase === "reviewing" || pair.phase === "needs-person";
  const people = [
    ...pair.writers.map((one) => ({ ...one, kind: "writer" as const })),
    ...(isReviewing ? pair.reviewers.map((one) => ({ ...one, kind: "reviewer" as const })) : []),
  ];
  return (
    <li className="py-0.5">
      {isPairWaiting(pair) ? (
        <RowButton
          hint={`${title} · ${one.job.projectTitle}`}
          onClick={() => props.onNeed(`pair:${pair.id}`)}
        >
          {heading}
        </RowButton>
      ) : (
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(scopeThreadRef(environmentId, one.plan.threadId))}
          title={`${title} · ${one.job.projectTitle}`}
          className={cn(ROW, "h-8 text-sm pointer-coarse:h-11")}
        >
          {heading}
        </Link>
      )}
      <p role="status" className={cn("flex items-center gap-1.5 text-xs", phase.look.color)}>
        <phase.look.icon aria-hidden className="size-3.5 shrink-0" />
        {m(phase.label)}
      </p>
      <ul>
        {people.map(({ person, threadId, state, kind }) => {
          const isWaiting = threadId !== null && props.waiting.has(threadId);
          const { look, ...labels } = PARTICIPANT_STATES[state];
          const [asks, asksColor] = SITUATIONS["needs-you"];
          const content = (
            <>
              <TeammateFace face={person.face} color={person.color} className="size-5.5" />
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {person.name}
              </span>
              <span className={cn("shrink-0 text-xs", isWaiting ? asksColor : look.color)}>
                {m(isWaiting ? asks : labels[kind])}
              </span>
            </>
          );
          return (
            <li key={person.teammateId}>
              {threadId === null ? (
                <span className="flex h-8 items-center gap-2.25 text-sm pointer-coarse:h-11">
                  {content}
                </span>
              ) : (
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(environmentId, threadId))}
                  className={cn(ROW, "h-8 text-sm pointer-coarse:h-11")}
                >
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </li>
  );
}

interface DeliveryLine {
  readonly projectId: ProjectId;
  readonly queue: ProjectQueue | null;
  readonly hasGatekeeper: boolean;
}

/** One for each project with a gatekeeper, or with work still on its way in. */
function useDeliveryLines(
  environmentId: EnvironmentId,
  entries: ReadonlyArray<TeammateEntry>,
): ReadonlyArray<DeliveryLine> {
  const queues = useProjectQueues(environmentId);
  const isSupported = useFactorySupported(environmentId);
  if (!isSupported) return [];
  const guarded = new Set(
    entries.flatMap(({ teammate }) => (isGatekeeper(teammate) ? [teammate.projectId] : [])),
  );
  const ids = new Set([
    ...guarded,
    ...queues.flatMap(({ projectId, changes }) => (changes.length > 0 ? [projectId] : [])),
  ]);
  return [...ids].map((projectId) => ({
    projectId,
    queue: queues.find((queue) => queue.projectId === projectId) ?? null,
    hasGatekeeper: guarded.has(projectId),
  }));
}

const BATCH_LETTERS = ["A", "B", "C"];

function DeliveryLineSection(props: {
  readonly environmentId: EnvironmentId;
  readonly line: DeliveryLine;
  readonly namesProject: boolean;
  readonly onNeed: (key: string) => void;
}) {
  const gt = useGT();
  const { environmentId, line } = props;
  const { projectId, queue, hasGatekeeper } = line;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const title = useProject(scopeProjectRef(environmentId, projectId))?.title ?? projectId;
  const batch = queue?.batch ?? null;
  const count = batch?.changeIds.length ?? 0;
  const isOn = hasGatekeeper && queue?.config?.enabled === true;
  const setUp = () =>
    openTeammateDialog({ kind: "gatekeeper", project: { environmentId, projectId } });
  return (
    <div className="pt-1.5">
      <div className="flex min-h-8 items-center gap-2 text-sm">
        <p role="status" className="min-w-0 flex-1 wrap-anywhere">
          {props.namesProject ? (
            <>
              <bdi className="font-medium">{title}</bdi>:{" "}
            </>
          ) : null}
          {!isOn ? (
            <span className="text-muted-foreground">
              <T>The Gatekeeper is off in this project</T>
            </span>
          ) : batch === null ? (
            <span className="text-muted-foreground">
              {queue!.changes.some(
                (change) =>
                  change.status === "queued" && openNeeds(change, queue!.changes).length === 0,
              ) ? (
                <T>The next check starts soon</T>
              ) : (
                <T>Nothing to check now</T>
              )}
            </span>
          ) : batch.status === "preparing" || batch.status === "checking" ? (
            <span className="text-info-foreground">
              {gt`${plural({ count }, { one: part`Checking ${{ count }} change`, other: part`Checking ${{ count }} changes` })}`}
            </span>
          ) : batch.status === "awaiting-yes" ? (
            <span className="text-warning-foreground">
              {gt`${plural({ count }, { one: part`${{ count }} change waits for your yes`, other: part`${{ count }} changes wait for your yes` })}`}
            </span>
          ) : batch.status === "delivering" ? (
            <span className="text-info-foreground">{gt`Merging into ${{ branch: batch.branch }}`}</span>
          ) : (
            <span className="text-warning-foreground">
              <T>Stopped until you look at it</T>
            </span>
          )}
        </p>
        {!canOperate || !hasGatekeeper ? null : isOn ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Set up the delivery of ${{ project: title }}`}
            onClick={setUp}
          >
            <SettingsIcon />
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={setUp}>
            <T context="button, starts the setup of the Gatekeeper">Turn on</T>
          </Button>
        )}
      </div>
      {queue === null || queue.changes.length === 0 ? null : (
        <ul>
          {queue.changes.map((change) => (
            <QueueRow
              key={change.id}
              environmentId={environmentId}
              change={change}
              needs={openNeeds(change, queue.changes)}
              batch={batch !== null && batch.changeIds.includes(change.id) ? batch : null}
              onNeed={props.onNeed}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function QueueRow(props: {
  readonly environmentId: EnvironmentId;
  readonly change: GatekeeperChange;
  readonly needs: ReadonlyArray<GatekeeperChange>;
  readonly batch: GatekeeperBatch | null;
  readonly onNeed: (key: string) => void;
}) {
  const gt = useGT();
  const { change, batch, needs } = props;
  const { title } = change;
  const { name } = change.person;
  const returnCount = gt`return ${{ count: change.returns }} of ${{ total: GATEKEEPER_MAX_RETURNS }}`;
  const [situation, look]: readonly [string, Look] =
    batch !== null
      ? batch.status === "awaiting-yes"
        ? [gt({ context: "a change in the delivery queue" })`passed`, LOOKS.passed]
        : batch.status === "blocked"
          ? [gt({ context: "a change in the delivery queue" })`waits for you`, LOOKS.waiting]
          : batch.status === "delivering"
            ? [gt({ context: "a change in the delivery queue" })`entering`, LOOKS.working]
            : [gt({ context: "a change in the delivery queue" })`checking`, LOOKS.working]
      : change.status === "returned"
        ? [gt({ context: "a change in the delivery queue" })`came back`, LOOKS.failed]
        : change.status === "blocked"
          ? [gt({ context: "a change in the delivery queue" })`waits for you`, LOOKS.waiting]
          : needs.length > 0
            ? [gt({ context: "a change in the delivery queue" })`waits for another`, LOOKS.idle]
            : [gt({ context: "a change in the delivery queue" })`in the queue`, LOOKS.idle];
  const need =
    batch !== null && isBatchWaiting(batch)
      ? `delivery:${batch.id}`
      : change.status === "blocked"
        ? `change:${change.id}`
        : null;
  const isReturned = change.status === "returned";
  const more = isReturned
    ? [gt`back with ${{ name }}`, returnCount]
    : batch === null
      ? needs.map((other) => gt`after ${{ title: other.title }}`)
      : [];
  const label = [title, situation, ...more].join(", ");
  const content = (
    <>
      {batch === null ? (
        <TeammateFace face={change.person.face} color={change.person.color} className="size-5.5" />
      ) : (
        <span
          className={cn(
            "flex size-5.5 shrink-0 items-center justify-center rounded-md border border-current text-xs font-semibold",
            look.color,
          )}
        >
          {BATCH_LETTERS[batch.changeIds.indexOf(change.id)]}
        </span>
      )}
      <span dir={textDirection(title)} className="min-w-0 flex-1 truncate">
        {title}
      </span>
      <span className={cn("flex max-w-[50%] shrink-0 items-center gap-1 text-xs", look.color)}>
        <look.icon className="size-3.5 shrink-0" />
        <span className="truncate">{situation}</span>
      </span>
    </>
  );
  const hint = [title, name, ...more].join(" · ");
  return (
    <li>
      {need === null ? (
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(scopeThreadRef(props.environmentId, change.threadId))}
          aria-label={label}
          title={hint}
          className={cn(ROW, "h-8 text-sm pointer-coarse:h-11")}
        >
          {content}
        </Link>
      ) : (
        <RowButton hint={hint} label={label} onClick={() => props.onNeed(need)}>
          {content}
        </RowButton>
      )}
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
  const timeOf = useEntryTime();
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
                        {one.delivery === null ? null : (
                          <span className="block text-xs text-success-foreground wrap-anywhere">
                            {gt`Entered ${{ branch: one.delivery.branch }} ${{ time: timeOf(one.delivery.deliveredAt) }}`}
                          </span>
                        )}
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
