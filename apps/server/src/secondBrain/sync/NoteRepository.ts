// oxlint-disable effecttsgo/node-builtin-import -- the three versions of a note being joined are short-lived files for git to read
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { NoteSyncError } from "@t3tools/contracts/secondBrainSync";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import type { RemoteFile } from "./notePlan.ts";
import { isAttachment, problemOf } from "./repositoryCheck.ts";

/** The transports git may use for notes. Tests add `file`, to reach a repository on disk. */
export const NoteSyncProtocols = Context.Reference<string>("t3/secondBrain/NoteSyncProtocols", {
  defaultValue: () => "https:ssh",
});

const TIP = "refs/t3/remote";
const NEXT = "refs/t3/next";
const NETWORK_TIMEOUT_MS = 120_000;
/** The first download brings every file of the repository. */
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const LIST_MAX_BYTES = 64 * 1024 * 1024;
const READ_BATCH_BYTES = 16 * 1024 * 1024;
const COMMIT_BATCH_BYTES = 32 * 1024 * 1024;
const LOOSE_OBJECT_LIMIT = 2_000;
const LFS_POINTER_MAX_BYTES = 1024;

const ENV = {
  LC_ALL: "C",
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
} satisfies NodeJS.ProcessEnv;

export interface TreeFile extends RemoteFile {
  readonly size: number;
}

export interface RepositoryTree {
  readonly files: ReadonlyArray<TreeFile>;
  /** Links, submodules and files Git LFS holds, which are never followed or replaced. */
  readonly others: ReadonlyArray<string>;
}

export type FileChange =
  | { readonly path: string; readonly mode: string; readonly contents: Uint8Array }
  | { readonly path: string; readonly contents: null };

const failed = (cause: unknown) => new NoteSyncError({ reason: "failed", cause });

const quoted = (path: string) =>
  `"${path.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;

/** The output of `git ls-tree -r -z -l`. */
export function parseTree(stdout: string): RepositoryTree {
  const files: TreeFile[] = [];
  const others: string[] = [];
  for (const line of stdout.split("\0")) {
    const [, mode, type, oid, size, path] =
      /^(\d+) (\w+) ([0-9a-f]+) +(\S+)\t([^]*)$/.exec(line) ?? [];
    if (path === undefined) continue;
    if (type === "blob" && mode!.startsWith("100")) {
      files.push({ path, oid: oid!, mode: mode!, size: Number(size) });
    } else others.push(path);
  }
  return { files, others };
}

/**
 * The one way to git for the notes. It keeps a bare repository of its own beside the settings and
 * never checks out: hooks, filters, LFS, submodules and links of a downloaded repository then have
 * nothing to run in, a name Windows refuses costs that one note, conflict markers cannot reach a
 * note, and the `.git` of a vault that has one stays as its owner left it.
 */
export const makeNoteRepository = Effect.fn("NoteRepository.make")(function* (directory: string) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const protocols = yield* NoteSyncProtocols;
  const gitDir = NodePath.join(directory, "repo.git");

  const run = (
    operation: string,
    args: ReadonlyArray<string>,
    options: Partial<GitVcsDriver.ExecuteGitInput> & { readonly network?: boolean } = {},
  ) => {
    const { network = false, ...rest } = options;
    return git
      .execute({
        operation: `NoteRepository.${operation}`,
        cwd: directory,
        args: ["-c", "core.fsmonitor=false", ...args],
        allowNonZeroExit: true,
        raisesOomScore: true,
        ...rest,
        env: { ...ENV, GIT_ALLOW_PROTOCOL: protocols },
      })
      .pipe(
        Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: "none" }),
        Effect.provideService(GitVcsDriver.BackgroundGitWork, true),
        Effect.mapError(
          (cause) =>
            new NoteSyncError({
              reason: cause.detail.includes("spawn")
                ? "git-missing"
                : network && cause.detail.includes("timed out")
                  ? "offline"
                  : "failed",
              cause,
            }),
        ),
      );
  };
  /** Git in the bare repository, whose failure has no meaning of its own. */
  const own = (
    operation: string,
    args: ReadonlyArray<string>,
    options: Partial<GitVcsDriver.ExecuteGitInput> = {},
  ) =>
    run(operation, [`--git-dir=${gitDir}`, ...args], options).pipe(
      Effect.filterOrFail(
        (result) => result.exitCode === 0,
        () => new NoteSyncError({ reason: "failed" }),
      ),
    );
  const overNetwork = (operation: string, args: ReadonlyArray<string>, timeoutMs: number) =>
    run(
      operation,
      [
        "-c",
        "http.lowSpeedLimit=100",
        "-c",
        "http.lowSpeedTime=60",
        `--git-dir=${gitDir}`,
        ...args,
      ],
      { timeoutMs, network: true, pushes: operation === "push" },
    );

  const init = Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => NodeFSP.mkdir(directory, { recursive: true }),
      catch: failed,
    });
    const result = yield* run("init", [
      "init",
      "--quiet",
      "--bare",
      "--template=",
      "--object-format=sha1",
      gitDir,
    ]);
    if (result.exitCode !== 0) return yield* new NoteSyncError({ reason: "failed" });
  });

  /** The branch notes live on; null for a repository that holds nothing yet. */
  const remoteBranch = Effect.fn("NoteRepository.remoteBranch")(function* (url: string) {
    const result = yield* overNetwork(
      "listRemote",
      ["ls-remote", "--symref", "--", url, "HEAD", "refs/heads/*"],
      NETWORK_TIMEOUT_MS,
    );
    if (result.exitCode !== 0)
      return yield* new NoteSyncError({ reason: problemOf(result.stderr) });
    const lines = result.stdout.split("\n");
    if (lines.some((line) => /^[0-9a-f]{64}\t/.test(line))) {
      return yield* new NoteSyncError({ reason: "repository-unsupported" });
    }
    const branches = lines.flatMap(
      (line) => /^[0-9a-f]{40}\trefs\/heads\/(.+)$/.exec(line)?.[1] ?? [],
    );
    const head = lines.flatMap((line) => /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line)?.[1] ?? [])[0];
    if (head !== undefined && branches.includes(head)) return head;
    return branches.find((name) => name === "main" || name === "master") ?? branches[0] ?? null;
  });

  const tip = run("tip", [`--git-dir=${gitDir}`, "rev-parse", "--verify", "--quiet", TIP]).pipe(
    Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)),
  );

  /** Brings the branch's newest version. Null when the repository has no such branch. */
  const fetch = Effect.fn("NoteRepository.fetch")(function* (url: string, branch: string) {
    // Later ones bring only what is new: a depth each time would grow git's list of cut histories.
    const first = (yield* tip) === null;
    const result = yield* overNetwork(
      "fetch",
      [
        "fetch",
        "--quiet",
        ...(first ? ["--depth=1"] : []),
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "--no-auto-maintenance",
        "--",
        url,
        `+refs/heads/${branch}:${TIP}`,
      ],
      first ? DOWNLOAD_TIMEOUT_MS : NETWORK_TIMEOUT_MS,
    );
    if (result.exitCode === 0) return yield* tip;
    if (/couldn't find remote ref/i.test(result.stderr)) return null;
    return yield* new NoteSyncError({ reason: problemOf(result.stderr) });
  });

  const tree = Effect.fn("NoteRepository.tree")(function* (treeish: string) {
    const { stdout } = yield* own("tree", ["ls-tree", "-r", "-z", "-l", treeish], {
      maxOutputBytes: LIST_MAX_BYTES,
    });
    const parsed = parseTree(stdout);
    if (!parsed.files.some(({ path }) => /(?:^|\/)\.gitattributes$/.test(path))) return parsed;
    // Git LFS keeps a short text in the place of a file. Neither may stand in for the other.
    const small = parsed.files.filter(
      ({ path, size }) => size <= LFS_POINTER_MAX_BYTES && isAttachment(path),
    );
    const contents = yield* read(small);
    const pointers = new Set(
      small
        .filter(({ oid }) =>
          Buffer.from(contents.get(oid) ?? [])
            .toString("latin1")
            .startsWith("version https://git-lfs."),
        )
        .map(({ path }) => path),
    );
    return {
      files: parsed.files.filter(({ path }) => !pointers.has(path)),
      others: [...parsed.others, ...pointers],
    };
  });

  /** Files by their id. One that is not here is left out. */
  const read = Effect.fn("NoteRepository.read")(function* (
    wanted: ReadonlyArray<{ readonly oid: string; readonly size: number }>,
    /** Another repository to read from instead, such as the one of a vault. */
    from?: string,
  ) {
    const source = from === undefined ? [`--git-dir=${gitDir}`] : [];
    const contents = new Map<string, Uint8Array>();
    const sizes = new Map(wanted.map(({ oid, size }) => [oid, size]));
    let batch: string[] = [];
    let bytes = 0;
    const readBatch = Effect.gen(function* () {
      const { stdout } = yield* run("read", [...source, "cat-file", "--batch"], {
        ...(from === undefined ? {} : { cwd: from }),
        stdin: `${batch.join("\n")}\n`,
        maxOutputBytes: bytes + batch.length * 200 + 1024,
        // One character per byte, so an attachment comes through as it is.
        decodeStdout: (output) => Buffer.from(output).toString("latin1"),
      });
      let offset = 0;
      while (offset < stdout.length) {
        const end = stdout.indexOf("\n", offset);
        if (end === -1) break;
        const [oid = "", type, size] = stdout.slice(offset, end).split(" ");
        offset = end + 1;
        if (type !== "blob") continue;
        contents.set(oid, Buffer.from(stdout.slice(offset, offset + Number(size)), "latin1"));
        offset += Number(size) + 1;
      }
      batch = [];
      bytes = 0;
    });
    for (const [oid, size] of sizes) {
      if (batch.length > 0 && bytes + size > READ_BATCH_BYTES) yield* readBatch;
      batch.push(oid);
      bytes += size;
    }
    if (batch.length > 0) yield* readBatch;
    return contents;
  });

  /** Records the changes on top of `parent`, and leaves every other file of it as it is. */
  const record = Effect.fn("NoteRepository.record")(function* (input: {
    readonly parent: string | null;
    readonly changes: ReadonlyArray<FileChange>;
    readonly message: string;
    readonly identity: { readonly name: string; readonly email: string };
  }) {
    const seconds = Math.floor((yield* DateTime.now).epochMilliseconds / 1000);
    const message = Buffer.from(input.message);
    let parent = input.parent;
    let pending: Buffer[] = [];
    let bytes = 0;
    const flush = Effect.gen(function* () {
      const head = Buffer.from(
        `commit ${NEXT}\ncommitter ${input.identity.name} <${input.identity.email}> ${seconds} +0000\ndata ${message.byteLength}\n`,
      );
      const from = Buffer.from(parent === null ? "\n" : `\nfrom ${parent}\n`);
      yield* own(
        "record",
        ["-c", "core.ignoreCase=false", "fast-import", "--quiet", "--done", "--force"],
        {
          stdin: Buffer.concat([head, message, from, ...pending, Buffer.from("\ndone\n")]),
          timeoutMs: NETWORK_TIMEOUT_MS,
        },
      );
      parent = (yield* own("recorded", ["rev-parse", "--verify", NEXT])).stdout.trim();
      pending = [];
      bytes = 0;
    });
    // Without a parent, git would go on from what an earlier try left on this name.
    yield* own("forget", ["update-ref", "-d", NEXT]);
    for (const change of input.changes) {
      const part =
        change.contents === null
          ? Buffer.from(`D ${quoted(change.path)}\n`)
          : Buffer.concat([
              Buffer.from(
                `M ${change.mode} inline ${quoted(change.path)}\ndata ${change.contents.byteLength}\n`,
              ),
              change.contents,
              Buffer.from("\n"),
            ]);
      if (bytes > 0 && bytes + part.byteLength > COMMIT_BATCH_BYTES) yield* flush;
      pending.push(part);
      bytes += part.byteLength;
    }
    yield* flush;
    return parent!;
  });

  /** Keeps a copy of versions only another repository has, to join notes from. */
  const keep = Effect.fn("NoteRepository.keep")(function* (contents: Iterable<Uint8Array>) {
    for (const bytes of contents) {
      yield* own("keep", ["hash-object", "-w", "--stdin", "--no-filters"], { stdin: bytes });
    }
  });

  /** False when another computer was first, and its changes have to come here before. */
  const push = Effect.fn("NoteRepository.push")(function* (
    url: string,
    branch: string,
    commit: string,
  ) {
    const result = yield* overNetwork(
      "push",
      [
        "push",
        "--quiet",
        "--no-verify",
        "--no-follow-tags",
        "--recurse-submodules=no",
        "--",
        url,
        `${commit}:refs/heads/${branch}`,
      ],
      DOWNLOAD_TIMEOUT_MS,
    );
    if (result.exitCode === 0) {
      yield* own("sent", ["update-ref", TIP, commit]);
      return true;
    }
    if (
      /fetch first|non-fast-forward|stale info|cannot lock ref|failed to update ref|reference already exists/i.test(
        result.stderr,
      )
    ) {
      return false;
    }
    return yield* new NoteSyncError({ reason: problemOf(result.stderr) });
  });

  /** The three texts as one, or null when both sides changed the same place. */
  const join = Effect.fn("NoteRepository.join")(function* (
    here: string,
    base: string,
    there: string,
  ) {
    const folder = NodePath.join(directory, "join");
    const names = ["here", "base", "there"].map((name) => NodePath.join(folder, name));
    yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(folder, { recursive: true });
        for (const [index, text] of [here, base, there].entries()) {
          await NodeFSP.writeFile(names[index]!, text);
        }
      },
      catch: failed,
    });
    return yield* run("join", ["merge-file", "-p", "--quiet", ...names], {
      maxOutputBytes: 4 * 1024 * 1024,
    }).pipe(
      // Only a clean result is used: with a conflict, git's output holds its markers.
      Effect.map((result) => (result.exitCode === 0 ? result.stdout : null)),
      Effect.ensuring(
        Effect.promise(() =>
          NodeFSP.rm(folder, { recursive: true, force: true }).catch(() => undefined),
        ),
      ),
    );
  });

  /** Those of `paths` that the folder's own `.gitignore` files, or `extra` rules, leave out. */
  const ignored = Effect.fn("NoteRepository.ignored")(function* (
    root: string,
    paths: ReadonlyArray<string>,
    extra: string,
  ) {
    if (paths.length === 0) return new Set<string>();
    yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(NodePath.join(gitDir, "info"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(gitDir, "info", "exclude"), extra);
      },
      catch: failed,
    });
    const result = yield* run(
      "ignored",
      [
        "-c",
        "core.bare=false",
        `--git-dir=${gitDir}`,
        `--work-tree=${root}`,
        "check-ignore",
        "--no-index",
        "--stdin",
        "-z",
      ],
      { cwd: root, stdin: `${paths.join("\0")}\0`, maxOutputBytes: LIST_MAX_BYTES },
    );
    // Not knowing must not send what the user keeps out.
    if (result.exitCode > 1) return yield* new NoteSyncError({ reason: "failed" });
    return new Set(result.stdout.split("\0").filter(Boolean));
  });

  /** Packs what years of small changes left, without dropping versions still needed to join. */
  const tidy = Effect.gen(function* () {
    const { stdout } = yield* own("count", ["count-objects"]);
    if (Number.parseInt(stdout, 10) < LOOSE_OBJECT_LIMIT) return;
    yield* own("tidy", ["repack", "-a", "-d", "-k", "-q"], { timeoutMs: DOWNLOAD_TIMEOUT_MS });
  });

  return {
    directory,
    init,
    remoteBranch,
    /** The branch as last brought or sent. */
    tip,
    fetch,
    tree,
    read,
    record,
    keep,
    push,
    join,
    ignored,
    tidy,
    /** Git in the user's own folder, for what is only read there. */
    inFolder: (root: string, operation: string, args: ReadonlyArray<string>) =>
      run(operation, args, { cwd: root, maxOutputBytes: LIST_MAX_BYTES }).pipe(
        Effect.map((result) => (result.exitCode === 0 ? result.stdout : "")),
      ),
  };
});

export type NoteRepository = Effect.Success<ReturnType<typeof makeNoteRepository>>;
