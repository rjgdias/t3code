// oxlint-disable effecttsgo/node-builtin-import -- a synchronous hash names folders in pure code
import * as NodeCrypto from "node:crypto";

import type { GitCommandError } from "@t3tools/contracts/git";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

/** The same for every version, so a commit says nothing about who made it or when. */
const NEUTRAL_IDENTITY = {
  GIT_AUTHOR_NAME: "Author",
  GIT_AUTHOR_EMAIL: "author@example.invalid",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "Author",
  GIT_COMMITTER_EMAIL: "author@example.invalid",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};
/** Only for a computer where Git knows no name for the person. */
const FALLBACK_IDENTITY = {
  GIT_AUTHOR_NAME: "T3 Code",
  GIT_AUTHOR_EMAIL: "t3code@example.invalid",
  GIT_COMMITTER_NAME: "T3 Code",
  GIT_COMMITTER_EMAIL: "t3code@example.invalid",
};
const LONG_TIMEOUT_MS = 10 * 60 * 1_000;

export class WorkGitError extends Schema.TaggedError<WorkGitError>()("WorkGitError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export interface Snapshot {
  readonly commit: string;
  readonly base: string;
  readonly files: number;
  readonly additions: number;
  readonly deletions: number;
}

export type Readiness =
  | { readonly ok: true; readonly head: string }
  | { readonly ok: false; readonly reason: "not-git" | "no-commits" | "submodules" | "lfs" };

export type Delivery =
  | { readonly outcome: "delivered" }
  | { readonly outcome: "moved" }
  | { readonly outcome: "unsaved-changes"; readonly files: ReadonlyArray<string> };

/**
 * The Git work behind pairs and the gatekeeper. It reads the folders of people and agents, and
 * writes only to folders it made itself, to refs of its own, and, in `deliver`, to the branch the
 * person chose. It never forces, stashes or resets anything that is not its own.
 */
export class WorkGit extends Context.Service<
  WorkGit,
  {
    readonly readiness: (cwd: string) => Effect.Effect<Readiness>;
    readonly resolve: (cwd: string, revision: string) => Effect.Effect<string, WorkGitError>;
    /** The folder for `key`, made once: asking again finds it. Its names tell nobody whose it is. */
    readonly openFolder: (input: {
      readonly cwd: string;
      readonly key: string;
      readonly base: string;
    }) => Effect.Effect<{ readonly path: string; readonly branch: string }, WorkGitError>;
    /**
     * Copies everything in `folder` that Git does not ignore, committed or not, into one commit on
     * top of `parents`, and leaves the folder and its index as they are. What changed is counted
     * from `base`, the only parent unless others are named.
     */
    readonly snapshot: (input: {
      readonly folder: string;
      readonly base: string;
      readonly parents?: ReadonlyArray<string>;
      readonly ref: string;
      /** Null for one that tells nothing about its author. */
      readonly message: string | null;
    }) => Effect.Effect<Snapshot, WorkGitError>;
    readonly mergeBase: (
      cwd: string,
      left: string,
      right: string,
    ) => Effect.Effect<string, WorkGitError>;
    /** Every best common ancestor: work that was built on other work can have more than one. */
    readonly mergeBases: (
      cwd: string,
      left: string,
      right: string,
    ) => Effect.Effect<ReadonlyArray<string>, WorkGitError>;
    /** The commits a folder's HEAD has and `than` has not. */
    readonly commitsBeyond: (
      folder: string,
      than: string,
    ) => Effect.Effect<ReadonlySet<string>, WorkGitError>;
    readonly contains: (cwd: string, revision: string, commit: string) => Effect.Effect<boolean>;
    /** Without those that another of them already holds. */
    readonly independent: (
      cwd: string,
      commits: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<string>, WorkGitError>;
    readonly diff: (input: {
      readonly cwd: string;
      readonly from: string;
      readonly to: string;
      readonly maxBytes: number;
    }) => Effect.Effect<{ readonly diff: string; readonly truncated: boolean }, WorkGitError>;
    readonly changedFiles: (
      cwd: string,
      from: string,
      to: string,
    ) => Effect.Effect<ReadonlyArray<string>, WorkGitError>;
    readonly fileExists: (cwd: string, commit: string, file: string) => Effect.Effect<boolean>;
    /** The text of a file in a commit. Null when it is not there, too big or no text. */
    readonly readFile: (
      cwd: string,
      commit: string,
      file: string,
    ) => Effect.Effect<string | null, WorkGitError>;
    readonly files: (
      cwd: string,
      commit: string,
    ) => Effect.Effect<ReadonlyArray<string>, WorkGitError>;
    /** The newest commits of a branch first, without those its merges brought in. */
    readonly history: (
      cwd: string,
      commit: string,
      count: number,
    ) => Effect.Effect<ReadonlyArray<string>, WorkGitError>;
    /** The lines of `to` that `from` has not, by file. */
    readonly changedLines: (
      cwd: string,
      from: string,
      to: string,
    ) => Effect.Effect<ReadonlyMap<string, ReadonlySet<number>>, WorkGitError>;
    /** Those of `files` that Git is told to ignore, or that are marked as made by a program. */
    readonly notWritten: (
      folder: string,
      files: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlySet<string>, WorkGitError>;
    /** Writes the files of a commit into a plain folder without any history. */
    readonly exportTree: (
      cwd: string,
      commit: string,
      target: string,
    ) => Effect.Effect<void, WorkGitError>;
    /** Turns a plain folder into a repository of its own, tied to no other. */
    readonly startRepository: (folder: string) => Effect.Effect<void, WorkGitError>;
    readonly removeFolder: (cwd: string, folder: string) => Effect.Effect<void, WorkGitError>;
    /** Whether no tracked file of a folder was changed. */
    readonly isUntouched: (folder: string) => Effect.Effect<boolean>;
    /** A detached folder of the gatekeeper's own, brought to `commit` without its leftovers. */
    readonly integration: (input: {
      readonly cwd: string;
      readonly folder: string;
      readonly commit: string;
    }) => Effect.Effect<void, WorkGitError>;
    /** The files that conflict, or null once merged. */
    readonly mergeInto: (
      folder: string,
      commit: string,
      message: string,
    ) => Effect.Effect<ReadonlyArray<string> | null, WorkGitError>;
    /** Records `commit` as dealt with and takes nothing of it, so later work built on it adds only its own. */
    readonly leaveOut: (
      folder: string,
      commit: string,
      message: string,
    ) => Effect.Effect<void, WorkGitError>;
    /** Moves `branch` from `base` to `commit`, or says why not and leaves everything as it was. */
    readonly deliver: (input: {
      readonly cwd: string;
      readonly branch: string;
      readonly base: string;
      readonly commit: string;
    }) => Effect.Effect<Delivery, WorkGitError>;
    /** The folder that has `branch` checked out, if one does. */
    readonly checkoutOf: (
      cwd: string,
      branch: string,
    ) => Effect.Effect<string | null, WorkGitError>;
    readonly branches: (cwd: string) => Effect.Effect<ReadonlyArray<string>, WorkGitError>;
    readonly defaultBranch: (cwd: string) => Effect.Effect<string | null>;
    readonly remote: (cwd: string) => Effect.Effect<"github" | "other" | null>;
    readonly push: (cwd: string, branch: string) => Effect.Effect<void, WorkGitError>;
  }
>()("t3/gatekeeper/WorkGit") {}

const lines = (text: string) => text.split(/\r?\n/).filter((line) => line !== "");
const zeroed = (text: string) => text.split("\0").filter((part) => part !== "");
const samePath = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/** What everything is new against, for a repository without an older commit. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const FILE_MAX_BYTES = 200 * 1024;
const DIFF_LINES_MAX_BYTES = 8 * 1024 * 1024;
const FILE_LIST_MAX_BYTES = 8 * 1024 * 1024;

/** The new lines that `git diff -U0` names, by file. */
export function linesOfDiff(diff: string): ReadonlyMap<string, ReadonlySet<number>> {
  const found = new Map<string, Set<number>>();
  let current: Set<number> | null = null;
  let left = 0;
  for (const line of diff.split("\n")) {
    // A changed line can look like a header of the diff.
    if (left > 0 && /^[-+\\]/.test(line)) {
      if (!line.startsWith("\\")) left -= 1;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const name = /^\+\+\+ b\/(.*?)\t?$/.exec(line)?.[1];
      current = name === undefined ? null : new Set();
      if (name !== undefined) found.set(name, current!);
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk === null) continue;
    const added = Number(hunk[3] ?? 1);
    left = added + Number(hunk[1] ?? 1);
    for (let index = 0; index < added; index += 1) current?.add(Number(hunk[2]) + index);
  }
  return found;
}

/** Names that say nothing: neither the job, nor the teammate, nor which of two it is. */
export const neutralName = (key: string) =>
  `work-${NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 10)}`;

/** Paths `git status --porcelain -z` names, both sides of a rename included. */
export function dirtyPaths(status: string): ReadonlyArray<string> {
  const paths: Array<string> = [];
  const parts = status.split("\0");
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part.length < 4) continue;
    paths.push(part.slice(3));
    if (/[RC]/.test(part.slice(0, 2))) {
      index += 1;
      if (parts[index]) paths.push(parts[index]!);
    }
  }
  return paths;
}

/** Changed files that something unsaved is in the way of: the same path, or a folder of it. */
export const overlapping = (incoming: ReadonlyArray<string>, dirty: ReadonlyArray<string>) =>
  dirty.filter((path) => {
    const plain = path.replace(/\/$/, "");
    return incoming.some(
      (file) => file === plain || file.startsWith(`${plain}/`) || plain.startsWith(`${file}/`),
    );
  });

const make = Effect.gen(function* () {
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { worktreesDir } = yield* ServerConfig.ServerConfig;

  const failed = (what: string) => (cause: GitCommandError) =>
    new WorkGitError({ detail: `${what} ${cause.detail}`.trim(), cause });
  const fileFailed = (what: string) => (cause: unknown) =>
    new WorkGitError({ detail: what, cause });

  const git = (
    cwd: string,
    args: ReadonlyArray<string>,
    options: Partial<GitVcsDriver.ExecuteGitInput> = {},
  ) =>
    driver
      .execute({ operation: "WorkGit", cwd, args, timeoutMs: LONG_TIMEOUT_MS, ...options })
      .pipe(
        // Hooks are the project's own code, and none of this is a person's commit or checkout.
        options.pushes === true
          ? (effect) => effect
          : Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: "none" }),
        Effect.mapError(failed(`Git could not ${args[0]}.`)),
      );
  const text = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
    git(cwd, args, env === undefined ? {} : { env }).pipe(
      Effect.map(({ stdout }) => stdout.trim()),
    );
  const succeeds = (cwd: string, args: ReadonlyArray<string>) =>
    git(cwd, args, { allowNonZeroExit: true }).pipe(
      Effect.map(({ exitCode }) => exitCode === 0),
      Effect.orElseSucceed(() => false),
    );
  const identity = (cwd: string) =>
    succeeds(cwd, ["var", "GIT_COMMITTER_IDENT"]).pipe(
      Effect.map((known) => (known ? {} : FALLBACK_IDENTITY)),
    );
  /** Runs with an index of its own, so nobody's staged changes are touched. */
  const withOwnIndex = <A, E>(use: (env: NodeJS.ProcessEnv) => Effect.Effect<A, E>) =>
    Effect.scoped(
      fileSystem.makeTempDirectoryScoped({ prefix: "t3-index-" }).pipe(
        Effect.mapError(fileFailed("Could not make a temporary folder.")),
        Effect.flatMap((folder) => use({ GIT_INDEX_FILE: path.join(folder, "index") })),
      ),
    );

  const resolve: WorkGit["Service"]["resolve"] = (cwd, revision) =>
    text(cwd, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`]);

  const readiness: WorkGit["Service"]["readiness"] = Effect.fn("WorkGit.readiness")(
    function* (cwd) {
      if (!(yield* succeeds(cwd, ["rev-parse", "--git-dir"]))) {
        return { ok: false, reason: "not-git" } as const;
      }
      const head = yield* resolve(cwd, "HEAD").pipe(Effect.orElseSucceed(() => null));
      if (head === null) return { ok: false, reason: "no-commits" } as const;
      // A copy of the files would lack what submodules and LFS keep elsewhere.
      if (yield* succeeds(cwd, ["cat-file", "-e", `${head}:.gitmodules`])) {
        return { ok: false, reason: "submodules" } as const;
      }
      if (
        yield* succeeds(cwd, ["grep", "-q", "filter=lfs", head, "--", ":(glob)**/.gitattributes"])
      ) {
        return { ok: false, reason: "lfs" } as const;
      }
      return { ok: true, head } as const;
    },
  );

  const openFolder: WorkGit["Service"]["openFolder"] = Effect.fn("WorkGit.openFolder")(function* ({
    cwd,
    key,
    base,
  }) {
    // Two projects may share a folder name, and so the parent of these folders.
    const name = neutralName(`${cwd}\0${key}`);
    const branch = `t3/${name}`;
    const folder = path.join(worktreesDir, path.basename(cwd), name);
    const known = yield* driver
      .findWorktreePath(cwd, folder)
      .pipe(Effect.mapError(failed("Could not list the worktrees.")));
    if (
      known !== null &&
      (yield* fileSystem.exists(folder).pipe(Effect.orElseSucceed(() => false)))
    ) {
      return { path: folder, branch };
    }
    const branchExists = yield* succeeds(cwd, [
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
    yield* driver
      .createWorktree({
        cwd,
        refName: branchExists ? branch : base,
        ...(branchExists ? {} : { newRefName: branch }),
        path: folder,
      })
      .pipe(
        Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: "none" }),
        Effect.mapError(failed("Could not make a separate folder for this job.")),
      );
    return { path: folder, branch };
  });

  const measure = (cwd: string, from: string, to: string) =>
    text(cwd, ["diff", "--numstat", "--no-renames", from, to]).pipe(
      Effect.map((output) => {
        const rows = lines(output).map((line) => line.split("\t"));
        const sum = (column: number) =>
          rows.reduce((total, row) => total + (Number.parseInt(row[column]!, 10) || 0), 0);
        return { files: rows.length, additions: sum(0), deletions: sum(1) };
      }),
    );

  const snapshot: WorkGit["Service"]["snapshot"] = Effect.fn("WorkGit.snapshot")(function* (input) {
    const tree = yield* withOwnIndex((env) =>
      Effect.gen(function* () {
        yield* git(input.folder, ["read-tree", "HEAD"], { env });
        yield* git(input.folder, ["add", "-A", "--", "."], { env });
        return yield* text(input.folder, ["write-tree"], env);
      }),
    );
    const commit = yield* text(
      input.folder,
      [
        "commit-tree",
        tree,
        ...[...new Set(input.parents ?? [input.base])].flatMap((parent) => ["-p", parent]),
        "-m",
        input.message ?? "Work",
      ],
      input.message === null ? NEUTRAL_IDENTITY : yield* identity(input.folder),
    );
    yield* git(input.folder, ["update-ref", input.ref, commit]);
    return {
      commit,
      base: input.base,
      ...(yield* measure(input.folder, input.base, commit)),
    };
  });

  const exportTree: WorkGit["Service"]["exportTree"] = (cwd, commit, target) =>
    withOwnIndex((env) =>
      Effect.gen(function* () {
        yield* fileSystem
          .makeDirectory(target, { recursive: true })
          .pipe(Effect.mapError(fileFailed("Could not make the review folder.")));
        yield* git(cwd, ["read-tree", commit], { env });
        const top = yield* text(cwd, ["rev-parse", "--show-toplevel"]);
        yield* git(top, ["checkout-index", "--all", `--prefix=${target.replaceAll("\\", "/")}/`], {
          env,
        });
      }),
    );

  const startRepository: WorkGit["Service"]["startRepository"] = Effect.fn(
    "WorkGit.startRepository",
  )(function* (folder) {
    yield* git(folder, ["init", "--quiet", "--initial-branch=review"]);
    yield* git(folder, ["add", "-A", "-f", "--", "."]);
    yield* git(folder, ["commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", "Review"], {
      env: NEUTRAL_IDENTITY,
    });
  });

  const checkoutOf: WorkGit["Service"]["checkoutOf"] = Effect.fn("WorkGit.checkoutOf")(
    function* (cwd, branch) {
      const { stdout } = yield* git(cwd, ["worktree", "list", "--porcelain", "-z"]);
      let folder: string | null = null;
      for (const part of stdout.split("\0")) {
        if (part.startsWith("worktree ")) folder = part.slice("worktree ".length);
        if (part === `branch refs/heads/${branch}`) return folder;
      }
      return null;
    },
  );

  const changedFiles: WorkGit["Service"]["changedFiles"] = (cwd, from, to) =>
    git(cwd, ["diff", "--name-only", "--no-renames", "-z", from, to]).pipe(
      Effect.map(({ stdout }) => zeroed(stdout)),
    );

  const deliver: WorkGit["Service"]["deliver"] = Effect.fn("WorkGit.deliver")(function* ({
    cwd,
    branch,
    base,
    commit,
  }) {
    const ref = `refs/heads/${branch}`;
    if ((yield* resolve(cwd, ref)) !== base) return { outcome: "moved" } as const;
    const checkout = yield* checkoutOf(cwd, branch);
    if (checkout === null) {
      // Names the old commit too, so a branch that moves in this very moment is left alone.
      yield* git(cwd, ["update-ref", "-m", "t3: deliver", ref, commit, base]);
      return { outcome: "delivered" } as const;
    }
    const { stdout } = yield* git(checkout, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=all",
    ]);
    const incoming = yield* changedFiles(cwd, base, commit);
    const files = overlapping(incoming, dirtyPaths(stdout));
    if (files.length > 0) return { outcome: "unsaved-changes", files } as const;
    // Git refuses by itself what this check could have missed, such as an ignored file.
    yield* git(checkout, ["merge", "--ff-only", "--no-autostash", commit]);
    return { outcome: "delivered" } as const;
  });

  const remoteName = (cwd: string) =>
    driver.resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));

  const mergeBase: WorkGit["Service"]["mergeBase"] = (cwd, left, right) =>
    text(cwd, ["merge-base", left, right]);

  const mergeBases: WorkGit["Service"]["mergeBases"] = (cwd, left, right) =>
    text(cwd, ["merge-base", "--all", left, right]).pipe(Effect.map(lines));

  const commitsBeyond: WorkGit["Service"]["commitsBeyond"] = (folder, than) =>
    text(folder, ["rev-list", "HEAD", `^${than}`]).pipe(
      Effect.map((output) => new Set(lines(output))),
    );

  const contains: WorkGit["Service"]["contains"] = (cwd, revision, commit) =>
    succeeds(cwd, ["merge-base", "--is-ancestor", commit, revision]);

  const independent: WorkGit["Service"]["independent"] = (cwd, commits) =>
    text(cwd, ["merge-base", "--independent", ...commits]).pipe(Effect.map(lines));

  const diff: WorkGit["Service"]["diff"] = ({ cwd, from, to, maxBytes }) =>
    git(cwd, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", from, to], {
      maxOutputBytes: maxBytes,
      appendTruncationMarker: true,
      stopAtOutputLimit: true,
    }).pipe(
      Effect.map(({ stdout, stdoutTruncated }) => ({ diff: stdout, truncated: stdoutTruncated })),
    );

  const fileExists: WorkGit["Service"]["fileExists"] = (cwd, commit, file) =>
    succeeds(cwd, ["cat-file", "-e", `${commit}:${file}`]);

  const readFile: WorkGit["Service"]["readFile"] = (cwd, commit, file) =>
    git(cwd, ["cat-file", "blob", `${commit}:${file}`], {
      allowNonZeroExit: true,
      maxOutputBytes: FILE_MAX_BYTES,
      appendTruncationMarker: true,
      stopAtOutputLimit: true,
    }).pipe(
      Effect.map(({ exitCode, stdout, stdoutTruncated }) =>
        exitCode !== 0 || stdoutTruncated || stdout.includes("\0") ? null : stdout,
      ),
    );

  const files: WorkGit["Service"]["files"] = (cwd, commit) =>
    git(cwd, ["ls-tree", "-r", "--name-only", "-z", commit], {
      maxOutputBytes: DIFF_LINES_MAX_BYTES,
    }).pipe(Effect.map(({ stdout }) => zeroed(stdout)));

  const history: WorkGit["Service"]["history"] = (cwd, commit, count) =>
    text(cwd, ["rev-list", "--first-parent", `--max-count=${count}`, commit]).pipe(
      Effect.map(lines),
    );

  const changedLines: WorkGit["Service"]["changedLines"] = (cwd, from, to) =>
    git(
      cwd,
      [
        "-c",
        "core.quotePath=false",
        "diff",
        "-U0",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        from,
        to,
      ],
      {
        maxOutputBytes: DIFF_LINES_MAX_BYTES,
        appendTruncationMarker: true,
        stopAtOutputLimit: true,
      },
    ).pipe(Effect.map(({ stdout }) => linesOfDiff(stdout)));

  const notWritten: WorkGit["Service"]["notWritten"] = Effect.fn("WorkGit.notWritten")(
    function* (folder, names) {
      if (names.length === 0) return new Set<string>();
      // By stdin: on Windows a command line only holds the names of a few hundred files.
      const ignored = yield* git(folder, ["check-ignore", "--no-index", "-z", "--stdin"], {
        // ./ keeps a name that begins with : from being read as a pattern.
        stdin: names.map((name) => `./${name}\0`).join(""),
        maxOutputBytes: FILE_LIST_MAX_BYTES,
        allowNonZeroExit: true,
      });
      // It answers 1 when none is ignored.
      if (ignored.exitCode > 1) {
        return yield* new WorkGitError({ detail: "Git could not check-ignore." });
      }
      const marked = yield* git(
        folder,
        ["check-attr", "-z", "--stdin", "linguist-generated", "linguist-vendored"],
        {
          stdin: names.map((name) => `${name}\0`).join(""),
          maxOutputBytes: FILE_LIST_MAX_BYTES,
        },
      );
      const attributes = marked.stdout.split("\0");
      const made = attributes.flatMap((name, index) =>
        index % 3 === 0 &&
        !["", "unspecified", "unset", "false"].includes(attributes[index + 2] ?? "")
          ? [name]
          : [],
      );
      return new Set([...zeroed(ignored.stdout).map((name) => name.slice(2)), ...made]);
    },
  );

  const removeFolder: WorkGit["Service"]["removeFolder"] = (cwd, folder) =>
    driver
      .removeWorktree({ cwd, path: folder, force: true })
      .pipe(Effect.mapError(failed("Could not remove the folder.")));

  const isUntouched: WorkGit["Service"]["isUntouched"] = (folder) =>
    succeeds(folder, ["diff-index", "--quiet", "HEAD", "--"]);

  const integration: WorkGit["Service"]["integration"] = Effect.fn("WorkGit.integration")(
    function* ({ cwd, folder, commit }) {
      const known = yield* driver
        .findWorktreePath(cwd, folder)
        .pipe(Effect.mapError(failed("Could not list the worktrees.")));
      const present = yield* fileSystem.exists(folder).pipe(Effect.orElseSucceed(() => false));
      if (known === null || !present) {
        if (known !== null) {
          yield* driver
            .pruneWorktrees({ cwd, path: folder })
            .pipe(Effect.mapError(failed("Could not forget an old delivery folder.")));
        }
        yield* git(cwd, ["worktree", "add", "--detach", folder, commit]);
        return;
      }
      const top = yield* text(folder, ["rev-parse", "--show-toplevel"]);
      const real = yield* fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
      if (!samePath(path.resolve(top), path.resolve(real))) {
        return yield* new WorkGitError({ detail: "The delivery folder is not a worktree." });
      }
      yield* git(folder, ["reset", "--hard", "--quiet", commit]);
      yield* git(folder, ["clean", "-fdq"]);
    },
  );

  const mergeInto: WorkGit["Service"]["mergeInto"] = Effect.fn("WorkGit.mergeInto")(
    function* (folder, commit, message) {
      const env = yield* identity(folder);
      const merged = yield* git(folder, ["merge", "--no-gpg-sign", "-m", message, commit], {
        allowNonZeroExit: true,
        env,
      });
      if (merged.exitCode === 0) return null;
      const { stdout } = yield* git(folder, ["diff", "--name-only", "--diff-filter=U", "-z"]);
      const files = zeroed(stdout);
      if (files.length === 0) {
        return yield* new WorkGitError({
          detail: `Git could not merge the change. ${merged.stderr.trim()}`,
        });
      }
      yield* git(folder, ["merge", "--abort"]);
      return files;
    },
  );

  const leaveOut: WorkGit["Service"]["leaveOut"] = Effect.fn("WorkGit.leaveOut")(
    function* (folder, commit, message) {
      const env = yield* identity(folder);
      const strategy = ["--no-ff", "--no-gpg-sign", "-s", "ours"];
      yield* git(folder, ["merge", ...strategy, "-m", message, commit], { env });
    },
  );

  const branches: WorkGit["Service"]["branches"] = (cwd) =>
    text(cwd, [
      "for-each-ref",
      "--sort=-committerdate",
      "--count=100",
      "--format=%(refname:short)",
      "refs/heads",
    ]).pipe(
      Effect.map((output) => lines(output).filter((branch) => !branch.startsWith("t3/work-"))),
    );

  const defaultBranch: WorkGit["Service"]["defaultBranch"] = Effect.fn("WorkGit.defaultBranch")(
    function* (cwd) {
      const name = yield* remoteName(cwd);
      const known =
        name === null
          ? null
          : yield* driver
              .resolveDefaultBranchName(cwd, name)
              .pipe(Effect.orElseSucceed(() => null));
      for (const branch of [known, "main", "master"]) {
        if (
          branch !== null &&
          (yield* succeeds(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]))
        ) {
          return branch;
        }
      }
      return yield* driver.readCurrentBranch(cwd).pipe(Effect.orElseSucceed(() => null));
    },
  );

  const remote: WorkGit["Service"]["remote"] = Effect.fn("WorkGit.remote")(function* (cwd) {
    const name = yield* remoteName(cwd);
    if (name === null) return null;
    const url = yield* text(cwd, ["remote", "get-url", "--push", "--", name]).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (url === null) return null;
    return /(?:^|[/@.])github\.com[/:]/i.test(url) ? ("github" as const) : ("other" as const);
  });

  const push: WorkGit["Service"]["push"] = Effect.fn("WorkGit.push")(function* (cwd, branch) {
    const name = yield* remoteName(cwd);
    if (name === null) return yield* new WorkGitError({ detail: "This project has no remote." });
    yield* git(cwd, ["push", name, `refs/heads/${branch}:refs/heads/${branch}`], { pushes: true });
  });

  return WorkGit.of({
    readiness,
    resolve,
    openFolder,
    snapshot,
    mergeBase,
    mergeBases,
    commitsBeyond,
    contains,
    independent,
    diff,
    changedFiles,
    fileExists,
    readFile,
    files,
    history,
    changedLines,
    notWritten,
    exportTree,
    startRepository,
    removeFolder,
    isUntouched,
    integration,
    mergeInto,
    leaveOut,
    deliver,
    checkoutOf,
    branches,
    defaultBranch,
    remote,
    push,
  });
});

export const layer = Layer.effect(WorkGit, make);
