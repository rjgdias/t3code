import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isMaestroPairOver, MaestroPair, PairVersion } from "@t3tools/contracts/maestroPair";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { RuleTrialId } from "@t3tools/contracts/ruleTrial";
import { TeammateId } from "@t3tools/contracts/teammate";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { type FactoryFile, factoryList, makeFactoryFile } from "./factoryFile.ts";

/** What a task of a rule's trial is done with. All of it is settled before anyone starts. */
export const TrialWork = Schema.Struct({
  trialId: RuleTrialId,
  base: Schema.String,
  /** The whole rules block of each version. Reviewers get the one without the rule. */
  rules: Schema.Struct({ with: Schema.String, without: Schema.String }),
  people: Schema.Array(
    Schema.Struct({
      teammateId: TeammateId,
      job: Schema.String,
      modelSelection: ModelSelection,
      runtimeMode: RuntimeMode,
    }),
  ),
});
export type TrialWork = typeof TrialWork.Type;

/** A pair, and what only the server may know of it. */
export const StoredPair = Schema.Struct({
  ...MaestroPair.fields,
  /** What the writers are sent. */
  text: Schema.String,
  /** What was asked for, for the reviewers. */
  instruction: Schema.String,
  /** The commit both start from. */
  baseCommit: Schema.NullOr(Schema.String),
  folders: Schema.Array(
    Schema.Struct({ version: PairVersion, path: Schema.String, branch: Schema.String }),
  ),
  /** One per reviewer, in the same order. New ones each round. */
  reviews: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      round: Schema.Int,
      letterA: PairVersion,
      /** The files of the versions it was given, by letter, to check what it cites. */
      letters: Schema.Array(Schema.Literals(["A", "B"])),
      folder: Schema.String,
      reminded: Schema.Boolean,
    }),
  ),
  /** Every conversation that works or worked on it without being told of the others. */
  blindThreads: Schema.Array(
    Schema.Struct({ threadId: ThreadId, as: Schema.Literals(["writer", "reviewer"]) }),
  ),
  trial: Schema.optionalKey(TrialWork),
});
export type StoredPair = typeof StoredPair.Type;

export interface PairData {
  /** Oldest first. */
  readonly pairs: ReadonlyArray<StoredPair>;
}

export class PairStore extends Context.Service<PairStore, FactoryFile<PairData>>()(
  "t3/teammates/PairStore",
) {}

export const layer = Layer.effect(
  PairStore,
  makeFactoryFile("maestro-pairs", {
    pairs: factoryList(StoredPair, {
      idOf: ({ id }) => id,
      // A trial is taken away by its own service, with its folders.
      isOpen: (pair) => pair.kind === "trial" || !isMaestroPairOver(pair),
      max: 40,
    }),
  }),
);

export type BlindRole = "writer" | "reviewer" | "trial-writer" | "trial-reviewer";

/** How a conversation takes part in a pair that still runs, or in a trial until it is decided. */
export const blindRoleOf = ({ pairs }: PairData, threadId: ThreadId): BlindRole | undefined => {
  for (const pair of pairs) {
    if (pair.kind === "solo" || (pair.kind === "pair" && isMaestroPairOver(pair))) continue;
    const found = pair.blindThreads.find((entry) => entry.threadId === threadId);
    if (found !== undefined) return pair.kind === "trial" ? `trial-${found.as}` : found.as;
  }
  return undefined;
};

/** The rules a conversation of a trial is given in place of the project's. */
export const trialRulesOf = ({ pairs }: PairData, threadId: ThreadId): string | undefined => {
  for (const { trial, blindThreads, writers } of pairs) {
    if (trial === undefined || !blindThreads.some((entry) => entry.threadId === threadId)) continue;
    return writers.some((writer) => writer.threadId === threadId && writer.version === 1)
      ? trial.rules.with
      : trial.rules.without;
  }
  return undefined;
};

/** Whether a conversation was made for a job in a folder of its own. */
export const worksAway = ({ pairs }: PairData, threadId: ThreadId): boolean =>
  pairs.some(({ blindThreads }) => blindThreads.some((entry) => entry.threadId === threadId));
