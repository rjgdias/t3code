import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { SecondBrainFolderState } from "./secondBrain.ts";

/** Notes one list of a preview or a state names. Its total counts the rest. */
export const NOTE_SYNC_LIST_LIMIT = 100;

const ItemId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));

/** Who can read the repository. "unknown" for a host T3 Code cannot ask. */
export const NoteRepositoryVisibility = Schema.Literals(["private", "public", "unknown"]);
export type NoteRepositoryVisibility = typeof NoteRepositoryVisibility.Type;

/** What keeps notes from being synced now. Each is tried again by itself. */
export const NoteSyncProblem = Schema.Literals([
  "offline",
  "sign-in",
  /** The machine does not know the SSH host yet. */
  "host-key",
  /** The account can read the repository, but not change it. */
  "no-access",
  "not-found",
  "git-missing",
  /** The notes folder is missing or cannot be read. */
  "folder",
  /** Another git program stopped halfway through joining changes in the notes folder. */
  "folder-busy",
  /** The repository lost all its notes or its branch, so nothing here is deleted for it. */
  "repository-emptied",
  "failed",
]);
export type NoteSyncProblem = typeof NoteSyncProblem.Type;

export const NoteSyncSkipReason = Schema.Literals([
  "too-large",
  "not-text",
  /** Windows cannot hold a file with this name. */
  "name",
  /** Another file has the same name but for letter case or accents. */
  "same-name",
  "ignored",
  "unreadable",
  "not-written",
]);
export type NoteSyncSkipReason = typeof NoteSyncSkipReason.Type;

export const NoteSyncSkipped = Schema.Struct({ path: Schema.String, reason: NoteSyncSkipReason });
export type NoteSyncSkipped = typeof NoteSyncSkipped.Type;

/** A note kept on this machine because it looks like it holds a password or key. */
export const NoteSyncWithheld = Schema.Struct({
  id: ItemId,
  /** Null when the path itself looks like it holds one. */
  path: Schema.NullOr(Schema.String),
  /** The folder it is in, or empty for the notes folder or one that cannot be named either. */
  folder: Schema.String,
});
export type NoteSyncWithheld = typeof NoteSyncWithheld.Type;

/** Both versions of a note that two computers changed in the same place. */
export const NoteSyncConflict = Schema.Struct({
  id: ItemId,
  /** Holds the repository's version. */
  path: Schema.String,
  /** Holds this computer's version. */
  copy: Schema.String,
  at: IsoDateTime,
});
export type NoteSyncConflict = typeof NoteSyncConflict.Type;

export const NoteSyncLink = Schema.Struct({
  /** Never holds a password or token. */
  address: Schema.String,
  webUrl: Schema.NullOr(Schema.String),
  visibility: NoteRepositoryVisibility,
  /** Off keeps the notes and the repository, and remembers where they went. */
  enabled: Schema.Boolean,
  lastSyncedAt: Schema.NullOr(IsoDateTime),
});
export type NoteSyncLink = typeof NoteSyncLink.Type;

export const NoteSyncState = Schema.Struct({
  directory: Schema.String,
  folderState: SecondBrainFolderState,
  link: Schema.NullOr(NoteSyncLink),
  syncing: Schema.Boolean,
  problem: Schema.NullOr(NoteSyncProblem),
  retryAt: Schema.NullOr(IsoDateTime),
  /** Notes changed here that the repository does not have yet, without those held back. */
  pending: NonNegativeInt,
  conflicts: Schema.Array(NoteSyncConflict),
  withheld: Schema.Array(NoteSyncWithheld),
  withheldTotal: NonNegativeInt,
  skipped: Schema.Array(NoteSyncSkipped),
  skippedTotal: NonNegativeInt,
  /** Every note was gone from the folder at once, so they were brought back. */
  restored: Schema.Boolean,
  /** The repository an unlinked notes folder already belongs to, such as a vault's. */
  detected: Schema.NullOr(Schema.String),
});
export type NoteSyncState = typeof NoteSyncState.Type;

export const NoteRepository = Schema.Struct({
  /** `owner/name` */
  name: Schema.String,
  address: Schema.String,
  visibility: NoteRepositoryVisibility,
});
export type NoteRepository = typeof NoteRepository.Type;

export const NoteSyncRepositoriesResult = Schema.Struct({
  repositories: Schema.Array(NoteRepository),
});
export type NoteSyncRepositoriesResult = typeof NoteSyncRepositoriesResult.Type;

export const NoteSyncPreviewInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create"),
    /** A repository name, or `owner/name`. It is always created private. */
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  }),
  Schema.Struct({
    kind: Schema.Literal("existing"),
    address: TrimmedString.check(Schema.isMaxLength(2048)),
  }),
]);
export type NoteSyncPreviewInput = typeof NoteSyncPreviewInput.Type;

/** What linking would do. Nothing changed yet, here or in the repository. */
export const NoteSyncPreview = Schema.Struct({
  id: ItemId,
  kind: Schema.Literals(["create", "existing"]),
  /** The name to create, or the address without a login. */
  repository: Schema.String,
  visibility: NoteRepositoryVisibility,
  directory: Schema.String,
  here: NonNegativeInt,
  there: NonNegativeInt,
  same: NonNegativeInt,
  /** The same name with a different text, where both versions are kept. */
  different: NonNegativeInt,
  /** The same name with a different text, where what changed on each side is joined. */
  joined: NonNegativeInt,
  withheld: Schema.Array(NoteSyncWithheld),
  withheldTotal: NonNegativeInt,
  skipped: Schema.Array(NoteSyncSkipped),
  skippedTotal: NonNegativeInt,
});
export type NoteSyncPreview = typeof NoteSyncPreview.Type;

export const NoteSyncConnectInput = Schema.Struct({
  previewId: ItemId,
  /** Withheld notes the user chose to send. */
  released: Schema.Array(ItemId).check(Schema.isMaxLength(NOTE_SYNC_LIST_LIMIT)),
  /** The user read that others can or might read the notes. */
  acceptsVisibility: Schema.Boolean,
});
export type NoteSyncConnectInput = typeof NoteSyncConnectInput.Type;

export const NoteSyncNowInput = Schema.Struct({
  /** Skips it when the notes were synced a moment ago. */
  ifStale: Schema.optionalKey(Schema.Boolean),
});
export type NoteSyncNowInput = typeof NoteSyncNowInput.Type;

export const NoteSyncReleaseInput = Schema.Struct({
  ids: Schema.Array(ItemId).check(Schema.isMaxLength(NOTE_SYNC_LIST_LIMIT)),
});
export type NoteSyncReleaseInput = typeof NoteSyncReleaseInput.Type;

export const NoteSyncDismissInput = Schema.Struct({ id: ItemId });
export type NoteSyncDismissInput = typeof NoteSyncDismissInput.Type;

export const NoteSyncErrorReason = Schema.Literals([
  ...NoteSyncProblem.literals,
  "folder-in-repository",
  "folder-is-worktree",
  "folder-is-project",
  "address-invalid",
  "address-has-login",
  "repository-is-project",
  "repository-is-code",
  "repository-unsupported",
  "preview-expired",
  "needs-confirmation",
  "create-failed",
  "accounts-unavailable",
]);
export type NoteSyncErrorReason = typeof NoteSyncErrorReason.Type;

/** Names what went wrong and never the address, which can hold a login the user pasted. */
export class NoteSyncError extends Schema.TaggedError<NoteSyncError>()("NoteSyncError", {
  reason: NoteSyncErrorReason,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `The notes could not be synced (${this.reason}).`;
  }
}
