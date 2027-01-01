import type { FactoryUpdate } from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as GatekeeperStore from "../gatekeeper/GatekeeperStore.ts";
import type { GatekeeperData, StoredBatch, StoredChange } from "../gatekeeper/GatekeeperStore.ts";
import * as PlantedDefectsStore from "../gatekeeper/PlantedDefectsStore.ts";
import type { PlantedDefectsData } from "../gatekeeper/PlantedDefectsStore.ts";
import * as PairStore from "./PairStore.ts";
import type { PairData, StoredPair } from "./PairStore.ts";
import * as RuleTrialStore from "./RuleTrialStore.ts";
import type { RuleTrialData, StoredRuleTrial } from "./RuleTrialStore.ts";
import * as TeamProposalStore from "./TeamProposalStore.ts";
import type { TeamProposalData } from "./TeamProposalStore.ts";

const LISTS = [
  "proposals",
  "pairs",
  "configs",
  "changes",
  "batches",
  "deliveries",
  "checkRecords",
  "plantedRuns",
  "ruleTrials",
] as const;
type List = (typeof LISTS)[number];
type Everything = TeamProposalData & PairData & GatekeeperData & PlantedDefectsData & RuleTrialData;

const idOf = (entry: { readonly id: string } | { readonly projectId: string }) =>
  "id" in entry ? entry.id : `config:${entry.projectId}`;

const shownPair = ({
  text: _text,
  instruction: _instruction,
  baseCommit: _baseCommit,
  folders: _folders,
  reviews: _reviews,
  blindThreads: _blindThreads,
  trial: _trial,
  ...pair
}: StoredPair) => pair;
const shownChange = ({
  folder: _folder,
  given: _given,
  apart: _apart,
  returning: _returning,
  ...change
}: StoredChange) => change;
const shownTrial = ({ setup: _setup, choice: _choice, ...trial }: StoredRuleTrial) => trial;
const shownBatch = ({ folder: _folder, thenPush: _thenPush, ...batch }: StoredBatch) => batch;

/** Everything about teams, pairs and deliveries first, then only what changed. */
export const factoryUpdates = Effect.gen(function* () {
  const proposals = yield* TeamProposalStore.TeamProposalStore;
  const pairs = yield* PairStore.PairStore;
  const gatekeeper = yield* GatekeeperStore.GatekeeperStore;
  const planted = yield* PlantedDefectsStore.PlantedDefectsStore;
  const trials = yield* RuleTrialStore.RuleTrialStore;
  return Stream.zipLatestAll(
    proposals.changes,
    pairs.changes,
    gatekeeper.changes,
    planted.changes,
    trials.changes,
  ).pipe(
    Stream.mapAccum(
      (): Everything | null => null,
      (previous, states) => {
        const [first, second, third, fourth, fifth] = states;
        const next: Everything = {
          ...first.data,
          ...second.data,
          ...third.data,
          ...fourth.data,
          ...fifth.data,
        };
        const removedIds: Array<string> = [];
        const changed = <K extends List>(key: K): ReadonlyArray<Everything[K][number]> => {
          const list: ReadonlyArray<Everything[K][number]> = next[key];
          if (previous === null) return list;
          if (previous[key] === next[key]) return [];
          const before = new Map(previous[key].map((entry) => [idOf(entry), entry]));
          const found = list.filter((entry) => before.get(idOf(entry)) !== entry);
          for (const entry of list) before.delete(idOf(entry));
          removedIds.push(...before.keys());
          return found;
        };
        const update = {
          reset: previous === null,
          proposals: changed("proposals"),
          pairs: changed("pairs").map(shownPair),
          configs: changed("configs"),
          changes: changed("changes").map(shownChange),
          batches: changed("batches").map(shownBatch),
          deliveries: changed("deliveries"),
          checkRecords: changed("checkRecords"),
          plantedRuns: changed("plantedRuns"),
          ruleTrials: changed("ruleTrials").map(shownTrial),
          removedIds,
        } satisfies FactoryUpdate;
        const problem = states.map((state) => state.problem).find((found) => found !== null);
        const quiet =
          previous !== null && LISTS.every((key) => update[key].length === 0) && !removedIds.length;
        return [
          next as typeof previous,
          quiet ? [] : [problem == null ? update : { ...update, storageProblem: problem }],
        ] as const;
      },
    ),
  );
});

/** Folders with work that may still be needed, which no automatic cleanup may take. */
export const foldersInUse = Effect.gen(function* () {
  const { pairs } = yield* (yield* PairStore.PairStore).read;
  const { changes } = yield* (yield* GatekeeperStore.GatekeeperStore).read;
  const settled = new Set<string>(
    changes.flatMap(({ id, status }) =>
      status === "delivered" || status === "discarded" ? [id] : [],
    ),
  );
  return pairs.flatMap((pair) =>
    pair.folders.flatMap(({ version, path }) =>
      pair.writers.some((writer) => writer.version === version && writer.discarded === true) ||
      (pair.chosen === version && settled.has(pair.id))
        ? []
        : [path],
    ),
  );
});
