import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, ThreadId } from "./baseSchemas.ts";

export const PROJECT_CODE_COMMITS_PAGE_SIZE = 50;
export const PROJECT_CODE_WORKTREE_LIMIT = 50;

/** Every read names the project. The server finds its folder, so no client sends one. */
const ProjectCodeInput = Schema.Struct({ projectId: ProjectId });

export const ProjectCodeOverviewInput = ProjectCodeInput;
export type ProjectCodeOverviewInput = typeof ProjectCodeOverviewInput.Type;

export const ProjectCodeUpstream = Schema.Struct({
  /** Its short name, such as `origin/main`. */
  name: Schema.String,
  ahead: NonNegativeInt,
  behind: NonNegativeInt,
});
export type ProjectCodeUpstream = typeof ProjectCodeUpstream.Type;

export const ProjectCodeOverview = Schema.Union([
  Schema.TaggedStruct("missing-folder", { workspaceRoot: Schema.String }),
  Schema.TaggedStruct("no-git", { workspaceRoot: Schema.String }),
  Schema.TaggedStruct("ready", {
    workspaceRoot: Schema.String,
    repositoryRoot: Schema.String,
    /** The project is a folder inside the repository, and changes and history cover all of it. */
    isSubfolder: Schema.Boolean,
    /** Null on a detached commit. */
    branch: Schema.NullOr(Schema.String),
    /** Null before the first commit. */
    headSha: Schema.NullOr(Schema.String),
    /** Counted against what this machine last fetched. Null when the branch follows none. */
    upstream: Schema.NullOr(ProjectCodeUpstream),
    /** The clone left contents on the remote, so an old change can be out of reach here. */
    isPartialClone: Schema.Boolean,
  }),
]);
export type ProjectCodeOverview = typeof ProjectCodeOverview.Type;

/** The commit the first page started from and how many came before this one. */
const ProjectCodeCommitsCursor = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64}):[0-9]{1,6}$/),
);

export const ProjectCodeCommitsInput = Schema.Struct({
  projectId: ProjectId,
  cursor: Schema.optionalKey(ProjectCodeCommitsCursor),
});
export type ProjectCodeCommitsInput = typeof ProjectCodeCommitsInput.Type;

export const ProjectCodeCommit = Schema.Struct({
  sha: Schema.String,
  subject: Schema.String,
  author: Schema.String,
  committedAt: Schema.String,
  isMerge: Schema.Boolean,
});
export type ProjectCodeCommit = typeof ProjectCodeCommit.Type;

export const ProjectCodeCommitsResult = Schema.Struct({
  commits: Schema.Array(ProjectCodeCommit),
  nextCursor: Schema.NullOr(ProjectCodeCommitsCursor),
});
export type ProjectCodeCommitsResult = typeof ProjectCodeCommitsResult.Type;

export const ProjectCodeWorktreesInput = ProjectCodeInput;
export type ProjectCodeWorktreesInput = typeof ProjectCodeWorktreesInput.Type;

export const ProjectCodeWorktree = Schema.Struct({
  path: Schema.String,
  /** Null on a detached commit. */
  branch: Schema.NullOr(Schema.String),
  /** The checkout the project's own folder is in. */
  isProjectFolder: Schema.Boolean,
  exists: Schema.Boolean,
  /** Null when they could not be counted. */
  changedFiles: Schema.NullOr(NonNegativeInt),
  /** Whether the server shows this folder's changes, as `review.getDiffPreview` decides it. */
  canReadChanges: Schema.Boolean,
  /** The newest threads that work here, and how many there are in all. */
  threads: Schema.Array(Schema.Struct({ id: ThreadId, title: Schema.String })),
  threadCount: NonNegativeInt,
});
export type ProjectCodeWorktree = typeof ProjectCodeWorktree.Type;

export const ProjectCodeWorktreesResult = Schema.Struct({
  worktrees: Schema.Array(ProjectCodeWorktree),
  truncated: Schema.Boolean,
});
export type ProjectCodeWorktreesResult = typeof ProjectCodeWorktreesResult.Type;

export class ProjectCodeError extends Schema.TaggedError<ProjectCodeError>()("ProjectCodeError", {
  projectId: ProjectId,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return "The project's code could not be read.";
  }
}
