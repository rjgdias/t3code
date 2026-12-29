import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { TeammateId } from "@t3tools/contracts/teammate";
import {
  isTeammateRequestOpen,
  TeammateRequest,
  TeammateRequestError,
} from "@t3tools/contracts/teammateRequest";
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
import * as Struct from "effect/Struct";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";

type JsonObject = { readonly [key: string]: unknown };

/** A request, and the message it still has to send. The message is dropped once accepted. */
export const StoredTeammateRequest = Schema.Struct({
  ...Struct.omit(TeammateRequest.fields, ["canRetry"]),
  outgoing: Schema.NullOr(
    Schema.Struct({
      teammateId: TeammateId,
      messageId: MessageId,
      /** Part of the command id: a refused command answers the same way for ever. */
      attempt: Schema.Int,
      text: Schema.String,
      attachments: Schema.Array(ChatAttachment),
      context: Schema.NullOr(OrchestrationMessageContext),
      /** The thread whose agent it comes from. Unset for a person's message. */
      senderThreadId: Schema.optionalKey(ThreadId),
    }),
  ),
  /** The Maestro's card for the approval this waits for, so an old answer never settles a new one. */
  askId: Schema.optionalKey(Schema.String),
  /** For a job of the Maestro: what those who helped with it said, for the one who answers for it. */
  reports: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ teammateId: TeammateId, name: Schema.String, text: Schema.String }),
    ),
  ),
  /** The one who answers for the job may have ended while somebody else's question held it up. */
  owesResume: Schema.optionalKey(Schema.Boolean),
});
export type StoredTeammateRequest = typeof StoredTeammateRequest.Type;

interface Entry {
  /** The JSON as read, so what only a newer version knows survives a save. */
  readonly raw: unknown;
  readonly request: StoredTeammateRequest | null;
}

interface FileState {
  readonly entries: ReadonlyArray<Entry>;
  readonly rest: JsonObject;
  readonly problem: "damaged" | "unreadable" | null;
}

const FILE_NAME = "teammate-requests.json";
const MAX_ENDED = 200;
const MAX_ENDED_PER_ORIGIN = 30;
const EMPTY: FileState = { entries: [], rest: {}, problem: null };

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeRequest = Schema.decodeUnknownOption(StoredTeammateRequest);
const encodeRequest = Schema.encodeSync(StoredTeammateRequest);

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requestsOf = (state: FileState): ReadonlyArray<StoredTeammateRequest> =>
  state.entries.flatMap(({ request }) => (request === null ? [] : [request]));

function parseFile(text: string): FileState {
  const json = Option.getOrUndefined(decodeJson(text));
  if (!isJsonObject(json) || !Array.isArray(json["requests"])) {
    return { ...EMPTY, problem: "damaged" };
  }
  const { requests, ...rest } = json;
  return {
    entries: (requests as ReadonlyArray<unknown>).map((raw) => ({
      raw,
      request: Option.getOrNull(decodeRequest(raw)),
    })),
    rest,
    problem: null,
  };
}

/** Drops the oldest ended requests, never one that is still going. */
function withinLimits(
  requests: ReadonlyArray<StoredTeammateRequest>,
): ReadonlyArray<StoredTeammateRequest> {
  const perOrigin = new Map<string | null, number>();
  let ended = 0;
  const kept = requests.toReversed().filter((request) => {
    if (isTeammateRequestOpen(request) || request.runs.some((run) => !run.ended)) return true;
    const ofOrigin = (perOrigin.get(request.originThreadId) ?? 0) + 1;
    perOrigin.set(request.originThreadId, ofOrigin);
    ended += 1;
    return ended <= MAX_ENDED && ofOrigin <= MAX_ENDED_PER_ORIGIN;
  });
  return kept.length === requests.length ? requests : kept.reverse();
}

/**
 * What people asked teammates for with @, and the work teammates passed on. A file for the reason
 * `TeammateStore` gives. Written before anything is sent, so a restart knows what is still owed.
 */
export class TeammateRequestStore extends Context.Service<
  TeammateRequestStore,
  {
    /** Oldest first. */
    readonly list: Effect.Effect<ReadonlyArray<StoredTeammateRequest>>;
    readonly changes: Stream.Stream<ReadonlyArray<StoredTeammateRequest>>;
    /** Whether the file could be read. When not, an empty list says nothing about the requests. */
    readonly isReadable: Effect.Effect<boolean>;
    /** Changes the list under the file's lock. It holds only once it is on disk. */
    readonly modify: <A, E, R>(
      change: (
        requests: ReadonlyArray<StoredTeammateRequest>,
      ) => Effect.Effect<readonly [A, ReadonlyArray<StoredTeammateRequest>], E, R>,
    ) => Effect.Effect<A, E | TeammateRequestError, R>;
  }
>()("t3/teammates/TeammateRequestStore") {}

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
        : Effect.logWarning("Could not read the teammate requests file.", { cause }).pipe(
            Effect.as<FileState>({ ...EMPTY, problem: "unreadable" }),
          ),
    ),
  );
  const state = yield* SubscriptionRef.make(yield* readFile);

  const storageError = (message: string) => (cause: unknown) =>
    new TeammateRequestError({ reason: "storage", message, cause });

  const writableState = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(state);
    const next = current.problem === "unreadable" ? yield* readFile : current;
    if (next.problem === "unreadable") {
      return yield* new TeammateRequestError({
        reason: "storage",
        message: "The file with the teammates' requests cannot be read, so nothing was sent.",
      });
    }
    if (next.problem === "damaged") {
      const now = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
      yield* fileSystem
        .copyFile(filePath, path.join(stateDir, `teammate-requests.invalid-${now}.json`))
        .pipe(
          Effect.mapError(
            storageError(
              "The damaged file with the teammates' requests could not be copied, so nothing was sent.",
            ),
          ),
        );
    }
    return next;
  });

  const modify: TeammateRequestStore["Service"]["modify"] = (change) =>
    lock.withPermit(
      Effect.gen(function* () {
        const current = yield* writableState;
        const requests = requestsOf(current);
        const [result, changed] = yield* change(requests);
        if (changed === requests) return result;
        const before = new Map(
          current.entries.flatMap((entry) =>
            entry.request === null ? [] : [[entry.request.id, entry] as const],
          ),
        );
        const next: FileState = {
          entries: [
            ...current.entries.filter(({ request }) => request === null),
            ...withinLimits(changed).map((request): Entry => {
              const previous = before.get(request.id);
              if (previous?.request === request) return previous;
              const raw = isJsonObject(previous?.raw) ? previous.raw : {};
              return { raw: { ...raw, ...encodeRequest(request) }, request };
            }),
          ],
          rest: current.rest,
          problem: null,
        };
        yield* encodeJson({
          version: 1,
          ...next.rest,
          requests: next.entries.map(({ raw }) => raw),
        }).pipe(
          Effect.flatMap((contents) =>
            writeFileStringAtomically({ filePath, contents: `${contents}\n` }),
          ),
          Effect.mapError(storageError("Could not save the teammates' requests.")),
          Effect.andThen(SubscriptionRef.set(state, next)),
          Effect.provideContext(context),
          Effect.uninterruptible,
        );
        return result;
      }),
    );

  return TeammateRequestStore.of({
    list: Effect.map(SubscriptionRef.get(state), requestsOf),
    changes: Stream.map(SubscriptionRef.changes(state), requestsOf),
    isReadable: Effect.map(SubscriptionRef.get(state), ({ problem }) => problem === null),
    modify,
  });
});

export const layer = Layer.effect(TeammateRequestStore, make);
