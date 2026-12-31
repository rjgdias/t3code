// oxlint-disable effecttsgo/global-date -- days are those of the user's own clock.
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MaestroAsk, MaestroJob, MaestroPlan } from "@t3tools/contracts/maestro";
import type { ProjectRulesQuestion } from "@t3tools/contracts/projectRules";
import { PROJECT_RULES_ROOT } from "@t3tools/contracts/projectRules";
import type { SecondBrainSuggestion } from "@t3tools/contracts/secondBrain";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";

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
);

const threadsOf = ({ mainThread, openThreads }: TeammateEntry) =>
  mainThread === null ? openThreads : [mainThread, ...openThreads];

export interface CentralInput {
  readonly state: MaestroState | null;
  readonly questions: ReadonlyArray<ProjectRulesQuestion>;
  readonly requests: ReadonlyArray<TeammateRequest>;
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly suggestions: ReadonlyArray<SecondBrainSuggestion>;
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
      teamThreads.has(suggestion.threadId) || suggestion.path.startsWith(rulesRoot)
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
}

export type CentralBoardGroup = "decide" | "waiting" | "problem" | "doing" | "done" | "not-done";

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
): ReadonlyArray<CentralJob> {
  return state.plans
    .flatMap((plan) =>
      plan.status === "replaced"
        ? []
        : [
            plan.jobs.map((job) => ({
              key: `${plan.id}:${job.id}`,
              plan,
              job,
              state: maestroJobState(plan, job, isWaitingForUser),
            })),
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
    done: [],
    "not-done": [],
  };
  for (const job of jobs) board[GROUP_OF_STATE[job.state]].push(job);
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

export interface CentralResults {
  readonly today: ReadonlyArray<CentralJob>;
  readonly yesterday: ReadonlyArray<CentralJob>;
  readonly earlier: ReadonlyArray<CentralJob>;
}

/** By the user's own days. A job without its end's date is never said to be of today. */
export function centralResults(done: ReadonlyArray<CentralJob>, now: Date): CentralResults {
  const startOfDay = (back: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime();
  const [today, yesterday] = [startOfDay(0), startOfDay(1)];
  const dayOf = ({ job }: CentralJob) => {
    const at = job.endedAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(job.endedAt);
    return at >= today ? "today" : at >= yesterday ? "yesterday" : "earlier";
  };
  return {
    today: done.filter((job) => dayOf(job) === "today"),
    yesterday: done.filter((job) => dayOf(job) === "yesterday"),
    earlier: done.filter((job) => dayOf(job) === "earlier"),
  };
}

export const CENTRAL_NODE = { width: 168, height: 52 } as const;
export const CENTRAL_YOU_SIZE = 60;
const COLUMN_GAP = 44;
const ROW_GAP = 10;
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
      }
    /** Stands where the lead would, in a project without one. */
    | { readonly kind: "project"; readonly project: CanvasGroup }
  );

export interface CentralTeamMap {
  readonly width: number;
  readonly height: number;
  /** The middle of the user's own circle. */
  readonly you: Place;
  readonly nodes: ReadonlyArray<CentralNode>;
  /** The same teammates by project, for where the drawing does not fit. */
  readonly projects: ReadonlyArray<{
    readonly project: CanvasGroup | null;
    readonly cards: ReadonlyArray<CanvasTeammateCard>;
  }>;
  /** Who answers to whom, as paths. */
  readonly teamPaths: ReadonlyArray<string>;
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

/** The first `MAX_ROWS` by urgency, still in the order they came in. */
function mostUrgent<T>(items: ReadonlyArray<T>, urgencyOf: (item: T) => number): ReadonlyArray<T> {
  const kept = new Set(
    [...items].sort((left, right) => urgencyOf(left) - urgencyOf(right)).slice(0, MAX_ROWS),
  );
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

/** The team from left to right: the user, the Maestro, the leads and their teammates. */
export function centralTeamMap(canvas: TeammateCanvas): CentralTeamMap {
  const cards = canvas.cards.filter(
    (card): card is CanvasTeammateCard => card.kind === "teammate" && card.entryKey !== null,
  );
  const urgencyOf = ({ state }: CanvasTeammateCard) => URGENCY[state];
  const others = mostUrgent(
    canvas.groups.flatMap(({ id }) =>
      cards.filter(({ crown, group }) => crown === null && group === id),
    ),
    urgencyOf,
  );
  const teams = mostUrgent(
    canvas.groups.flatMap((project) => {
      const lead = cards.find(({ crown, group }) => crown === "lead" && group === project.id);
      const team = others.filter(({ group }) => group === project.id);
      return lead === undefined && team.length === 0 ? [] : [{ project, lead, team }];
    }),
    // A project comes with the teammates that are drawn, before a lead that is alone.
    ({ lead, team }) =>
      Math.min(...[...(lead === undefined ? [] : [lead]), ...team].map(urgencyOf)) -
      (team.length > 0 ? 0.5 : 0),
  );
  const member = (card: CanvasTeammateCard) => ({
    kind: "teammate" as const,
    card,
    project: canvas.groups.find(({ id }) => id === card.group)?.title ?? null,
  });
  const columns = [
    cards.filter(({ crown }) => crown === "maestro").map(member),
    teams.map(({ lead, project }) =>
      lead === undefined ? { kind: "project" as const, project } : member(lead),
    ),
    others.map(member),
  ].filter((column) => column.length > 0);
  const rows = Math.max(1, ...columns.map((column) => column.length));
  const content = rows * CENTRAL_NODE.height + (rows - 1) * ROW_GAP;
  const height = Math.max(MIN_HEIGHT, content + PADDING * 2);
  const you = { x: CENTRAL_YOU_SIZE / 2, y: height / 2 };
  const nodes: ReadonlyArray<CentralNode> = columns.flatMap((column, index) => {
    const own = column.length * CENTRAL_NODE.height + (column.length - 1) * ROW_GAP;
    const x = CENTRAL_YOU_SIZE + COLUMN_GAP + index * (CENTRAL_NODE.width + COLUMN_GAP);
    return column.map((node, row) => ({
      ...node,
      x,
      y: (height - own) / 2 + row * (CENTRAL_NODE.height + ROW_GAP),
    }));
  });
  const crownOf = (node: CentralNode) => (node.kind === "project" ? "lead" : node.card.crown);
  const groupOf = (node: CentralNode) =>
    node.kind === "project" ? node.project.id : node.card.group;
  const maestro = nodes.find((node) => crownOf(node) === "maestro");
  const start = ({ x, y }: Place) => ({ x, y: y + CENTRAL_NODE.height / 2 });
  const end = (node: Place) => ({ ...start(node), x: node.x + CENTRAL_NODE.width });
  const youEnd = { x: CENTRAL_YOU_SIZE, y: you.y };
  const teamPaths = nodes.map((node) => {
    const lead =
      crownOf(node) === null
        ? nodes.find((other) => crownOf(other) === "lead" && groupOf(other) === groupOf(node))
        : undefined;
    const boss = lead ?? (node === maestro ? undefined : maestro);
    return elbow(boss === undefined ? youEnd : end(boss), start(node));
  });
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
    const out = a.x + COLUMN_GAP * 0.7;
    return [{ line, path: `M ${a.x} ${a.y} C ${out} ${a.y} ${out} ${b.y} ${b.x} ${b.y}` }];
  });
  return {
    width: CENTRAL_YOU_SIZE + columns.length * (COLUMN_GAP + CENTRAL_NODE.width),
    height,
    you,
    nodes,
    projects: [null, ...canvas.groups].flatMap((project) => {
      const own = nodes.flatMap((node) =>
        node.kind === "teammate" && node.card.group === (project?.id ?? null) ? [node.card] : [],
      );
      return own.length === 0 ? [] : [{ project, cards: own }];
    }),
    teamPaths,
    requests,
    hidden: cards.length - nodes.filter(({ kind }) => kind === "teammate").length,
  };
}

/** The project whose rules the sidebar shows: the open thread's, else the only one of the filter. */
export function rulesProjectOf<Project extends { readonly id: ProjectId }>(
  open: Project | null,
  filtered: ReadonlyArray<Project>,
): Project | null {
  return open ?? (filtered.length === 1 ? filtered[0]! : null);
}
