// oxlint-disable effecttsgo/node-builtin-import -- moves and trash walks share NoteFiles' lstat checks, which Effect's FileSystem cannot do
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  SECOND_BRAIN_LINK_UPDATE_LIMIT,
  SECOND_BRAIN_LIST_PAGE_SIZE,
  SECOND_BRAIN_NOTE_MAX_BYTES,
  SECOND_BRAIN_PENDING_SUGGESTION_LIMIT,
  TEAMMATE_MEMORY_ARCHIVE,
  type SecondBrainActivity,
  type SecondBrainApproveInput,
  type SecondBrainCreateInput,
  type SecondBrainDeleteInput,
  type SecondBrainError,
  SecondBrainFolderUnavailableError,
  type SecondBrainGraphResult,
  type SecondBrainLinkUpdate,
  type SecondBrainLinkUpdatesInput,
  type SecondBrainLinkUpdatesResult,
  type SecondBrainListInput,
  type SecondBrainListResult,
  type SecondBrainNote,
  SecondBrainNoteChangedError,
  SecondBrainNoteExistsError,
  SecondBrainNoteNotFoundError,
  SecondBrainNoteUnsupportedError,
  SecondBrainOperationError,
  SecondBrainPathInvalidError,
  type SecondBrainRelinkInput,
  type SecondBrainRelinkResult,
  type SecondBrainRenameInput,
  type SecondBrainRestoreInput,
  type SecondBrainSaveInput,
  type SecondBrainSearchResult,
  SecondBrainSecretRefusedError,
  type SecondBrainSetFolderInput,
  type SecondBrainStatus,
  type SecondBrainSuggestion,
  type SecondBrainSuggestionDetail,
  SecondBrainSuggestionLimitError,
  type SecondBrainSuggestionSource,
  type SecondBrainSuggestionsResult,
  type SecondBrainTagsResult,
  type SecondBrainTrashItem,
  type SecondBrainTrashResult,
  type SecondBrainWriteResult,
} from "@t3tools/contracts/secondBrain";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath } from "@t3tools/shared/path";
import { looksLikeSecret } from "@t3tools/shared/secretText";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { isFilesystemRoot } from "../worktreesDirectory.ts";
import { attempt, locate, lstatOrNull, makeReader, realPath } from "./NoteFiles.ts";
import { makeNoteIndex } from "./NoteIndex.ts";
import { buildNoteGraph } from "./NoteGraph.ts";
import {
  fileSegments,
  isFolderPath,
  isNoteName,
  isNoteSegment,
  isPortablePath,
  isTeammateMemoryPath,
  nameKey,
  noteSegments,
} from "./notePaths.ts";
import { isLinkable } from "./noteRelink.ts";
import * as NoteSuggestions from "./NoteSuggestions.ts";
import { keepTextStyle, noteTitle, withoutBom } from "./noteText.ts";
import { gitBlobId } from "./sync/gitBlob.ts";

/** The largest file besides notes that comes and goes with their repository. */
export const SYNCED_FILE_MAX_BYTES = 10 * 1024 * 1024;

const TRASH = ".trash";
const TRASH_ITEM = /^t3-(\d{1,15})-[0-9a-f]{12}$/;
const TRASH_LIST_LIMIT = 200;

export interface SecondBrainSuggestInput {
  readonly path: string;
  readonly contents: string;
  readonly reason: string;
  /** The revision the agent read. Without one the suggestion is a new note. */
  readonly revision?: string | undefined;
  /** Proposes to move the note to the archive beside it. Needs a `revision`; `contents` is its text. */
  readonly archives?: boolean | undefined;
  readonly source?: SecondBrainSuggestionSource | undefined;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
}

/** One note of a folder read as a whole. The same object comes back while the file is the same. */
export interface FolderNote {
  readonly path: string;
  /** Null when the file could not be read as text. */
  readonly contents: string | null;
  readonly revision: string;
  readonly modifiedAt: number;
}

export interface FolderNotes extends Pick<SecondBrainStatus, "state" | "isDefault"> {
  /** By path. */
  readonly notes: ReadonlyArray<FolderNote>;
  /** The folder holds more than `notes`. */
  readonly partial: boolean;
}

/** A change that came from the notes' repository. */
export interface SyncedChange {
  readonly path: string;
  /** The git blob id of the file as last read; null when there was none. */
  readonly expected: string | null;
  /** Null moves the file to the trash. */
  readonly contents: Uint8Array | null;
  /** Where the current text goes first, when both versions are kept. */
  readonly copy?: string | undefined;
}

/** "changed" leaves a file that is not the expected one as it is. */
export type SyncedOutcome = "done" | "changed" | "failed";

/** Longer notes are read again each time instead of being kept in memory. */
const KEPT_NOTE_LENGTH = 64 * 1024;

/**
 * The user's Markdown notes. Agents reach `search`, `read` and `suggest` only: `approve` and every
 * other write are offered to signed-in clients and must never become an agent tool.
 */
export class SecondBrain extends Context.Service<
  SecondBrain,
  {
    readonly status: Effect.Effect<SecondBrainStatus, SecondBrainError>;
    readonly setFolder: (
      input: SecondBrainSetFolderInput,
    ) => Effect.Effect<SecondBrainStatus, SecondBrainError>;
    readonly list: (
      input: SecondBrainListInput,
    ) => Effect.Effect<SecondBrainListResult, SecondBrainError>;
    readonly search: (
      query: string,
      tag?: string,
    ) => Effect.Effect<SecondBrainSearchResult, SecondBrainError>;
    readonly tags: Effect.Effect<SecondBrainTagsResult, SecondBrainError>;
    readonly graph: (
      known: string | null,
    ) => Effect.Effect<SecondBrainGraphResult, SecondBrainError>;
    readonly read: (path: string) => Effect.Effect<SecondBrainNote, SecondBrainError>;
    /** The notes right inside one folder, from disk and without the index of the whole vault. */
    readonly readFolder: (
      folder: string,
      limit: number,
    ) => Effect.Effect<FolderNotes, SecondBrainError>;
    readonly create: (
      input: SecondBrainCreateInput,
    ) => Effect.Effect<SecondBrainWriteResult, SecondBrainError>;
    readonly save: (
      input: SecondBrainSaveInput,
    ) => Effect.Effect<SecondBrainWriteResult, SecondBrainError>;
    readonly rename: (
      input: SecondBrainRenameInput,
    ) => Effect.Effect<SecondBrainWriteResult, SecondBrainError>;
    /** Moves a note into another folder. A name taken there gets a number, so nothing is replaced. */
    readonly moveInto: (
      input: SecondBrainDeleteInput & { readonly folder: string },
    ) => Effect.Effect<SecondBrainWriteResult, SecondBrainError>;
    /** The notes whose links have to change for a rename, whether or not it happened yet. */
    readonly linkUpdates: (
      input: SecondBrainLinkUpdatesInput,
    ) => Effect.Effect<SecondBrainLinkUpdatesResult, SecondBrainError>;
    /** Changes those links once the note has its new path. A note that fails keeps its text. */
    readonly relink: (
      input: SecondBrainRelinkInput,
    ) => Effect.Effect<SecondBrainRelinkResult, SecondBrainError>;
    /** Moves the note to the folder's trash. */
    readonly remove: (
      input: SecondBrainDeleteInput,
    ) => Effect.Effect<SecondBrainTrashItem, SecondBrainError>;
    readonly trash: Effect.Effect<SecondBrainTrashResult, SecondBrainError>;
    readonly restore: (
      input: SecondBrainRestoreInput,
    ) => Effect.Effect<SecondBrainWriteResult, SecondBrainError>;
    /** Records an agent's proposal. Nothing in the notes folder changes. */
    readonly suggest: (
      input: SecondBrainSuggestInput,
    ) => Effect.Effect<SecondBrainSuggestion, SecondBrainError>;
    readonly suggestions: Effect.Effect<SecondBrainSuggestionsResult, SecondBrainError>;
    readonly suggestion: (
      id: string,
    ) => Effect.Effect<SecondBrainSuggestionDetail, SecondBrainError>;
    /** Fails and keeps the suggestion when the note is not the one the user compared it with. */
    readonly approve: (
      input: SecondBrainApproveInput,
    ) => Effect.Effect<SecondBrainWriteResult, SecondBrainError>;
    readonly reject: (id: string) => Effect.Effect<void, SecondBrainError>;
    /** The notes folder as the sync sees it. `key` tells one folder from another. */
    readonly syncFolder: Effect.Effect<NotesFolder, SecondBrainError>;
    /** A file's bytes, in the same few lanes as every other read of the folder. */
    readonly readBytes: (
      absolute: string,
      path: string,
      limit: number,
    ) => Effect.Effect<Uint8Array, SecondBrainError>;
    /** Writes what the notes' repository holds, one outcome per change. Never an agent's tool. */
    readonly applySynced: (
      key: string,
      changes: ReadonlyArray<SyncedChange>,
    ) => Effect.Effect<ReadonlyArray<SyncedOutcome>, SecondBrainError>;
    readonly activity: Stream.Stream<SecondBrainActivity>;
  }
>()("t3/secondBrain/SecondBrain") {}

export interface NotesFolder extends SecondBrainStatus {
  /** The real path, which exists only when the state is ready. */
  readonly root: string;
  /** Names the folder a suggestion belongs to. */
  readonly key: string;
}

const relinkProblem = (
  error: SecondBrainError,
): SecondBrainRelinkResult["failed"][number]["reason"] => {
  switch (error._tag) {
    case "SecondBrainNoteChangedError":
      return "changed";
    case "SecondBrainNoteNotFoundError":
      return "missing";
    case "SecondBrainNoteUnsupportedError":
    case "SecondBrainPathInvalidError":
      return "unsupported";
    default:
      return "failed";
  }
};

const hasCode = (error: unknown, ...codes: ReadonlyArray<string>) =>
  codes.includes((error as NodeJS.ErrnoException | null)?.code ?? "");

const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const suggestions = yield* NoteSuggestions.NoteSuggestions;
  const writeServices = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const reader = yield* makeReader;
  const readText = reader.text;
  // One writer at a time: the check of a revision and the write after it must not interleave.
  const writing = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);
  // Starts at the clock, so a client that reconnects after a restart sees a new generation.
  let generation = yield* Clock.currentTimeMillis;
  const changed = Effect.suspend(() => {
    generation += 1;
    return PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  });
  const index = yield* makeNoteIndex({ read: readText, onFilled: changed });
  const defaultDirectory = path.join(config.stateDir, "second-brain", "notes");

  const inspectFolder = (setting: string) =>
    Effect.promise(async (): Promise<NotesFolder> => {
      const expanded = setting === "" ? defaultDirectory : expandHomePath(setting, home);
      const directory =
        path.isAbsolute(expanded) && !isNetworkPath(expanded) ? path.resolve(expanded) : expanded;
      const isDefault = path.relative(defaultDirectory, directory) === "";
      const folder = (state: SecondBrainStatus["state"], root = directory): NotesFolder => ({
        directory,
        isDefault,
        state,
        root,
        key: isDefault ? "default" : platform === "win32" ? root.toLowerCase() : root,
      });
      const usable = (candidate: string) =>
        path.isAbsolute(candidate) &&
        !isNetworkPath(candidate) &&
        !isFilesystemRoot(candidate, path);
      if (!usable(directory)) return folder("refused");
      let root: string;
      try {
        root = await realPath(directory);
      } catch (error) {
        if (!hasCode(error, "ENOENT", "ENOTDIR")) return folder("unreadable");
        return folder(isDefault ? "not-created" : "missing");
      }
      if (!usable(root)) return folder("refused", root);
      if (!isDefault) {
        // Notes there would show T3 Code's own files, and a write could replace them.
        const state = await realPath(config.stateDir).catch(() => config.stateDir);
        if (isWithinRoot(path, root, state) || isWithinRoot(path, state, root)) {
          return folder("refused", root);
        }
      }
      try {
        const opened = await NodeFSP.opendir(root);
        await opened.close();
      } catch (error) {
        return folder(hasCode(error, "ENOTDIR") ? "refused" : "unreadable", root);
      }
      return folder("ready", root);
    });

  const currentFolder = settings.getSettings.pipe(
    Effect.mapError(
      (cause) => new SecondBrainOperationError({ operation: "read the settings", cause }),
    ),
    Effect.flatMap((current) => inspectFolder(current.secondBrainDirectory)),
  );

  const unavailable = (folder: NotesFolder) =>
    folder.state === "ready" || folder.state === "not-created"
      ? null
      : new SecondBrainFolderUnavailableError({ directory: folder.directory, state: folder.state });

  /** The notes folder for a read; the default one can still be missing. */
  const readableFolder = Effect.gen(function* () {
    const folder = yield* currentFolder;
    const problem = unavailable(folder);
    return problem === null ? folder : yield* problem;
  });

  const writableFolder = Effect.gen(function* () {
    const folder = yield* readableFolder;
    if (folder.state === "ready") return folder;
    yield* attempt("create the notes folder", () =>
      NodeFSP.mkdir(folder.directory, { recursive: true }),
    );
    const created = yield* currentFolder;
    const problem = unavailable(created);
    return problem === null ? created : yield* problem;
  });

  const segmentsOf = (notePath: string, isNew: boolean) => {
    const segments = noteSegments(notePath);
    return segments === null || (isNew && !isPortablePath(notePath))
      ? Effect.fail(new SecondBrainPathInvalidError({ path: notePath }))
      : Effect.succeed(segments);
  };

  /** The note's text as on disk, or null when there is no file. */
  const readCurrent = Effect.fn("SecondBrain.readCurrent")(function* (
    root: string,
    segments: ReadonlyArray<string>,
  ) {
    const location = yield* locate(root, segments);
    if (location.stat === null) return null;
    if (!location.stat.isFile()) {
      return yield* new SecondBrainPathInvalidError({ path: location.path });
    }
    const text = yield* readText(location.absolute, location.path);
    return { ...location, text, revision: fileContentRevision(text) };
  });

  const expectRevision = Effect.fn("SecondBrain.expectRevision")(function* (
    root: string,
    segments: ReadonlyArray<string>,
    revision: string,
  ) {
    const current = yield* readCurrent(root, segments);
    const notePath = segments.join("/");
    if (current === null) return yield* new SecondBrainNoteNotFoundError({ path: notePath });
    if (current.revision !== revision) {
      return yield* new SecondBrainNoteChangedError({
        path: notePath,
        currentRevision: current.revision,
      });
    }
    return current;
  });

  const expectFree = Effect.fn("SecondBrain.expectFree")(function* (
    root: string,
    segments: ReadonlyArray<string>,
  ) {
    const location = yield* locate(root, segments);
    if (location.stat !== null) {
      return yield* new SecondBrainNoteExistsError({ path: location.path });
    }
    return location;
  });

  const checkContents = Effect.fn("SecondBrain.checkContents")(function* (
    notePath: string,
    contents: string,
  ) {
    const text = contents.toWellFormed();
    if (Buffer.byteLength(text) > SECOND_BRAIN_NOTE_MAX_BYTES) {
      return yield* new SecondBrainNoteUnsupportedError({ path: notePath, problem: "too-large" });
    }
    if (text.includes("\0")) {
      return yield* new SecondBrainNoteUnsupportedError({ path: notePath, problem: "not-text" });
    }
    return text;
  });

  /** Checks what a write leaves in a teammate's memory. Other notes may hold anything. */
  const refuseSecret = (notePath: string, ...texts: ReadonlyArray<string>) =>
    isTeammateMemoryPath(notePath) && [notePath, ...texts].some(looksLikeSecret)
      ? Effect.fail(new SecondBrainSecretRefusedError())
      : Effect.void;

  /** Writes `contents`, running `check` again once it is on disk and only the rename is left. */
  const put = Effect.fn("SecondBrain.put")(function* (
    root: string,
    segments: ReadonlyArray<string>,
    contents: string | Uint8Array,
    check: Effect.Effect<unknown, SecondBrainError>,
  ) {
    const notePath = segments.join("/");
    yield* writeFileStringAtomically({
      filePath: NodePath.join(root, ...segments),
      contents,
      beforeRename: Effect.asVoid(check),
    }).pipe(
      Effect.provideContext(writeServices),
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(
            new SecondBrainOperationError({ operation: "save the note", path: notePath, cause }),
          ),
      }),
    );
    index.invalidate(notePath);
  });

  const write = Effect.fn("SecondBrain.write")(function* (
    root: string,
    segments: ReadonlyArray<string>,
    text: string,
    check: Effect.Effect<unknown, SecondBrainError>,
  ) {
    yield* put(root, segments, text, check);
    const written = yield* locate(root, segments);
    return { path: written.path, revision: fileContentRevision(text) };
  });

  // Antivirus and sync clients hold files for a moment, which Windows reports as a denied rename.
  const move = (from: string, to: string, notePath: string) =>
    attempt("move the note", () => NodeFSP.rename(from, to), notePath).pipe(
      Effect.retry({
        while: ({ cause }) => platform === "win32" && hasCode(cause, "EBUSY", "EPERM", "EACCES"),
        times: 10,
        schedule: Schedule.spaced("100 millis"),
      }),
    );

  const makeParent = (absolute: string, notePath: string) =>
    attempt(
      "create the note's folder",
      () => NodeFSP.mkdir(NodePath.dirname(absolute), { recursive: true }),
      notePath,
    );

  /** Moves the note without a write of its text, so its history and revision stay the same. */
  const moveNote = Effect.fn("SecondBrain.moveNote")(function* (
    root: string,
    segments: ReadonlyArray<string>,
    revision: string,
    folder: string,
  ) {
    const current = yield* expectRevision(root, segments, revision);
    const name = segments.at(-1)!;
    const stem = name.slice(0, -3);
    for (let count = 1; ; count += 1) {
      const target = yield* segmentsOf(
        `${folder}/${count === 1 ? name : `${stem} ${count}.md`}`,
        false,
      );
      const location = yield* locate(root, target);
      if (location.stat !== null) continue;
      yield* makeParent(location.absolute, location.path);
      yield* expectFree(root, target);
      yield* move(current.absolute, location.absolute, current.path);
      index.invalidate();
      return { path: (yield* locate(root, target)).path, revision: current.revision };
    }
  });

  /** Runs a write alone and to its end, then tells the clients, even when it stopped halfway. */
  const exclusively = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    writing.withPermit(Effect.uninterruptible(Effect.ensuring(effect, changed)));

  const trashDirectory = Effect.fn("SecondBrain.trashDirectory")(function* (root: string) {
    const directory = NodePath.join(root, TRASH);
    const stat = yield* attempt("open the trash", () => lstatOrNull(directory));
    // Also refuses a link, which would move notes out of the folder.
    if (stat !== null && !stat.isDirectory()) {
      return yield* new SecondBrainOperationError({ operation: "use the trash folder" });
    }
    return { directory, exists: stat !== null };
  });

  const moveToTrash = Effect.fn("SecondBrain.moveToTrash")(function* (
    root: string,
    current: { readonly absolute: string; readonly path: string },
  ) {
    const trash = yield* trashDirectory(root);
    const now = yield* DateTime.now;
    const suffix = Buffer.from(yield* random.randomBytes(6)).toString("hex");
    const id = `t3-${now.epochMilliseconds}-${suffix}`;
    const target = NodePath.join(trash.directory, id, ...current.path.split("/"));
    yield* makeParent(target, current.path);
    yield* move(current.absolute, target, current.path);
    index.invalidate();
    return { id, path: current.path, deletedAt: DateTime.formatIso(now) };
  });

  /** The one note a trash entry holds, relative to the entry. */
  const trashedNote = async (entry: string): Promise<string | null> => {
    let relative = "";
    while (true) {
      const names = await NodeFSP.readdir(NodePath.join(entry, relative), { withFileTypes: true });
      const child = names.length === 1 ? names[0]! : null;
      if (child === null) return null;
      relative = relative === "" ? child.name : `${relative}/${child.name}`;
      if (relative.length > 2048) return null;
      if (child.isFile()) return noteSegments(relative) === null ? null : relative;
      if (!child.isDirectory()) return null;
    }
  };

  const status = currentFolder.pipe(
    Effect.map(({ directory, isDefault, state }) => ({ directory, isDefault, state })),
  );

  const setFolder = Effect.fn("SecondBrain.setFolder")(function* ({
    directory,
    create,
  }: SecondBrainSetFolderInput) {
    let folder = yield* inspectFolder(directory);
    if (create === true && (folder.state === "missing" || folder.state === "not-created")) {
      const { root } = folder;
      yield* attempt("create the notes folder", () => NodeFSP.mkdir(root, { recursive: true }));
      folder = yield* inspectFolder(directory);
    }
    const problem = unavailable(folder);
    if (problem !== null) return yield* problem;
    // The settings stream announces the new folder.
    yield* settings
      .updateSettings({ secondBrainDirectory: folder.isDefault ? "" : folder.directory })
      .pipe(
        Effect.mapError(
          (cause) => new SecondBrainOperationError({ operation: "save the notes folder", cause }),
        ),
      );
    return { directory: folder.directory, isDefault: folder.isDefault, state: folder.state };
  });

  const list = Effect.fn("SecondBrain.list")(function* ({
    folder,
    offset,
    tag,
  }: SecondBrainListInput) {
    if (!isFolderPath(folder)) return yield* new SecondBrainPathInvalidError({ path: folder });
    const { root, state } = yield* readableFolder;
    const entries =
      state !== "ready"
        ? []
        : tag === undefined
          ? yield* index.list(root, folder)
          : yield* index.tagged(root, tag);
    return {
      folder,
      entries: entries.slice(offset, offset + SECOND_BRAIN_LIST_PAGE_SIZE),
      total: entries.length,
    };
  });

  const search = Effect.fn("SecondBrain.search")(function* (query: string, tag?: string) {
    const { root, state } = yield* readableFolder;
    if (state !== "ready") return { matches: [], truncated: false, partial: false };
    return yield* index.search(root, query, tag);
  });

  const tags = Effect.gen(function* () {
    const { root, state } = yield* readableFolder;
    return state === "ready" ? yield* index.tags(root) : { tags: [], partial: false };
  }).pipe(Effect.withSpan("SecondBrain.tags"));

  const graph = Effect.fn("SecondBrain.graph")(function* (known: string | null) {
    const { root, state } = yield* readableFolder;
    const current =
      state === "ready"
        ? yield* index.graph(root)
        : { revision: "empty", graph: buildNoteGraph([], () => null, false) };
    return current.revision === known ? { revision: known, graph: null } : current;
  });

  const read = Effect.fn("SecondBrain.read")(function* (notePath: string) {
    const segments = yield* segmentsOf(notePath, false);
    const { root, state } = yield* readableFolder;
    const note = state === "ready" ? yield* readCurrent(root, segments) : null;
    if (note === null) return yield* new SecondBrainNoteNotFoundError({ path: notePath });
    const contents = withoutBom(note.text);
    return {
      path: note.path,
      title: noteTitle(note.path, contents),
      contents,
      revision: note.revision,
      ...(yield* index.links(root, note.path, contents)),
    };
  });

  // By file, for as long as it stays the same: a teammate's notes are read before each of its turns.
  const folderNotes = new Map<
    string,
    { readonly stamp: string; readonly root: string; readonly note: FolderNote }
  >();
  const readFolder = Effect.fn("SecondBrain.readFolder")(function* (folder: string, limit: number) {
    if (folder === "" || !isFolderPath(folder)) {
      return yield* new SecondBrainPathInvalidError({ path: folder });
    }
    const { root, state, isDefault } = yield* currentFolder;
    const empty: FolderNotes = { state, isDefault, notes: [], partial: false };
    if (state !== "ready") return empty;
    const location = yield* locate(root, folder.split("/"));
    if (location.stat === null) return empty;
    if (!location.stat.isDirectory()) {
      return yield* new SecondBrainPathInvalidError({ path: folder });
    }
    const files = yield* attempt("list the notes", async () => {
      const names = (await NodeFSP.readdir(location.absolute, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && isNoteSegment(entry.name) && isNoteName(entry.name))
        .map((entry) => entry.name)
        .sort((left, right) => (left < right ? -1 : 1));
      const found: Array<{ readonly name: string; readonly stamp: string; mtimeMs: number }> = [];
      for (const name of names.slice(0, limit)) {
        const stat = await lstatOrNull(NodePath.join(location.absolute, name));
        if (!stat?.isFile()) continue;
        found.push({
          name,
          stamp: `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
          mtimeMs: stat.mtimeMs,
        });
      }
      return { found, partial: names.length > limit };
    });
    const notes = yield* Effect.forEach(
      files.found,
      ({ name, stamp, mtimeMs }) => {
        const absolute = NodePath.join(location.absolute, name);
        const kept = folderNotes.get(absolute);
        if (kept?.stamp === stamp) return Effect.succeed(kept.note);
        const notePath = `${location.path}/${name}`;
        return readText(absolute, notePath).pipe(
          Effect.map((text): FolderNote => ({
            path: notePath,
            contents: withoutBom(text),
            revision: fileContentRevision(text),
            modifiedAt: mtimeMs,
          })),
          Effect.tap((note) =>
            Effect.sync(() => {
              if (note.contents!.length > KEPT_NOTE_LENGTH) folderNotes.delete(absolute);
              else folderNotes.set(absolute, { stamp, root: location.absolute, note });
            }),
          ),
          Effect.catchTags({
            SecondBrainNoteUnsupportedError: () =>
              Effect.succeed<FolderNote>({
                path: notePath,
                contents: null,
                revision: "",
                modifiedAt: mtimeMs,
              }),
          }),
        );
      },
      { concurrency: 2 },
    );
    const present = new Set(files.found.map(({ name }) => NodePath.join(location.absolute, name)));
    for (const [absolute, kept] of folderNotes) {
      if (kept.root === location.absolute && !present.has(absolute)) folderNotes.delete(absolute);
    }
    return { ...empty, notes, partial: files.partial };
  });

  const create = Effect.fn("SecondBrain.create")(function* (input: SecondBrainCreateInput) {
    const segments = yield* segmentsOf(input.path, true);
    const text = yield* checkContents(input.path, input.contents);
    yield* refuseSecret(input.path, text);
    return yield* exclusively(
      Effect.gen(function* () {
        const { root } = yield* writableFolder;
        yield* expectFree(root, segments);
        return yield* write(root, segments, text, expectFree(root, segments));
      }),
    );
  });

  const save = Effect.fn("SecondBrain.save")(function* (input: SecondBrainSaveInput) {
    const segments = yield* segmentsOf(input.path, false);
    return yield* exclusively(
      Effect.gen(function* () {
        const { root } = yield* writableFolder;
        const current = yield* expectRevision(root, segments, input.revision);
        const text = yield* checkContents(input.path, keepTextStyle(current.text, input.contents));
        if (text === current.text) return { path: current.path, revision: current.revision };
        yield* refuseSecret(input.path, text);
        return yield* write(root, segments, text, expectRevision(root, segments, input.revision));
      }),
    );
  });

  const rename = Effect.fn("SecondBrain.rename")(function* (input: SecondBrainRenameInput) {
    const from = yield* segmentsOf(input.path, false);
    const to = yield* segmentsOf(input.newPath, true);
    return yield* exclusively(
      Effect.gen(function* () {
        const { root } = yield* writableFolder;
        const current = yield* expectRevision(root, from, input.revision);
        // Within the memory, moving a note that already holds one is how it gets out of the way.
        if (!isTeammateMemoryPath(input.path)) yield* refuseSecret(input.newPath, current.text);
        const target = yield* locate(root, to);
        const sameFile =
          target.stat !== null &&
          nameKey(input.path) === nameKey(input.newPath) &&
          target.stat.ino === current.stat!.ino &&
          target.stat.dev === current.stat!.dev;
        if (target.stat !== null && !sameFile) {
          return yield* new SecondBrainNoteExistsError({ path: target.path });
        }
        if (!sameFile) {
          yield* makeParent(target.absolute, input.newPath);
          yield* expectFree(root, to);
        }
        yield* move(current.absolute, target.absolute, input.path);
        index.invalidate();
        return { path: (yield* locate(root, to)).path, revision: current.revision };
      }),
    );
  });

  const moveInto: SecondBrain["Service"]["moveInto"] = Effect.fn("SecondBrain.moveInto")(
    function* (input) {
      const segments = yield* segmentsOf(input.path, false);
      return yield* exclusively(
        Effect.gen(function* () {
          const { root } = yield* writableFolder;
          return yield* moveNote(root, segments, input.revision, input.folder);
        }),
      );
    },
  );

  const linkUpdates = Effect.fn("SecondBrain.linkUpdates")(function* ({
    from,
    to,
  }: SecondBrainLinkUpdatesInput) {
    yield* segmentsOf(from, false);
    yield* segmentsOf(to, true);
    const { root, state } = yield* readableFolder;
    if (state !== "ready") return yield* new SecondBrainNoteNotFoundError({ path: from });
    const links = yield* index.relinking(root, from, to);
    if (!links.holds(from) && !links.holds(to)) {
      return yield* new SecondBrainNoteNotFoundError({ path: from });
    }
    if (from !== to && links.holds(from) && links.holds(to)) {
      return yield* new SecondBrainNoteExistsError({ path: to });
    }
    let partial = links.partial;
    const notes: SecondBrainLinkUpdate[] = [];
    if (!isLinkable(to)) return { notes, total: links.notes.length, partial, linkable: false };
    // From disk, so the count and revision are those of the text the update will change.
    yield* Effect.forEach(
      links.notes.slice(0, SECOND_BRAIN_LINK_UPDATE_LIMIT),
      ({ path: notePath, title }) =>
        readCurrent(root, notePath.split("/")).pipe(
          Effect.map((current) => {
            if (current === null) return;
            const { links: count, blocked } = links.rewrite(notePath, current.text);
            if (count === 0) return;
            notes.push({
              path: notePath,
              title,
              revision: current.revision,
              links: count,
              blocked,
            });
          }),
          Effect.catch(() => Effect.sync(() => void (partial = true))),
        ),
      { concurrency: 2, discard: true },
    );
    return {
      notes,
      total: Math.max(
        notes.length,
        links.notes.length > SECOND_BRAIN_LINK_UPDATE_LIMIT ? links.notes.length : 0,
      ),
      partial,
      linkable: true,
    };
  });

  const relink = Effect.fn("SecondBrain.relink")(function* ({
    from,
    to,
    notes,
  }: SecondBrainRelinkInput) {
    yield* segmentsOf(from, false);
    yield* segmentsOf(to, true);
    if (!isLinkable(to)) return yield* new SecondBrainPathInvalidError({ path: to });
    return yield* exclusively(
      Effect.gen(function* () {
        const { root } = yield* writableFolder;
        const links = yield* index.relinking(root, from, to);
        // Before the rename, the new links would open nothing.
        if (!links.holds(to)) return yield* new SecondBrainNoteNotFoundError({ path: to });
        if (from !== to && links.holds(from)) {
          return yield* new SecondBrainNoteExistsError({ path: from });
        }
        let updated = 0;
        const failed: Array<SecondBrainRelinkResult["failed"][number]> = [];
        for (const { path: notePath, revision } of notes) {
          const problem = yield* Effect.gen(function* () {
            const segments = yield* segmentsOf(notePath, false);
            const current = yield* expectRevision(root, segments, revision);
            const next = links.rewrite(current.path, current.text);
            if (next.links === 0) return null;
            if (next.blocked) return "frontmatter" as const;
            const text = yield* checkContents(notePath, next.text);
            yield* write(root, segments, text, expectRevision(root, segments, revision));
            return null;
          }).pipe(Effect.catch((error) => Effect.succeed(relinkProblem(error))));
          if (problem === null) updated += 1;
          else failed.push({ path: notePath, reason: problem });
        }
        return { updated, failed };
      }),
    );
  });

  const remove = Effect.fn("SecondBrain.remove")(function* (input: SecondBrainDeleteInput) {
    const segments = yield* segmentsOf(input.path, false);
    return yield* exclusively(
      Effect.gen(function* () {
        const { root } = yield* writableFolder;
        return yield* moveToTrash(root, yield* expectRevision(root, segments, input.revision));
      }),
    );
  });

  const trash = Effect.gen(function* () {
    const { root, state } = yield* readableFolder;
    const { directory, exists } =
      state === "ready" ? yield* trashDirectory(root) : { directory: "", exists: false };
    if (!exists) return { items: [], truncated: false };
    const deletedAt = (name: string) => Number(TRASH_ITEM.exec(name)![1]);
    const { items, truncated } = yield* attempt("list the trash", async () => {
      const entries = (await NodeFSP.readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && TRASH_ITEM.test(entry.name))
        .map((entry) => entry.name)
        .sort((left, right) => deletedAt(right) - deletedAt(left));
      const notes: Array<{ readonly id: string; readonly path: string }> = [];
      for (const id of entries.slice(0, TRASH_LIST_LIMIT)) {
        const found = await trashedNote(NodePath.join(directory, id)).catch(() => null);
        if (found !== null) notes.push({ id, path: found });
      }
      return { items: notes, truncated: entries.length > TRASH_LIST_LIMIT };
    });
    return {
      truncated,
      items: items.map((item) => ({
        ...item,
        deletedAt: DateTime.formatIso(DateTime.makeUnsafe(deletedAt(item.id))),
      })),
    };
  }).pipe(Effect.withSpan("SecondBrain.trash"));

  const restore = Effect.fn("SecondBrain.restore")(function* (input: SecondBrainRestoreInput) {
    const given = input.path === undefined ? null : yield* segmentsOf(input.path, true);
    return yield* exclusively(
      Effect.gen(function* () {
        const { root } = yield* writableFolder;
        const { directory, exists } = yield* trashDirectory(root);
        const entry = NodePath.join(directory, input.id);
        const old =
          exists && TRASH_ITEM.test(input.id)
            ? yield* attempt("open the trash", async () =>
                (await lstatOrNull(entry))?.isDirectory() ? trashedNote(entry) : null,
              )
            : null;
        if (old === null) return yield* new SecondBrainNoteNotFoundError({ path: input.id });
        const segments = given ?? (yield* segmentsOf(old, false));
        const target = yield* expectFree(root, segments);
        const from = NodePath.join(entry, ...old.split("/"));
        const revision = fileContentRevision(yield* readText(from, old));
        yield* makeParent(target.absolute, target.path);
        yield* expectFree(root, segments);
        yield* move(from, target.absolute, target.path);
        index.invalidate();
        // Only empty folders go, so nothing another program put there is lost.
        yield* Effect.promise(async () => {
          for (
            let folder = NodePath.dirname(from);
            folder.length >= entry.length;
            folder = NodePath.dirname(folder)
          ) {
            await NodeFSP.rmdir(folder);
          }
        }).pipe(Effect.catchDefect(() => Effect.void));
        return { path: (yield* locate(root, segments)).path, revision };
      }),
    );
  });

  const suggest = Effect.fn("SecondBrain.suggest")(function* (input: SecondBrainSuggestInput) {
    const segments = yield* segmentsOf(input.path, input.revision === undefined);
    // Archiving needs no text, and a copy of the note could keep the secret it is archived for.
    const contents =
      input.archives === true ? "" : yield* checkContents(input.path, input.contents);
    yield* refuseSecret(input.path, input.reason, input.source?.detail ?? "", contents);
    if (input.archives === true && input.revision === undefined) {
      return yield* new SecondBrainNoteNotFoundError({ path: input.path });
    }
    return yield* exclusively(
      Effect.gen(function* () {
        const { root, key, state } = yield* readableFolder;
        const pending = yield* suggestions.list(key);
        if (pending.length >= SECOND_BRAIN_PENDING_SUGGESTION_LIMIT) {
          return yield* new SecondBrainSuggestionLimitError({
            limit: SECOND_BRAIN_PENDING_SUGGESTION_LIMIT,
          });
        }
        let notePath = input.path;
        if (input.revision !== undefined) {
          if (state !== "ready") return yield* new SecondBrainNoteNotFoundError({ path: notePath });
          notePath = (yield* expectRevision(root, segments, input.revision)).path;
        } else if (state === "ready") {
          notePath = (yield* expectFree(root, segments)).path;
        }
        const suggestion: SecondBrainSuggestion = {
          id: yield* random.uuidV4(),
          kind: input.revision === undefined ? "create" : "change",
          ...(input.archives === true ? { archives: true } : {}),
          ...(input.source === undefined ? {} : { source: input.source }),
          path: notePath,
          reason: input.reason,
          threadId: input.threadId,
          threadTitle: input.threadTitle,
          createdAt: DateTime.formatIso(yield* DateTime.now),
        };
        yield* suggestions.add({
          ...suggestion,
          version: 1,
          root: key,
          baseRevision: input.revision ?? null,
          contents,
        });
        return suggestion;
      }),
    );
  });

  const suggestion = Effect.fn("SecondBrain.suggestion")(function* (id: string) {
    const { root, key, state } = yield* readableFolder;
    const stored = yield* suggestions.get(key, id);
    const segments = yield* segmentsOf(stored.path, false);
    const current = state === "ready" ? yield* readCurrent(root, segments) : null;
    const proposed = stored.archives === true ? "" : stored.contents;
    const inMemory = isTeammateMemoryPath(stored.path);
    const hidesProposed = inMemory && looksLikeSecret(proposed);
    const hidesCurrent = inMemory && current !== null && looksLikeSecret(current.text);
    return {
      suggestion: NoteSuggestions.suggestionOf(stored),
      // In the note's own line endings, or every line would show as changed.
      proposed: hidesProposed
        ? ""
        : withoutBom(current === null ? proposed : keepTextStyle(current.text, proposed)),
      current:
        current === null
          ? null
          : {
              contents: hidesCurrent ? "" : withoutBom(current.text),
              revision: current.revision,
            },
      changedSince: (current?.revision ?? null) !== stored.baseRevision,
      ...(hidesProposed || hidesCurrent ? { withheld: true } : {}),
    };
  });

  const approve = Effect.fn("SecondBrain.approve")(function* (input: SecondBrainApproveInput) {
    return yield* exclusively(
      Effect.gen(function* () {
        const { key } = yield* readableFolder;
        const stored = yield* suggestions.get(key, input.id);
        const { root } = yield* writableFolder;
        const segments = yield* segmentsOf(stored.path, false);
        const current = yield* readCurrent(root, segments);
        if (stored.archives === true) {
          if (input.revision === null || current === null) {
            return yield* new SecondBrainNoteChangedError({
              path: stored.path,
              currentRevision: current?.revision ?? null,
            });
          }
          const archived = yield* moveNote(
            root,
            segments,
            input.revision,
            [...segments.slice(0, -1), TEAMMATE_MEMORY_ARCHIVE].join("/"),
          );
          yield* suggestions.remove(stored.id);
          return archived;
        }
        const wanted = input.contents ?? stored.contents;
        const text = yield* checkContents(
          stored.path,
          current === null ? wanted : keepTextStyle(current.text, wanted),
        );
        // A write that landed before its suggestion could be removed only needs the removal.
        if (current?.text === text) {
          yield* suggestions.remove(stored.id);
          return { path: current.path, revision: current.revision };
        }
        if ((current?.revision ?? null) !== input.revision) {
          return yield* new SecondBrainNoteChangedError({
            path: stored.path,
            currentRevision: current?.revision ?? null,
          });
        }
        yield* refuseSecret(stored.path, text);
        const written = yield* write(
          root,
          segments,
          text,
          input.revision === null
            ? expectFree(root, segments)
            : expectRevision(root, segments, input.revision),
        );
        yield* suggestions.remove(stored.id);
        return written;
      }),
    );
  });

  const reject = Effect.fn("SecondBrain.reject")(function* (id: string) {
    yield* exclusively(
      Effect.gen(function* () {
        const { key } = yield* readableFolder;
        const stored = (yield* suggestions.list(key)).find((item) => item.id === id);
        // `get` names the missing one; an unreadable file can still be rejected.
        if (stored === undefined) return yield* Effect.asVoid(suggestions.get(key, id));
        yield* suggestions.remove(id);
      }),
    );
  });

  const applyOne = Effect.fn("SecondBrain.applyOne")(function* (
    root: string,
    change: SyncedChange,
  ) {
    const segments = fileSegments(change.path);
    const copySegments = change.copy === undefined ? undefined : fileSegments(change.copy);
    if (segments === null || copySegments === null) return "failed" as const;
    const expectSame = Effect.gen(function* () {
      const location = yield* locate(root, segments);
      const bytes =
        location.stat === null
          ? null
          : yield* reader.bytes(location.absolute, location.path, SYNCED_FILE_MAX_BYTES);
      if ((bytes === null ? null : gitBlobId(bytes)) !== change.expected) {
        return yield* new SecondBrainNoteChangedError({
          path: change.path,
          currentRevision: null,
        });
      }
      return { ...location, bytes };
    });
    const current = yield* expectSame;
    if (copySegments !== undefined && current.bytes !== null) {
      yield* expectFree(root, copySegments);
      yield* put(root, copySegments, current.bytes, expectFree(root, copySegments));
    }
    if (change.contents !== null) yield* put(root, segments, change.contents, expectSame);
    else if (current.bytes !== null) yield* moveToTrash(root, current);
    return "done" as const;
  });

  const applySynced: SecondBrain["Service"]["applySynced"] = Effect.fn("SecondBrain.applySynced")(
    function* (key, changes) {
      return yield* exclusively(
        Effect.gen(function* () {
          const folder = yield* writableFolder;
          if (folder.key !== key) return changes.map(() => "changed" as const);
          return yield* Effect.forEach(changes, (change) =>
            applyOne(folder.root, change).pipe(
              Effect.catch((error) =>
                Effect.succeed(
                  error._tag === "SecondBrainNoteChangedError" ||
                    error._tag === "SecondBrainNoteExistsError"
                    ? ("changed" as const)
                    : ("failed" as const),
                ),
              ),
            ),
          );
        }),
      );
    },
  );

  const currentActivity = Effect.gen(function* () {
    const pending = yield* currentFolder.pipe(
      Effect.flatMap(({ key }) => suggestions.list(key)),
      Effect.orElseSucceed(() => []),
    );
    return { generation, pendingSuggestions: pending.length };
  });

  yield* settings.streamChanges.pipe(
    Stream.map((next) => next.secondBrainDirectory),
    Stream.changes,
    Stream.runForEach(() => changed),
    Effect.forkScoped,
  );

  return SecondBrain.of({
    status,
    setFolder,
    list,
    search,
    tags,
    graph,
    read,
    readFolder,
    create,
    save,
    rename,
    moveInto,
    linkUpdates,
    relink,
    remove,
    trash,
    restore,
    suggest,
    suggestions: readableFolder.pipe(
      Effect.flatMap(({ key }) => suggestions.list(key)),
      Effect.map((pending) => ({ suggestions: pending })),
    ),
    suggestion,
    approve,
    reject,
    syncFolder: currentFolder,
    readBytes: reader.bytes,
    applySynced,
    activity: Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(currentActivity),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => currentActivity)),
        );
      }),
    ),
  });
});

export const layer = Layer.effect(SecondBrain, make).pipe(Layer.provide(NoteSuggestions.layer));
