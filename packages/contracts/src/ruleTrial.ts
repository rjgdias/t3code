import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { MaestroPairId, PairReviewer, PairWriter } from "./maestroPair.ts";
import { ModelSelection } from "./modelSelection.ts";
import { TeammateRole } from "./teammate.ts";
import { TeammateRequestPerson } from "./teammateRequest.ts";

export const RULE_TRIAL_MAX_TASKS = 3;
/** Two versions and two reviews. */
export const RULE_TRIAL_RUNS_PER_TASK = 4;
export const RULE_TRIAL_RULE_MAX_LENGTH = 600;
export const RULE_TRIAL_TASK_MAX_LENGTH = 4_000;
export const RULE_TRIAL_REASON_MAX_LENGTH = 300;

export const RuleTrialId = TrimmedNonEmptyString.check(Schema.isMaxLength(100)).pipe(
  Schema.brand("RuleTrialId"),
);
export type RuleTrialId = typeof RuleTrialId.Type;

export const RuleTrialTask = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.String,
  /** `delivered`: work that entered before, done again from the commit it started from. */
  source: Schema.Literals(["delivered", "written"]),
  /** The work while it runs. Gone once the user decided. */
  pairId: MaestroPairId,
  /** What the reviewers chose. Null while it is open. */
  outcome: Schema.NullOr(Schema.Literals(["with", "without", "tie", "failed"])),
  /** Version 1 had the rule. Empty while it is open. */
  writers: Schema.Array(PairWriter),
  reviewers: Schema.Array(PairReviewer),
  error: Schema.NullOr(Schema.String),
});
export type RuleTrialTask = typeof RuleTrialTask.Type;

/** The same tasks done with and without one rule, and compared blind. It changes no rule by itself. */
export const RuleTrial = Schema.Struct({
  id: RuleTrialId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  rule: Schema.String,
  /** `new`: written by the user. `suggestion`: waits in the notes. `active`: a rule that holds now. */
  origin: Schema.Literals(["new", "suggestion", "active"]),
  /** The suggestion changes more than one rule, and the trial holds for all of it. */
  several: Schema.Boolean,
  suggestionId: Schema.NullOr(Schema.String),
  /** Null for the user. */
  proposedBy: Schema.NullOr(TeammateRequestPerson),
  status: Schema.Literals([
    /** A teammate would like it. Only the user starts it. */
    "suggested",
    "running",
    /** It has a result, and waits for the user. */
    "ready",
    /** It has no result. */
    "failed",
    /** By the user, so it asks for nothing more. */
    "stopped",
    /** The user's choice is being written. */
    "deciding",
    "kept",
    "discarded",
    /** Ended without changing anything. */
    "closed",
  ]),
  writer: Schema.NullOr(TeammateRequestPerson),
  reviewers: Schema.Array(TeammateRequestPerson),
  tasks: Schema.Array(RuleTrialTask),
  result: Schema.NullOr(Schema.Literals(["won", "lost", "tie"])),
  /** Why it was suggested. */
  reason: Schema.NullOr(Schema.String),
  /** Why it failed. */
  problem: Schema.NullOr(Schema.String),
  /** The note is no longer the one it was tried with, so the choice was not written. */
  noteChanged: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  decidedAt: Schema.NullOr(IsoDateTime),
});
export type RuleTrial = typeof RuleTrial.Type;

/** The user has nothing more to do with it. */
export const isRuleTrialOver = ({ status }: Pick<RuleTrial, "status">): boolean =>
  status === "stopped" || status === "kept" || status === "discarded" || status === "closed";

const RuleText = TrimmedNonEmptyString.check(Schema.isMaxLength(RULE_TRIAL_RULE_MAX_LENGTH));

export const RuleTrialRule = Schema.Union([
  Schema.Struct({ origin: Schema.Literal("new"), text: RuleText }),
  Schema.Struct({ origin: Schema.Literal("suggestion"), suggestionId: TrimmedNonEmptyString }),
  /** `text` as `RuleTrialOptionsResult` lists it. */
  Schema.Struct({ origin: Schema.Literal("active"), text: TrimmedNonEmptyString }),
]);
export type RuleTrialRule = typeof RuleTrialRule.Type;

export const RuleTrialActInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("start"),
    /** The client's, so a second click starts nothing. That of a suggested trial starts that one. */
    id: RuleTrialId,
    projectId: ProjectId,
    rule: RuleTrialRule,
    tasks: Schema.Array(
      Schema.Union([
        Schema.Struct({ source: Schema.Literal("delivered"), id: TrimmedNonEmptyString }),
        Schema.Struct({
          source: Schema.Literal("written"),
          text: TrimmedNonEmptyString.check(Schema.isMaxLength(RULE_TRIAL_TASK_MAX_LENGTH)),
        }),
      ]),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(RULE_TRIAL_MAX_TASKS)),
  }),
  Schema.Struct({ action: Schema.Literal("stop"), id: RuleTrialId }),
  /** Turns down a trial a teammate suggested. */
  Schema.Struct({ action: Schema.Literal("dismiss"), id: RuleTrialId }),
]);
export type RuleTrialActInput = typeof RuleTrialActInput.Type;

export const RuleTrialDecideInput = Schema.Struct({
  id: RuleTrialId,
  /** `close` changes nothing, and is all there is for a trial without a result. */
  choice: Schema.Literals(["keep", "discard", "close"]),
});
export type RuleTrialDecideInput = typeof RuleTrialDecideInput.Type;

export const RuleTrialOptionsInput = Schema.Struct({
  projectId: ProjectId,
  /** Null while the user writes a new one. It is looked at again when the trial starts. */
  rule: Schema.NullOr(RuleTrialRule),
});
export type RuleTrialOptionsInput = typeof RuleTrialOptionsInput.Type;

const RuleTrialParticipant = Schema.Struct({
  person: TeammateRequestPerson,
  modelSelection: ModelSelection,
});

/** What the user is shown before a trial starts. */
export const RuleTrialOptionsResult = Schema.Struct({
  /** The rules that hold now, one per item of the note. */
  rules: Schema.Array(Schema.String),
  /** The rule that was asked about, as it is quoted. */
  rule: Schema.NullOr(Schema.Struct({ text: Schema.String, several: Schema.Boolean })),
  /** Finished work that can be done again, the newest first. */
  tasks: Schema.Array(
    Schema.Struct({ id: Schema.String, title: Schema.String, deliveredAt: IsoDateTime }),
  ),
  writer: Schema.NullOr(RuleTrialParticipant),
  reviewers: Schema.Array(RuleTrialParticipant),
  missingRoles: Schema.Array(TeammateRole),
  /** Why it cannot start. */
  blocked: Schema.NullOr(
    Schema.Struct({
      reason: Schema.Literals([
        "no-git",
        /** The notes cannot be read, or hold what looks like a secret. */
        "notes",
        /** With this rule the notes are too long to be given to an agent whole. */
        "too-long",
        /** The version without the rule would read it in `detail`. */
        "repeated",
        "rule-gone",
        /** Another trial runs. */
        "busy",
      ]),
      detail: Schema.NullOr(Schema.String),
    }),
  ),
  warnings: Schema.Array(
    /** An agent with full access to the computer can open the note by itself. */
    Schema.Literals(["full-access"]),
  ),
});
export type RuleTrialOptionsResult = typeof RuleTrialOptionsResult.Type;
