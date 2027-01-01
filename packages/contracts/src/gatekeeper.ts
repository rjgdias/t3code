import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { CheckResult } from "./maestroPair.ts";
import { TeammateRequestPerson } from "./teammateRequest.ts";

export const GATEKEEPER_ROLE = "gatekeeper";
/** Changes that are merged and checked together. */
export const GATEKEEPER_BATCH_SIZE = 3;
/** How often a change goes back to its author before the person decides. */
export const GATEKEEPER_MAX_RETURNS = 2;
export const GATEKEEPER_MAX_CHECKS = 10;
export const GATEKEEPER_MAX_MINUTES = 120;

export const GATEKEEPER_CHECK_NAME_MAX_LENGTH = 40;

const Command = TrimmedNonEmptyString.check(Schema.isMaxLength(500));

export const GatekeeperCheck = Schema.Struct({
  command: Command,
  /** What the person calls it. Only shown. */
  name: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(GATEKEEPER_CHECK_NAME_MAX_LENGTH)),
  ),
  minutes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(GATEKEEPER_MAX_MINUTES),
  ),
});
export type GatekeeperCheck = typeof GatekeeperCheck.Type;

/** What the person set up for one project. Every command in it was confirmed by them. */
export const GatekeeperConfig = Schema.Struct({
  projectId: ProjectId,
  enabled: Schema.Boolean,
  branch: TrimmedNonEmptyString,
  /** Runs first in the fresh folder, such as an install. */
  prepare: Schema.NullOr(GatekeeperCheck),
  checks: Schema.Array(GatekeeperCheck),
  updatedAt: IsoDateTime,
});
export type GatekeeperConfig = typeof GatekeeperConfig.Type;

/** The last real result of each command in a project. One that did not run changes nothing here. */
export const GatekeeperCheckRecord = Schema.Struct({
  /** `checks:<project>` */
  id: TrimmedNonEmptyString,
  projectId: ProjectId,
  results: Schema.Array(
    Schema.Struct({
      ...CheckResult.fields,
      /** When the round it belongs to began: the same for all of them. */
      at: IsoDateTime,
      /** `planted-base`: the branch alone, before any error was planted. */
      source: Schema.Literals(["delivery", "planted-base"]),
    }),
  ),
});
export type GatekeeperCheckRecord = typeof GatekeeperCheckRecord.Type;

export const GatekeeperChangeId = TrimmedNonEmptyString.pipe(Schema.brand("GatekeeperChangeId"));
export type GatekeeperChangeId = typeof GatekeeperChangeId.Type;

export const GatekeeperChange = Schema.Struct({
  id: GatekeeperChangeId,
  projectId: ProjectId,
  title: Schema.String,
  person: TeammateRequestPerson,
  /** The conversation it came from, and goes back to. */
  threadId: ThreadId,
  commit: Schema.String,
  files: NonNegativeInt,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  status: Schema.Literals([
    "queued",
    /** In the batch that is merged, checked or waits for the yes. */
    "in-batch",
    /** Its author works on what was found. */
    "returned",
    /** Needs the person: `reason` says why. */
    "blocked",
    "delivered",
    "discarded",
  ]),
  returns: NonNegativeInt,
  /** Why it came back or is blocked, for people. */
  reason: Schema.NullOr(
    Schema.Literals([
      "conflict",
      "checks",
      "person",
      "author-failed",
      /** The finished work could not be read from its folder. */
      "not-taken",
    ]),
  ),
  detail: Schema.NullOr(Schema.String),
  /** Changes this one was built on, and the commit of them it holds. It never enters before them. */
  needs: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: GatekeeperChangeId, commit: Schema.String })),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GatekeeperChange = typeof GatekeeperChange.Type;

export const GatekeeperBatchId = TrimmedNonEmptyString.pipe(Schema.brand("GatekeeperBatchId"));
export type GatekeeperBatchId = typeof GatekeeperBatchId.Type;

export const GatekeeperBatch = Schema.Struct({
  id: GatekeeperBatchId,
  projectId: ProjectId,
  branch: Schema.String,
  status: Schema.Literals([
    "preparing",
    "checking",
    "awaiting-yes",
    /** Written before the branch is touched. */
    "delivering",
    "delivered",
    /** Nothing of it is left, or the person sent it back. */
    "closed",
    "blocked",
  ]),
  changeIds: Schema.Array(GatekeeperChangeId),
  /** The branch when the batch was merged. */
  base: Schema.NullOr(Schema.String),
  /** What enters: only this commit, and only onto `base`. */
  commit: Schema.NullOr(Schema.String),
  checks: Schema.Array(CheckResult),
  /** Changed files that decide what the check commands really run. */
  commandFiles: Schema.Array(Schema.String),
  /** The branch moved after the checks, so they run again before the yes. */
  moved: Schema.Boolean,
  problem: Schema.NullOr(
    Schema.Struct({
      reason: Schema.Literals(["branch-fails", "unsaved-changes", "busy", "git", "unsupported"]),
      detail: Schema.String,
      files: Schema.Array(Schema.String),
    }),
  ),
  /** The project has a remote the branch can be pushed to, and whether it is GitHub. */
  remote: Schema.NullOr(Schema.Literals(["github", "other"])),
  push: Schema.Literals(["none", "wanted", "pushed", "failed"]),
  pushError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GatekeeperBatch = typeof GatekeeperBatch.Type;

export const isGatekeeperBatchOver = ({
  status,
  push,
}: Pick<GatekeeperBatch, "status" | "push">): boolean =>
  status === "closed" || (status === "delivered" && push !== "failed" && push !== "wanted");

/** The record of what entered the branch. Only this says that something did. */
export const GatekeeperDelivery = Schema.Struct({
  id: GatekeeperBatchId,
  projectId: ProjectId,
  branch: Schema.String,
  commit: Schema.String,
  changes: Schema.Array(
    Schema.Struct({
      id: GatekeeperChangeId,
      title: Schema.String,
      person: TeammateRequestPerson,
      threadId: ThreadId,
    }),
  ),
  deliveredAt: IsoDateTime,
});
export type GatekeeperDelivery = typeof GatekeeperDelivery.Type;

export const GatekeeperConfigureInput = Schema.Struct({
  projectId: ProjectId,
  enabled: Schema.Boolean,
  branch: TrimmedNonEmptyString,
  prepare: Schema.NullOr(GatekeeperCheck),
  checks: Schema.Array(GatekeeperCheck).check(Schema.isMaxLength(GATEKEEPER_MAX_CHECKS)),
  /** The person read exactly these commands. Needed to turn it on and to change a command. */
  confirmed: Schema.Boolean,
});
export type GatekeeperConfigureInput = typeof GatekeeperConfigureInput.Type;

export const GatekeeperSuggestInput = Schema.Struct({ projectId: ProjectId });
export type GatekeeperSuggestInput = typeof GatekeeperSuggestInput.Type;

/** What the settings may offer. None of it runs before the person confirms it. */
export const GatekeeperSuggestion = Schema.Struct({
  isGit: Schema.Boolean,
  branch: Schema.NullOr(Schema.String),
  branches: Schema.Array(Schema.String),
  prepare: Schema.NullOr(Schema.String),
  checks: Schema.Array(Schema.String),
});
export type GatekeeperSuggestion = typeof GatekeeperSuggestion.Type;

export const GatekeeperDecideInput = Schema.Struct({
  batchId: GatekeeperBatchId,
  /** The commit on the card. Anything else that is ready by now is refused. */
  commit: Schema.NullOr(Schema.String),
  action: Schema.Literals([
    "merge",
    "merge-and-push",
    /** Sends `changeIds` back to their authors with `comment`. */
    "return",
    /** Checks a stopped batch again. */
    "retry",
    "push-again",
    /** Leaves the push for the person to do. */
    "keep-local",
    /** Takes `changeIds` out of the queue. Their folders stay. */
    "discard",
  ]),
  changeIds: Schema.Array(GatekeeperChangeId),
  comment: Schema.String.check(Schema.isMaxLength(4_000)),
});
export type GatekeeperDecideInput = typeof GatekeeperDecideInput.Type;

/** For a change that is in no batch: one that came back too often. */
export const GatekeeperChangeActionInput = Schema.Struct({
  id: GatekeeperChangeId,
  action: Schema.Literals(["queue-again", "discard"]),
});
export type GatekeeperChangeActionInput = typeof GatekeeperChangeActionInput.Type;
