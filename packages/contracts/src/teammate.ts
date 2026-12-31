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
import { SecondBrainFolderState } from "./secondBrain.ts";

export const TeammateId = TrimmedNonEmptyString.pipe(Schema.brand("TeammateId"));
export type TeammateId = typeof TeammateId.Type;

export const MAX_TEAMMATES = 24;
export const MAX_TEAMMATE_THREADS = 200;
export const TEAMMATE_NAME_MAX_LENGTH = 40;
/** In UTF-8 bytes: Codex cuts a context entry at 4,000, and the job shares its entry with fixed text. */
export const TEAMMATE_JOB_MAX_BYTES = 2_600;

const textEncoder = new TextEncoder();
export const teammateJobBytes = (job: string): number => textEncoder.encode(job).length;
/** What a teammate's approved notes may take of its instructions, in UTF-8 bytes, for the same reason. */
export const TEAMMATE_MEMORY_MAX_BYTES = 2_600;
/** Notes one teammate's memory is read from. More are left out and reported. */
export const TEAMMATE_MEMORY_NOTE_LIMIT = 200;

const TeammateName = TrimmedNonEmptyString.check(Schema.isMaxLength(TEAMMATE_NAME_MAX_LENGTH));
const TeammateJob = TrimmedNonEmptyString.check(
  Schema.makeFilter(
    (job) =>
      teammateJobBytes(job) <= TEAMMATE_JOB_MAX_BYTES ||
      `Expected at most ${TEAMMATE_JOB_MAX_BYTES} bytes of text.`,
  ),
);

/** The place a teammate was given in a code team, so creating the team again finds who is there. */
export const TeammateRole = Schema.Literals([
  "planner",
  "programmer",
  "reviewer",
  "tester",
  "docs",
  /** The second pair for important work: two write, two review without knowing who wrote. */
  "programmer-2",
  "reviewer-2",
  /** Checks and delivers the others' work. It never gets a turn. */
  "gatekeeper",
]);
export type TeammateRole = typeof TeammateRole.Type;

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
  /**
   * Where its notes are inside the notes folder. Set once: a rename keeps it, so open editors, links
   * and waiting suggestions stay valid. The store fills it in for teammates from before it existed.
   */
  memoryFolder: Schema.optionalKey(TrimmedNonEmptyString),
  /** A free string for the same reason as `face`. Unset for a teammate made one by one. */
  role: Schema.optionalKey(TrimmedNonEmptyString),
  /** Leads its project: the Maestro gives them that project's work. At most one per project. */
  leads: Schema.optionalKey(Schema.Boolean),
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
  /** Only when creating: refused while another teammate of the project has this role. */
  role: Schema.optionalKey(TeammateRole),
  /**
   * Only when creating: takes the memory folder of this name with the notes it holds, such as those
   * that came from another computer, unless another teammate here uses it.
   */
  reuseMemory: Schema.optionalKey(Schema.Boolean),
});
export type TeammateSaveInput = typeof TeammateSaveInput.Type;

export const TeammateSaveResult = Schema.Struct({ teammate: Teammate });
export type TeammateSaveResult = typeof TeammateSaveResult.Type;

export const TeammateDeleteInput = Schema.Struct({
  id: TeammateId,
  /**
   * Undoes a creation: deletes the teammate with its empty conversation, and only while neither was
   * edited or used since this version. Otherwise it is refused with `in-use`.
   */
  onlyIfUntouched: Schema.optionalKey(Schema.Struct({ updatedAt: IsoDateTime })),
});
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

export const TeammateSetLeadInput = Schema.Struct({
  projectId: ProjectId,
  /** Takes the place of whoever led the project. Null leaves it without a lead. */
  teammateId: Schema.NullOr(TeammateId),
});
export type TeammateSetLeadInput = typeof TeammateSetLeadInput.Type;

export const TeammateSetLeadResult = Schema.Struct({
  previousTeammateId: Schema.NullOr(TeammateId),
});
export type TeammateSetLeadResult = typeof TeammateSetLeadResult.Type;

export const TeammateOpenConversationInput = Schema.Struct({ id: TeammateId });
export type TeammateOpenConversationInput = typeof TeammateOpenConversationInput.Type;

export const TeammateOpenConversationResult = Schema.Struct({ threadId: ThreadId });
export type TeammateOpenConversationResult = typeof TeammateOpenConversationResult.Type;

export const TeammateMemoryNote = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  excerpt: Schema.String,
  revision: Schema.String,
  updatedAt: IsoDateTime,
  /** Why the teammate is not given this note. Its text is then left out here too. */
  excluded: Schema.optionalKey(Schema.Literals(["secret", "unreadable"])),
});
export type TeammateMemoryNote = typeof TeammateMemoryNote.Type;

export const TeammateMemoryInput = Schema.Struct({ id: TeammateId });
export type TeammateMemoryInput = typeof TeammateMemoryInput.Type;

export const TeammateMemory = Schema.Struct({
  folder: Schema.String,
  folderState: SecondBrainFolderState,
  /** No notes folder was chosen, so the notes go to the one T3 Code keeps. */
  isDefaultFolder: Schema.Boolean,
  /** `index`: the notes are over the limit, so the teammate gets a list of them instead. */
  mode: Schema.Literals(["full", "index"]),
  /** What all notes take together. */
  totalBytes: Schema.Int,
  /** What the teammate is really sent, never more than the limit. */
  sentBytes: Schema.Int,
  limitBytes: Schema.Int,
  active: Schema.Array(TeammateMemoryNote),
  archived: Schema.Array(TeammateMemoryNote),
  /** The folder holds more notes than were read. */
  partial: Schema.Boolean,
});
export type TeammateMemory = typeof TeammateMemory.Type;

export const TeammateSetMemoryArchivedInput = Schema.Struct({
  id: TeammateId,
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  revision: Schema.String.check(Schema.isMaxLength(128)),
  archived: Schema.Boolean,
});
export type TeammateSetMemoryArchivedInput = typeof TeammateSetMemoryArchivedInput.Type;

export class TeammateError extends Schema.TaggedError<TeammateError>()("TeammateError", {
  reason: Schema.Literals([
    "not-found",
    "changed-elsewhere",
    "too-many",
    /** The project's team already has someone in this role. */
    "role-taken",
    /** An undo came too late: the teammate was edited or its conversation used. */
    "in-use",
    "thread-not-allowed",
    /** The thread refused the change, such as while it is working. `message` says why. */
    "thread-refused",
    "routines",
    "storage",
  ]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
