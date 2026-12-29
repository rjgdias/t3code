// oxlint-disable effecttsgo/node-builtin-import -- links are refused through lstat, native realpath and O_NOFOLLOW, which Effect's FileSystem cannot do
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  SECOND_BRAIN_NOTE_MAX_BYTES,
  SecondBrainNoteUnsupportedError,
  SecondBrainOperationError,
  SecondBrainPathInvalidError,
} from "@t3tools/contracts/secondBrain";
import { ATOMIC_WRITE_TEMP_PREFIX } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";

import { isNoteName, isNoteSegment, nameKey } from "./notePaths.ts";

// A file OneDrive or iCloud has not downloaded holds a libuv pool thread until it arrives, and no
// timeout frees it. Two lanes leave half of the default pool to the rest of the server.
const READ_LANES = 2;
const READ_TIMEOUT = "10 seconds";
const SCAN_CONCURRENCY = 16;
const MAX_NOTES = 50_000;

const hasCode = (error: unknown, ...codes: ReadonlyArray<string>) =>
  codes.includes((error as NodeJS.ErrnoException | null)?.code ?? "");
const missing = (error: unknown) => hasCode(error, "ENOENT", "ENOTDIR");

/** Runs file system calls, whose failure names what was being done and never the note's text. */
export const attempt = <A>(operation: string, run: () => Promise<A>, path?: string) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new SecondBrainOperationError({
        operation,
        cause,
        ...(path === undefined ? {} : { path }),
      }),
  });

export const lstatOrNull = (target: string) =>
  NodeFSP.lstat(target).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });

// Windows' native realpath fails on some FUSE and cloud drives whose files open fine.
export const realPath = (target: string) =>
  NodeFSP.realpath(target).catch((error: unknown) => {
    if (missing(error)) throw error;
    return new Promise<string>((resolve, reject) =>
      NodeFS.realpath(target, (cause, resolved) => (cause ? reject(cause) : resolve(resolved))),
    );
  });

export interface NoteLocation {
  readonly absolute: string;
  /** Null when nothing is there. */
  readonly stat: NodeFS.Stats | null;
  /** The relative path, spelled as on disk where it exists. */
  readonly path: string;
}

/**
 * Where `segments` lead under `root`, itself already a real path. No link is followed below the
 * root, and the real path has to match what was asked for, which also refuses 8.3 aliases such as
 * `OBSIDI~1`. Callers repeat this right before they write. A process of the same user that swaps a
 * folder for a link in between is not guarded against.
 */
export const locate = Effect.fn("NoteFiles.locate")(function* (
  root: string,
  segments: ReadonlyArray<string>,
) {
  const requested = segments.join("/");
  const found = yield* attempt(
    "open the note's folder",
    async () => {
      let current = root;
      let existing = root;
      let stat: NodeFS.Stats | null = null;
      for (const [index, segment] of segments.entries()) {
        current = NodePath.join(current, segment);
        stat = await lstatOrNull(current);
        if (stat === null) break;
        const last = index === segments.length - 1;
        if (stat.isSymbolicLink() || (!last && !stat.isDirectory())) return null;
        existing = current;
      }
      const real = NodePath.relative(root, await realPath(existing))
        .split(NodePath.sep)
        .join("/");
      const named = NodePath.relative(root, existing).split(NodePath.sep).join("/");
      if (nameKey(real) !== nameKey(named)) return null;
      return { stat, path: real === "" ? requested : real + requested.slice(named.length) };
    },
    requested,
  );
  if (found === null) return yield* new SecondBrainPathInvalidError({ path: requested });
  return { ...found, absolute: NodePath.join(root, ...segments) } satisfies NoteLocation;
});

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The bytes as a note's text, its byte order mark included, or null when they are not text. */
export const noteText = (bytes: Uint8Array): string | null => {
  // A NUL is valid UTF-8, but no text editor's note holds one.
  if (bytes.includes(0)) return null;
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
};

const readWhole = async (
  absolute: string,
  limit: number,
): Promise<Uint8Array | "too-large" | null> => {
  const handle = await NodeFSP.open(
    absolute,
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    if (stat.size > limit) return "too-large";
    const bytes = await handle.readFile();
    return bytes.byteLength > limit ? "too-large" : bytes;
  } finally {
    await handle.close();
  }
};

export const makeReader = Effect.map(Semaphore.make(READ_LANES), (lanes) => {
  // Detached, so a read nobody waits for anymore keeps its lane until the system answers.
  const inLane = <A, E>(read: Effect.Effect<A, E>) =>
    // Interruptible even inside a write, whose check of the file must not outwait the timeout.
    Effect.uninterruptible(
      Effect.interruptible(lanes.take(1)).pipe(
        Effect.andThen(Effect.forkDetach(Effect.ensuring(read, lanes.release(1)))),
        Effect.flatMap((fiber) => Effect.interruptible(Fiber.join(fiber))),
      ),
    );
  const unsupported = (path: string, problem: "not-text" | "too-large") =>
    Effect.fail(new SecondBrainNoteUnsupportedError({ path, problem }));
  const bytes = Effect.fn("NoteFiles.readBytes")(function* (
    absolute: string,
    path: string,
    limit: number,
  ) {
    const result = yield* inLane(
      attempt("read the note", async () => ({ bytes: await readWhole(absolute, limit) }), path),
    ).pipe(
      Effect.timeoutOrElse({
        duration: READ_TIMEOUT,
        orElse: () =>
          Effect.fail(new SecondBrainOperationError({ operation: "read the note in time", path })),
      }),
    );
    if (result.bytes === null) return yield* unsupported(path, "not-text");
    if (result.bytes === "too-large") return yield* unsupported(path, "too-large");
    return result.bytes;
  });
  /** A note's whole text, its byte order mark included. */
  const text = Effect.fn("NoteFiles.read")(function* (absolute: string, path: string) {
    return (
      noteText(yield* bytes(absolute, path, SECOND_BRAIN_NOTE_MAX_BYTES)) ??
      (yield* unsupported(path, "not-text"))
    );
  });
  return { bytes, text };
});

export interface ScannedNote {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
}

/** Every note and folder under `root`. Hidden folders, links and other files are left out. */
export const scanNotes = (root: string) =>
  attempt("list the notes", async () => {
    const notes: ScannedNote[] = [];
    const folders: string[] = [];
    let complete = true;
    let level = [""];
    while (level.length > 0 && notes.length < MAX_NOTES) {
      const next: string[] = [];
      const pending = level.values();
      const work = async () => {
        for (const folder of pending) {
          const directory = NodePath.join(root, folder);
          let entries: NodeFS.Dirent[];
          try {
            entries = await NodeFSP.readdir(directory, { withFileTypes: true });
          } catch (error) {
            if (folder === "") throw error;
            complete = complete && missing(error);
            continue;
          }
          for (const entry of entries) {
            if (!isNoteSegment(entry.name) || entry.isSymbolicLink()) continue;
            const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
            if (entry.isDirectory()) {
              if (entry.name.startsWith(ATOMIC_WRITE_TEMP_PREFIX)) continue;
              folders.push(path);
              next.push(path);
            } else if (entry.isFile() && isNoteName(entry.name)) {
              const stat = await lstatOrNull(NodePath.join(directory, entry.name));
              if (!stat?.isFile()) continue;
              const { size, mtimeMs, ctimeMs } = stat;
              notes.push({ path, size, mtimeMs, ctimeMs });
            }
          }
        }
      };
      await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, work));
      level = next;
    }
    return { notes, folders, complete: complete && notes.length < MAX_NOTES };
  });
