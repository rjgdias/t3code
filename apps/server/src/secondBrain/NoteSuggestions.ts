import { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type SecondBrainSuggestion,
  SecondBrainSuggestionSource,
  SecondBrainOperationError,
  SecondBrainSuggestionNotFoundError,
} from "@t3tools/contracts/secondBrain";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

/** Kept as files, not in SQLite: a migration of ours would lock other T3 Code builds out of the database. */
export const StoredSuggestion = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String,
  /** The notes folder it was made for. Another folder's suggestions wait until that one is back. */
  root: Schema.String,
  kind: Schema.Literals(["create", "change"]),
  archives: Schema.optionalKey(Schema.Boolean),
  source: Schema.optionalKey(SecondBrainSuggestionSource),
  path: Schema.String,
  /** The revision the agent read; null for a new note. */
  baseRevision: Schema.NullOr(Schema.String),
  contents: Schema.String,
  reason: Schema.String,
  threadId: ThreadId,
  threadTitle: Schema.String,
  createdAt: IsoDateTime,
});
export type StoredSuggestion = typeof StoredSuggestion.Type;

type Summary = SecondBrainSuggestion & { readonly root: string };

const StoredSuggestionJson = Schema.fromJsonString(StoredSuggestion);
const decode = Schema.decodeUnknownEffect(StoredSuggestionJson);
const encode = Schema.encodeEffect(StoredSuggestionJson);

/** What clients see of a suggestion before they open it. */
export const suggestionOf = (stored: StoredSuggestion): SecondBrainSuggestion => ({
  id: stored.id,
  kind: stored.kind,
  ...(stored.archives === undefined ? {} : { archives: stored.archives }),
  ...(stored.source === undefined ? {} : { source: stored.source }),
  path: stored.path,
  reason: stored.reason,
  threadId: stored.threadId,
  threadTitle: stored.threadTitle,
  createdAt: stored.createdAt,
});

const summaryOf = (stored: StoredSuggestion): Summary => ({
  ...suggestionOf(stored),
  root: stored.root,
});

const failed = (operation: string) => (cause: unknown) =>
  new SecondBrainOperationError({ operation, cause });

/** Agents' proposals, which stay outside the notes folder until the user answers them. */
export class NoteSuggestions extends Context.Service<
  NoteSuggestions,
  {
    /** Oldest first. */
    readonly list: (
      root: string,
    ) => Effect.Effect<ReadonlyArray<SecondBrainSuggestion>, SecondBrainOperationError>;
    readonly get: (
      root: string,
      id: string,
    ) => Effect.Effect<
      StoredSuggestion,
      SecondBrainSuggestionNotFoundError | SecondBrainOperationError
    >;
    readonly add: (suggestion: StoredSuggestion) => Effect.Effect<void, SecondBrainOperationError>;
    readonly remove: (id: string) => Effect.Effect<void, SecondBrainOperationError>;
  }
>()("t3/secondBrain/NoteSuggestions") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const directory = path.join(config.stateDir, "second-brain", "suggestions");
  const fileOf = (id: string) => path.join(directory, `${id}.json`);
  const loaded = yield* Ref.make<ReadonlyMap<string, Summary> | null>(null);
  const loading = yield* Semaphore.make(1);

  const readStored = (file: string) => fileSystem.readFileString(file).pipe(Effect.flatMap(decode));

  const load = Effect.fn("NoteSuggestions.load")(function* () {
    const cached = yield* Ref.get(loaded);
    if (cached !== null) return cached;
    const names = yield* fileSystem.readDirectory(directory).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
      Effect.mapError(failed("read the suggestions")),
    );
    const stored = yield* Effect.forEach(
      names.filter((name) => name.endsWith(".json")),
      (name) =>
        readStored(path.join(directory, name)).pipe(
          Effect.map((suggestion) =>
            // The name is what answers it, so a copied or renamed file is no second suggestion.
            name === `${suggestion.id}.json` ? [suggestion] : [],
          ),
          Effect.catch(() =>
            Effect.logWarning("Skipped an unreadable note suggestion.", { file: name }).pipe(
              Effect.as([]),
            ),
          ),
        ),
      { concurrency: 4 },
    );
    const summaries = new Map(stored.flat().map((item) => [item.id, summaryOf(item)] as const));
    yield* Ref.set(loaded, summaries);
    return summaries;
  });
  const summaries = loading.withPermit(load());

  const update = (change: (map: Map<string, Summary>) => void) =>
    Ref.update(loaded, (current) => {
      const next = new Map(current);
      change(next);
      return next;
    });

  return NoteSuggestions.of({
    list: Effect.fn("NoteSuggestions.list")(function* (root) {
      return [...(yield* summaries).values()]
        .filter((item) => item.root === root)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
        .map(({ root: _root, ...suggestion }) => suggestion);
    }),
    get: Effect.fn("NoteSuggestions.get")(function* (root, id) {
      // Only ids this service listed reach the disk, so an id can never name another file.
      if ((yield* summaries).get(id)?.root !== root) {
        return yield* new SecondBrainSuggestionNotFoundError({ id });
      }
      return yield* readStored(fileOf(id)).pipe(Effect.mapError(failed("read the suggestion")));
    }),
    add: Effect.fn("NoteSuggestions.add")(function* (suggestion) {
      yield* summaries;
      const contents = yield* encode(suggestion).pipe(
        Effect.mapError(failed("save the suggestion")),
      );
      yield* writeFileStringAtomically({ filePath: fileOf(suggestion.id), contents }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.mapError(failed("save the suggestion")),
      );
      yield* update((map) => map.set(suggestion.id, summaryOf(suggestion)));
    }),
    remove: Effect.fn("NoteSuggestions.remove")(function* (id) {
      if (!(yield* summaries).has(id)) return;
      yield* fileSystem
        .remove(fileOf(id), { force: true })
        .pipe(Effect.mapError(failed("remove the suggestion")));
      yield* update((map) => map.delete(id));
    }),
  });
});

export const layer = Layer.effect(NoteSuggestions, make);
