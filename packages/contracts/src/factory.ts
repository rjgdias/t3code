import * as Schema from "effect/Schema";

import { ForwardCompatibleArray } from "./baseSchemas.ts";
import {
  GatekeeperBatch,
  GatekeeperBatchId,
  GatekeeperChange,
  GatekeeperCheckRecord,
  GatekeeperConfig,
  GatekeeperDelivery,
} from "./gatekeeper.ts";
import { MaestroPair, MaestroPairId, PairVersion } from "./maestroPair.ts";
import { PlantedRun, PlantedRunId } from "./plantedDefects.ts";
import { RuleTrial, RuleTrialId } from "./ruleTrial.ts";
import { TeamProposal } from "./teamProposal.ts";
import { TeammateStorageProblem } from "./teammate.ts";

export const FactorySubscribeInput = Schema.Struct({});
export type FactorySubscribeInput = typeof FactorySubscribeInput.Type;

/** All entries first, then only those that changed. Diffs are read apart (`factory.readDiff`). */
export const FactoryUpdate = Schema.Struct({
  reset: Schema.Boolean,
  proposals: ForwardCompatibleArray(TeamProposal),
  pairs: ForwardCompatibleArray(MaestroPair),
  configs: ForwardCompatibleArray(GatekeeperConfig),
  changes: ForwardCompatibleArray(GatekeeperChange),
  batches: ForwardCompatibleArray(GatekeeperBatch),
  deliveries: ForwardCompatibleArray(GatekeeperDelivery),
  // Missing from servers without `teamQuality`.
  checkRecords: Schema.optionalKey(ForwardCompatibleArray(GatekeeperCheckRecord)),
  plantedRuns: Schema.optionalKey(ForwardCompatibleArray(PlantedRun)),
  ruleTrials: Schema.optionalKey(ForwardCompatibleArray(RuleTrial)),
  /** Ids of entries of any kind that are gone. */
  removedIds: Schema.Array(Schema.String),
  storageProblem: Schema.optionalKey(TeammateStorageProblem),
});
export type FactoryUpdate = typeof FactoryUpdate.Type;

export const FactoryDiffInput = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("version"), pairId: MaestroPairId, version: PairVersion }),
  /** From version 1 to version 2. */
  Schema.Struct({ kind: Schema.Literal("between"), pairId: MaestroPairId }),
  Schema.Struct({ kind: Schema.Literal("batch"), batchId: GatekeeperBatchId }),
  Schema.Struct({
    kind: Schema.Literal("planted"),
    runId: PlantedRunId,
    defectId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("trial"),
    trialId: RuleTrialId,
    taskId: Schema.String,
    /** `between`: from the version without the rule to the one with it. */
    view: Schema.Literals(["with", "without", "between"]),
  }),
]);
export type FactoryDiffInput = typeof FactoryDiffInput.Type;

export const FactoryDiffResult = Schema.Struct({
  diff: Schema.String,
  truncated: Schema.Boolean,
});
export type FactoryDiffResult = typeof FactoryDiffResult.Type;

export class FactoryError extends Schema.TaggedError<FactoryError>()("FactoryError", {
  reason: Schema.Literals([
    "not-found",
    "not-allowed",
    "invalid",
    /** What it was based on changed in the meantime. Nothing was applied. */
    "stale",
    "work",
    "storage",
  ]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
