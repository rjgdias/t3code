import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

export const SECOND_BRAIN_NOTE_MAX_BYTES = 1024 * 1024;
export const SECOND_BRAIN_LIST_PAGE_SIZE = 200;
export const SECOND_BRAIN_SEARCH_LIMIT = 50;
export const SECOND_BRAIN_BACKLINK_LIMIT = 100;
export const SECOND_BRAIN_PENDING_SUGGESTION_LIMIT = 200;
const PATH_MAX_LENGTH = 1024;

/** A note's path inside the notes folder, with `/` separators. The server validates it. */
const NotePath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(PATH_MAX_LENGTH));
const NoteContents = Schema.String.check(Schema.isMaxLength(SECOND_BRAIN_NOTE_MAX_BYTES));
const Revision = Schema.String.check(Schema.isMaxLength(128));
const ItemId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));

export const SecondBrainFolderState = Schema.Literals([
  "ready",
  /** The default folder, which the first note creates. */
  "not-created",
  "missing",
  "unreadable",
  "refused",
]);
export type SecondBrainFolderState = typeof SecondBrainFolderState.Type;

export const SecondBrainStatus = Schema.Struct({
  directory: Schema.String,
  isDefault: Schema.Boolean,
  state: SecondBrainFolderState,
});
export type SecondBrainStatus = typeof SecondBrainStatus.Type;

export const SecondBrainEmptyInput = Schema.Struct({});

export const SecondBrainSetFolderInput = Schema.Struct({
  /** Empty restores the default folder. */
  directory: TrimmedString.check(Schema.isMaxLength(4096)),
  create: Schema.optionalKey(Schema.Boolean),
});
export type SecondBrainSetFolderInput = typeof SecondBrainSetFolderInput.Type;

export const SecondBrainNoteRef = Schema.Struct({ path: Schema.String, title: Schema.String });
export type SecondBrainNoteRef = typeof SecondBrainNoteRef.Type;

export const SecondBrainListInput = Schema.Struct({
  /** Empty for the notes folder itself. */
  folder: Schema.String.check(Schema.isMaxLength(PATH_MAX_LENGTH)),
  offset: NonNegativeInt,
});
export type SecondBrainListInput = typeof SecondBrainListInput.Type;

export const SecondBrainListEntry = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("folder"), path: Schema.String, name: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("note"), path: Schema.String, title: Schema.String }),
]);
export type SecondBrainListEntry = typeof SecondBrainListEntry.Type;

export const SecondBrainListResult = Schema.Struct({
  folder: Schema.String,
  entries: Schema.Array(SecondBrainListEntry),
  total: NonNegativeInt,
});
export type SecondBrainListResult = typeof SecondBrainListResult.Type;

export const SecondBrainSearchInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(200)),
});
export type SecondBrainSearchInput = typeof SecondBrainSearchInput.Type;

export const SecondBrainSearchMatch = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  excerpt: Schema.optionalKey(Schema.String),
});
export type SecondBrainSearchMatch = typeof SecondBrainSearchMatch.Type;

export const SecondBrainSearchResult = Schema.Struct({
  matches: Schema.Array(SecondBrainSearchMatch),
  /** More notes matched than are returned. */
  truncated: Schema.Boolean,
  /** Some notes could not be read in time, so a missing match proves nothing. */
  partial: Schema.Boolean,
});
export type SecondBrainSearchResult = typeof SecondBrainSearchResult.Type;

export const SecondBrainReadInput = Schema.Struct({ path: NotePath });
export type SecondBrainReadInput = typeof SecondBrainReadInput.Type;

export const SecondBrainNote = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  contents: Schema.String,
  /** Names the text on disk. A write carries it back, so a newer edit is never replaced unseen. */
  revision: Schema.String,
  /** Each `[[target]]` as written, and the note it opens; null when there is none. */
  links: Schema.Array(Schema.Struct({ target: Schema.String, path: Schema.NullOr(Schema.String) })),
  backlinks: Schema.Array(SecondBrainNoteRef),
  backlinkCount: NonNegativeInt,
  /** Some notes were not read yet, so there can be more backlinks. */
  backlinksPartial: Schema.Boolean,
});
export type SecondBrainNote = typeof SecondBrainNote.Type;

export const SecondBrainWriteResult = Schema.Struct({
  path: Schema.String,
  revision: Schema.String,
});
export type SecondBrainWriteResult = typeof SecondBrainWriteResult.Type;

export const SecondBrainCreateInput = Schema.Struct({ path: NotePath, contents: NoteContents });
export type SecondBrainCreateInput = typeof SecondBrainCreateInput.Type;

export const SecondBrainSaveInput = Schema.Struct({
  path: NotePath,
  contents: NoteContents,
  revision: Revision,
});
export type SecondBrainSaveInput = typeof SecondBrainSaveInput.Type;

export const SecondBrainRenameInput = Schema.Struct({
  path: NotePath,
  newPath: NotePath,
  revision: Revision,
});
export type SecondBrainRenameInput = typeof SecondBrainRenameInput.Type;

export const SecondBrainDeleteInput = Schema.Struct({ path: NotePath, revision: Revision });
export type SecondBrainDeleteInput = typeof SecondBrainDeleteInput.Type;

export const SecondBrainTrashItem = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  deletedAt: IsoDateTime,
});
export type SecondBrainTrashItem = typeof SecondBrainTrashItem.Type;

export const SecondBrainTrashResult = Schema.Struct({
  /** Latest deleted first. */
  items: Schema.Array(SecondBrainTrashItem),
  /** Whether older notes in the trash were left out. */
  truncated: Schema.Boolean,
});
export type SecondBrainTrashResult = typeof SecondBrainTrashResult.Type;

export const SecondBrainRestoreInput = Schema.Struct({
  id: ItemId,
  /** Where to put the note back; its old path when absent. */
  path: Schema.optionalKey(NotePath),
});
export type SecondBrainRestoreInput = typeof SecondBrainRestoreInput.Type;

export const SecondBrainSuggestion = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["create", "change"]),
  path: Schema.String,
  reason: Schema.String,
  threadId: ThreadId,
  /** The thread's title when it made the suggestion. */
  threadTitle: Schema.String,
  createdAt: IsoDateTime,
});
export type SecondBrainSuggestion = typeof SecondBrainSuggestion.Type;

export const SecondBrainSuggestionsResult = Schema.Struct({
  suggestions: Schema.Array(SecondBrainSuggestion),
});
export type SecondBrainSuggestionsResult = typeof SecondBrainSuggestionsResult.Type;

export const SecondBrainSuggestionInput = Schema.Struct({ id: ItemId });
export type SecondBrainSuggestionInput = typeof SecondBrainSuggestionInput.Type;

export const SecondBrainSuggestionDetail = Schema.Struct({
  suggestion: SecondBrainSuggestion,
  proposed: Schema.String,
  /** The note as it is now; null when there is no file at the path. */
  current: Schema.NullOr(Schema.Struct({ contents: Schema.String, revision: Schema.String })),
  /** The note is no longer what the agent based the suggestion on. */
  changedSince: Schema.Boolean,
});
export type SecondBrainSuggestionDetail = typeof SecondBrainSuggestionDetail.Type;

export const SecondBrainApproveInput = Schema.Struct({
  id: ItemId,
  /** The note the user compared the suggestion with; null when they saw no file. */
  revision: Schema.NullOr(Revision),
  /** What to write when the user edited the suggestion. */
  contents: Schema.optionalKey(NoteContents),
});
export type SecondBrainApproveInput = typeof SecondBrainApproveInput.Type;

export const SecondBrainActivity = Schema.Struct({
  /** Changes whenever notes or suggestions do. */
  generation: NonNegativeInt,
  pendingSuggestions: NonNegativeInt,
});
export type SecondBrainActivity = typeof SecondBrainActivity.Type;

export class SecondBrainFolderUnavailableError extends Schema.TaggedError<SecondBrainFolderUnavailableError>()(
  "SecondBrainFolderUnavailableError",
  { directory: Schema.String, state: Schema.Literals(["missing", "unreadable", "refused"]) },
) {
  override get message(): string {
    return `The notes folder cannot be used (${this.state}).`;
  }
}

export class SecondBrainPathInvalidError extends Schema.TaggedError<SecondBrainPathInvalidError>()(
  "SecondBrainPathInvalidError",
  { path: Schema.String },
) {
  override get message(): string {
    return "The path is not a Markdown note inside the notes folder.";
  }
}

export class SecondBrainNoteNotFoundError extends Schema.TaggedError<SecondBrainNoteNotFoundError>()(
  "SecondBrainNoteNotFoundError",
  { path: Schema.String },
) {
  override get message(): string {
    return "There is no note at this path.";
  }
}

export class SecondBrainNoteExistsError extends Schema.TaggedError<SecondBrainNoteExistsError>()(
  "SecondBrainNoteExistsError",
  { path: Schema.String },
) {
  override get message(): string {
    return "A file already exists at this path.";
  }
}

export class SecondBrainNoteChangedError extends Schema.TaggedError<SecondBrainNoteChangedError>()(
  "SecondBrainNoteChangedError",
  { path: Schema.String, currentRevision: Schema.NullOr(Schema.String) },
) {
  override get message(): string {
    return "The note changed since it was read. Nothing was written.";
  }
}

export class SecondBrainNoteUnsupportedError extends Schema.TaggedError<SecondBrainNoteUnsupportedError>()(
  "SecondBrainNoteUnsupportedError",
  { path: Schema.String, problem: Schema.Literals(["too-large", "not-text"]) },
) {
  override get message(): string {
    return this.problem === "too-large"
      ? "The note is larger than 1 MB."
      : "The file is not UTF-8 text.";
  }
}

export class SecondBrainSuggestionNotFoundError extends Schema.TaggedError<SecondBrainSuggestionNotFoundError>()(
  "SecondBrainSuggestionNotFoundError",
  { id: Schema.String },
) {
  override get message(): string {
    return "This suggestion was already answered or does not exist.";
  }
}

export class SecondBrainSuggestionLimitError extends Schema.TaggedError<SecondBrainSuggestionLimitError>()(
  "SecondBrainSuggestionLimitError",
  { limit: NonNegativeInt },
) {
  override get message(): string {
    return `${this.limit} suggestions already wait for the user. Nothing was suggested.`;
  }
}

export class SecondBrainOperationError extends Schema.TaggedError<SecondBrainOperationError>()(
  "SecondBrainOperationError",
  {
    operation: TrimmedNonEmptyString,
    path: Schema.optionalKey(Schema.String),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return `The Second Brain could not ${this.operation}.`;
  }
}

export const SecondBrainError = Schema.Union([
  SecondBrainFolderUnavailableError,
  SecondBrainPathInvalidError,
  SecondBrainNoteNotFoundError,
  SecondBrainNoteExistsError,
  SecondBrainNoteChangedError,
  SecondBrainNoteUnsupportedError,
  SecondBrainSuggestionNotFoundError,
  SecondBrainSuggestionLimitError,
  SecondBrainOperationError,
]);
export type SecondBrainError = typeof SecondBrainError.Type;
