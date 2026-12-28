import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const TeammateId = TrimmedNonEmptyString.pipe(Schema.brand("TeammateId"));
export type TeammateId = typeof TeammateId.Type;

export const MAX_TEAMMATES = 24;
export const MAX_TEAMMATE_THREADS = 200;
export const TEAMMATE_NAME_MAX_LENGTH = 40;
/** In UTF-8 bytes: Codex cuts a context entry at 4,000, and the job shares its entry with fixed text. */
export const TEAMMATE_JOB_MAX_BYTES = 2_600;

const textEncoder = new TextEncoder();
export const teammateJobBytes = (job: string): number => textEncoder.encode(job).length;

const TeammateName = TrimmedNonEmptyString.check(Schema.isMaxLength(TEAMMATE_NAME_MAX_LENGTH));
const TeammateJob = TrimmedNonEmptyString.check(
  Schema.makeFilter(
    (job) =>
      teammateJobBytes(job) <= TEAMMATE_JOB_MAX_BYTES ||
      `Expected at most ${TEAMMATE_JOB_MAX_BYTES} bytes of text.`,
  ),
);

/** A named, lasting agent: one main thread, and the threads that belong to its team. */
export const Teammate = Schema.Struct({
  id: TeammateId,
  name: TeammateName,
  job: TeammateJob,
  /** Free strings, so a face or color a newer client adds does not hide the teammate here. */
  face: TrimmedNonEmptyString,
  color: TrimmedNonEmptyString,
  hidden: Schema.Boolean,
  projectId: ProjectId,
  modelSelection: ModelSelection,
  mainThreadId: ThreadId,
  /** Newest first. */
  teamThreadIds: Schema.Array(ThreadId),
  createdAt: IsoDateTime,
  /** The version an edit is based on. Team changes keep it. */
  updatedAt: IsoDateTime,
});
export type Teammate = typeof Teammate.Type;

/**
 * Why the stored list is not whole. `damaged`: the file could not be parsed, and is copied aside
 * before the next save. `unreadable`: the file exists but could not be read, so saves are refused.
 */
export const TeammateStorageProblem = Schema.Literals(["damaged", "unreadable"]);
export type TeammateStorageProblem = typeof TeammateStorageProblem.Type;

export const TeammateListInput = Schema.Struct({});
export type TeammateListInput = typeof TeammateListInput.Type;

export const TeammateListResult = Schema.Struct({
  teammates: ForwardCompatibleArray(Teammate),
  storageProblem: Schema.optionalKey(TeammateStorageProblem),
});
export type TeammateListResult = typeof TeammateListResult.Type;

export const TeammateSaveInput = Schema.Struct({
  /** Chosen by the client, so a repeated create finds the teammate it already made. */
  id: TeammateId,
  /** The `updatedAt` an edit is based on. Omit to create. */
  expectedUpdatedAt: Schema.optionalKey(IsoDateTime),
  name: TeammateName,
  job: TeammateJob,
  face: TrimmedNonEmptyString,
  color: TrimmedNonEmptyString,
  hidden: Schema.Boolean,
  projectId: ProjectId,
  modelSelection: ModelSelection,
  /** For the main thread of a new teammate. Later changes go through the thread, as for any other. */
  runtimeMode: RuntimeMode,
});
export type TeammateSaveInput = typeof TeammateSaveInput.Type;

export const TeammateSaveResult = Schema.Struct({ teammate: Teammate });
export type TeammateSaveResult = typeof TeammateSaveResult.Type;

export const TeammateDeleteInput = Schema.Struct({ id: TeammateId });
export type TeammateDeleteInput = typeof TeammateDeleteInput.Type;

export const TeammateDeleteResult = Schema.Struct({
  id: TeammateId,
  pausedRoutines: Schema.Int,
});
export type TeammateDeleteResult = typeof TeammateDeleteResult.Type;

export const TeammateSetTeamThreadInput = Schema.Struct({
  threadId: ThreadId,
  /** Null takes the thread out of whichever team has it. */
  teammateId: Schema.NullOr(TeammateId),
});
export type TeammateSetTeamThreadInput = typeof TeammateSetTeamThreadInput.Type;

export const TeammateSetTeamThreadResult = Schema.Struct({
  previousTeammateId: Schema.NullOr(TeammateId),
});
export type TeammateSetTeamThreadResult = typeof TeammateSetTeamThreadResult.Type;

export const TeammateOpenConversationInput = Schema.Struct({ id: TeammateId });
export type TeammateOpenConversationInput = typeof TeammateOpenConversationInput.Type;

export const TeammateOpenConversationResult = Schema.Struct({ threadId: ThreadId });
export type TeammateOpenConversationResult = typeof TeammateOpenConversationResult.Type;

export class TeammateError extends Schema.TaggedError<TeammateError>()("TeammateError", {
  reason: Schema.Literals([
    "not-found",
    "changed-elsewhere",
    "too-many",
    "thread-not-allowed",
    /** The thread refused the change, such as while it is working. `message` says why. */
    "thread-refused",
    "routines",
    "storage",
  ]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
