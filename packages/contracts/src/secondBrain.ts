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
export const SECOND_BRAIN_TAG_LIMIT = 2_000;
/** Past these, the graph keeps the notes with the most links. */
export const SECOND_BRAIN_GRAPH_NOTE_LIMIT = 10_000;
export const SECOND_BRAIN_GRAPH_LINK_LIMIT = 40_000;
export const SECOND_BRAIN_LINK_UPDATE_LIMIT = 1_000;
/** Notes one `relink` request may change. */
export const SECOND_BRAIN_RELINK_BATCH_SIZE = 50;
const PATH_MAX_LENGTH = 1024;
/** Holds a folder of notes per teammate. A plain folder, so it reads the same in Obsidian. */
export const TEAMMATE_MEMORY_ROOT = "Colegas";
/** Inside a teammate's folder: notes it is no longer given. */
export const TEAMMATE_MEMORY_ARCHIVE = "Arquivadas";

/** A note's path inside the notes folder, with `/` separators. The server validates it. */
const NotePath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(PATH_MAX_LENGTH));
const NoteContents = Schema.String.check(Schema.isMaxLength(SECOND_BRAIN_NOTE_MAX_BYTES));
const Revision = Schema.String.check(Schema.isMaxLength(128));
const TagName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));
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
  /** Lists the notes with this tag, or one nested in it, from every folder instead. */
  tag: Schema.optionalKey(TagName),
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

/** The user's own search, which agents do not get the extra fields of. */
export const SecondBrainFindInput = Schema.Struct({
  ...SecondBrainSearchInput.fields,
  tag: Schema.optionalKey(TagName),
});
export type SecondBrainFindInput = typeof SecondBrainFindInput.Type;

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

export const SecondBrainTagsResult = Schema.Struct({
  /** Most used first. A note with `trip/lisbon` counts for `trip` too, when that tag exists. */
  tags: Schema.Array(Schema.Struct({ name: Schema.String, count: NonNegativeInt })),
  partial: Schema.Boolean,
});
export type SecondBrainTagsResult = typeof SecondBrainTagsResult.Type;

/** Columns instead of objects: a graph of 5,000 notes stays a few hundred kilobytes. */
export const SecondBrainGraph = Schema.Struct({
  paths: Schema.Array(Schema.String),
  /** By note; null when the title is the file's name. */
  titles: Schema.Array(Schema.NullOr(Schema.String)),
  /** Linked notes that do not exist, as the links name them. */
  missing: Schema.Array(Schema.String),
  /** Pairs of source and target. From `paths.length` on, an index is one of `missing`. */
  links: Schema.Array(NonNegativeInt),
  tags: Schema.Array(Schema.String),
  /** Pairs of a note and one of its `tags`. */
  noteTags: Schema.Array(NonNegativeInt),
  /** Some notes were not read yet, so there can be more links. */
  partial: Schema.Boolean,
  /** The folder holds more than the graph shows. */
  truncated: Schema.Boolean,
});
export type SecondBrainGraph = typeof SecondBrainGraph.Type;

export const SecondBrainGraphInput = Schema.Struct({
  /** The revision the client already has. */
  known: Schema.NullOr(Revision),
});
export type SecondBrainGraphInput = typeof SecondBrainGraphInput.Type;

export const SecondBrainGraphResult = Schema.Struct({
  revision: Schema.String,
  /** Null when `known` is still current. */
  graph: Schema.NullOr(SecondBrainGraph),
});
export type SecondBrainGraphResult = typeof SecondBrainGraphResult.Type;

/** Asks before or after the rename itself, so an update that stopped halfway can go on. */
export const SecondBrainLinkUpdatesInput = Schema.Struct({ from: NotePath, to: NotePath });
export type SecondBrainLinkUpdatesInput = typeof SecondBrainLinkUpdatesInput.Type;

export const SecondBrainLinkUpdate = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  revision: Schema.String,
  /** How many of its links would change. */
  links: NonNegativeInt,
  /** Its frontmatter cannot hold the new name, so the note stays as it is. */
  blocked: Schema.Boolean,
});
export type SecondBrainLinkUpdate = typeof SecondBrainLinkUpdate.Type;

export const SecondBrainLinkUpdatesResult = Schema.Struct({
  notes: Schema.Array(SecondBrainLinkUpdate),
  /** Notes with links to update, which can be more than `notes` holds. */
  total: NonNegativeInt,
  partial: Schema.Boolean,
  /** False when no `[[link]]` can hold the new name, as with `C#`. */
  linkable: Schema.Boolean,
});
export type SecondBrainLinkUpdatesResult = typeof SecondBrainLinkUpdatesResult.Type;

export const SecondBrainRelinkInput = Schema.Struct({
  from: NotePath,
  to: NotePath,
  notes: Schema.Array(Schema.Struct({ path: NotePath, revision: Revision })).check(
    Schema.isMaxLength(SECOND_BRAIN_RELINK_BATCH_SIZE),
  ),
});
export type SecondBrainRelinkInput = typeof SecondBrainRelinkInput.Type;

export const SecondBrainRelinkResult = Schema.Struct({
  updated: NonNegativeInt,
  failed: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      reason: Schema.Literals(["changed", "missing", "unsupported", "frontmatter", "failed"]),
    }),
  ),
});
export type SecondBrainRelinkResult = typeof SecondBrainRelinkResult.Type;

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

/** Where a suggestion's text comes from, as the agent says. T3 Code cannot check it. */
export const SecondBrainSuggestionSource = Schema.Struct({
  /** `user`: the user said it. `work`: found while working. `external`: read somewhere else. */
  kind: Schema.Literals(["user", "work", "external"]),
  detail: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export type SecondBrainSuggestionSource = typeof SecondBrainSuggestionSource.Type;

export const SecondBrainSuggestion = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["create", "change"]),
  /** Approving moves the note to the archive beside it, and its text stays as it is. */
  archives: Schema.optionalKey(Schema.Boolean),
  source: Schema.optionalKey(SecondBrainSuggestionSource),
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
  /** A text here looked like it holds a password or key, and is sent as an empty one instead. */
  withheld: Schema.optionalKey(Schema.Boolean),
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

/** Never says what was found: the message can end up in a log or in front of an agent. */
export class SecondBrainSecretRefusedError extends Schema.TaggedError<SecondBrainSecretRefusedError>()(
  "SecondBrainSecretRefusedError",
  {},
) {
  override get message(): string {
    return "The text looks like it holds a password, key or token, which notes that agents are given must not keep. Nothing was saved.";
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
  SecondBrainSecretRefusedError,
  SecondBrainOperationError,
]);
export type SecondBrainError = typeof SecondBrainError.Type;
