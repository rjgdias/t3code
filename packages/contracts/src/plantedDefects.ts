import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PLANTED_DEFECTS_MAX = 5;
/** What the checks of one run may take together. Waiting for a turn does not count. */
export const PLANTED_RUN_MAX_MINUTES = 120;

export const PlantedRunId = TrimmedNonEmptyString.check(Schema.isMaxLength(100)).pipe(
  Schema.brand("PlantedRunId"),
);
export type PlantedRunId = typeof PlantedRunId.Type;

export const PlantedDefectKind = Schema.Literals([
  "comparison",
  "and-or",
  "boolean",
  "number",
  "negation",
]);
export type PlantedDefectKind = typeof PlantedDefectKind.Type;

/** One small error the server put in a copy of the project, by swapping a piece of one line. */
export const PlantedDefect = Schema.Struct({
  id: TrimmedNonEmptyString,
  file: Schema.String,
  line: NonNegativeInt,
  kind: PlantedDefectKind,
  before: Schema.String,
  after: Schema.String,
  /** `inconclusive`: a check took too long or the copy could not be used. It counts as neither. */
  outcome: Schema.Literals(["waiting", "running", "caught", "missed", "inconclusive"]),
  /** The command that failed. */
  caughtBy: Schema.NullOr(Schema.String),
  coverRequestedAt: Schema.NullOr(IsoDateTime),
});
export type PlantedDefect = typeof PlantedDefect.Type;

/** One try of whether a project's checks notice an error. */
export const PlantedRun = Schema.Struct({
  id: PlantedRunId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  branch: Schema.String,
  /** The commit it was tried on. */
  base: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "preparing",
    "checking-base",
    "planting",
    "done",
    /** The checks fail without any planted error, so nothing was planted. */
    "base-fails",
    "nothing-to-plant",
    "stopped",
    /** The server ended in the middle. */
    "interrupted",
    "time-limit",
    "failed",
  ]),
  /** It waits for its turn: one check at a time runs on a computer, and deliveries go first. */
  queued: Schema.Boolean,
  defects: Schema.Array(PlantedDefect),
  /** Endings of recent code files in which nothing can be planted safely. */
  skippedLanguages: Schema.Array(Schema.String),
  /** What failed, or what the checks printed. */
  problem: Schema.NullOr(Schema.String),
  /** The copy could not be removed yet. The next start of the server tries again. */
  leftover: Schema.Boolean,
  dismissedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
});
export type PlantedRun = typeof PlantedRun.Type;

export const isPlantedRunOver = ({ status }: Pick<PlantedRun, "status">): boolean =>
  status !== "preparing" && status !== "checking-base" && status !== "planting";

export const PlantedActInput = Schema.Union([
  /** The id is the client's, so a second click starts nothing. */
  Schema.Struct({ action: Schema.Literal("start"), id: PlantedRunId, projectId: ProjectId }),
  Schema.Struct({ action: Schema.Literal("stop"), id: PlantedRunId }),
  /** Asks the Maestro for tests that would catch these. */
  Schema.Struct({
    action: Schema.Literal("cover"),
    id: PlantedRunId,
    defectIds: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(PLANTED_DEFECTS_MAX)),
  }),
  Schema.Struct({ action: Schema.Literal("dismiss"), id: PlantedRunId }),
]);
export type PlantedActInput = typeof PlantedActInput.Type;

/** Starts the id of the message that asks the Maestro for tests, so guests are not shown it. */
export const PLANTED_COVER_MESSAGE_PREFIX = "message:planted-cover:";
/** Heads that message. Clients match it to show it in the user's language. */
export const PLANTED_COVER_SUMMARY = "Your request for tests";
