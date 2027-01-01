// oxlint-disable effecttsgo/global-date -- days are those of the user's own clock.
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  GATEKEEPER_ROLE,
  type GatekeeperBatch,
  type GatekeeperChange,
  type GatekeeperDelivery,
} from "@t3tools/contracts/gatekeeper";
import type { MaestroAsk, MaestroJob, MaestroPlan } from "@t3tools/contracts/maestro";
import type { MaestroPair } from "@t3tools/contracts/maestroPair";
import { isPlantedRunOver, type PlantedRun } from "@t3tools/contracts/plantedDefects";
import type { ProjectRulesQuestion } from "@t3tools/contracts/projectRules";
import { PROJECT_RULES_ROOT } from "@t3tools/contracts/projectRules";
import { isRuleTrialOver, type RuleTrial } from "@t3tools/contracts/ruleTrial";
import type { SecondBrainSuggestion } from "@t3tools/contracts/secondBrain";
import type { TeamProposal } from "@t3tools/contracts/teamProposal";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";

import {
  EMPTY_FACTORY,
  type FactoryState,
  isBatchWaiting,
  isPairWaiting,
  isPlantedReplaced,
  isPlantedWaiting,
  isTrialWaiting,
  jobConversations,
  PAIR_ROLES,
  type PlantedCount,
  plantedCount,
  recentDeliveries,
  trialOfSuggestion,
} from "./factory.ts";
import { type MaestroJobState, maestroJobState, type MaestroState } from "./maestro.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import {
  isThreadWaitingForUser,
  type TeammateEntry,
  type TeammateState,
} from "./state/teammates.ts";
import type {
  CanvasGroup,
  CanvasLine,
  CanvasTeammateCard,
  TeammateCanvas,
} from "./teammateCanvas.ts";

const DAY_MS = 24 * 60 * 60 * 1_000;

/** One thing that waits for the user, whatever kind it is. */
export type CentralItem = { readonly key: string; readonly since: string } & (
  | { readonly kind: "plan"; readonly plan: MaestroPlan }
  | { readonly kind: "ask"; readonly ask: MaestroAsk }
  | { readonly kind: "question"; readonly question: ProjectRulesQuestion }
  | { readonly kind: "decision"; readonly request: TeammateRequest }
  | {
      readonly kind: "thread";
      readonly entry: TeammateEntry;
      readonly thread: EnvironmentThreadShell;
    }
  | { readonly kind: "suggestion"; readonly suggestion: SecondBrainSuggestion }
  | { readonly kind: "proposal"; readonly proposal: TeamProposal }
  | { readonly kind: "pair"; readonly pair: MaestroPair }
  | {
      readonly kind: "delivery";
      readonly batch: GatekeeperBatch;
      readonly changes: ReadonlyArray<GatekeeperChange>;
    }
  | { readonly kind: "change"; readonly change: GatekeeperChange }
  | { readonly kind: "planted"; readonly run: PlantedRun }
  | { readonly kind: "trial"; readonly trial: RuleTrial }
);

const threadsOf = ({ mainThread, openThreads, waitingJobThreads }: TeammateEntry) => [
  ...(mainThread === null ? [] : [mainThread]),
  ...openThreads,
  ...waitingJobThreads,
];

export interface CentralInput {
  readonly state: MaestroState | null;
  readonly questions: ReadonlyArray<ProjectRulesQuestion>;
  readonly requests: ReadonlyArray<TeammateRequest>;
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly suggestions: ReadonlyArray<SecondBrainSuggestion>;
  /** Null while it loads, and on a server without it. */
  readonly factory: FactoryState | null;
}

/** Everything that waits for the user in one environment, once each, the oldest first. */
export function centralItems(input: CentralInput): ReadonlyArray<CentralItem> {
  const { state, entries } = input;
  // An approval has an ask or a question of its own.
  const decisions = input.requests.filter(
    ({ status, decision }) => status === "needs-decision" && decision?.reason !== "approval",
  );
  // The one who asked can wait for something else, so only the stuck conversation is left out.
  const decided = new Set(decisions.map(({ runs }) => runs.at(-1)?.threadId));
  const teamThreads = new Set<ThreadId>(
    entries.flatMap(({ teammate }) => [teammate.mainThreadId, ...teammate.teamThreadIds]),
  );
  const factory = input.factory ?? EMPTY_FACTORY;
  const rulesRoot = `${PROJECT_RULES_ROOT}/`;
  const items: ReadonlyArray<CentralItem> = [
    ...(state?.plans ?? []).flatMap((plan) =>
      plan.status === "pending"
        ? [{ kind: "plan" as const, key: `plan:${plan.id}`, since: plan.createdAt, plan }]
        : [],
    ),
    ...(state?.asks ?? []).flatMap((ask) =>
      ask.status === "open"
        ? [{ kind: "ask" as const, key: `ask:${ask.id}`, since: ask.createdAt, ask }]
        : [],
    ),
    ...input.questions.flatMap((question) =>
      question.status === "open"
        ? [
            {
              kind: "question" as const,
              key: `question:${question.id}`,
              since: question.createdAt,
              question,
            },
          ]
        : [],
    ),
    ...decisions.map((request) => ({
      kind: "decision" as const,
      key: `decision:${request.id}`,
      since: request.updatedAt,
      request,
    })),
    ...entries.flatMap((entry) =>
      threadsOf(entry).flatMap((thread) =>
        isThreadWaitingForUser(thread) && !decided.has(thread.id)
          ? [
              {
                kind: "thread" as const,
                key: `thread:${thread.id}`,
                since: thread.updatedAt,
                entry,
                thread,
              },
            ]
          : [],
      ),
    ),
    ...input.suggestions.flatMap((suggestion) =>
      // Once it is on trial, its answer is the trial's.
      trialOfSuggestion(factory, suggestion.id) === null &&
      (teamThreads.has(suggestion.threadId) || suggestion.path.startsWith(rulesRoot))
        ? [
            {
              kind: "suggestion" as const,
              key: `suggestion:${suggestion.id}`,
              since: suggestion.createdAt,
              suggestion,
            },
          ]
        : [],
    ),
    ...factory.proposals.flatMap((proposal) =>
      proposal.status === "pending"
        ? [
            {
              kind: "proposal" as const,
              key: `proposal:${proposal.id}`,
              since: proposal.createdAt,
              proposal,
            },
          ]
        : [],
    ),
    ...factory.pairs.flatMap((pair) =>
      isPairWaiting(pair)
        ? [{ kind: "pair" as const, key: `pair:${pair.id}`, since: pair.updatedAt, pair }]
        : [],
    ),
    ...factory.batches.flatMap((batch) =>
      isBatchWaiting(batch)
        ? [
            {
              kind: "delivery" as const,
              key: `delivery:${batch.id}`,
              since: batch.updatedAt,
              batch,
              changes: factory.changes.filter(({ id }) => batch.changeIds.includes(id)),
            },
          ]
        : [],
    ),
    ...factory.changes.flatMap((change) =>
      change.status === "blocked"
        ? [
            {
              kind: "change" as const,
              key: `change:${change.id}`,
              since: change.updatedAt,
              change,
            },
          ]
        : [],
    ),
    ...factory.plantedRuns.flatMap((run) =>
      isPlantedWaiting(run) && !isPlantedReplaced(run, factory.plantedRuns)
        ? [
            {
              kind: "planted" as const,
              key: `planted:${run.id}`,
              since: run.endedAt ?? run.updatedAt,
              run,
            },
          ]
        : [],
    ),
    ...factory.ruleTrials.flatMap((trial) =>
      isTrialWaiting(trial)
        ? [
            {
              kind: "trial" as const,
              key: `trial:${trial.id}`,
              since: trial.endedAt ?? trial.createdAt,
              trial,
            },
          ]
        : [],
    ),
  ];
  return [...new Map(items.map((item) => [item.key, item])).values()].sort((left, right) =>
    left.since.localeCompare(right.since),
  );
}

export interface CentralJob {
  readonly key: string;
  readonly plan: MaestroPlan;
  readonly job: MaestroJob;
  readonly state: MaestroJobState;
  /** Set for a job that runs in a folder of its own. */
  readonly pair: MaestroPair | null;
  /** On its way into the branch. Until it is in, the job is not said to be ready. */
  readonly change: GatekeeperChange | null;
  /** The record that it entered the branch. */
  readonly delivery: GatekeeperDelivery | null;
}

export type CentralBoardGroup =
  | "decide"
  | "waiting"
  | "problem"
  | "doing"
  | "entering"
  | "done"
  | "not-done";

/** The one place that says which group a job is in. */
const GROUP_OF_STATE: Readonly<Record<MaestroJobState, CentralBoardGroup>> = {
  approval: "decide",
  dependency: "doing",
  queued: "doing",
  working: "doing",
  "needs-you": "waiting",
  failed: "problem",
  done: "done",
  stopped: "not-done",
  "not-done": "not-done",
};

/** The jobs of every plan that was not replaced, the newest plan first. */
export function centralJobs(
  state: MaestroState,
  isWaitingForUser: (threadId: ThreadId) => boolean,
  factory: FactoryState | null = null,
): ReadonlyArray<CentralJob> {
  const { pairs, changes, deliveries } = factory ?? EMPTY_FACTORY;
  const pairOf = new Map(pairs.map((pair) => [`${pair.planId}:${pair.jobId}`, pair]));
  const held = new Set(
    jobConversations(factory).flatMap(({ id, threadId }) =>
      isWaitingForUser(threadId) ? [id] : [],
    ),
  );
  const changeOf = new Map<string, GatekeeperChange>(
    changes.flatMap((change) =>
      change.status === "delivered" || change.status === "discarded" ? [] : [[change.id, change]],
    ),
  );
  const deliveryOf = new Map<string, GatekeeperDelivery>(
    deliveries.flatMap((delivery) => delivery.changes.map(({ id }) => [id, delivery] as const)),
  );
  return state.plans
    .flatMap((plan) =>
      plan.status === "replaced"
        ? []
        : [
            plan.jobs.map((job) => {
              const key = `${plan.id}:${job.id}`;
              const pair = pairOf.get(key) ?? null;
              return {
                key,
                plan,
                job,
                state:
                  pair !== null && (isPairWaiting(pair) || held.has(pair.id))
                    ? ("needs-you" as const)
                    : maestroJobState(plan, job, isWaitingForUser),
                pair,
                change: (pair && changeOf.get(pair.id)) ?? null,
                delivery: (pair && deliveryOf.get(pair.id)) ?? null,
              };
            }),
          ],
    )
    .reverse()
    .flat();
}

export function centralBoard(
  jobs: ReadonlyArray<CentralJob>,
): Readonly<Record<CentralBoardGroup, ReadonlyArray<CentralJob>>> {
  const board: Record<CentralBoardGroup, CentralJob[]> = {
    decide: [],
    waiting: [],
    problem: [],
    doing: [],
    entering: [],
    done: [],
    "not-done": [],
  };
  for (const job of jobs) {
    const group = GROUP_OF_STATE[job.state];
    board[group === "done" && job.change !== null ? "entering" : group].push(job);
  }
  board.done.sort((left, right) => endOf(right).localeCompare(endOf(left)));
  return board;
}

/** The jobs of a board that go on only when the user acts. */
export const centralBoardWaiting = (jobs: ReadonlyArray<CentralJob>): number => {
  const { decide, waiting } = centralBoard(jobs);
  return decide.length + waiting.length;
};

/** The jobs that are not over, or that ended with a problem to look at. */
export const centralOpenJobs = (jobs: ReadonlyArray<CentralJob>): ReadonlyArray<CentralJob> => {
  const { decide, waiting, problem, doing } = centralBoard(jobs);
  return [...waiting, ...decide, ...problem, ...doing];
};

/** When a job was over. Before that was kept, only its plan has a date. */
const endOf = ({ job, plan }: CentralJob) => job.endedAt ?? plan.createdAt;

export interface CentralSummary {
  readonly done: number;
  readonly failed: number;
  readonly working: number;
}

export interface DeliverySummary {
  readonly entered: number;
  /** The one branch they entered. Null when there were several. */
  readonly branch: string | null;
  readonly returned: number;
}

/** What entered a branch in the last 24 hours. Null without a record, so nothing claims it did. */
export function deliverySummary(
  factory: FactoryState | null,
  nowMs: number,
): DeliverySummary | null {
  if (factory === null) return null;
  const recent = recentDeliveries(factory, nowMs);
  if (recent.length === 0) return null;
  const branches = new Set(recent.map(({ branch }) => branch));
  return {
    entered: recent.reduce((sum, { changes }) => sum + changes.length, 0),
    branch: branches.size === 1 ? recent[0]!.branch : null,
    returned: factory.changes.filter(
      ({ status, updatedAt }) => status === "returned" && nowMs - Date.parse(updatedAt) < DAY_MS,
    ).length,
  };
}

/** What ended in the last 24 hours, and what goes on now. A job without its end's date is left out. */
export function centralSummary(jobs: ReadonlyArray<CentralJob>, nowMs: number): CentralSummary {
  const ended = jobs.filter(
    ({ job }) => job.endedAt !== undefined && nowMs - Date.parse(job.endedAt) < DAY_MS,
  );
  return {
    done: ended.filter(({ state }) => state === "done").length,
    failed: ended.filter(({ state }) => state === "failed").length,
    working: jobs.filter(({ state }) => state === "working").length,
  };
}

/** What the last planted errors and the rules tried in the last 24 hours showed. */
export function qualitySummary(
  factory: FactoryState | null,
  nowMs: number,
): { readonly planted: PlantedCount | null; readonly trials: number } {
  const isRecent = (at: string | null) => at !== null && nowMs - Date.parse(at) < DAY_MS;
  const planted = factory?.plantedRuns.findLast(
    (run) => isPlantedRunOver(run) && isRecent(run.endedAt) && plantedCount(run).decided > 0,
  );
  return {
    planted: planted === undefined ? null : plantedCount(planted),
    trials:
      factory?.ruleTrials.filter(({ result, endedAt }) => result !== null && isRecent(endedAt))
        .length ?? 0,
  };
}

/** Something that is over. Only a job counts as one. */
export type CentralOutcome = { readonly key: string; readonly endedAt: string | null } & (
  | { readonly kind: "job"; readonly one: CentralJob }
  | { readonly kind: "planted"; readonly run: PlantedRun }
  | { readonly kind: "trial"; readonly trial: RuleTrial }
);

/** What ended, the newest first. What never began or said nothing is left out. */
export function centralOutcomes(
  done: ReadonlyArray<CentralJob>,
  factory: FactoryState | null,
): ReadonlyArray<CentralOutcome> {
  const { plantedRuns, ruleTrials } = factory ?? EMPTY_FACTORY;
  const outcomes: ReadonlyArray<CentralOutcome> = [
    ...done.map((one) => ({
      kind: "job" as const,
      key: one.key,
      endedAt: one.job.endedAt ?? null,
      one,
    })),
    ...plantedRuns.flatMap((run) =>
      isPlantedRunOver(run) && (plantedCount(run).decided > 0 || run.status === "base-fails")
        ? [{ kind: "planted" as const, key: `planted:${run.id}`, endedAt: run.endedAt, run }]
        : [],
    ),
    ...ruleTrials.flatMap((trial) =>
      isRuleTrialOver(trial) && trial.tasks.length > 0
        ? [{ kind: "trial" as const, key: `trial:${trial.id}`, endedAt: trial.endedAt, trial }]
        : [],
    ),
  ];
  const dateOf = (outcome: CentralOutcome) =>
    outcome.kind === "job" ? endOf(outcome.one) : (outcome.endedAt ?? "");
  return [...outcomes].sort((left, right) => dateOf(right).localeCompare(dateOf(left)));
}

export interface CentralResults {
  readonly today: ReadonlyArray<CentralOutcome>;
  readonly yesterday: ReadonlyArray<CentralOutcome>;
  readonly earlier: ReadonlyArray<CentralOutcome>;
}

/** By the user's own days. What has no end's date is never said to be of today. */
export function centralResults(done: ReadonlyArray<CentralOutcome>, now: Date): CentralResults {
  const startOfDay = (back: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime();
  const [today, yesterday] = [startOfDay(0), startOfDay(1)];
  const dayOf = ({ endedAt }: CentralOutcome) => {
    const at = endedAt === null ? Number.NEGATIVE_INFINITY : Date.parse(endedAt);
    return at >= today ? "today" : at >= yesterday ? "yesterday" : "earlier";
  };
  return {
    today: done.filter((job) => dayOf(job) === "today"),
    yesterday: done.filter((job) => dayOf(job) === "yesterday"),
    earlier: done.filter((job) => dayOf(job) === "earlier"),
  };
}

export interface MapSizes {
  readonly node: { readonly width: number; readonly height: number };
  readonly you: number;
  /** Before each column. The last one is wide enough for the lines that cross. */
  readonly gaps: readonly [number, number, number, number];
}

const PLAIN: MapSizes = { node: { width: 168, height: 52 }, you: 60, gaps: [44, 44, 44, 44] };
const FACTORY: MapSizes = { node: { width: 160, height: 52 }, you: 60, gaps: [28, 28, 28, 60] };
const COMPACT: MapSizes = { node: { width: 144, height: 48 }, you: 48, gaps: [18, 18, 18, 48] };

const ROW_GAP = 10;
/** Between the two writers, and between the two reviewers, whose label stands there. */
const PAIR_GAP = 32;
const RAIL_HEIGHT = 28;
const BLOCK_GAP = 24;
const PADDING = 20;
const MIN_HEIGHT = 200;
const MAX_ROWS = 6;

interface Place {
  readonly x: number;
  readonly y: number;
}

export type CentralNode = Place &
  (
    | {
        readonly kind: "teammate";
        readonly card: CanvasTeammateCard;
        /** The project it works in. The Maestro works for all. */
        readonly project: string | null;
        readonly isGatekeeper: boolean;
      }
    /** Stands where the lead would, in a project without one. */
    | { readonly kind: "project"; readonly project: CanvasGroup }
  );

export interface MapCrossing {
  readonly projectId: ProjectId;
  readonly paths: ReadonlyArray<string>;
  /** The middle of the gap between the two reviewers. */
  readonly label: Place;
}

/** The project's branch, above the one that guards it. */
export interface MapRail extends Place {
  readonly projectId: ProjectId;
  readonly path: string;
}

export interface CentralTeamMap {
  readonly width: number;
  readonly height: number;
  readonly sizes: MapSizes;
  /** Two that write and review blind, or a gatekeeper, are drawn. They need a wider window. */
  readonly hasFactory: boolean;
  /** The middle of the user's own circle. */
  readonly you: Place;
  readonly nodes: ReadonlyArray<CentralNode>;
  /** The same teammates by project, for where the drawing does not fit. */
  readonly projects: ReadonlyArray<{
    readonly project: CanvasGroup | null;
    readonly cards: ReadonlyArray<CanvasTeammateCard>;
    /** Those who review without knowing who did it. */
    readonly blind: ReadonlyArray<CanvasTeammateCard>;
    readonly gatekeeper: CanvasTeammateCard | null;
  }>;
  /** Who answers to whom, as paths. */
  readonly teamPaths: ReadonlyArray<string>;
  /** Who reviews whom in a job for two. */
  readonly crossings: ReadonlyArray<MapCrossing>;
  readonly rails: ReadonlyArray<MapRail>;
  /** Open requests between two teammates that are drawn. */
  readonly requests: ReadonlyArray<{ readonly line: CanvasLine; readonly path: string }>;
  /** Teammates only the whole canvas shows. */
  readonly hidden: number;
}

/** Who gets a place when not all fit. */
const URGENCY: Readonly<Record<TeammateState, number>> = {
  waiting: 0,
  working: 1,
  failed: 2,
  limited: 2,
  idle: 3,
  loading: 3,
  offline: 3,
};

/** As many as fit in `MAX_ROWS` by urgency, still in the order they came in. */
function mostUrgent<T>(
  items: ReadonlyArray<T>,
  urgencyOf: (item: T) => number,
  rowsOf: (item: T) => number = () => 1,
): ReadonlyArray<T> {
  const kept = new Set<T>();
  let rows = 0;
  for (const item of [...items].sort((left, right) => urgencyOf(left) - urgencyOf(right))) {
    if (rows + rowsOf(item) > MAX_ROWS) continue;
    kept.add(item);
    rows += rowsOf(item);
  }
  return items.filter((item) => kept.has(item));
}

const curve = (from: { x: number; y: number }, to: { x: number; y: number }) => {
  const middle = (from.x + to.x) / 2;
  return `M ${from.x} ${from.y} C ${middle} ${from.y} ${middle} ${to.y} ${to.x} ${to.y}`;
};

const CORNER = 8;

/** Straight lines with round corners, turning halfway between the columns. */
const elbow = (from: { x: number; y: number }, to: { x: number; y: number }) => {
  const middle = (from.x + to.x) / 2;
  const drop = to.y - from.y;
  const radius = Math.min(CORNER, Math.abs(drop) / 2);
  const turn = Math.sign(drop) * radius;
  return radius === 0
    ? `M ${from.x} ${from.y} H ${to.x}`
    : `M ${from.x} ${from.y} H ${middle - radius} Q ${middle} ${from.y} ${middle} ${from.y + turn} V ${to.y - turn} Q ${middle} ${to.y} ${middle + radius} ${to.y} H ${to.x}`;
};

type Card = CanvasTeammateCard;

/** One teammate, or the four of a job for two, who are drawn together or not at all. */
type Unit =
  | { readonly kind: "one"; readonly card: Card }
  | {
      readonly kind: "pair";
      readonly writers: readonly [Card, Card];
      readonly reviewers: readonly [Card, Card];
    };

const unitCards = (unit: Unit): ReadonlyArray<Card> =>
  unit.kind === "one" ? [unit.card] : [...unit.writers, ...unit.reviewers];

/** The team from left to right: the user, the Maestro, the leads, their teammates and who reviews them. */
export function centralTeamMap(
  canvas: TeammateCanvas,
  roles: ReadonlyMap<string, string> = new Map(),
  isCompact = false,
): CentralTeamMap {
  const cards = canvas.cards.filter(
    (card): card is Card => card.kind === "teammate" && card.entryKey !== null,
  );
  const roleOf = ({ entryKey }: Card) => (entryKey === null ? undefined : roles.get(entryKey));
  const urgencyOf = ({ state }: Card) => URGENCY[state];
  const unitUrgency = (unit: Unit) => Math.min(...unitCards(unit).map(urgencyOf));
  const inProject = (project: CanvasGroup) => cards.filter(({ group }) => group === project.id);
  const guards = new Map(
    canvas.groups.flatMap((project) => {
      const guard = inProject(project).find((card) => roleOf(card) === GATEKEEPER_ROLE);
      return guard === undefined ? [] : [[project.id, guard] as const];
    }),
  );
  const unitsOf = (project: CanvasGroup): ReadonlyArray<Unit> => {
    const own = inProject(project);
    const withRole = (role: string) => own.find((card) => roleOf(card) === role);
    const [first, second, one, two] = PAIR_ROLES.map(withRole);
    const pair: Unit | null =
      first && second && one && two
        ? { kind: "pair", writers: [first, second], reviewers: [one, two] }
        : null;
    const paired = new Set(pair === null ? [] : unitCards(pair));
    const singles = own.filter(
      (card) => card.crown === null && !paired.has(card) && card !== guards.get(project.id),
    );
    return [
      ...singles.map((card) => ({ kind: "one" as const, card })),
      ...(pair === null ? [] : [pair]),
    ];
  };
  const units = mostUrgent(
    canvas.groups.flatMap((project) => unitsOf(project).map((unit) => ({ project, unit }))),
    ({ unit }) => unitUrgency(unit),
    ({ unit }) => (unit.kind === "pair" ? 2 : 1),
  );
  const teams = mostUrgent(
    canvas.groups.flatMap((project) => {
      const own = units.flatMap((one) => (one.project === project ? [one.unit] : []));
      const paired = new Set(own.flatMap((unit) => (unit.kind === "pair" ? unitCards(unit) : [])));
      const lead = inProject(project).find((card) => card.crown === "lead" && !paired.has(card));
      const guard = guards.get(project.id) ?? null;
      return lead === undefined && own.length === 0 && guard === null
        ? []
        : [{ project, lead, units: own, guard }];
    }),
    // A project comes with the teammates that are drawn, before a lead that is alone.
    ({ lead, units: own, guard }) =>
      Math.min(
        ...[...(lead === undefined ? [] : [lead]), ...(guard === null ? [] : [guard])].map(
          urgencyOf,
        ),
        ...own.map(unitUrgency),
      ) - (own.length > 0 ? 0.5 : 0),
  );
  const hasFactory = teams.some(
    ({ units: own, guard }) => guard !== null || own.some(({ kind }) => kind === "pair"),
  );
  const sizes = !hasFactory ? PLAIN : isCompact ? COMPACT : FACTORY;
  const { width: nodeWidth, height: nodeHeight } = sizes.node;
  const step = nodeHeight + ROW_GAP;
  const stackHeight = (count: number) => Math.max(0, count * step - ROW_GAP);

  const maestros = cards.filter(({ crown }) => crown === "maestro");
  const hasTeam = teams.some(({ units: own }) => own.length > 0);
  // Empty columns take no room.
  const columnOf = {
    maestro: 0,
    lead: Number(maestros.length > 0),
    team: Number(maestros.length > 0) + Number(teams.length > 0),
    review: Number(maestros.length > 0) + Number(teams.length > 0) + Number(hasTeam),
  };
  const xOf = (kind: keyof typeof columnOf) => {
    const index = columnOf[kind];
    const gaps = sizes.gaps.slice(0, index).reduce((sum, gap) => sum + gap, 0);
    const own = kind === "review" ? sizes.gaps[3] : sizes.gaps[index]!;
    return sizes.you + gaps + index * nodeWidth + own;
  };

  /** Where each one of a project stands, from the top of its block. */
  const blocks = teams.map((team) => {
    const singles = team.units.flatMap((unit) => (unit.kind === "one" ? [unit.card] : []));
    const pair = team.units.find((unit) => unit.kind === "pair") ?? null;
    const guardHeight = team.guard === null ? 0 : RAIL_HEIGHT + nodeHeight;
    const pairTop =
      pair === null
        ? null
        : Math.max(
            singles.length === 0 ? 0 : stackHeight(singles.length) + ROW_GAP,
            guardHeight === 0 ? 0 : guardHeight + ROW_GAP * 2,
          );
    const height =
      pairTop === null
        ? Math.max(stackHeight(singles.length), guardHeight, nodeHeight)
        : pairTop + nodeHeight * 2 + PAIR_GAP;
    const singlesTop = pairTop === null ? (height - stackHeight(singles.length)) / 2 : 0;
    return { ...team, singles, pair, pairTop, height, singlesTop };
  });
  const plainTeam = blocks.flatMap(({ singles }) => singles);
  const blocksHeight =
    blocks.reduce((sum, block) => sum + block.height, 0) +
    BLOCK_GAP * Math.max(0, blocks.length - 1);
  const content = Math.max(
    stackHeight(maestros.length),
    nodeHeight,
    // Without a pair or a gatekeeper each column is centered on its own.
    ...(hasFactory ? [blocksHeight] : [stackHeight(blocks.length), stackHeight(plainTeam.length)]),
  );
  const height = Math.max(MIN_HEIGHT, content + PADDING * 2);
  const you = { x: sizes.you / 2, y: height / 2 };
  const member = (card: Card, place: Place, isGatekeeper = false): CentralNode => ({
    kind: "teammate",
    card,
    project: canvas.groups.find(({ id }) => id === card.group)?.title ?? null,
    isGatekeeper,
    ...place,
  });
  const start = ({ x, y }: Place) => ({ x, y: y + nodeHeight / 2 });
  const end = (node: Place) => ({ ...start(node), x: node.x + nodeWidth });

  const bosses: CentralNode[] = maestros.map((card, row) =>
    member(card, {
      x: xOf("maestro"),
      y: (height - stackHeight(maestros.length)) / 2 + row * step,
    }),
  );
  const youEnd = { x: sizes.you, y: you.y };
  const boss = bosses[0] === undefined ? youEnd : end(bosses[0]);
  const bossPaths = bosses.map((node) => elbow(youEnd, start(node)));
  const team: CentralNode[] = [];
  const memberPaths: string[] = [];
  const crossings: MapCrossing[] = [];
  const rails: MapRail[] = [];

  const plainTop = (count: number) => (height - stackHeight(count)) / 2;
  let top = (height - blocksHeight) / 2;
  for (const [index, block] of blocks.entries()) {
    const { project, lead, guard, pair, pairTop, singles } = block;
    const leadPlace = {
      x: xOf("lead"),
      y: hasFactory
        ? top + (block.height - nodeHeight) / 2
        : plainTop(blocks.length) + index * step,
    };
    bosses.push(
      lead === undefined ? { kind: "project", project, ...leadPlace } : member(lead, leadPlace),
    );
    bossPaths.push(elbow(boss, start(leadPlace)));
    const addToTeam = (card: Card, place: Place) => {
      team.push(member(card, place));
      memberPaths.push(elbow(end(leadPlace), start(place)));
    };
    const singlePlaces = singles.map((card, row) => ({
      x: xOf("team"),
      y: hasFactory
        ? top + block.singlesTop + row * step
        : plainTop(plainTeam.length) + plainTeam.indexOf(card) * step,
    }));
    for (const [row, card] of singles.entries()) addToTeam(card, singlePlaces[row]!);
    const reviewX = xOf("review");
    const pairY = pairTop === null ? null : top + pairTop;
    if (pair !== null && pairY !== null) {
      const placesAt = (x: number) =>
        [
          { x, y: pairY },
          { x, y: pairY + nodeHeight + PAIR_GAP },
        ] as const;
      const [writers, reviewers] = [placesAt(xOf("team")), placesAt(reviewX)];
      for (const [row, card] of pair.writers.entries()) addToTeam(card, writers[row]!);
      for (const [row, card] of pair.reviewers.entries()) team.push(member(card, reviewers[row]!));
      crossings.push({
        projectId: project.id,
        paths: writers.flatMap((from) => reviewers.map((to) => curve(end(from), start(to)))),
        label: { x: reviewX + nodeWidth / 2, y: pairY + nodeHeight + PAIR_GAP / 2 },
      });
    }
    if (guard !== null) {
      const place = {
        x: reviewX,
        y:
          pairY === null
            ? top + (block.height - RAIL_HEIGHT - nodeHeight) / 2 + RAIL_HEIGHT
            : pairY - ROW_GAP * 2 - nodeHeight,
      };
      const middle = place.x + nodeWidth / 2;
      team.push(member(guard, place, true));
      rails.push({
        projectId: project.id,
        x: place.x,
        y: place.y - RAIL_HEIGHT / 2,
        path: [
          pairY === null
            ? elbow(end(singlePlaces[0] ?? leadPlace), start(place))
            : `M ${middle} ${pairY} V ${place.y + nodeHeight}`,
          `M ${middle} ${place.y} V ${place.y - RAIL_HEIGHT / 2}`,
        ].join(" "),
      });
    }
    top += block.height + BLOCK_GAP;
  }
  const nodes = [...bosses, ...team];

  const requests = canvas.lines.flatMap((line) => {
    if (line.kind !== "request" || line.openCount === 0) return [];
    const nodeOf = (id: string) =>
      nodes.find((node) => node.kind === "teammate" && node.card.id === id);
    const [from, to] = [nodeOf(line.from), nodeOf(line.to)];
    if (from === undefined || to === undefined) return [];
    if (from.x < to.x) return [{ line, path: curve(end(from), start(to)) }];
    if (from.x > to.x) return [{ line, path: curve(start(from), end(to)) }];
    // In one column, around its right side.
    const [a, b] = [end(from), end(to)];
    const out = a.x + sizes.gaps[0] * 0.7;
    return [{ line, path: `M ${a.x} ${a.y} C ${out} ${a.y} ${out} ${b.y} ${b.x} ${b.y}` }];
  });
  const drawn = nodes.flatMap((node) => (node.kind === "teammate" ? [node.card] : []));
  const right = Math.max(sizes.you, ...nodes.map(({ x }) => x + nodeWidth));
  return {
    width: right,
    height,
    sizes,
    hasFactory,
    you,
    nodes,
    projects: [null, ...canvas.groups].flatMap((project) => {
      const block = blocks.find((one) => one.project === project);
      const blind: ReadonlyArray<Card> = block?.pair?.reviewers ?? [];
      const gatekeeper = block?.guard ?? null;
      const own = drawn.filter(
        (card) =>
          card.group === (project?.id ?? null) && card !== gatekeeper && !blind.includes(card),
      );
      return own.length + blind.length === 0 && gatekeeper === null
        ? []
        : [{ project, cards: own, blind, gatekeeper }];
    }),
    teamPaths: [...bossPaths, ...memberPaths],
    crossings,
    rails,
    requests,
    hidden: cards.length - drawn.length,
  };
}

/** The project whose rules the sidebar shows: the chosen one, else the open thread's. */
export const rulesProjectOf = <Project>(input: {
  readonly chosen: Project | null;
  readonly open: Project | null;
  readonly fallback: Project | null;
}): Project | null => input.chosen ?? input.open ?? input.fallback;
