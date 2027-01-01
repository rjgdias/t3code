import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { MaestroPlanId } from "./maestro.ts";
import { TeammateRequestPerson } from "./teammateRequest.ts";

/** How often a pair goes through writing and review before the person decides. */
export const MAESTRO_PAIR_MAX_ROUNDS = 2;
export const BLIND_REVIEW_MAX_DEFECTS = 30;
export const BLIND_REVIEW_TEXT_MAX_CHARS = 1_000;

/** `pair:<plan>:<job>`, also the `requestId` of the job it stands behind. */
export const MaestroPairId = TrimmedNonEmptyString.pipe(Schema.brand("MaestroPairId"));
export type MaestroPairId = typeof MaestroPairId.Type;

/** Why a job ended, as T3 Code words it. Clients match these to show them in the user's language. */
export const PAIR_PROBLEMS = {
  stopped: "The turn was stopped before it finished.",
  failed: "The turn failed.",
  unchanged: "The folder holds no change.",
  unanswered: "The review ended without an answer.",
  deleted: "The conversation was deleted.",
  unknown: "This job could not go on.",
} as const;

/** One command that was run on a version. */
export const CheckResult = Schema.Struct({
  command: Schema.String,
  outcome: Schema.Literals(["passed", "failed", "timed-out", "not-run"]),
  durationMs: NonNegativeInt,
  /** The end of what it printed. */
  output: Schema.String,
});
export type CheckResult = typeof CheckResult.Type;

export const PairVersion = Schema.Literals([1, 2]);
export type PairVersion = typeof PairVersion.Type;

export const BlindReviewSeverity = Schema.Literals(["serious", "light"]);
export type BlindReviewSeverity = typeof BlindReviewSeverity.Type;

export const PairDefect = Schema.Struct({
  version: PairVersion,
  file: Schema.String,
  line: Schema.NullOr(NonNegativeInt),
  severity: BlindReviewSeverity,
  text: Schema.String,
});
export type PairDefect = typeof PairDefect.Type;

/** A reviewer's answer, already turned back from the letters it was shown to version numbers. */
export const PairVote = Schema.Struct({
  preferred: Schema.NullOr(PairVersion),
  /** The version this reviewer knew as A, so its own words can be read right. */
  letterA: PairVersion,
  reason: Schema.String,
  defects: Schema.Array(PairDefect),
});
export type PairVote = typeof PairVote.Type;

export const PairParticipantState = Schema.Literals(["waiting", "working", "done", "failed"]);
export type PairParticipantState = typeof PairParticipantState.Type;

export const PairWriter = Schema.Struct({
  version: PairVersion,
  person: TeammateRequestPerson,
  threadId: Schema.NullOr(ThreadId),
  state: PairParticipantState,
  /** The fixed copy of the work that is reviewed and delivered. */
  commit: Schema.NullOr(Schema.String),
  files: NonNegativeInt,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  checks: Schema.Array(CheckResult),
  /** What it answered last. */
  result: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  /** The person threw this version's folder away. */
  discarded: Schema.optionalKey(Schema.Boolean),
});
export type PairWriter = typeof PairWriter.Type;

export const PairReviewer = Schema.Struct({
  person: TeammateRequestPerson,
  threadId: Schema.NullOr(ThreadId),
  state: PairParticipantState,
  /** For the round that runs, or the last one. */
  vote: Schema.NullOr(PairVote),
  error: Schema.NullOr(Schema.String),
});
export type PairReviewer = typeof PairReviewer.Type;

export const MaestroPairPhase = Schema.Literals([
  "preparing",
  "writing",
  "checking",
  "reviewing",
  "fixing",
  "chosen",
  "needs-person",
  "failed",
  "stopped",
]);
export type MaestroPairPhase = typeof MaestroPairPhase.Type;

/** One job that runs in its own copy of the project, by one teammate or by two versions of it. */
export const MaestroPair = Schema.Struct({
  id: MaestroPairId,
  /**
   * `solo`: one teammate in its own folder, for the gatekeeper. Nobody reviews it blind.
   * `trial`: one task of a rule's trial. Version 1 has the rule. Nothing of it is ever delivered.
   */
  kind: Schema.Literals(["pair", "solo", "trial"]),
  planId: MaestroPlanId,
  jobId: TrimmedNonEmptyString,
  title: Schema.String,
  projectId: ProjectId,
  projectTitle: Schema.String,
  phase: MaestroPairPhase,
  round: NonNegativeInt,
  writers: Schema.Array(PairWriter),
  reviewers: Schema.Array(PairReviewer),
  chosen: Schema.NullOr(PairVersion),
  /** Null while nobody chose. `only`: there was one version left. */
  chosenBy: Schema.NullOr(Schema.Literals(["reviewers", "person", "only"])),
  /** Why the person has to choose. */
  question: Schema.NullOr(
    Schema.Literals([
      "disagreement",
      "serious-defect",
      "no-review",
      /** Its author could not correct what was found, so there was no second review. */
      "not-corrected",
    ]),
  ),
  error: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type MaestroPair = typeof MaestroPair.Type;

export const isMaestroPairOver = ({ phase }: Pick<MaestroPair, "phase">): boolean =>
  phase === "chosen" || phase === "failed" || phase === "stopped";

export const MaestroPairDecideInput = Schema.Struct({
  id: MaestroPairId,
  /** Null ends it without a choice. */
  version: Schema.NullOr(PairVersion),
});
export type MaestroPairDecideInput = typeof MaestroPairDecideInput.Type;

export const MaestroPairDiscardInput = Schema.Struct({
  id: MaestroPairId,
  version: PairVersion,
});
export type MaestroPairDiscardInput = typeof MaestroPairDiscardInput.Type;
