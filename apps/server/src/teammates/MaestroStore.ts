import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAESTRO_PREFERENCES,
  isMaestroPlanOpen,
  MaestroAsk,
  MaestroDecision,
  MaestroError,
  MaestroPlan,
  MaestroPreferences,
} from "@t3tools/contracts/maestro";
import type { TeammateStorageProblem } from "@t3tools/contracts/teammate";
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

type JsonObject = { readonly [key: string]: unknown };

/** The message the Maestro is owed next. Its ids are fixed, so sending it again is a replay. */
const MaestroOutgoing = Schema.Struct({
  commandId: CommandId,
  messageId: MessageId,
  text: Schema.String,
});

/** One thing the Maestro still has to hear about. */
const MaestroNotice = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** The user's own answer, which is not marked as something a teammate wrote. */
  fromUser: Schema.optionalKey(Schema.Boolean),
});

export interface MaestroData {
  readonly preferences: MaestroPreferences;
  /** Oldest first. */
  readonly plans: ReadonlyArray<MaestroPlan>;
  readonly asks: ReadonlyArray<MaestroAsk>;
  readonly decisions: ReadonlyArray<MaestroDecision>;
  readonly notices: ReadonlyArray<typeof MaestroNotice.Type>;
  readonly outgoing: typeof MaestroOutgoing.Type | null;
}

interface FileState {
  readonly data: MaestroData;
  /** Top-level fields a newer version wrote. */
  readonly rest: JsonObject;
  /** List entries this version cannot read, kept as they are. */
  readonly unread: { readonly [Key in "plans" | "asks" | "decisions"]: ReadonlyArray<unknown> };
  readonly problem: TeammateStorageProblem | null;
}

const FILE_NAME = "maestro.json";
const MAX_ENDED_PLANS = 30;
const MAX_ENDED_ASKS = 60;

const EMPTY: FileState = {
  data: {
    preferences: DEFAULT_MAESTRO_PREFERENCES,
    plans: [],
    asks: [],
    decisions: [],
    notices: [],
    outgoing: null,
  },
  rest: {},
  unread: { plans: [], asks: [], decisions: [] },
  problem: null,
};

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodePreferences = Schema.decodeUnknownOption(MaestroPreferences);
const decodeOutgoing = Schema.decodeUnknownOption(MaestroOutgoing);

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readList<A, I>(schema: Schema.Codec<A, I>, value: unknown) {
  const decode = Schema.decodeUnknownOption(schema);
  const read: Array<A> = [];
  const unread: Array<unknown> = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const entry = decode(raw);
    if (Option.isSome(entry)) read.push(entry.value);
    else unread.push(raw);
  }
  return { read, unread };
}

function parseFile(text: string): FileState {
  const json = Option.getOrUndefined(decodeJson(text));
  if (!isJsonObject(json)) return { ...EMPTY, problem: "damaged" };
  const { preferences, plans, asks, decisions, notices, outgoing, ...rest } = json;
  const readPlans = readList(MaestroPlan, plans);
  const readAsks = readList(MaestroAsk, asks);
  const readDecisions = readList(MaestroDecision, decisions);
  return {
    data: {
      preferences: Option.getOrElse(
        decodePreferences(preferences),
        () => DEFAULT_MAESTRO_PREFERENCES,
      ),
      plans: readPlans.read,
      asks: readAsks.read,
      decisions: readDecisions.read,
      notices: readList(MaestroNotice, notices).read,
      outgoing: Option.getOrNull(decodeOutgoing(outgoing)),
    },
    rest,
    unread: {
      plans: readPlans.unread,
      asks: readAsks.unread,
      decisions: readDecisions.unread,
    },
    problem: null,
  };
}

/** The newest `max` of what is over, and everything that is not. */
function keepRecent<A>(entries: ReadonlyArray<A>, isOpen: (entry: A) => boolean, max: number) {
  let ended = 0;
  const kept = entries.toReversed().filter((entry) => isOpen(entry) || (ended += 1) <= max);
  return kept.length === entries.length ? entries : kept.reverse();
}

const withinLimits = (data: MaestroData): MaestroData => ({
  ...data,
  plans: keepRecent(data.plans, isMaestroPlanOpen, MAX_ENDED_PLANS),
  asks: keepRecent(data.asks, ({ status }) => status === "open", MAX_ENDED_ASKS),
});

/**
 * The Maestro's plans, open questions and decisions, and what it is still owed. A file for the
 * reason `TeammateStore` gives. Written before anything is sent.
 */
export class MaestroStore extends Context.Service<
  MaestroStore,
  {
    readonly read: Effect.Effect<MaestroData>;
    /** The data now, then again after each change. */
    readonly changes: Stream.Stream<{
      readonly data: MaestroData;
      readonly problem: TeammateStorageProblem | null;
    }>;
    /** Changes the data under the file's lock. It holds only once it is on disk. */
    readonly modify: <A, E, R>(
      change: (data: MaestroData) => Effect.Effect<readonly [A, MaestroData], E, R>,
    ) => Effect.Effect<A, E | MaestroError, R>;
  }
>()("t3/teammates/MaestroStore") {}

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
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.succeed(EMPTY)
        : Effect.logWarning("Could not read the Maestro's file.", { cause }).pipe(
            Effect.as<FileState>({ ...EMPTY, problem: "unreadable" }),
          ),
    ),
  );
  const state = yield* SubscriptionRef.make(yield* readFile);

  const storageError = (message: string) => (cause: unknown) =>
    new MaestroError({ reason: "storage", message, cause });

  const writableState = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(state);
    const next = current.problem === "unreadable" ? yield* readFile : current;
    if (next.problem === "unreadable") {
      return yield* new MaestroError({
        reason: "storage",
        message: "The Maestro's file cannot be read, so nothing was changed.",
      });
    }
    if (next.problem === "damaged") {
      const now = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
      yield* fileSystem
        .copyFile(filePath, path.join(stateDir, `maestro.invalid-${now}.json`))
        .pipe(
          Effect.mapError(
            storageError("The Maestro's damaged file could not be copied, so nothing was changed."),
          ),
        );
    }
    return next;
  });

  const modify: MaestroStore["Service"]["modify"] = (change) =>
    lock.withPermit(
      Effect.gen(function* () {
        const current = yield* writableState;
        const [result, changed] = yield* change(current.data);
        if (changed === current.data) return result;
        const data = withinLimits(changed);
        const next: FileState = { ...current, data, problem: null };
        yield* encodeJson({
          version: 1,
          ...next.rest,
          ...data,
          plans: [...next.unread.plans, ...data.plans],
          asks: [...next.unread.asks, ...data.asks],
          decisions: [...next.unread.decisions, ...data.decisions],
        }).pipe(
          Effect.flatMap((contents) =>
            writeFileStringAtomically({ filePath, contents: `${contents}\n` }),
          ),
          Effect.mapError(storageError("Could not save the Maestro's file.")),
          Effect.andThen(SubscriptionRef.set(state, next)),
          Effect.provideContext(context),
          Effect.uninterruptible,
        );
        return result;
      }),
    );

  return MaestroStore.of({
    read: Effect.map(SubscriptionRef.get(state), ({ data }) => data),
    changes: SubscriptionRef.changes(state),
    modify,
  });
});

export const layer = Layer.effect(MaestroStore, make);
