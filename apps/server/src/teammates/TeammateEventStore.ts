import { TeammateEventError } from "@t3tools/contracts/teammateEvents";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { StoredEventRepository, StoredEventRoutine } from "./teammateEvents.logic.ts";

type JsonObject = { readonly [key: string]: unknown };

export interface TeammateEventData {
  /** By scheduled task. */
  readonly routines: ReadonlyMap<string, StoredEventRoutine>;
  readonly repositories: ReadonlyMap<string, StoredEventRepository>;
}

interface FileState {
  readonly data: TeammateEventData;
  /** The JSON as read, so entries and fields only a newer version knows survive a save. */
  readonly raw: JsonObject;
  readonly problem: "damaged" | "unreadable" | null;
}

const FILE_NAME = "teammate-events.json";
const EMPTY: FileState = {
  data: { routines: new Map(), repositories: new Map() },
  raw: {},
  problem: null,
};

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeRoutine = Schema.decodeUnknownOption(StoredEventRoutine);
const decodeRepository = Schema.decodeUnknownOption(StoredEventRepository);

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const section = (raw: JsonObject, name: string): JsonObject => {
  const value = raw[name];
  return isJsonObject(value) ? value : {};
};

const readable = <A>(entries: JsonObject, decode: (value: unknown) => Option.Option<A>) =>
  new Map(
    Object.entries(entries).flatMap(([key, value]): ReadonlyArray<readonly [string, A]> =>
      Option.match(decode(value), { onNone: () => [], onSome: (entry) => [[key, entry]] }),
    ),
  );

function parseFile(text: string): FileState {
  const raw = Option.getOrUndefined(decodeJson(text));
  if (!isJsonObject(raw) || !isJsonObject(raw["routines"])) return { ...EMPTY, problem: "damaged" };
  return {
    data: {
      routines: readable(section(raw, "routines"), decodeRoutine),
      repositories: readable(section(raw, "repositories"), decodeRepository),
    },
    raw,
    problem: null,
  };
}

/** Replaces what this version could read, and keeps the rest. */
function mergeSection<A extends object>(
  raw: JsonObject,
  before: ReadonlyMap<string, A>,
  after: ReadonlyMap<string, A>,
): JsonObject {
  const kept = Object.entries(raw).filter(([key]) => !before.has(key));
  const next = [...after].map(([key, entry]) => {
    const previous = raw[key];
    return [key, { ...(isJsonObject(previous) ? previous : {}), ...entry }] as const;
  });
  return Object.fromEntries([...kept, ...next]);
}

/**
 * What event routines wait for, how far each repository was read, and what is about to be sent.
 * A file for the reason `TeammateStore` gives. Holds no credential, and no more of a comment than
 * the excerpt a waiting message needs.
 */
export class TeammateEventStore extends Context.Service<
  TeammateEventStore,
  {
    readonly read: Effect.Effect<TeammateEventData>;
    /** Whether some routines may be missing, because the file could not be used. */
    readonly hasProblem: Effect.Effect<boolean>;
    /** Reads the file again when it could not be read before. */
    readonly reload: Effect.Effect<void>;
    /** Changes the data under the file's lock. It holds only once it is on disk. */
    readonly modify: <A, E, R>(
      change: (data: TeammateEventData) => Effect.Effect<readonly [A, TeammateEventData], E, R>,
    ) => Effect.Effect<A, E | TeammateEventError, R>;
  }
>()("t3/teammates/TeammateEventStore") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const filePath = path.join(stateDir, FILE_NAME);
  const lock = yield* Semaphore.make(1);

  const storageError = (message: string) => (cause: unknown) =>
    new TeammateEventError({ reason: "storage", message, cause });

  const readFile = fileSystem.readFileString(filePath).pipe(
    Effect.map(parseFile),
    Effect.tap((state) =>
      state.problem === null
        ? Effect.void
        : Effect.logWarning("The teammate events file is damaged. It is copied before a save."),
    ),
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.succeed(EMPTY)
        : Effect.logWarning("Could not read the teammate events file.", { cause }).pipe(
            Effect.as<FileState>({ ...EMPTY, problem: "unreadable" }),
          ),
    ),
  );
  const state = yield* Ref.make(yield* readFile);

  const writableState = Effect.gen(function* () {
    const current = yield* Ref.get(state);
    const next = current.problem === "unreadable" ? yield* readFile : current;
    if (next.problem === "unreadable") {
      return yield* new TeammateEventError({
        reason: "storage",
        message: "The file with the routines' events cannot be read, so nothing was changed.",
      });
    }
    if (next.problem === "damaged") {
      const now = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
      yield* fileSystem
        .copyFile(filePath, path.join(stateDir, `teammate-events.invalid-${now}.json`))
        .pipe(
          Effect.mapError(
            storageError(
              "The damaged file with the routines' events could not be copied, so nothing was changed.",
            ),
          ),
        );
    }
    return next;
  });

  const modify: TeammateEventStore["Service"]["modify"] = Effect.fn("TeammateEventStore.modify")(
    function* (change) {
      const current = yield* writableState;
      const [result, next] = yield* change(current.data);
      if (next === current.data) {
        yield* Ref.set(state, current);
        return result;
      }
      const raw: JsonObject = {
        version: 1,
        ...current.raw,
        routines: mergeSection(
          section(current.raw, "routines"),
          current.data.routines,
          next.routines,
        ),
        repositories: mergeSection(
          section(current.raw, "repositories"),
          current.data.repositories,
          next.repositories,
        ),
      };
      yield* encodeJson(raw).pipe(
        Effect.flatMap((contents) =>
          writeFileStringAtomically({ filePath, contents: `${contents}\n` }),
        ),
        Effect.mapError(storageError("Could not save the routines' events.")),
        Effect.andThen(Ref.set(state, { data: next, raw, problem: null })),
        Effect.provideContext(context),
        Effect.uninterruptible,
      );
      return result;
    },
    lock.withPermit,
  );

  return TeammateEventStore.of({
    read: Effect.map(Ref.get(state), ({ data }) => data),
    hasProblem: Effect.map(Ref.get(state), ({ problem }) => problem !== null),
    reload: Effect.gen(function* () {
      if ((yield* Ref.get(state)).problem === "unreadable") yield* Ref.set(state, yield* readFile);
    }).pipe(lock.withPermit),
    modify,
  });
});

export const layer = Layer.effect(TeammateEventStore, make);
