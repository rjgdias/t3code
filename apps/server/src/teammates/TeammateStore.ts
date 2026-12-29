import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MAX_TEAMMATE_THREADS,
  Teammate,
  TeammateError,
  type TeammateListResult,
  type TeammateStorageProblem,
} from "@t3tools/contracts/teammate";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import { withMemoryFolders } from "./memoryFolder.ts";

type JsonObject = { readonly [key: string]: unknown };

/** The stored form of one entry. An entry this server cannot read keeps its JSON and has no teammate. */
interface Entry {
  readonly raw: unknown;
  readonly teammate: Teammate | null;
}

interface FileState {
  readonly entries: ReadonlyArray<Entry>;
  /** Top-level fields other than the list, kept for a newer version that wrote them. */
  readonly rest: JsonObject;
  readonly problem: TeammateStorageProblem | null;
}

const FILE_NAME = "teammates.json";

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeTeammate = Schema.decodeUnknownOption(Teammate);
const encodeTeammate = Schema.encodeSync(Teammate);

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const teammatesOf = (state: FileState): ReadonlyArray<Teammate> =>
  state.entries.flatMap(({ teammate }) => (teammate === null ? [] : [teammate]));

function parseFile(text: string): FileState {
  const json = Option.getOrUndefined(decodeJson(text));
  if (!isJsonObject(json) || !Array.isArray(json["teammates"])) {
    return { entries: [], rest: {}, problem: "damaged" };
  }
  const { teammates, ...rest } = json;
  const seen = new Set<string>();
  const entries = (teammates as ReadonlyArray<unknown>).map((raw): Entry => {
    const teammate = Option.getOrNull(decodeTeammate(raw));
    if (teammate === null || seen.has(teammate.id)) return { raw, teammate: null };
    seen.add(teammate.id);
    return { raw, teammate };
  });
  const complete = withMemoryFolders(
    entries.flatMap(({ teammate }) => (teammate === null ? [] : [teammate])),
  );
  const byId = new Map(complete.map((teammate) => [teammate.id, teammate]));
  return {
    entries: entries.map(({ raw, teammate }) => ({
      raw,
      teammate: teammate === null ? null : byId.get(teammate.id)!,
    })),
    rest,
    problem: null,
  };
}

/** Keeps unreadable entries, and the fields of readable ones that this version does not know. */
function applyTeammates(
  entries: ReadonlyArray<Entry>,
  teammates: ReadonlyArray<Teammate>,
): ReadonlyArray<Entry> {
  const next = new Map(teammates.map((teammate) => [teammate.id, teammate]));
  const kept = entries.flatMap((entry): ReadonlyArray<Entry> => {
    if (entry.teammate === null) return [entry];
    const teammate = next.get(entry.teammate.id);
    if (teammate === undefined) return [];
    next.delete(teammate.id);
    return [
      {
        raw: { ...(isJsonObject(entry.raw) ? entry.raw : {}), ...encodeTeammate(teammate) },
        teammate,
      },
    ];
  });
  return [
    ...kept,
    ...[...next.values()].map((teammate) => ({ raw: encodeTeammate(teammate), teammate })),
  ];
}

/** The teammate a thread belongs to: as its main thread, or as one of its team. */
export const teammateOf = (teammates: ReadonlyArray<Teammate>, threadId: ThreadId) =>
  teammates.find(
    ({ mainThreadId, teamThreadIds }) =>
      mainThreadId === threadId || teamThreadIds.includes(threadId),
  );

/** Puts a thread first in one team, and in no other. */
export function assignTeamThread(
  teammates: ReadonlyArray<Teammate>,
  threadId: ThreadId,
  teammateId: Teammate["id"] | null,
): ReadonlyArray<Teammate> {
  return teammates.map((teammate) => {
    const others = teammate.teamThreadIds.includes(threadId)
      ? teammate.teamThreadIds.filter((id) => id !== threadId)
      : teammate.teamThreadIds;
    const teamThreadIds =
      teammate.id === teammateId ? [threadId, ...others].slice(0, MAX_TEAMMATE_THREADS) : others;
    return teamThreadIds === teammate.teamThreadIds ? teammate : { ...teammate, teamThreadIds };
  });
}

/**
 * The teammates of this environment, in one file beside the settings. A file and not a table: a
 * migration only this build knows would keep the official T3 Code from opening the same database.
 */
export class TeammateStore extends Context.Service<
  TeammateStore,
  {
    readonly list: Effect.Effect<ReadonlyArray<Teammate>>;
    /** The list now, then again after each change. */
    readonly changes: Stream.Stream<TeammateListResult>;
    /** Whether the file could be read. When not, an empty list says nothing about the teammates. */
    readonly isReadable: Effect.Effect<boolean>;
    /** The teammate this is the main thread or a team thread of. */
    readonly findByThread: (threadId: ThreadId) => Effect.Effect<Teammate | undefined>;
    /** Changes the list under the file's lock. Subscribers hear about it once it is on disk. */
    readonly modify: <A, E, R>(
      change: (
        teammates: ReadonlyArray<Teammate>,
      ) => Effect.Effect<readonly [A, ReadonlyArray<Teammate>], E, R>,
    ) => Effect.Effect<A, E | TeammateError, R>;
    /**
     * Adds a thread that `parentId` just launched to its teammate's team, if it has one. Call it
     * once per launch, never for a retry: the user may have taken the thread out since. A failure
     * is logged, because the launch itself went through.
     */
    readonly joinTeamOf: (parentId: ThreadId, launchedId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/teammates/TeammateStore") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const filePath = path.join(stateDir, FILE_NAME);
  const lock = yield* Semaphore.make(1);

  const readFile = fileSystem.readFileString(filePath).pipe(
    Effect.map(parseFile),
    Effect.tap((state) =>
      state.problem === null
        ? Effect.void
        : Effect.logWarning("The teammates file is damaged. It is copied before the next save."),
    ),
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.succeed<FileState>({ entries: [], rest: {}, problem: null })
        : Effect.logWarning("Could not read the teammates file.", { cause }).pipe(
            Effect.as<FileState>({ entries: [], rest: {}, problem: "unreadable" }),
          ),
    ),
  );

  const state = yield* SubscriptionRef.make(yield* readFile);

  const storageError = (message: string) => (cause: unknown) =>
    new TeammateError({ reason: "storage", message, cause });

  /** The state a save may build on: one read from the file, with a damaged file copied aside. */
  const writableState = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(state);
    const readable = current.problem === "unreadable" ? yield* readFile : current;
    if (readable.problem === "unreadable") {
      return yield* new TeammateError({
        reason: "storage",
        message: "The teammates file cannot be read, so nothing was changed.",
      });
    }
    if (readable.problem === "damaged") {
      const now = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
      yield* fileSystem
        .copyFile(filePath, path.join(stateDir, `teammates.invalid-${now}.json`))
        .pipe(
          Effect.mapError(
            storageError("The damaged teammates file could not be copied, so nothing was changed."),
          ),
        );
    }
    return readable;
  });

  const save = Effect.fn("TeammateStore.save")(function* (next: FileState) {
    const contents = yield* encodeJson({
      version: 1,
      ...next.rest,
      teammates: next.entries.map(({ raw }) => raw),
    });
    yield* writeFileStringAtomically({ filePath, contents: `${contents}\n` });
  });

  const modify: TeammateStore["Service"]["modify"] = (change) =>
    lock.withPermit(
      Effect.gen(function* () {
        const current = yield* writableState;
        const teammates = teammatesOf(current);
        const [result, next] = yield* change(teammates);
        if (next === teammates) return result;
        const nextState: FileState = {
          entries: applyTeammates(current.entries, next),
          rest: current.rest,
          problem: null,
        };
        // Uninterruptible so a cancelled request cannot save without telling subscribers.
        yield* save(nextState).pipe(
          Effect.mapError(storageError("Could not save the teammates file.")),
          Effect.andThen(SubscriptionRef.set(state, nextState)),
          Effect.provideContext(context),
          Effect.uninterruptible,
        );
        return result;
      }),
    );

  const joinTeamOf: TeammateStore["Service"]["joinTeamOf"] = Effect.fn("TeammateStore.joinTeamOf")(
    function* (parentId, launchedId) {
      // Most launches come from no teammate; they must not wait for the file's lock.
      if (teammateOf(teammatesOf(yield* SubscriptionRef.get(state)), parentId) === undefined)
        return;
      yield* modify((teammates) => {
        const team = teammateOf(teammates, parentId);
        return Effect.succeed([
          undefined,
          team === undefined ? teammates : assignTeamThread(teammates, launchedId, team.id),
        ] as const);
      });
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not add a launched thread to its teammate's team.", { cause }),
    ),
  );

  return TeammateStore.of({
    list: Effect.map(SubscriptionRef.get(state), teammatesOf),
    changes: SubscriptionRef.changes(state).pipe(
      Stream.map((current) => ({
        teammates: teammatesOf(current),
        ...(current.problem === null ? {} : { storageProblem: current.problem }),
      })),
    ),
    isReadable: Effect.map(SubscriptionRef.get(state), ({ problem }) => problem === null),
    findByThread: Effect.fn("TeammateStore.findByThread")(function* (threadId) {
      return teammateOf(teammatesOf(yield* SubscriptionRef.get(state)), threadId);
    }),
    modify,
    joinTeamOf,
  });
});

export const layer = Layer.effect(TeammateStore, make);

/** `TeammateStore.joinTeamOf` for agent tools, a no-op where no store is provided. */
export const joinTeamOf = (parentId: ThreadId, launchedId: ThreadId) =>
  Effect.flatMap(
    Effect.serviceOption(TeammateStore),
    Option.match({
      onNone: () => Effect.void,
      onSome: (store) => store.joinTeamOf(parentId, launchedId),
    }),
  );
