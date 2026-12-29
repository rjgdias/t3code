import { nameKey } from "../notePaths.ts";

/** A file in the notes folder. */
export interface LocalFile {
  readonly path: string;
  /** Null when something is there that can be neither sent nor replaced now. */
  readonly oid: string | null;
}

/** A file in the repository. */
export interface RemoteFile {
  readonly path: string;
  readonly oid: string;
  readonly mode: string;
}

/**
 * What this folder and the repository last agreed on for one file. It is written only once the file
 * really is on disk: a note that could not be written stays "new in the repository", and is never
 * taken for one the user deleted.
 */
export interface BaseFile {
  /** The path as the repository spells it. */
  readonly path: string;
  /** The file on disk then. Empty when it still has to be sent. */
  readonly local: string;
  readonly remote: string;
}

/** By `nameKey`. */
export type Files<A> = ReadonlyMap<string, A>;

export type SyncStep =
  /** Both sides are gone. */
  | { readonly kind: "forget"; readonly key: string }
  | {
      readonly kind: "write";
      readonly key: string;
      readonly path: string;
      readonly expected: string | null;
      readonly remote: RemoteFile;
      /** The file was renamed here, and this is the edit another computer made under its old name. */
      readonly renamedFrom?: string;
    }
  | {
      readonly kind: "trash";
      readonly key: string;
      readonly path: string;
      readonly expected: string;
    }
  /** The file was renamed in the repository and edited here under its old name. */
  | {
      readonly kind: "carry";
      readonly key: string;
      readonly local: { readonly path: string; readonly oid: string };
      readonly to: { readonly key: string; readonly remote: RemoteFile };
    }
  /** Both sides changed, or there is no common version to tell who did. */
  | {
      readonly kind: "join";
      readonly key: string;
      readonly local: { readonly path: string; readonly oid: string };
      readonly remote: RemoteFile;
      readonly base: BaseFile | null;
    }
  | {
      readonly kind: "send";
      readonly key: string;
      readonly local: { readonly path: string; readonly oid: string };
      readonly remote: RemoteFile | null;
    }
  | { readonly kind: "remove"; readonly key: string; readonly remote: RemoteFile };

/** The files that appeared on one side with exactly this content, when there is only one. */
function appeared<A extends { readonly oid: string | null }>(
  side: Files<A>,
  base: Files<BaseFile>,
): (oid: string) => readonly [string, A] | null {
  const byOid = new Map<string, readonly [string, A] | null>();
  for (const [key, file] of side) {
    if (file.oid === null || base.has(key)) continue;
    byOid.set(file.oid, byOid.has(file.oid) ? null : [key, file]);
  }
  return (oid) => byOid.get(oid) ?? null;
}

/**
 * What to do with each file, given both sides and what they last agreed on. Deleting on one side
 * never wins over an edit on the other. `complete` is false when the folder could not be listed as
 * a whole, and then a missing file means nothing.
 */
export function planSync(input: {
  readonly local: Files<LocalFile>;
  readonly remote: Files<RemoteFile>;
  readonly base: Files<BaseFile>;
  readonly complete: boolean;
}): ReadonlyArray<SyncStep> {
  const { local, remote, base, complete } = input;
  const steps: SyncStep[] = [];
  const done = new Set<string>();
  const newHere = appeared(local, base);
  const newThere = appeared(remote, base);
  for (const [key, before] of base) {
    const here = local.get(key);
    const there = remote.get(key);
    if (here === undefined && there !== undefined && there.oid !== before.remote && complete) {
      const [toKey, moved] = newHere(before.local) ?? [];
      if (toKey === undefined || moved === undefined || remote.has(toKey)) continue;
      steps.push({
        kind: "write",
        key: toKey,
        path: moved.path,
        expected: moved.oid,
        remote: there,
        renamedFrom: key,
      });
      done.add(key).add(toKey);
    } else if (there === undefined && here?.oid && here.oid !== before.local) {
      const [toKey, moved] = newThere(before.remote) ?? [];
      if (toKey === undefined || moved === undefined || local.has(toKey)) continue;
      steps.push({
        kind: "carry",
        key,
        local: { path: here.path, oid: here.oid },
        to: { key: toKey, remote: moved },
      });
      done.add(key).add(toKey);
    }
  }
  for (const key of new Set([...base.keys(), ...local.keys(), ...remote.keys()])) {
    if (done.has(key)) continue;
    const before = base.get(key) ?? null;
    const here = local.get(key);
    const there = remote.get(key) ?? null;
    if (here === undefined) {
      if (there === null) steps.push({ kind: "forget", key });
      else if (before === null || there.oid !== before.remote) {
        steps.push({ kind: "write", key, path: there.path, expected: null, remote: there });
      } else if (complete) steps.push({ kind: "remove", key, remote: there });
      continue;
    }
    if (here.oid === null) continue;
    const file = { path: here.path, oid: here.oid };
    const changedHere = before === null || here.oid !== before.local;
    if (there === null) {
      steps.push(
        changedHere
          ? { kind: "send", key, local: file, remote: null }
          : { kind: "trash", key, path: here.path, expected: here.oid },
      );
      continue;
    }
    const changedThere = before === null || there.oid !== before.remote;
    if (changedHere && changedThere) {
      steps.push({ kind: "join", key, local: file, remote: there, base: before });
    } else if (changedHere) steps.push({ kind: "send", key, local: file, remote: there });
    else if (changedThere) {
      steps.push({ kind: "write", key, path: here.path, expected: here.oid, remote: there });
    }
  }
  return steps;
}

const COPY = /^ \(conflito \d{4}-\d{2}-\d{2} \d{2}h\d{2}, [^()]*\)(?: \d+)?$/;
const splitName = (path: string) => {
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  const name = path.slice(folder.length);
  const dot = name.lastIndexOf(".");
  return { folder, stem: name.slice(0, dot), extension: name.slice(dot) };
};

/** `Nota (conflito 2026-01-31 14h30, PC-DE-CASA).md`, which no file has yet. */
export function conflictCopyPath(
  path: string,
  when: { readonly date: string; readonly time: string; readonly computer: string },
  isTaken: (key: string) => boolean,
): string {
  const { folder, stem, extension } = splitName(path);
  const computer = when.computer
    .toWellFormed()
    .replaceAll(/[^\p{L}\p{N}._ -]/gu, "")
    .trim()
    .slice(0, 40);
  const [hour = "00", minute = "00"] = when.time.split(":");
  const label = `(conflito ${when.date} ${hour}h${minute}, ${computer || "computador"})`;
  for (let count = 1; ; count += 1) {
    const copy = `${folder}${stem.slice(0, 150)} ${label}${count === 1 ? "" : ` ${count}`}${extension}`;
    if (!isTaken(nameKey(copy))) return copy;
  }
}

/** Whether `candidate` is a conflict copy of `path`, made before a sync was cut short. */
export function isConflictCopyOf(path: string, candidate: string): boolean {
  const original = splitName(path);
  const copy = splitName(candidate);
  const stem = original.stem.slice(0, 150);
  return (
    original.folder === copy.folder &&
    original.extension === copy.extension &&
    copy.stem.startsWith(stem) &&
    COPY.test(copy.stem.slice(stem.length))
  );
}
