import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ProjectCodeCommit,
  ProjectCodeCommitsInput,
  ProjectCodeCommitsResult,
  ProjectCodeWorktree,
} from "@t3tools/contracts/projectCode";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedProjectKey, scopeProjectRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
import { resolveTeammateState, type TeammateState } from "./teammates.ts";
import { resolveThreadActivityTimestamp } from "./threadSort.ts";
import { resolveThreadListRowStatus } from "./threadStatus.ts";

export function createProjectCodeEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  // Every visit asks again, and an open page keeps what it shows.
  const options = { staleTimeMs: 0, idleTtlMs: 30_000 };
  return {
    overview: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...options,
      label: "environment-data:project-code:overview",
      tag: WS_METHODS.projectCodeOverview,
    }),
    commits: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...options,
      label: "environment-data:project-code:commits",
      tag: WS_METHODS.projectCodeCommits,
    }),
    worktrees: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...options,
      label: "environment-data:project-code:worktrees",
      tag: WS_METHODS.projectCodeWorktrees,
    }),
  };
}

interface CodeProject {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly isScratch?: boolean | undefined;
  readonly archivedAt?: string | null | undefined;
}

export const codeProjectKey = (project: Pick<CodeProject, "environmentId" | "id">): string =>
  scopedProjectKey(scopeProjectRef(project.environmentId, project.id));

/** Conversations outside projects have a folder too, but it is not one the user works in. */
export const isCodeProject = (project: CodeProject): boolean =>
  project.isScratch !== true && project.archivedAt == null;

/**
 * The project the Code page opens on: what the sidebar is narrowed to, the open thread's, the last
 * one seen, or the first. Keys are those of `codeProjectKey`.
 */
export function pickCodeProject<P extends CodeProject>(input: {
  readonly projects: ReadonlyArray<P>;
  /** Null when the sidebar shows all projects. */
  readonly chosen: ReadonlySet<string> | null;
  readonly openThread: string | null;
  readonly lastSeen: string | null;
  readonly canRead: (environmentId: EnvironmentId) => boolean;
}): P | null {
  const projects = input.projects.filter(isCodeProject);
  const find = (key: string | null, among: ReadonlyArray<P>) =>
    key === null ? undefined : among.find((project) => codeProjectKey(project) === key);
  const chosen = projects.filter((project) => input.chosen?.has(codeProjectKey(project)) === true);
  return (
    find(input.openThread, chosen) ??
    chosen[0] ??
    find(input.openThread, projects) ??
    find(input.lastSeen, projects) ??
    projects.find(({ environmentId }) => input.canRead(environmentId)) ??
    projects[0] ??
    null
  );
}

/**
 * The first pages of the history as one list. Each page is asked for with the cursor of the one
 * before it, so after new commits the later pages follow the new first one: none repeats or is
 * skipped. It stops at the first page that has not arrived.
 */
export function joinCommitPages<E>(
  projectId: ProjectId,
  pageCount: number,
  read: (input: ProjectCodeCommitsInput) => AsyncResult.AsyncResult<ProjectCodeCommitsResult, E>,
): {
  readonly commits: ReadonlyArray<ProjectCodeCommit>;
  /** Null at the end of the history. */
  readonly nextCursor: string | null;
  readonly isComplete: boolean;
  /** The page that could not be read, to ask for it again. */
  readonly failed: ProjectCodeCommitsInput | null;
} {
  const commits: ProjectCodeCommit[] = [];
  let input: ProjectCodeCommitsInput = { projectId };
  let nextCursor: string | null = null;
  for (let page = 0; page < pageCount; page += 1) {
    const result = read(input);
    const data = AsyncResult.getOrElse(result, () => null);
    if (data === null) {
      return {
        commits,
        nextCursor,
        isComplete: false,
        failed: result._tag === "Failure" ? input : null,
      };
    }
    commits.push(...data.commits);
    nextCursor = data.nextCursor;
    if (data.nextCursor === null) break;
    input = { projectId, cursor: data.nextCursor };
  }
  return { commits, nextCursor, isComplete: true, failed: null };
}

export interface CodeWorktreePerson {
  readonly name: string;
  readonly face: string;
  readonly color: string;
}

interface CodeWorktreeThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly state: TeammateState;
  readonly person: CodeWorktreePerson | null;
}

export interface CodeWorktreeRow {
  readonly worktree: ProjectCodeWorktree;
  /** Those that wait for the user first, then the newest. */
  readonly threads: ReadonlyArray<CodeWorktreeThread>;
  readonly threadCount: number;
  readonly state: TeammateState;
}

const PROJECT_FOLDER_THREADS = 20;

const activityOf = (thread: EnvironmentThreadShell) =>
  Date.parse(resolveThreadActivityTimestamp(thread) ?? "") || 0;

/** The open threads that work in the project's own folder, newest first. */
const threadsInProjectFolder = (
  projectId: ProjectId,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> =>
  threads
    .filter(
      (thread) =>
        thread.projectId === projectId &&
        thread.worktreePath === null &&
        thread.archivedAt === null &&
        thread.settledOverride !== "settled" &&
        thread.lineage.relationshipToParent === null,
    )
    .sort((left, right) => activityOf(right) - activityOf(left));

function rowRank({ worktree, state }: CodeWorktreeRow): number {
  if (worktree.isProjectFolder) return 0;
  if (!worktree.exists) return 5;
  if (state === "waiting") return 1;
  if (state === "working") return 2;
  return worktree.changedFiles === 0 ? 4 : 3;
}

/**
 * The project's folders with who works in each. The server knows the threads of a worktree. What a
 * thread is doing now, and who writes in it, are already here.
 */
export function codeWorktreeRows(input: {
  readonly projectId: ProjectId;
  readonly worktrees: ReadonlyArray<ProjectCodeWorktree>;
  /** The environment's threads. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly people: ReadonlyMap<ThreadId, CodeWorktreePerson>;
}): ReadonlyArray<CodeWorktreeRow> {
  const shells = new Map(input.threads.map((thread) => [thread.id, thread]));
  const rows = input.worktrees.map((worktree): CodeWorktreeRow => {
    const own = worktree.isProjectFolder
      ? threadsInProjectFolder(input.projectId, input.threads)
      : [];
    const listed = new Map(
      [...own.slice(0, PROJECT_FOLDER_THREADS), ...worktree.threads].map(({ id, title }) => [
        id,
        title,
      ]),
    );
    const threads = [...listed].map(([id, title]): CodeWorktreeThread => {
      const shell = shells.get(id);
      return {
        id,
        title: shell?.title ?? title,
        state:
          shell === undefined ? "idle" : resolveTeammateState([resolveThreadListRowStatus(shell)]),
        person: input.people.get(id) ?? null,
      };
    });
    const waiting = threads.filter(({ state }) => state === "waiting");
    return {
      worktree,
      threads: [...waiting, ...threads.filter(({ state }) => state !== "waiting")],
      threadCount: worktree.threadCount + own.length,
      state:
        (["waiting", "working", "failed", "limited", "offline"] as const).find((state) =>
          threads.some((thread) => thread.state === state),
        ) ?? "idle",
    };
  });
  return rows.sort((left, right) => rowRank(left) - rowRank(right));
}
