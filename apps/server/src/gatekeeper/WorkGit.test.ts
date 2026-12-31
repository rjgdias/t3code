import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CheckRunner from "./CheckRunner.ts";
import * as WorkGit from "./WorkGit.ts";

const layer = Layer.mergeAll(WorkGit.layer, CheckRunner.layer).pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(ProcessRunner.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-work-git-" })),
  Layer.provideMerge(Layer.merge(NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest)),
  Layer.provideMerge(NodeServices.layer),
);

/** A project with one commit on main and a bare remote beside it. Never the fork itself. */
const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const work = yield* WorkGit.WorkGit;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-work-git-repo-" });
  const cwd = path.join(root, "app");
  const remote = path.join(root, "remote.git");
  const git = (folder: string, ...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "test", cwd: folder, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  const write = (folder: string, file: string, text: string) =>
    fileSystem
      .makeDirectory(path.dirname(path.join(folder, file)), { recursive: true })
      .pipe(Effect.andThen(fileSystem.writeFileString(path.join(folder, file), text)));
  yield* fileSystem.makeDirectory(cwd, { recursive: true });
  yield* git(root, "init", "--quiet", "--bare", "remote.git");
  yield* git(cwd, "init", "--quiet", "--initial-branch=main");
  yield* git(cwd, "config", "user.name", "Real Person");
  yield* git(cwd, "config", "user.email", "real@example.invalid");
  yield* git(cwd, "config", "core.autocrlf", "false");
  yield* write(cwd, "a.txt", "one\n");
  yield* write(cwd, "b.txt", "one\n");
  yield* git(cwd, "add", "-A");
  yield* git(cwd, "commit", "--quiet", "-m", "Start");
  yield* git(cwd, "remote", "add", "origin", remote);
  yield* git(cwd, "push", "--quiet", "origin", "main");
  const base = yield* work.resolve(cwd, "main");
  /** A finished change in a folder of its own, partly committed and partly not. */
  const change = Effect.fnUntraced(function* (key: string, file: string, text: string) {
    const folder = yield* work.openFolder({ cwd, key, base });
    yield* write(folder.path, file, text);
    const { commit } = yield* work.snapshot({
      folder: folder.path,
      base,
      ref: `refs/t3/test/${key}`,
      message: key,
    });
    return { ...folder, commit };
  });
  return { fileSystem, path, work, cwd, base, git, write, change };
});

it.layer(layer, { excludeTestServices: true })("WorkGit", (it) => {
  it.effect("hands a version on without its author, branch, history or original folder", () =>
    Effect.gen(function* () {
      const { fileSystem, path, work, cwd, base, git, write } = yield* setup;
      const folder = yield* work.openFolder({ cwd, key: "pair:plan:login:writer:1", base });
      expect(yield* work.openFolder({ cwd, key: "pair:plan:login:writer:1", base })).toEqual(
        folder,
      );
      expect(`${folder.path} ${folder.branch}`).not.toMatch(/login|writer|plan/);
      yield* write(folder.path, "a.txt", "committed\n");
      yield* git(folder.path, "commit", "--quiet", "-am", "By Lia, with Opus");
      yield* write(folder.path, "new file.txt", "not committed\n");
      const before = yield* git(folder.path, "status", "--porcelain");
      const taken = yield* work.snapshot({
        folder: folder.path,
        base,
        ref: "refs/t3/test/blind",
        message: null,
      });
      expect(taken).toMatchObject({ files: 2, additions: 2, deletions: 1 });
      expect(yield* git(folder.path, "status", "--porcelain")).toBe(before);
      expect(yield* git(cwd, "log", "--format=%an %ae %cn %s", `${base}..${taken.commit}`)).toBe(
        "Author author@example.invalid Author Work",
      );

      const review = path.join(path.dirname(cwd), "review");
      yield* work.exportTree(cwd, taken.commit, path.join(review, "A"));
      yield* work.startRepository(review);
      expect(yield* fileSystem.readFileString(path.join(review, "A", "new file.txt"))).toBe(
        "not committed\n",
      );
      const known = yield* git(review, "log", "--all", "--format=%an %s");
      expect(known).toBe("Author Review");
      expect(yield* git(review, "remote")).toBe("");
      const inside = yield* fileSystem.readDirectory(path.join(review, ".git"), {
        recursive: true,
      });
      expect(inside.filter((file) => /alternates|FETCH_HEAD/.test(file))).toEqual([]);
      const config = yield* fileSystem.readFileString(path.join(review, ".git", "config"));
      expect(config).not.toContain("app");
    }).pipe(Effect.scoped),
  );

  it.effect("delivers onto the branch only when nothing of the person's is in the way", () =>
    Effect.gen(function* () {
      const { fileSystem, path, work, cwd, base, git, write, change } = yield* setup;
      const { commit } = yield* change("first", "a.txt", "two\n");

      yield* write(cwd, "a.txt", "mine, not saved\n");
      expect(yield* work.deliver({ cwd, branch: "main", base, commit })).toEqual({
        outcome: "unsaved-changes",
        files: ["a.txt"],
      });
      expect(yield* work.resolve(cwd, "main")).toBe(base);
      expect(yield* fileSystem.readFileString(path.join(cwd, "a.txt"))).toBe("mine, not saved\n");

      // Unsaved work elsewhere stays as it is.
      yield* write(cwd, "a.txt", "one\n");
      yield* write(cwd, "b.txt", "mine too\n");
      expect(yield* work.deliver({ cwd, branch: "main", base, commit })).toEqual({
        outcome: "delivered",
      });
      expect(yield* work.resolve(cwd, "main")).toBe(commit);
      expect(yield* fileSystem.readFileString(path.join(cwd, "a.txt"))).toBe("two\n");
      expect(yield* fileSystem.readFileString(path.join(cwd, "b.txt"))).toBe("mine too\n");
      expect(yield* git(cwd, "stash", "list")).toBe("");

      // The branch is somewhere else by now.
      expect(yield* work.deliver({ cwd, branch: "main", base, commit })).toEqual({
        outcome: "moved",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("moves a branch that is checked out nowhere, and says when a push is refused", () =>
    Effect.gen(function* () {
      const { work, cwd, base, git, change } = yield* setup;
      const first = yield* change("first", "a.txt", "two\n");
      yield* git(cwd, "checkout", "--quiet", "-b", "mine");
      expect(yield* work.deliver({ cwd, branch: "main", base, commit: first.commit })).toEqual({
        outcome: "delivered",
      });
      yield* work.push(cwd, "main");
      expect(yield* git(cwd, "ls-remote", "origin", "main")).toContain(first.commit);

      // Someone else pushed in the meantime: an ordinary push is refused, and never forced.
      const theirs = yield* change("theirs", "b.txt", "theirs\n");
      yield* git(cwd, "push", "--quiet", "--force", "origin", `${theirs.commit}:refs/heads/main`);
      const refused = yield* work.push(cwd, "main").pipe(Effect.flip);
      expect(refused.detail).toContain("push");
      expect(yield* git(cwd, "ls-remote", "origin", "main")).toContain(theirs.commit);
    }).pipe(Effect.scoped),
  );

  it.effect("merges in its own folder, names what conflicts and starts clean again", () =>
    Effect.gen(function* () {
      const { path, work, cwd, base, git, write, change } = yield* setup;
      const first = yield* change("first", "a.txt", "two\n");
      const second = yield* change("second", "b.txt", "two\n");
      const third = yield* change("third", "a.txt", "three\n");
      const folder = path.join(path.dirname(cwd), "delivery");
      yield* work.integration({ cwd, folder, commit: base });
      expect(yield* work.mergeInto(folder, first.commit, "First")).toBeNull();
      expect(yield* work.mergeInto(folder, second.commit, "Second")).toBeNull();
      expect(yield* work.mergeInto(folder, third.commit, "Third")).toEqual(["a.txt"]);
      expect(yield* git(folder, "status", "--porcelain")).toBe("");
      yield* write(folder, "left over.txt", "from a check");
      yield* work.integration({ cwd, folder, commit: base });
      expect(yield* git(folder, "status", "--porcelain")).toBe("");
      expect(yield* git(folder, "rev-parse", "HEAD")).toBe(base);
      yield* work.removeFolder(cwd, folder);
      expect(yield* git(cwd, "worktree", "list")).not.toContain("delivery");
      expect(yield* git(cwd, "branch", "--list", "t3/*")).toContain(first.branch);
    }).pipe(Effect.scoped),
  );

  it.effect("stops at the first check that fails and gives up on one that takes too long", () =>
    Effect.gen(function* () {
      const { cwd } = yield* setup;
      const runner = yield* CheckRunner.CheckRunner;
      const results = yield* runner.run({
        folder: cwd,
        prepare: { command: "node -e \"console.log('ready')\"", minutes: 1 },
        checks: [
          { command: 'node -e "process.exit(3)"', minutes: 1 },
          { command: "node -v", minutes: 1 },
        ],
      });
      expect(results.map(({ outcome }) => outcome)).toEqual(["passed", "failed", "not-run"]);
      expect(results[0]!.output).toContain("ready");
      const slow = yield* runner.run({
        folder: cwd,
        prepare: null,
        checks: [{ command: 'node -e "setInterval(() => {}, 1000)"', minutes: 0.02 }],
      });
      expect(slow[0]!.outcome).toBe("timed-out");
    }).pipe(Effect.scoped),
  );
});
