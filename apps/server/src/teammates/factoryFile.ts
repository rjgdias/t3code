import { FactoryError } from "@t3tools/contracts/factory";
import type { TeammateStorageProblem } from "@t3tools/contracts/teammate";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";

type JsonObject = { readonly [key: string]: unknown };

interface ListSpec<A> {
  readonly schema: Schema.Codec<A, unknown>;
  readonly idOf: (entry: A) => string;
  readonly isOpen: (entry: A, all: ReadonlyArray<A>) => boolean;
  /** How many that are over stay. */
  readonly max: number;
}

export const factoryList = <A, I>(
  schema: Schema.Codec<A, I>,
  options: Omit<ListSpec<A>, "schema">,
): ListSpec<A> => ({ schema: schema as unknown as Schema.Codec<A, unknown>, ...options });

export type FactoryData<T> = { readonly [K in keyof T]: ReadonlyArray<T[K]> };

export interface FactoryFile<Data> {
  readonly read: Effect.Effect<Data>;
  /** The data now, then again after each change. */
  readonly changes: Stream.Stream<{
    readonly data: Data;
    readonly problem: TeammateStorageProblem | null;
  }>;
  /** When false, an empty list says nothing about what is stored. */
  readonly isReadable: Effect.Effect<boolean>;
  /** Changes the data under the file's lock. It holds only once it is on disk. */
  readonly modify: <A, E, R>(
    change: (data: Data) => Effect.Effect<readonly [A, Data], E, R>,
  ) => Effect.Effect<A, E | FactoryError, R>;
}

interface Entry {
  /** The JSON as read, so what only a newer version knows survives a save. */
  readonly raw: unknown;
  readonly value: unknown;
}

interface FileState {
  readonly entries: { readonly [key: string]: ReadonlyArray<Entry> };
  readonly rest: JsonObject;
  readonly problem: TeammateStorageProblem | null;
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One file of the team factory: lists of entries, saved together. Files and not tables for the
 * reason `TeammateStore` gives. What this version cannot read is kept as it is.
 */
export const makeFactoryFile = Effect.fn("makeFactoryFile")(function* <T extends object>(
  fileName: string,
  lists: { readonly [K in keyof T]: ListSpec<T[K]> },
): Effect.fn.Return<
  FactoryFile<FactoryData<T>>,
  never,
  FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
> {
  type Data = FactoryData<T>;
  const specs = lists as unknown as { readonly [key: string]: ListSpec<unknown> };
  const keys = Object.keys(specs);
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const filePath = path.join(stateDir, `${fileName}.json`);
  const lock = yield* Semaphore.make(1);
  const codecs = new Map(
    keys.map((key) => [
      key,
      {
        decode: Schema.decodeUnknownOption(specs[key]!.schema),
        encode: Schema.encodeSync(specs[key]!.schema),
      },
    ]),
  );
  const empty: FileState = {
    entries: Object.fromEntries(keys.map((key) => [key, []])),
    rest: {},
    problem: null,
  };

  const parse = (text: string): FileState => {
    const json = Option.getOrUndefined(decodeJson(text));
    if (!isJsonObject(json)) return { ...empty, problem: "damaged" };
    return {
      entries: Object.fromEntries(
        keys.map((key) => {
          const list = json[key];
          return [
            key,
            (Array.isArray(list) ? list : []).map((raw): Entry => ({
              raw,
              value: Option.getOrUndefined(codecs.get(key)!.decode(raw)),
            })),
          ];
        }),
      ),
      rest: Object.fromEntries(Object.entries(json).filter(([key]) => !keys.includes(key))),
      problem: null,
    };
  };

  const readFile = fileSystem.readFileString(filePath).pipe(
    Effect.map(parse),
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.succeed(empty)
        : Effect.logWarning("Could not read a file of the team factory.", {
            fileName,
            cause,
          }).pipe(Effect.as<FileState>({ ...empty, problem: "unreadable" })),
    ),
  );
  const dataOf = (state: FileState): Data =>
    Object.fromEntries(
      keys.map((key) => [
        key,
        state.entries[key]!.flatMap(({ value }) => (value === undefined ? [] : [value])),
      ]),
    ) as unknown as Data;

  const first = yield* readFile;
  const state = yield* SubscriptionRef.make({ file: first, data: dataOf(first) });
  const storageError = (message: string) => (cause: unknown) =>
    new FactoryError({ reason: "storage", message, cause });

  const writable = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(state);
    const file = current.file.problem === "unreadable" ? yield* readFile : current.file;
    if (file.problem === "unreadable") {
      return yield* new FactoryError({
        reason: "storage",
        message: `The file ${fileName}.json cannot be read, so nothing was changed.`,
      });
    }
    if (file.problem === "damaged") {
      const now = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
      yield* fileSystem
        .copyFile(filePath, path.join(stateDir, `${fileName}.invalid-${now}.json`))
        .pipe(
          Effect.mapError(
            storageError(
              `The damaged file ${fileName}.json could not be copied, so nothing was changed.`,
            ),
          ),
        );
    }
    return file === current.file ? current : { file, data: dataOf(file) };
  });

  const modify: FactoryFile<Data>["modify"] = (change) =>
    lock.withPermit(
      Effect.gen(function* () {
        const { file, data } = yield* writable;
        const [result, changed] = yield* change(data);
        if (changed === data) return result;
        const entries = Object.fromEntries(
          keys.map((key) => {
            const spec = specs[key]!;
            const before = new Map(
              file.entries[key]!.flatMap((entry) =>
                entry.value === undefined ? [] : [[spec.idOf(entry.value), entry] as const],
              ),
            );
            const list = (changed as { readonly [key: string]: ReadonlyArray<unknown> })[key]!;
            let over = 0;
            const kept = list
              .toReversed()
              .filter((value) => spec.isOpen(value, list) || (over += 1) <= spec.max)
              .reverse();
            return [
              key,
              [
                ...file.entries[key]!.filter(({ value }) => value === undefined),
                ...kept.map((value): Entry => {
                  const previous = before.get(spec.idOf(value));
                  if (previous !== undefined && previous.value === value) return previous;
                  const encoded = codecs.get(key)!.encode(value);
                  return {
                    raw:
                      isJsonObject(previous?.raw) && isJsonObject(encoded)
                        ? { ...previous.raw, ...encoded }
                        : encoded,
                    value,
                  };
                }),
              ],
            ];
          }),
        );
        const next: FileState = { entries, rest: file.rest, problem: null };
        yield* encodeJson({
          version: 1,
          ...next.rest,
          ...Object.fromEntries(keys.map((key) => [key, entries[key]!.map(({ raw }) => raw)])),
        }).pipe(
          Effect.flatMap((contents) =>
            writeFileStringAtomically({ filePath, contents: `${contents}\n` }),
          ),
          Effect.mapError(storageError(`Could not save ${fileName}.json.`)),
          Effect.andThen(SubscriptionRef.set(state, { file: next, data: dataOf(next) })),
          Effect.provideContext(context),
          Effect.uninterruptible,
        );
        return result;
      }),
    );

  return {
    read: Effect.map(SubscriptionRef.get(state), ({ data }) => data),
    changes: SubscriptionRef.changes(state).pipe(
      Stream.map(({ file, data }) => ({ data, problem: file.problem })),
    ),
    isReadable: Effect.map(SubscriptionRef.get(state), ({ file }) => file.problem === null),
    modify,
  };
});

/** Replaces one entry of a list, or leaves the data as it is when nothing changed. */
export const replaceEntry = <Data, K extends keyof Data, A>(
  data: Data & { readonly [Key in K]: ReadonlyArray<A> },
  key: K,
  current: A,
  next: A,
): Data =>
  next === current
    ? data
    : { ...data, [key]: data[key].map((entry) => (entry === current ? next : entry)) };
