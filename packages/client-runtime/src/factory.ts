import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryUpdate } from "@t3tools/contracts/factory";
import {
  GATEKEEPER_ROLE,
  type GatekeeperBatch,
  type GatekeeperChange,
  type GatekeeperCheckRecord,
  type GatekeeperConfig,
  type GatekeeperDelivery,
  isGatekeeperBatchOver,
} from "@t3tools/contracts/gatekeeper";
import type { MaestroJob, MaestroPlan } from "@t3tools/contracts/maestro";
import {
  isMaestroPairOver,
  type MaestroPair,
  type PairVersion,
} from "@t3tools/contracts/maestroPair";
import { isPlantedRunOver, type PlantedRun } from "@t3tools/contracts/plantedDefects";
import { isRuleTrialOver, type RuleTrial } from "@t3tools/contracts/ruleTrial";
import type { TeamProposal } from "@t3tools/contracts/teamProposal";
import type {
  Teammate,
  TeammateId,
  TeammateRole,
  TeammateStorageProblem,
} from "@t3tools/contracts/teammate";

import type { TeammateEntry } from "./state/teammates.ts";

/** Team proposals, pairs and deliveries of one environment. Lists are oldest first. */
export interface FactoryState {
  readonly proposals: ReadonlyArray<TeamProposal>;
  readonly pairs: ReadonlyArray<MaestroPair>;
  readonly configs: ReadonlyArray<GatekeeperConfig>;
  readonly changes: ReadonlyArray<GatekeeperChange>;
  readonly batches: ReadonlyArray<GatekeeperBatch>;
  readonly deliveries: ReadonlyArray<GatekeeperDelivery>;
  /** One per project: how each of its checks went the last time it really ran. */
  readonly checkRecords: ReadonlyArray<GatekeeperCheckRecord>;
  readonly plantedRuns: ReadonlyArray<PlantedRun>;
  readonly ruleTrials: ReadonlyArray<RuleTrial>;
  readonly storageProblem: TeammateStorageProblem | null;
}

/** What one conversation shows. */
export interface FactoryCards {
  readonly proposals: ReadonlyArray<TeamProposal>;
  readonly pairs: ReadonlyArray<MaestroPair>;
}

export const EMPTY_FACTORY: FactoryState = {
  proposals: [],
  pairs: [],
  configs: [],
  changes: [],
  batches: [],
  deliveries: [],
  checkRecords: [],
  plantedRuns: [],
  ruleTrials: [],
  storageProblem: null,
};

/** It never gets a turn, so it has no conversation to show and takes no message. */
export const isGatekeeper = ({ role }: Pick<Teammate, "role">): boolean => role === GATEKEEPER_ROLE;

const configKey = ({ projectId }: GatekeeperConfig) => `config:${projectId}`;

/** The server sends every entry once, then only those that changed. */
export function foldFactory(current: FactoryState | null, update: FactoryUpdate): FactoryState {
  const before = update.reset || current === null ? EMPTY_FACTORY : current;
  const removed = new Set(update.removedIds);
  const merge = <T>(
    old: ReadonlyArray<T>,
    changed: ReadonlyArray<T>,
    keyOf: (item: T) => string,
    dateOf: (item: T) => string,
  ): ReadonlyArray<T> => {
    if (changed.length === 0 && !old.some((item) => removed.has(keyOf(item)))) return old;
    const byKey = new Map(old.map((item) => [keyOf(item), item]));
    for (const key of removed) byKey.delete(key);
    for (const item of changed) byKey.set(keyOf(item), item);
    return [...byKey.values()].sort((left, right) => dateOf(left).localeCompare(dateOf(right)));
  };
  const byId = ({ id }: { readonly id: string }) => id;
  const byCreation = ({ createdAt }: { readonly createdAt: string }) => createdAt;
  return {
    proposals: merge(before.proposals, update.proposals, byId, byCreation),
    pairs: merge(before.pairs, update.pairs, byId, byCreation),
    configs: merge(before.configs, update.configs, configKey, ({ projectId }) => projectId),
    changes: merge(before.changes, update.changes, byId, byCreation),
    batches: merge(before.batches, update.batches, byId, byCreation),
    deliveries: merge(before.deliveries, update.deliveries, byId, (one) => one.deliveredAt),
    checkRecords: merge(before.checkRecords, update.checkRecords ?? [], byId, byId),
    plantedRuns: merge(before.plantedRuns, update.plantedRuns ?? [], byId, byCreation),
    ruleTrials: merge(before.ruleTrials, update.ruleTrials ?? [], byId, byCreation),
    storageProblem: update.storageProblem ?? null,
  };
}

/** The pair or the single writer behind a job, once it started. */
export const pairOfJob = (
  factory: FactoryState,
  plan: Pick<MaestroPlan, "id">,
  job: Pick<MaestroJob, "id">,
): MaestroPair | null =>
  factory.pairs.find(({ planId, jobId }) => planId === plan.id && jobId === job.id) ?? null;

/** The person's choice between two versions: the pair asks for it. */
export const isPairWaiting = ({ kind, phase }: MaestroPair): boolean =>
  kind === "pair" && phase === "needs-person";

/** What a teammate does in a folder of its own, which its own conversations do not show. */
export const pairWorkOf = (
  factory: FactoryState | null,
  teammateId: TeammateId | null,
): "writing" | "reviewing" | null => {
  for (const { phase, writers, reviewers } of factory?.pairs ?? []) {
    const isWorking = ({ person, state }: MaestroPair["writers" | "reviewers"][number]) =>
      person.teammateId === teammateId && state === "working";
    if ((phase === "writing" || phase === "fixing") && writers.some(isWorking)) return "writing";
    if (phase === "reviewing" && reviewers.some(isWorking)) return "reviewing";
  }
  return null;
};

/**
 * Who works now in a conversation made for one job. The teammate does not list these among its
 * own, so a question asked there shows nowhere else.
 */
export const jobConversations = (
  factory: FactoryState | null,
): ReadonlyArray<{
  /** The pair, which its change in the queue shares. */
  readonly id: string;
  readonly teammateId: TeammateId;
  readonly threadId: ThreadId;
}> => [
  ...(factory?.pairs ?? []).flatMap((pair) =>
    isMaestroPairOver(pair)
      ? []
      : [...pair.writers, ...pair.reviewers].flatMap(({ person, threadId, state }) =>
          threadId !== null && state === "working"
            ? [{ id: pair.id, teammateId: person.teammateId, threadId }]
            : [],
        ),
  ),
  // Its author corrects it there.
  ...(factory?.changes ?? []).flatMap(({ id, status, person, threadId }) =>
    status === "returned" ? [{ id, teammateId: person.teammateId, threadId }] : [],
  ),
];

/** A version that was not chosen and still has its folder. */
export const keptVersions = (pair: MaestroPair): ReadonlyArray<PairVersion> =>
  pair.phase === "chosen" || pair.phase === "stopped" || pair.phase === "failed"
    ? pair.writers.flatMap(({ version, commit, discarded }) =>
        version !== pair.chosen && commit !== null && discarded !== true ? [version] : [],
      )
    : [];

/** The roles that let two write and two review. */
export const PAIR_ROLES: ReadonlyArray<TeammateRole> = [
  "programmer",
  "programmer-2",
  "reviewer",
  "reviewer-2",
];

const inProject = (entries: ReadonlyArray<Pick<TeammateEntry, "teammate">>, projectId: ProjectId) =>
  entries.filter(({ teammate }) => teammate.projectId === projectId);

/** Who a project still needs before two can write and two can review. */
export const missingPairRoles = (
  entries: ReadonlyArray<Pick<TeammateEntry, "teammate">>,
  projectId: ProjectId,
): ReadonlyArray<TeammateRole> => {
  const roles = new Set(inProject(entries, projectId).map(({ teammate }) => teammate.role));
  return PAIR_ROLES.filter((role) => !roles.has(role));
};

export interface ProjectQueue {
  readonly projectId: ProjectId;
  readonly config: GatekeeperConfig | null;
  /** The batch at work, or the one that waits for the person. */
  readonly batch: GatekeeperBatch | null;
  /** The changes of `batch` first, in its order, then those that wait. */
  readonly changes: ReadonlyArray<GatekeeperChange>;
  /** What entered in the last 24 hours, the newest first. */
  readonly delivered: ReadonlyArray<GatekeeperDelivery>;
}

const DAY_MS = 24 * 60 * 60 * 1_000;

export const recentDeliveries = (
  factory: FactoryState,
  nowMs: number,
): ReadonlyArray<GatekeeperDelivery> =>
  factory.deliveries
    .filter(({ deliveredAt }) => nowMs - Date.parse(deliveredAt) < DAY_MS)
    .reverse();

/** What each project has on its way into its branch. Projects with nothing to show are left out. */
export function projectQueues(factory: FactoryState, nowMs: number): ReadonlyArray<ProjectQueue> {
  const open = factory.changes.filter(
    ({ status }) => status !== "delivered" && status !== "discarded",
  );
  const recent = recentDeliveries(factory, nowMs);
  const ids = new Set([
    ...factory.configs.map(({ projectId }) => projectId),
    ...open.map(({ projectId }) => projectId),
    ...recent.map(({ projectId }) => projectId),
  ]);
  return [...ids].map((projectId) => {
    const batch =
      factory.batches.findLast(
        (one) => one.projectId === projectId && !isGatekeeperBatchOver(one),
      ) ?? null;
    const own = open.filter((change) => change.projectId === projectId);
    const placeOf = ({ id }: GatekeeperChange) => {
      const index = batch?.changeIds.indexOf(id) ?? -1;
      return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    return {
      projectId,
      config: factory.configs.find((config) => config.projectId === projectId) ?? null,
      batch,
      changes: [...own].sort((left, right) => placeOf(left) - placeOf(right)),
      delivered: recent.filter((delivery) => delivery.projectId === projectId),
    };
  });
}

/** A batch goes on only when the person acts. */
export const isBatchWaiting = ({ status, push }: GatekeeperBatch): boolean =>
  status === "awaiting-yes" ||
  status === "blocked" ||
  (status === "delivered" && push === "failed");

/** The changes one was built on that are still on their way, so it cannot enter yet. */
export const openNeeds = (
  change: GatekeeperChange,
  queue: ReadonlyArray<GatekeeperChange>,
): ReadonlyArray<GatekeeperChange> =>
  queue.filter(
    ({ id, status }) =>
      status !== "delivered" &&
      status !== "discarded" &&
      change.needs?.some((need) => need.id === id) === true,
  );

export type CheckResultAt = GatekeeperCheckRecord["results"][number];

/** The checks a project has now, each with its last real result. Null for one that never ran. */
export const projectChecks = (
  factory: FactoryState,
  projectId: ProjectId,
): ReadonlyArray<{
  readonly check: GatekeeperConfig["checks"][number];
  readonly result: CheckResultAt | null;
}> => {
  const results = factory.checkRecords.find((one) => one.projectId === projectId)?.results ?? [];
  return (
    factory.configs
      .find((one) => one.projectId === projectId)
      ?.checks.map((check) => ({
        check,
        result: results.find(({ command }) => command === check.command) ?? null,
      })) ?? []
  );
};

export interface PlantedCount {
  readonly caught: number;
  readonly missed: number;
  readonly inconclusive: number;
  /** Those that say something about the checks. */
  readonly decided: number;
}

export const plantedCount = ({ defects }: Pick<PlantedRun, "defects">): PlantedCount => {
  const count = (outcome: PlantedRun["defects"][number]["outcome"]) =>
    defects.filter((defect) => defect.outcome === outcome).length;
  const [caught, missed] = [count("caught"), count("missed")];
  return { caught, missed, inconclusive: count("inconclusive"), decided: caught + missed };
};

/** The errors no check noticed, until the user asks for tests or puts the run aside. */
export const isPlantedWaiting = (run: PlantedRun): boolean =>
  isPlantedRunOver(run) &&
  run.dismissedAt === null &&
  run.defects.some(({ outcome, coverRequestedAt }) => outcome === "missed" && !coverRequestedAt);

/** A finished run answers for the older ones of its project. */
export const isPlantedReplaced = (run: PlantedRun, runs: ReadonlyArray<PlantedRun>): boolean =>
  runs
    .slice(runs.indexOf(run) + 1)
    .some(({ projectId, status }) => projectId === run.projectId && status === "done");

/** A suggested trial waits for its start, and an ended one for the user's choice. */
export const isTrialWaiting = ({ status }: Pick<RuleTrial, "status">): boolean =>
  status === "suggested" || status === "ready" || status === "failed";

/** The open trial of a suggestion, where the suggestion is answered too. */
export const trialOfSuggestion = (
  factory: FactoryState | null,
  suggestionId: string,
): RuleTrial | null =>
  factory?.ruleTrials.find(
    (trial) => trial.suggestionId === suggestionId && !isRuleTrialOver(trial),
  ) ?? null;

/** Finished work of a guarded project that is still on its way in, so it is not said to be ready. */
export const undeliveredThreads = (factory: FactoryState): ReadonlySet<ThreadId> =>
  new Set(
    factory.changes.flatMap(({ status, threadId }) =>
      status === "delivered" || status === "discarded" ? [] : [threadId],
    ),
  );
