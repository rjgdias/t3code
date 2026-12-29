import { IsoDateTime } from "@t3tools/contracts/baseSchemas";
import {
  NoteRepositoryVisibility,
  NoteSyncConflict,
  NoteSyncError,
} from "@t3tools/contracts/secondBrainSync";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { BaseFile, Files } from "./notePlan.ts";

/** The repository one notes folder is kept in step with. */
const StoredLink = Schema.Struct({
  /** Names the folder beside the settings that holds the git data. */
  id: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{8,64}$/)),
  url: Schema.String,
  webUrl: Schema.NullOr(Schema.String),
  visibility: NoteRepositoryVisibility,
  branch: Schema.String,
  enabled: Schema.Boolean,
  lastSyncedAt: Schema.NullOr(IsoDateTime),
  conflicts: Schema.Array(NoteSyncConflict),
  /** `nameKey`s of notes the user chose to send though they look like they hold a secret. */
  released: Schema.Array(Schema.String),
});
export type StoredLink = typeof StoredLink.Type;

const StoredBase = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    /** key, path in the repository, file here, file there */
    files: Schema.Array(Schema.Tuple([Schema.String, Schema.String, Schema.String, Schema.String])),
  }),
);

type JsonObject = { readonly [key: string]: unknown };
interface FileState {
  readonly folders: ReadonlyMap<
    string,
    { readonly raw: unknown; readonly link: StoredLink | null }
  >;
  readonly rest: JsonObject;
  readonly problem: "damaged" | "unreadable" | null;
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeLink = Schema.decodeUnknownOption(StoredLink);
const encodeLink = Schema.encodeSync(StoredLink);
const decodeBase = Schema.decodeUnknownOption(StoredBase);
const encodeBase = Schema.encodeEffect(StoredBase);
const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const EMPTY: FileState = { folders: new Map(), rest: {}, problem: null };

function parseFile(text: string): FileState {
  const json = Option.getOrUndefined(decodeJson(text));
  if (!isJsonObject(json) || !isJsonObject(json["folders"]))
    return { ...EMPTY, problem: "damaged" };
  const { folders, ...rest } = json;
  return {
    folders: new Map(
      Object.entries(folders as JsonObject).map(([key, raw]) => [
        key,
        { raw, link: Option.getOrNull(decodeLink(raw)) },
      ]),
    ),
    rest,
    problem: null,
  };
}

const storageError = (cause: unknown) => new NoteSyncError({ reason: "failed", cause });

/**
 * Which repository each notes folder of this environment is linked to, and what both last agreed
 * on. Files and not tables: a migration only this build knows would keep the official T3 Code from
 * opening the same database.
 */
export const makeNoteSyncStore = Effect.fn("NoteSyncStore.make")(function* (root: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const filePath = path.join(root, "sync.json");
  const directoryOf = (id: string) => path.join(root, "sync", id);
  const lock = yield* Semaphore.make(1);

  const readFile = fileSystem.readFileString(filePath).pipe(
    Effect.map(parseFile),
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.succeed(EMPTY)
        : Effect.logWarning("Could not read the notes sync file.", { cause }).pipe(
            Effect.as<FileState>({ ...EMPTY, problem: "unreadable" }),
          ),
    ),
  );
  let state = yield* readFile;

  const modify = Effect.fn("NoteSyncStore.modify")(function* (
    key: string,
    change: (link: StoredLink | null) => StoredLink | null,
  ) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        if (state.problem === "unreadable") state = yield* readFile;
        if (state.problem === "unreadable") return yield* new NoteSyncError({ reason: "failed" });
        const entry = state.folders.get(key);
        const next = change(entry?.link ?? null);
        if (next === null || next === entry?.link) return;
        if (state.problem === "damaged") {
          const now = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
          yield* fileSystem.copyFile(filePath, path.join(root, `sync.invalid-${now}.json`));
        }
        const raw = { ...(isJsonObject(entry?.raw) ? entry.raw : {}), ...encodeLink(next) };
        const folders = new Map(state.folders).set(key, { raw, link: next });
        const contents = yield* encodeJson({
          version: 1,
          ...state.rest,
          folders: Object.fromEntries([...folders].map(([name, value]) => [name, value.raw])),
        });
        yield* writeFileStringAtomically({ filePath, contents: `${contents}\n` });
        state = { folders, rest: state.rest, problem: null };
      }).pipe(
        Effect.catchTags({ PlatformError: storageError, SchemaError: storageError }),
        Effect.provideContext(context),
        Effect.uninterruptible,
      ),
    );
  });

  /** Empty when there is none or it cannot be read. Notes are then joined, and none is deleted. */
  const readBase = Effect.fn("NoteSyncStore.readBase")(function* (id: string) {
    const text = yield* fileSystem
      .readFileString(path.join(directoryOf(id), "base.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    const files = Option.getOrNull(decodeBase(text))?.files ?? [];
    return new Map<string, BaseFile>(
      files.map(([key, file, local, remote]) => [key, { path: file, local, remote }]),
    );
  });

  const writeBase = Effect.fn("NoteSyncStore.writeBase")(
    function* (id: string, base: Files<BaseFile>) {
      const contents = yield* encodeBase({
        version: 1,
        files: [...base].map(([key, file]) => [key, file.path, file.local, file.remote]),
      });
      yield* writeFileStringAtomically({
        filePath: path.join(directoryOf(id), "base.json"),
        contents,
      });
    },
    Effect.mapError(storageError),
    Effect.provideContext(context),
    Effect.uninterruptible,
  );

  return {
    get: (key: string): StoredLink | null => state.folders.get(key)?.link ?? null,
    modify,
    readBase,
    writeBase,
    directoryOf,
    /** Forgets git data no link uses anymore. */
    discard: (id: string) =>
      fileSystem
        .remove(directoryOf(id), { recursive: true, force: true })
        .pipe(Effect.ignore({ log: true })),
  };
});
