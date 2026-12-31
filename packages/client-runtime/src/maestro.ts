import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isMaestro,
  isMaestroJobOver,
  isMaestroPlanOpen,
  type MaestroAsk,
  type MaestroDecision,
  type MaestroJob,
  type MaestroPlan,
  type MaestroPreferences,
  type MaestroUpdate,
} from "@t3tools/contracts/maestro";
import type { TeammateId, TeammateStorageProblem } from "@t3tools/contracts/teammate";

import type { TeammateEntry } from "./state/teammates.ts";

export interface MaestroState {
  readonly preferences: MaestroPreferences;
  /** Oldest first. */
  readonly plans: ReadonlyArray<MaestroPlan>;
  readonly asks: ReadonlyArray<MaestroAsk>;
  readonly decisions: ReadonlyArray<MaestroDecision>;
  readonly storageProblem: TeammateStorageProblem | null;
}

/** The server sends every plan once, then only those that changed. The rest always comes whole. */
export function foldMaestro(current: MaestroState | null, update: MaestroUpdate): MaestroState {
  const byId = new Map(
    (update.reset ? [] : (current?.plans ?? [])).map((plan) => [plan.id, plan] as const),
  );
  for (const id of update.removedPlanIds) byId.delete(id);
  for (const plan of update.plans) byId.set(plan.id, plan);
  return {
    preferences: update.preferences,
    plans: [...byId.values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
    asks: update.asks,
    decisions: update.decisions,
    storageProblem: update.storageProblem ?? null,
  };
}

/** What a job shows. A job that was not sent says what it waits for. */
export type MaestroJobState =
  | "approval"
  | "dependency"
  | "queued"
  | "working"
  | "needs-you"
  | "done"
  | "failed"
  | "stopped"
  | "not-done";

export function maestroJobState(
  plan: MaestroPlan,
  job: MaestroJob,
  /** A question or approval of the provider's own, which the job's status does not know. */
  isWaitingForUser: (threadId: ThreadId) => boolean = () => false,
): MaestroJobState {
  switch (job.status) {
    case "waiting":
      if (plan.status === "pending" || plan.status === "replaced") return "approval";
      return openDependencies(plan, job).length > 0 ? "dependency" : "queued";
    case "sending":
      return "queued";
    case "working":
      return job.threadId !== null && isWaitingForUser(job.threadId) ? "needs-you" : "working";
    default:
      return job.status;
  }
}

/** The jobs this one waits for that are not over yet. */
export const openDependencies = (plan: MaestroPlan, job: MaestroJob): ReadonlyArray<MaestroJob> =>
  plan.jobs.filter((other) => job.after.includes(other.id) && !isMaestroJobOver(other));

export interface MaestroOpenJob {
  readonly plan: MaestroPlan;
  readonly job: MaestroJob;
}

export type MaestroWaitingItem =
  | { readonly kind: "plan"; readonly plan: MaestroPlan }
  | { readonly kind: "ask"; readonly ask: MaestroAsk }
  | ({ readonly kind: "job" } & MaestroOpenJob);

export interface MaestroSummary {
  readonly active: ReadonlyArray<MaestroOpenJob>;
  readonly waiting: ReadonlyArray<MaestroWaitingItem>;
  readonly decisions: ReadonlyArray<MaestroDecision>;
}

/** Where the work stopped: what goes on by itself, and what does not until the user acts. */
export function maestroSummary(
  state: MaestroState,
  isWaitingForUser: (threadId: ThreadId) => boolean = () => false,
): MaestroSummary {
  const asks = state.asks.filter(({ status }) => status === "open");
  const asked = new Set(asks.map(({ requestId }) => requestId));
  const jobs = state.plans.flatMap((plan) =>
    plan.status === "running"
      ? plan.jobs.flatMap((job) => (isMaestroJobOver(job) ? [] : [{ plan, job }]))
      : [],
  );
  const needsUser = ({ plan, job }: MaestroOpenJob) =>
    maestroJobState(plan, job, isWaitingForUser) === "needs-you";
  return {
    active: jobs.filter((one) => !needsUser(one)),
    waiting: [
      ...state.plans.flatMap((plan) =>
        plan.status === "pending" ? [{ kind: "plan" as const, plan }] : [],
      ),
      ...asks.map((ask) => ({ kind: "ask" as const, ask })),
      // A question of its own card stands for the job.
      ...jobs
        .filter((one) => needsUser(one) && !asked.has(one.job.requestId))
        .map((one) => ({ kind: "job" as const, ...one })),
    ],
    decisions: [...state.decisions].reverse(),
  };
}

export interface MaestroCards {
  readonly plans: ReadonlyArray<MaestroPlan>;
  readonly asks: ReadonlyArray<MaestroAsk>;
}

/** The plans and questions one conversation shows: all in the Maestro's, its own in an asker's. */
export function maestroCards(state: MaestroState, threadId: ThreadId): MaestroCards {
  return {
    plans: state.plans.filter((plan) => plan.threadId === threadId),
    asks: state.asks.filter((ask) => ask.threadId === threadId || ask.askerThreadId === threadId),
  };
}

/** Conversations where a plan or a question waits for the user, though no turn is paused there. */
export const maestroWaitingThreads = (state: MaestroState): ReadonlySet<ThreadId> =>
  new Set([
    ...state.plans.flatMap(({ status, threadId }) => (status === "pending" ? [threadId] : [])),
    // Its turn is over, and the job waits for an answer.
    ...state.plans.flatMap(({ jobs }) =>
      jobs.flatMap(({ status, threadId }) =>
        status === "needs-you" && threadId !== null ? [threadId] : [],
      ),
    ),
    ...state.asks.flatMap(({ status, askerThreadId }) =>
      status === "open" ? [askerThreadId] : [],
    ),
  ]);

export const hasOpenMaestroPlan = (state: MaestroState): boolean =>
  state.plans.some(isMaestroPlanOpen);

export const maestroOf = (
  entries: ReadonlyArray<TeammateEntry>,
  environmentId: EnvironmentId,
): TeammateEntry | null =>
  entries.find((entry) => entry.environmentId === environmentId && isMaestro(entry.teammate)) ??
  null;

/** The teammates that can lead a project, and the one that does. */
export function projectLead(
  entries: ReadonlyArray<TeammateEntry>,
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
): { readonly team: ReadonlyArray<TeammateEntry>; readonly leadId: TeammateId | null } {
  const team = entries.filter(
    ({ environmentId, teammate }) =>
      environmentId === project.environmentId &&
      teammate.projectId === project.id &&
      !isMaestro(teammate),
  );
  return { team, leadId: team.find(({ teammate }) => teammate.leads)?.teammate.id ?? null };
}
