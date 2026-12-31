import { type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PROJECT_CODE_COMMITS_PAGE_SIZE,
  PROJECT_CODE_WORKTREE_LIMIT,
  type ProjectCodeCommit,
  type ProjectCodeCommitsInput,
  type ProjectCodeCommitsResult,
  ProjectCodeError,
  type ProjectCodeOverview,
  type ProjectCodeOverviewInput,
  type ProjectCodeWorktree,
  type ProjectCodeWorktreesInput,
  type ProjectCodeWorktreesResult,
} from "@t3tools/contracts/projectCode";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";

const READ_TIMEOUT_MS = 15_000;
const COMMITS_MAX_OUTPUT_BYTES = 512 * 1024;
const COMMITS_MAX_OFFSET = 100_000;
const WORKTREES_MAX_OUTPUT_BYTES = 1024 * 1024;
const WORKTREE_CONCURRENCY = 2;
const WORKTREE_TIMEOUT_MS = 8_000;
/** Counting stops here, and the worktrees left say they were not counted. */
const WORKTREES_TIMEOUT_MS = 20_000;
const WORKTREE_THREADS = 20;

/** Reads what a project's repository holds. Nothing here writes to it or reaches its remote. */
export class ProjectCodeService extends Context.Service<
  ProjectCodeService,
  {
    readonly overview: (
      input: ProjectCodeOverviewInput,
    ) => Effect.Effect<ProjectCodeOverview, ProjectCodeError>;
    readonly commits: (
      input: ProjectCodeCommitsInput,
    ) => Effect.Effect<ProjectCodeCommitsResult, ProjectCodeError>;
    readonly worktrees: (
      input: ProjectCodeWorktreesInput,
    ) => Effect.Effect<ProjectCodeWorktreesResult, ProjectCodeError>;
  }
>()("t3/project/ProjectCodeService") {}

const isProjectCodeError = Schema.is(ProjectCodeError);

interface RegisteredWorktree {
  readonly path: string;
  readonly branch: string | null;
}

/** `git worktree list --porcelain`, with NUL for its line ends. */
function parseWorktrees(stdout: string): ReadonlyArray<RegisteredWorktree> {
  return stdout.split("\0\0").flatMap((record) => {
    const fields = record.split("\0");
    const header = fields.find((field) => field.startsWith("worktree "));
    if (header === undefined || fields.includes("bare")) return [];
    const branch = fields.find((field) => field.startsWith("branch refs/heads/"));
    return [
      {
        path: header.slice("worktree ".length),
        branch: branch?.slice("branch refs/heads/".length) ?? null,
      },
    ];
  });
}

const localRead = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
  { projectId }: { readonly projectId: ProjectId },
) =>
  effect.pipe(
    Effect.provideService(GitVcsDriver.LocalObjectsOnly, true),
    Effect.mapError((cause) =>
      isProjectCodeError(cause) ? cause : new ProjectCodeError({ projectId, cause }),
    ),
  );

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;

  const workspaceRootOf = Effect.fn("ProjectCodeService.workspaceRootOf")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects.get(projectId);
    if (Option.isNone(project)) return yield* new ProjectCodeError({ projectId });
    return project.value.workspaceRoot;
  });

  const isFolder = (target: string) =>
    fileSystem.stat(target).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
  const realPath = (target: string) =>
    fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));

  const readHead = (cwd: string) =>
    git
      .execute({
        operation: "ProjectCodeService.head",
        cwd,
        args: ["rev-parse", "--verify", "--quiet", "HEAD"],
        allowNonZeroExit: true,
        timeoutMs: READ_TIMEOUT_MS,
      })
      .pipe(Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() : null)));

  const readRepositoryRoot = (cwd: string) =>
    git
      .execute({
        operation: "ProjectCodeService.repositoryRoot",
        cwd,
        args: ["rev-parse", "--show-toplevel"],
        timeoutMs: READ_TIMEOUT_MS,
      })
      .pipe(Effect.map(({ stdout }) => path.normalize(stdout.replace(/\r?\n$/, ""))));

  const overview: ProjectCodeService["Service"]["overview"] = Effect.fn(
    "ProjectCodeService.overview",
  )(function* ({ projectId }) {
    const workspaceRoot = yield* workspaceRootOf(projectId);
    if (!(yield* isFolder(workspaceRoot)))
      return { _tag: "missing-folder" as const, workspaceRoot };
    const status = yield* git.statusDetailsRemote(workspaceRoot, {
      refreshUpstream: false,
      includeAheadOfDefault: false,
      // A comparison that fails must not read as "nothing to push".
      requireUpstreamDivergence: true,
    });
    if (!status.isRepo) return { _tag: "no-git" as const, workspaceRoot };
    const [headSha, repositoryRoot, promisor] = yield* Effect.all(
      [
        readHead(workspaceRoot),
        readRepositoryRoot(workspaceRoot),
        git.execute({
          operation: "ProjectCodeService.partialClone",
          cwd: workspaceRoot,
          args: ["config", "--name-only", "--get-regexp", "^remote\\..*\\.promisor$"],
          allowNonZeroExit: true,
          timeoutMs: READ_TIMEOUT_MS,
        }),
      ],
      { concurrency: 3 },
    );
    return {
      _tag: "ready" as const,
      workspaceRoot,
      repositoryRoot,
      isSubfolder:
        normalizeProjectPathForComparison(yield* realPath(workspaceRoot)) !==
        normalizeProjectPathForComparison(yield* realPath(repositoryRoot)),
      branch: status.branch,
      headSha,
      upstream:
        status.upstreamRef === null
          ? null
          : { name: status.upstreamRef, ahead: status.aheadCount, behind: status.behindCount },
      isPartialClone: promisor.exitCode === 0,
    };
  }, localRead);

  const commits: ProjectCodeService["Service"]["commits"] = Effect.fn("ProjectCodeService.commits")(
    function* ({ projectId, cursor }) {
      const cwd = yield* workspaceRootOf(projectId);
      const [cursorHead, cursorOffset] = cursor?.split(":") ?? [];
      const head = cursorHead ?? (yield* readHead(cwd));
      if (head === null) return { commits: [], nextCursor: null };
      const offset = Number(cursorOffset ?? 0);
      if (offset > COMMITS_MAX_OFFSET) return { commits: [], nextCursor: null };
      const { stdout } = yield* git.execute({
        operation: "ProjectCodeService.commits",
        cwd,
        args: [
          "log",
          "-z",
          "--no-color",
          "--no-notes",
          "--no-show-signature",
          "--encoding=UTF-8",
          // Git cuts the texts, so one endless subject cannot fill the page.
          "--format=%H%x00%P%x00%cI%x00%<(120,trunc)%an%x00%<(500,trunc)%s",
          `--max-count=${PROJECT_CODE_COMMITS_PAGE_SIZE + 1}`,
          `--skip=${offset}`,
          head,
          "--",
        ],
        maxOutputBytes: COMMITS_MAX_OUTPUT_BYTES,
        timeoutMs: READ_TIMEOUT_MS,
      });
      const fields = stdout.split("\0");
      const found: Array<ProjectCodeCommit> = [];
      for (let index = 0; index + 4 < fields.length; index += 5) {
        const [sha, parents, committedAt, author, subject] = fields.slice(index, index + 5);
        found.push({
          sha: sha!,
          subject: subject!.trimEnd(),
          author: author!.trimEnd(),
          committedAt: committedAt!,
          isMerge: parents!.includes(" "),
        });
      }
      const page = found.slice(0, PROJECT_CODE_COMMITS_PAGE_SIZE);
      return {
        commits: page,
        nextCursor: found.length > page.length ? `${head}:${offset + page.length}` : null,
      };
    },
    localRead,
  );

  const listWorktrees = Effect.fn("ProjectCodeService.listWorktrees")(function* (cwd: string) {
    const list = (...args: ReadonlyArray<string>) =>
      git.execute({
        operation: "ProjectCodeService.listWorktrees",
        cwd,
        args: ["worktree", "list", "--porcelain", ...args],
        allowNonZeroExit: args.length > 0,
        maxOutputBytes: WORKTREES_MAX_OUTPUT_BYTES,
        timeoutMs: READ_TIMEOUT_MS,
      });
    const { exitCode, stdout } = yield* list("-z");
    // `-z` came with Git 2.36.
    return parseWorktrees(
      exitCode === 0 ? stdout : (yield* list()).stdout.replaceAll(/\r?\n/g, "\0"),
    );
  });

  /** The threads of each worktree by its compared path, newest first, without subagents. */
  const readWorktreeThreads = Effect.fn("ProjectCodeService.readWorktreeThreads")(function* () {
    const rows = yield* sql<{
      readonly id: string;
      readonly title: string;
      readonly worktreePath: string;
    }>`
      SELECT
        thread_id AS "id",
        title,
        CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END AS "worktreePath"
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND archived_at IS NULL
        AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END IS NOT NULL
        AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END IS NOT 'subagent'
      ORDER BY updated_at DESC, thread_id ASC
    `.pipe(NodeSqliteClient.readOnly);
    return Map.groupBy(rows, ({ worktreePath }) => normalizeProjectPathForComparison(worktreePath));
  });

  const worktrees: ProjectCodeService["Service"]["worktrees"] = Effect.fn(
    "ProjectCodeService.worktrees",
  )(function* ({ projectId }) {
    const workspaceRoot = yield* workspaceRootOf(projectId);
    const repositoryRoot = normalizeProjectPathForComparison(
      yield* realPath(yield* readRepositoryRoot(workspaceRoot)),
    );
    const threads = yield* readWorktreeThreads();
    const registered = yield* Effect.forEach(
      yield* listWorktrees(workspaceRoot),
      (worktree) =>
        Effect.gen(function* () {
          const real = yield* realPath(worktree.path);
          const key = normalizeProjectPathForComparison(real);
          const isProjectFolder = key === repositoryRoot;
          return {
            ...worktree,
            // The project's folder can be inside its checkout, and only that folder is its own.
            path: isProjectFolder ? workspaceRoot : path.normalize(worktree.path),
            real: isProjectFolder ? yield* realPath(workspaceRoot) : real,
            isProjectFolder,
            threads:
              threads.get(key) ??
              threads.get(normalizeProjectPathForComparison(worktree.path)) ??
              [],
          };
        }),
      { concurrency: 8 },
    );
    const rank = (worktree: (typeof registered)[number]) =>
      worktree.isProjectFolder ? 0 : worktree.threads.length > 0 ? 1 : 2;
    const listed = registered
      .toSorted((one, other) => rank(one) - rank(other))
      .slice(0, PROJECT_CODE_WORKTREE_LIMIT);
    const deadline = (yield* Clock.currentTimeMillis) + WORKTREES_TIMEOUT_MS;
    const read = yield* Effect.forEach(
      listed,
      (worktree) =>
        Effect.gen(function* () {
          const exists = yield* isFolder(worktree.path);
          const left = deadline - (yield* Clock.currentTimeMillis);
          const changedFiles =
            !exists || left <= 0
              ? null
              : yield* git
                  .statusDetailsLocal(worktree.path, {
                    includeDivergence: false,
                    includeNumstat: false,
                  })
                  .pipe(
                    Effect.map((status) =>
                      status.isRepo ? status.workingTree.files.length : null,
                    ),
                    Effect.timeoutOrElse({
                      duration: Duration.millis(Math.min(WORKTREE_TIMEOUT_MS, left)),
                      orElse: () => Effect.succeed(null),
                    }),
                    // One folder that cannot be read leaves the others readable.
                    Effect.orElseSucceed(() => null),
                  );
          return {
            path: worktree.path,
            branch: worktree.branch,
            isProjectFolder: worktree.isProjectFolder,
            exists,
            changedFiles,
            canReadChanges: exists && (yield* knownWorkspaces.contains(worktree.real)),
            threads: worktree.threads
              .slice(0, WORKTREE_THREADS)
              .map(({ id, title }) => ({ id: ThreadId.make(id), title })),
            threadCount: worktree.threads.length,
          } satisfies ProjectCodeWorktree;
        }),
      { concurrency: WORKTREE_CONCURRENCY },
    );
    return { worktrees: read, truncated: registered.length > listed.length };
  }, localRead);

  return ProjectCodeService.of({ overview, commits, worktrees });
});

export const layer = Layer.effect(ProjectCodeService, make);
