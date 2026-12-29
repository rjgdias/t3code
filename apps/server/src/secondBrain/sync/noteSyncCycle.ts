// oxlint-disable effecttsgo/node-builtin-import -- the scan shares NoteFiles' lstat checks, which Effect's FileSystem cannot do
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { SECOND_BRAIN_NOTE_MAX_BYTES } from "@t3tools/contracts/secondBrain";
import {
  type NoteSyncConflict,
  NoteSyncError,
  type NoteSyncSkipped,
  type NoteSyncWithheld,
} from "@t3tools/contracts/secondBrainSync";
import { looksLikeSecret } from "@t3tools/shared/secretText";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { lstatOrNull, locate, noteText, scanNotes } from "../NoteFiles.ts";
import { fileSegments, isNoteName, isPortablePath, nameKey } from "../notePaths.ts";
import { keepTextStyle, withoutBom } from "../noteText.ts";
import {
  type NotesFolder,
  type SecondBrain,
  SYNCED_FILE_MAX_BYTES,
  type SyncedChange,
} from "../SecondBrain.ts";
import { gitBlobId } from "./gitBlob.ts";
import {
  type BaseFile,
  conflictCopyPath,
  type Files,
  isConflictCopyOf,
  type LocalFile,
  planSync,
  type RemoteFile,
  type SyncStep,
} from "./notePlan.ts";
import type { FileChange, NoteRepository, RepositoryTree } from "./NoteRepository.ts";
import { isAttachment, isHiddenPath } from "./repositoryCheck.ts";

/** Changes one turn of the notes folder's lock takes, so saving a note never waits long. */
const APPLY_BATCH = 20;
/** From this many notes on, all of them gone at once is a mistake and not a wish. */
const MASS_LOSS = 5;

type Brain = SecondBrain["Service"];

export interface ScannedFile {
  readonly stamp: string;
  readonly oid: string | null;
  readonly problem?: NoteSyncSkipped["reason"];
}

/** The ids of files that did not change since they were last read. */
export type ScanCache = Map<string, ScannedFile>;

export interface LocalFiles {
  readonly files: Map<string, LocalFile>;
  readonly skipped: ReadonlyArray<NoteSyncSkipped>;
  readonly complete: boolean;
}

export interface RemoteFiles {
  readonly files: ReadonlyMap<string, RemoteFile>;
  readonly sizes: ReadonlyMap<string, number>;
  readonly skipped: ReadonlyArray<NoteSyncSkipped>;
  /** Names the repository holds in a way that no file here may replace or be compared with. */
  readonly blocked: ReadonlySet<string>;
  readonly notes: number;
  /** Whether a new file would take the place of a file or folder of the repository. */
  readonly clashes: (path: string) => boolean;
}

/** `path`, unless it looks like it holds a secret itself. */
export const safePath = (path: string): string => {
  if (!looksLikeSecret(path)) return path;
  const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  return folder === "" || looksLikeSecret(folder) ? "…" : `${folder}/…`;
};

export const withheldNote = (path: string): NoteSyncWithheld => {
  const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  return {
    id: withheldId(nameKey(path)),
    path: looksLikeSecret(path) ? null : path,
    folder: looksLikeSecret(folder) ? "" : folder,
  };
};
export const withheldId = (key: string) => gitBlobId(Buffer.from(key)).slice(0, 32);

/** A note's text the way both sides compare it: no byte order mark, and one line ending. */
export const plainText = (text: string) => withoutBom(text).replaceAll("\r\n", "\n");

/**
 * Both versions as one text, or null when they changed the same place or have no version in
 * common. The result is `ours` when theirs has nothing to add.
 */
export const joinTexts = Effect.fn("NoteSync.joinTexts")(function* (
  repository: NoteRepository,
  ours: string,
  before: string | null,
  theirs: string,
) {
  if (ours === theirs) return ours;
  if (before === null) return null;
  if (before === ours) return theirs;
  return before === theirs ? ours : yield* repository.join(ours, before, theirs);
});

export function sortRemote(tree: RepositoryTree, platform: NodeJS.Platform): RemoteFiles {
  const files = new Map<string, RemoteFile>();
  const sizes = new Map<string, number>();
  const skipped: NoteSyncSkipped[] = [];
  const blocked = new Set(tree.others.map(nameKey));
  const fileKeys = new Set(blocked);
  const folderKeys = new Set<string>();
  let notes = 0;
  for (const { path } of tree.files) fileKeys.add(nameKey(path));
  for (const key of fileKeys) {
    for (let end = key.lastIndexOf("/"); end > 0; end = key.lastIndexOf("/", end - 1)) {
      folderKeys.add(key.slice(0, end));
    }
  }
  for (const file of tree.files) {
    if (isHiddenPath(file.path)) continue;
    const isNote = isNoteName(file.path);
    if (!isNote && !isAttachment(file.path)) continue;
    if (isNote) notes += 1;
    const key = nameKey(file.path);
    const reason =
      fileSegments(file.path) === null || (platform === "win32" && !isPortablePath(file.path))
        ? "name"
        : file.size > (isNote ? SECOND_BRAIN_NOTE_MAX_BYTES : SYNCED_FILE_MAX_BYTES)
          ? "too-large"
          : files.has(key)
            ? "same-name"
            : null;
    if (reason !== null) {
      skipped.push({ path: file.path, reason });
      if (reason !== "same-name") blocked.add(key);
      continue;
    }
    files.set(key, { path: file.path, oid: file.oid, mode: file.mode });
    sizes.set(file.oid, file.size);
  }
  const clashes = (path: string) => {
    const key = nameKey(path);
    if (folderKeys.has(key)) return true;
    for (let end = key.lastIndexOf("/"); end > 0; end = key.lastIndexOf("/", end - 1)) {
      if (fileKeys.has(key.slice(0, end))) return true;
    }
    return false;
  };
  return { files, sizes, skipped, blocked, notes, clashes };
}

/**
 * The files of the folder that belong in the repository: every note, and those other files that are
 * in the repository already.
 */
export const scanLocal = Effect.fn("NoteSync.scanLocal")(function* (
  brain: Brain,
  folder: NotesFolder,
  cache: ScanCache,
  base: Files<BaseFile>,
  remote: Files<RemoteFile>,
) {
  const files = new Map<string, LocalFile>();
  const skipped: NoteSyncSkipped[] = [];
  if (folder.state !== "ready") return { files, skipped, complete: true } satisfies LocalFiles;
  const { root } = folder;
  const scan = yield* scanNotes(root);
  const examine = Effect.fnUntraced(function* (
    path: string,
    stat: { readonly size: number; readonly mtimeMs: number; readonly ctimeMs: number },
  ) {
    const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const kept = cache.get(path);
    if (kept?.stamp === stamp) return kept;
    const isNote = isNoteName(path);
    const scanned = yield* brain
      .readBytes(
        NodePath.join(root, path),
        path,
        isNote ? SECOND_BRAIN_NOTE_MAX_BYTES : SYNCED_FILE_MAX_BYTES,
      )
      .pipe(
        Effect.map((bytes): ScannedFile =>
          isNote && noteText(bytes) === null
            ? { stamp, oid: null, problem: "not-text" }
            : { stamp, oid: gitBlobId(bytes) },
        ),
        Effect.catch((error) =>
          Effect.succeed<ScannedFile>(
            error._tag === "SecondBrainNoteUnsupportedError"
              ? { stamp, oid: null, problem: error.problem }
              : // Not kept: a file another program holds can be read the next time.
                { stamp: "", oid: null, problem: "unreadable" },
          ),
        ),
      );
    cache.set(path, scanned);
    return scanned;
  });
  const add = (path: string, scanned: ScannedFile) => {
    const key = nameKey(path);
    if (files.has(key)) {
      skipped.push({ path, reason: "same-name" });
      return;
    }
    files.set(key, { path, oid: scanned.oid });
    if (scanned.problem !== undefined) skipped.push({ path, reason: scanned.problem });
  };
  const notes = [...scan.notes].sort((left, right) => (left.path < right.path ? -1 : 1));
  const scanned = yield* Effect.forEach(notes, (note) => examine(note.path, note), {
    concurrency: 2,
  });
  notes.forEach((note, index) => add(note.path, scanned[index]!));
  // Attachments are looked up by name. So is a known note the scan did not list: a link or a
  // folder can have taken its place, which is no deletion.
  const others = new Map(
    [...base, ...remote].flatMap(([key, { path }]) =>
      files.has(key) || (isNoteName(path) && !base.has(key)) ? [] : [[key, path] as const],
    ),
  );
  const seen = new Set(notes.map(({ path }) => path));
  yield* Effect.forEach(
    others,
    ([key, path]) =>
      Effect.gen(function* () {
        const segments = fileSegments(path);
        if (segments === null) return;
        const location = yield* locate(root, segments).pipe(Effect.orElseSucceed(() => null));
        if (location?.stat === null) return;
        if (location === null || !location.stat.isFile()) {
          files.set(key, { path, oid: null });
          return;
        }
        seen.add(location.path);
        add(location.path, yield* examine(location.path, location.stat));
      }),
    { concurrency: 2, discard: true },
  );
  for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
  return { files, skipped, complete: scan.complete } satisfies LocalFiles;
});

/** Leaves out the names the repository holds in a way that cannot be compared. */
export const planWith = (local: LocalFiles, remote: RemoteFiles, base: Files<BaseFile>) => {
  const open = <A>(files: Files<A>) =>
    remote.blocked.size === 0
      ? files
      : new Map([...files].filter(([key]) => !remote.blocked.has(key)));
  return planSync({
    local: open(local.files),
    remote: remote.files,
    base: open(base),
    complete: local.complete,
  });
};

/** Whether another git program stopped halfway in a notes folder that is a repository itself. */
const isBusy = (root: string) =>
  Effect.promise(async () => {
    const names = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];
    for (const name of names) {
      if (await lstatOrNull(NodePath.join(root, ".git", name)).catch(() => null)) return true;
    }
    return false;
  });

/** What git leaves out besides the folder's own `.gitignore` files, which it reads itself. */
export const ignoreRules = Effect.fn("NoteSync.ignoreRules")(function* (
  repository: NoteRepository,
  root: string,
  tree: RepositoryTree,
) {
  const own = yield* Effect.promise(() =>
    NodeFSP.readFile(NodePath.join(root, ".git", "info", "exclude"), "utf8").catch(() => ""),
  );
  const shared = tree.files.find(({ path }) => path === ".gitignore");
  if (shared === undefined || shared.size > SECOND_BRAIN_NOTE_MAX_BYTES) return own;
  const contents = (yield* repository.read([shared])).get(shared.oid);
  return `${contents === undefined ? "" : Buffer.from(contents).toString("utf8")}\n${own}`;
});

export interface CycleResult {
  readonly base: Files<BaseFile>;
  readonly conflicts: ReadonlyArray<NoteSyncConflict>;
  /** By key: what stays here, and the version it was decided for. */
  readonly held: ReadonlyMap<string, string>;
  readonly withheld: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<NoteSyncSkipped>;
  readonly restored: boolean;
  /** A note changed while it was being synced, so there is more to do. */
  readonly again: boolean;
}

export interface CycleInput {
  readonly brain: Brain;
  readonly folder: NotesFolder;
  readonly repository: NoteRepository;
  readonly platform: NodeJS.Platform;
  readonly cache: ScanCache;
  readonly base: Files<BaseFile>;
  readonly released: ReadonlySet<string>;
  readonly fetch: Effect.Effect<string | null, NoteSyncError>;
  readonly push: (commit: string) => Effect.Effect<boolean, NoteSyncError>;
  readonly saveBase: (base: Files<BaseFile>) => Effect.Effect<void, NoteSyncError>;
  readonly onConflict: (conflict: NoteSyncConflict) => Effect.Effect<void, NoteSyncError>;
  /** Runs once there is something to bring or send. */
  readonly onWork: Effect.Effect<void>;
}

export const EMPTY_TREE: RepositoryTree = { files: [], others: [] };

/** Brings what changed in the repository, then sends what changed here. */
export const syncOnce = Effect.fn("NoteSync.syncOnce")(function* (input: CycleInput) {
  const { brain, folder, repository } = input;
  const base = new Map(input.base);
  const conflicts: NoteSyncConflict[] = [];
  let restored = false;
  const readLocal = (path: string, oid: string) =>
    brain.readBytes(NodePath.join(folder.root, path), path, SYNCED_FILE_MAX_BYTES).pipe(
      Effect.map((bytes) => (gitBlobId(bytes) === oid ? bytes : null)),
      Effect.orElseSucceed(() => null),
    );
  if (yield* isBusy(folder.root)) return yield* new NoteSyncError({ reason: "folder-busy" });

  // Another computer can send first, and then its changes have to come here before ours go.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const tip = yield* input.fetch;
    const tree = tip === null ? EMPTY_TREE : yield* repository.tree(tip);
    const remote = sortRemote(tree, input.platform);
    const knownNotes = [...base.values()].filter(({ path }) => isNoteName(path)).length;
    if ((tip === null && base.size > 0) || (knownNotes >= MASS_LOSS && remote.notes === 0)) {
      return yield* new NoteSyncError({ reason: "repository-emptied" });
    }
    const local = yield* scanLocal(brain, folder, input.cache, base, remote.files);
    const holdsNote = [...local.files.values()].some(({ path }) => isNoteName(path));
    if (
      !holdsNote &&
      base.size > 0 &&
      (knownNotes >= MASS_LOSS || folder.state === "not-created")
    ) {
      base.clear();
      restored = true;
    }
    const skipped = [...remote.skipped, ...local.skipped];
    let again = false;

    const steps = planWith(local, remote, base).filter(
      ({ kind }) => kind !== "send" && kind !== "remove",
    );
    if (steps.some(({ kind }) => kind !== "forget")) yield* input.onWork;
    for (let start = 0; start < steps.length; start += APPLY_BATCH) {
      const applied = yield* applyHere({
        ...input,
        steps: steps.slice(start, start + APPLY_BATCH),
        base,
        local,
        remote,
        readLocal,
        skipped,
        conflicts,
      });
      again ||= applied.again;
      yield* input.saveBase(base);
    }

    const outgoing = yield* prepareSend({ ...input, base, local, remote, tree, readLocal });
    again ||= outgoing.again;
    skipped.push(...outgoing.skipped);
    if (outgoing.changes.length > 0) {
      yield* input.onWork;
      const commit = yield* repository.record({
        parent: tip,
        changes: outgoing.changes,
        message: `Update notes from ${NodeOS.hostname()}`,
        identity: yield* identityOf(repository, folder.state === "ready" ? folder.root : null),
      });
      if (!(yield* input.push(commit))) continue;
    }
    for (const [key, file] of outgoing.settled) {
      if (file === null) base.delete(key);
      else base.set(key, file);
    }
    yield* input.saveBase(base);
    return {
      base,
      conflicts,
      held: outgoing.held,
      withheld: outgoing.withheld,
      skipped,
      restored,
      again,
    } satisfies CycleResult;
  }
  return yield* new NoteSyncError({ reason: "failed" });
});

/** The machine's own git identity. Without one, a neutral one for these records only. */
const identityOf = Effect.fn("NoteSync.identityOf")(function* (
  repository: NoteRepository,
  root: string | null,
) {
  const read = (key: string) =>
    repository
      .inFolder(root ?? repository.directory, "identity", ["config", "--get", key])
      .pipe(Effect.map((value) => value.replaceAll(/[<>\p{Cc}]/gu, "").trim()));
  const name = yield* read("user.name");
  const email = yield* read("user.email");
  return name !== "" && email !== ""
    ? { name, email }
    : { name: "T3 Code", email: "notes@t3code.invalid" };
});

const applyHere = Effect.fn("NoteSync.applyHere")(function* (
  input: CycleInput & {
    readonly steps: ReadonlyArray<SyncStep>;
    readonly base: Map<string, BaseFile>;
    readonly local: LocalFiles;
    readonly remote: RemoteFiles;
    readonly readLocal: (path: string, oid: string) => Effect.Effect<Uint8Array | null>;
    readonly skipped: NoteSyncSkipped[];
    readonly conflicts: NoteSyncConflict[];
  },
) {
  const { brain, folder, repository, base, local, remote } = input;
  let again = false;
  const contents = yield* repository.read(
    input.steps.flatMap((step) =>
      step.kind === "write" || step.kind === "join"
        ? [
            { oid: step.remote.oid, size: remote.sizes.get(step.remote.oid) ?? 0 },
            // Only text is joined, so the version before an attachment is of no use.
            ...(step.kind === "join" && step.base !== null && isNoteName(step.remote.path)
              ? [{ oid: step.base.remote, size: SECOND_BRAIN_NOTE_MAX_BYTES }]
              : []),
          ]
        : [],
    ),
  );
  const textOf = (oid: string) => {
    const bytes = contents.get(oid);
    return bytes === undefined ? null : noteText(bytes);
  };
  const changes: Array<{
    readonly change: SyncedChange;
    readonly done: Effect.Effect<void, NoteSyncError>;
  }> = [];
  const plan = (change: SyncedChange, done: () => void) =>
    changes.push({ change, done: Effect.sync(done) });

  for (const step of input.steps) {
    if (step.kind === "forget") base.delete(step.key);
    if (step.kind === "trash") {
      plan({ path: step.path, expected: step.expected, contents: null }, () => {
        base.delete(step.key);
        local.files.delete(step.key);
      });
    }
    if (step.kind === "carry") {
      const bytes = yield* input.readLocal(step.local.path, step.local.oid);
      if (bytes === null) {
        again = true;
        continue;
      }
      const { key, remote: target } = step.to;
      const [outcome] = yield* brain
        .applySynced(folder.key, [{ path: target.path, expected: null, contents: bytes }])
        .pipe(Effect.orElseSucceed(() => ["failed" as const]));
      if (outcome !== "done") {
        again = true;
        continue;
      }
      base.set(key, { path: target.path, local: "", remote: target.oid });
      local.files.set(key, { path: target.path, oid: step.local.oid });
      plan({ path: step.local.path, expected: step.local.oid, contents: null }, () => {
        base.delete(step.key);
        local.files.delete(step.key);
      });
    }
    if (step.kind !== "write" && step.kind !== "join") continue;
    const bytes = contents.get(step.remote.oid);
    const isNote = isNoteName(step.remote.path);
    const text = isNote ? textOf(step.remote.oid) : null;
    if (bytes === undefined || (isNote && text === null)) {
      input.skipped.push({
        path: step.remote.path,
        reason: bytes === undefined ? "not-written" : "not-text",
      });
      continue;
    }
    const here = step.kind === "join" ? step.local : { path: step.path, oid: step.expected };
    const current = here.oid === null ? null : yield* input.readLocal(here.path, here.oid);
    if (here.oid !== null && current === null) {
      again = true;
      continue;
    }
    const currentText = current === null || !isNote ? null : noteText(current);
    /** The repository's text with this file's line endings. */
    const styled = (next: string) =>
      currentText === null ? Buffer.from(next) : Buffer.from(keepTextStyle(currentText, next));
    const write = (next: Uint8Array, isRemote: boolean, copy?: string) =>
      plan({ path: here.path, expected: here.oid, contents: next, copy }, () => {
        const oid = gitBlobId(next);
        local.files.set(step.key, { path: here.path, oid });
        if (step.kind === "write" && step.renamedFrom !== undefined) {
          base.set(step.renamedFrom, {
            path: step.remote.path,
            local: "",
            remote: step.remote.oid,
          });
          return;
        }
        base.set(step.key, {
          path: step.remote.path,
          local: isRemote ? oid : "",
          remote: step.remote.oid,
        });
      });
    if (step.kind === "write") {
      write(text === null ? bytes : styled(text), true);
      continue;
    }
    const settle = (isRemote: boolean) =>
      base.set(step.key, {
        path: step.remote.path,
        local: isRemote ? step.local.oid : "",
        remote: step.remote.oid,
      });
    if (step.local.oid === step.remote.oid) {
      settle(true);
      continue;
    }
    if (text !== null && currentText !== null) {
      const ours = plainText(currentText);
      const theirs = plainText(text);
      const before = step.base === null ? null : textOf(step.base.remote);
      const joined = yield* joinTexts(
        repository,
        ours,
        before === null ? null : plainText(before),
        theirs,
      );
      if (joined === ours) {
        settle(ours === theirs);
        continue;
      }
      if (joined !== null) {
        write(styled(joined), joined === theirs);
        continue;
      }
    }
    const kept = [...local.files.values()].find(
      ({ path, oid }) => oid === step.local.oid && isConflictCopyOf(here.path, path),
    );
    const now = yield* DateTime.nowInCurrentZone.pipe(
      Effect.provide(DateTime.layerCurrentZoneLocal),
    );
    const copy =
      kept?.path ??
      conflictCopyPath(
        here.path,
        {
          date: DateTime.formatIsoDate(now),
          time: DateTime.format(now, {
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
            locale: "en-GB",
          }),
          computer: NodeOS.hostname(),
        },
        (key) => local.files.has(key) || remote.files.has(key),
      );
    const conflict: NoteSyncConflict = {
      id: withheldId(copy),
      path: here.path,
      copy,
      at: DateTime.formatIso(now),
    };
    // Taken at once, so a second conflict of this batch picks another name.
    if (kept === undefined) local.files.set(nameKey(copy), { path: copy, oid: null });
    write(text === null ? bytes : styled(text), true, kept === undefined ? copy : undefined);
    const written = changes.pop()!;
    changes.push({
      change: written.change,
      done: written.done.pipe(
        Effect.andThen(
          Effect.sync(() => {
            local.files.set(nameKey(copy), { path: copy, oid: step.local.oid });
            input.conflicts.push(conflict);
          }),
        ),
        Effect.andThen(input.onConflict(conflict)),
      ),
    });
  }

  if (changes.length === 0) return { again };
  const outcomes = yield* brain
    .applySynced(
      folder.key,
      changes.map(({ change }) => change),
    )
    .pipe(Effect.mapError((cause) => new NoteSyncError({ reason: "folder", cause })));
  for (const [index, { change, done }] of changes.entries()) {
    const outcome = outcomes[index];
    if (outcome === "done") yield* done;
    else if (outcome === "changed") again = true;
    else input.skipped.push({ path: change.path, reason: "not-written" });
  }
  return { again };
});

const prepareSend = Effect.fn("NoteSync.prepareSend")(function* (
  input: CycleInput & {
    readonly base: ReadonlyMap<string, BaseFile>;
    readonly local: LocalFiles;
    readonly remote: RemoteFiles;
    readonly tree: RepositoryTree;
    readonly readLocal: (path: string, oid: string) => Effect.Effect<Uint8Array | null>;
  },
) {
  const { repository, folder, base, local, remote } = input;
  const steps = planWith(local, remote, base);
  const changes: FileChange[] = [];
  const settled = new Map<string, BaseFile | null>();
  const held = new Map<string, string>();
  const withheld: string[] = [];
  const skipped: NoteSyncSkipped[] = [];
  let again = false;
  const sends = steps.filter((step) => step.kind === "send");
  const added = sends.filter(({ key, remote: there }) => there === null && !base.has(key));
  const ignored =
    added.length === 0
      ? new Set<string>()
      : yield* repository.ignored(
          folder.root,
          added.map(({ local: file }) => file.path),
          yield* ignoreRules(repository, folder.root, input.tree),
        );
  const before = yield* repository.read(
    sends.flatMap(({ remote: there }) =>
      there === null ? [] : [{ oid: there.oid, size: remote.sizes.get(there.oid) ?? 0 }],
    ),
  );
  for (const step of steps) {
    if (step.kind === "forget") settled.set(step.key, null);
    if (step.kind === "remove") {
      changes.push({ path: step.remote.path, contents: null });
      settled.set(step.key, null);
    }
    if (step.kind !== "send") continue;
    const { path, oid } = step.local;
    const hold = (reason: NoteSyncSkipped["reason"]) => {
      held.set(step.key, oid);
      skipped.push({ path, reason });
    };
    if (ignored.has(path)) {
      hold("ignored");
      continue;
    }
    if (step.remote === null && remote.clashes(path)) {
      hold("same-name");
      continue;
    }
    const bytes = yield* input.readLocal(path, oid);
    if (bytes === null) {
      again = true;
      continue;
    }
    const text = isNoteName(path) ? noteText(bytes) : null;
    if (!input.released.has(step.key) && [path, text ?? ""].some(looksLikeSecret)) {
      held.set(step.key, oid);
      withheld.push(path);
      continue;
    }
    const there = step.remote === null ? undefined : before.get(step.remote.oid);
    const thereText = there === undefined || text === null ? null : noteText(there);
    const contents =
      text === null || thereText === null ? bytes : Buffer.from(keepTextStyle(thereText, text));
    const sent = gitBlobId(contents);
    const target = step.remote?.path ?? path;
    settled.set(step.key, { path: target, local: oid, remote: sent });
    if (sent === step.remote?.oid) continue;
    changes.push({ path: target, mode: step.remote?.mode ?? "100644", contents });
  }
  return { changes, settled, held, withheld, skipped, again };
});
