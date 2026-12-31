import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as ProjectCodeService from "./ProjectCodeService.ts";

const projectId = ProjectId.make("project-code");

const testLayer = Effect.fn(function* (
  workspaceRoot: string,
  threadWorktrees: ReadonlyArray<{ path: string; subagent?: boolean }> = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-code-base-" });
  const serverConfig = ServerConfig.layerTest(baseDir, baseDir);
  const seed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      yield* projects.apply({
        aggregateKind: "project",
        aggregateId: projectId,
        sequence: 1,
        eventId: EventId.make("event-project-code"),
        type: "project.created",
        occurredAt: "2026-01-01T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Shop",
          workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      });
      const sql = yield* SqlClient.SqlClient;
      for (const [index, thread] of threadWorktrees.entries()) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json
          ) VALUES (
            ${`thread-${index}`}, ${projectId}, ${`Thread ${index}`}, 'codex', 'full-access', 'default',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
            ${JSON.stringify({
              worktreePath: thread.path,
              lineage: { relationshipToParent: thread.subagent ? "subagent" : null },
            })}
          )
        `;
      }
    }),
  );
  return ProjectCodeService.layer.pipe(
    Layer.provideMerge(KnownWorkspaces.layer),
    Layer.provide(seed),
    Layer.provideMerge(ProjectStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provide(VcsProcess.layer),
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        worktreesDirectory: "",
        previousWorktreesDirectories: [],
      }),
    ),
    Layer.provide(serverConfig),
    Layer.provide(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
});

const git = Effect.fn(function* (cwd: string, ...args: ReadonlyArray<string>) {
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const { stdout } = yield* driver.execute({ operation: "test", cwd, args });
  return stdout.trim();
});

const commit = (cwd: string, subject: string) =>
  git(
    cwd,
    "-c",
    "user.name=Ana",
    "-c",
    "user.email=ana@example.com",
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-m",
    subject,
  );

const makeFolder = Effect.fn(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix }));
});

/** Everything a read could change, index bytes included. */
const snapshot = Effect.fn(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const gitDir = path.join(root, ".git");
  const names = (yield* fs.readDirectory(gitDir, { recursive: true })).toSorted();
  const contents: Array<string> = [];
  for (const name of names) {
    const target = path.join(gitDir, name);
    if ((yield* fs.stat(target)).type !== "File") continue;
    contents.push(`${name}:${Buffer.from(yield* fs.readFile(target)).toString("base64")}`);
  }
  return contents;
});

describe("ProjectCodeService", () => {
  it.effect("pages the history from one commit, whatever is committed meanwhile", () =>
    Effect.gen(function* () {
      const root = yield* makeFolder("t3-code-history-");
      yield* Effect.gen(function* () {
        const code = yield* ProjectCodeService.ProjectCodeService;
        yield* git(root, "init", "-b", "main");
        assert.deepEqual(yield* code.commits({ projectId }), { commits: [], nextCursor: null });
        const unborn = yield* code.overview({ projectId });
        assert.equal(unborn._tag === "ready" ? unborn.headSha : "wrong", null);

        for (let index = 1; index <= 53; index++) yield* commit(root, `change ${index}`);
        const first = yield* code.commits({ projectId });
        assert.lengthOf(first.commits, 50);
        assert.deepInclude(first.commits[0], {
          subject: "change 53",
          author: "Ana",
          isMerge: false,
        });
        yield* commit(root, "s".repeat(5_000));
        const second = yield* code.commits({ projectId, cursor: first.nextCursor! });
        assert.deepEqual(
          second.commits.map(({ subject }) => subject),
          ["change 3", "change 2", "change 1"],
        );
        assert.isNull(second.nextCursor);
        const long = (yield* code.commits({ projectId })).commits[0]!;
        assert.isAtMost(long.subject.length, 500);
      }).pipe(Effect.provide(yield* testLayer(root)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("counts against what was fetched, and changes nothing in the repository", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const origin = yield* makeFolder("t3-code-origin-");
      const root = yield* makeFolder("t3-code-clone-");
      yield* Effect.gen(function* () {
        const code = yield* ProjectCodeService.ProjectCodeService;
        yield* git(origin, "init", "-b", "main");
        yield* commit(origin, "first");
        yield* git(root, "clone", origin, ".");
        yield* commit(root, "local");
        // Only the origin has it, so a read that fetched would count it.
        yield* commit(origin, "remote");
        yield* fs.writeFileString(path.join(root, "new.txt"), "one\n");

        const before = yield* snapshot(root);
        const overview = yield* code.overview({ projectId });
        assert.deepInclude(overview, {
          _tag: "ready",
          branch: "main",
          isSubfolder: false,
          isPartialClone: false,
          upstream: { name: "origin/main", ahead: 1, behind: 0 },
        });
        yield* code.commits({ projectId });
        const { worktrees } = yield* code.worktrees({ projectId });
        assert.equal(worktrees[0]?.changedFiles, 1);
        assert.deepEqual(yield* snapshot(root), before);

        yield* git(root, "checkout", "-b", "alone", "--no-track");
        const alone = yield* code.overview({ projectId });
        assert.equal(alone._tag === "ready" ? alone.upstream : "wrong", null);

        // Someone else's write is under way: the count waits, and the lock stays theirs.
        const lock = path.join(root, ".git", "index.lock");
        yield* fs.writeFileString(lock, "");
        const locked = yield* code.worktrees({ projectId });
        assert.isNull(locked.worktrees[0]?.changedFiles);
        assert.equal((yield* code.overview({ projectId }))._tag, "ready");
        assert.isTrue(yield* fs.exists(lock));
      }).pipe(Effect.provide(yield* testLayer(root)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("lists worktrees with their threads, and one lost folder hides no other", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* makeFolder("t3-code-main-");
      const place = yield* makeFolder("t3-code-trees-");
      const [used, lost, foreign] = ["used", "lost", "foreign"].map((name) =>
        path.join(place, name),
      ) as [string, string, string];
      yield* Effect.gen(function* () {
        const code = yield* ProjectCodeService.ProjectCodeService;
        yield* git(root, "init", "-b", "main");
        yield* commit(root, "first");
        for (const target of [foreign, lost, used]) {
          yield* git(root, "worktree", "add", "-b", path.basename(target), target);
        }
        yield* fs.writeFileString(path.join(used, "a.txt"), "a\n");
        yield* fs.remove(lost, { recursive: true });
        const { worktrees } = yield* code.worktrees({ projectId });
        const seen = Object.fromEntries(
          worktrees.map((worktree) => [worktree.branch, worktree] as const),
        );
        assert.deepEqual(
          worktrees.slice(0, 2).map(({ branch }) => branch),
          ["main", "used"],
        );
        assert.deepInclude(seen.main, { isProjectFolder: true, path: root, canReadChanges: true });
        assert.deepInclude(seen.used, { changedFiles: 1, canReadChanges: true, threadCount: 1 });
        assert.deepEqual(seen.used?.threads, [{ id: "thread-0" as never, title: "Thread 0" }]);
        assert.deepInclude(seen.lost, { exists: false, changedFiles: null, canReadChanges: false });
        // Made outside the app and used by no thread, so the diff would refuse it as well.
        assert.deepInclude(seen.foreign, { exists: true, changedFiles: 0, canReadChanges: false });
      }).pipe(
        Effect.provide(yield* testLayer(root, [{ path: used }, { path: used, subagent: true }])),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("tells a folder without git and a lost folder from a clean one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* makeFolder("t3-code-plain-");
      yield* Effect.gen(function* () {
        const code = yield* ProjectCodeService.ProjectCodeService;
        assert.equal((yield* code.overview({ projectId }))._tag, "no-git");
        yield* fs.remove(root, { recursive: true });
        assert.equal((yield* code.overview({ projectId }))._tag, "missing-folder");
        const error = yield* code
          .overview({ projectId: ProjectId.make("another") })
          .pipe(Effect.flip);
        assert.equal(error._tag, "ProjectCodeError");
      }).pipe(Effect.provide(yield* testLayer(root)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("never fetches what a partial clone left behind", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const origin = yield* makeFolder("t3-code-promisor-");
      const root = yield* makeFolder("t3-code-partial-");
      yield* Effect.gen(function* () {
        const code = yield* ProjectCodeService.ProjectCodeService;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(origin, "init", "-b", "main");
        yield* git(origin, "config", "uploadpack.allowFilter", "true");
        for (const text of ["one\n", "two\n", "three\n"]) {
          yield* fs.writeFileString(path.join(origin, "a.txt"), text);
          yield* git(origin, "add", "a.txt");
          yield* commit(origin, text.trim());
        }
        const url = `file://${origin.startsWith("/") ? "" : "/"}${origin.replaceAll("\\", "/")}`;
        yield* git(root, "clone", "--filter=blob:none", url, ".");
        const overview = yield* code.overview({ projectId });
        assert.deepInclude(overview, { isPartialClone: true });
        const [, older] = (yield* code.commits({ projectId })).commits;
        const read = driver.getReviewDiffPreview({ cwd: root, commitSha: older!.sha });
        const error = yield* read.pipe(
          Effect.provideService(GitVcsDriver.LocalObjectsOnly, true),
          Effect.flip,
        );
        assert.equal(error._tag, "GitCommandError");
        assert.match((yield* read).sources[0]?.diff ?? "", /\+two/);
      }).pipe(Effect.provide(yield* testLayer(root)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
