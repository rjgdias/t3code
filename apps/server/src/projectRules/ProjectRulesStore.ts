import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProjectRulesError, ProjectRulesQuestion } from "@t3tools/contracts/projectRules";
import type { TeammateStorageProblem } from "@t3tools/contracts/teammate";
import { TeammateRequestId } from "@t3tools/contracts/teammateRequest";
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

const ProjectRulesFolder = Schema.Struct({ projectId: ProjectId, folder: Schema.String });

const StoredProjectRulesQuestion = Schema.Struct({
  ...ProjectRulesQuestion.fields,
  /** The Maestro's job that waits for the answer, if there is one. */
  requestId: Schema.NullOr(TeammateRequestId),
  /** What the agent is still owed. `attempt`: a refused command answers the same way for ever. */
  outgoing: Schema.NullOr(Schema.Struct({ text: Schema.String, attempt: Schema.Int })),
});
export type StoredProjectRulesQuestion = typeof StoredProjectRulesQuestion.Type;

export interface ProjectRulesData {
  /** A folder belongs to a project's id: two projects of one name never share rules. */
  readonly folders: ReadonlyArray<typeof ProjectRulesFolder.Type>;
  /** Oldest first. */
  readonly questions: ReadonlyArray<StoredProjectRulesQuestion>;
}

interface FileState {
  readonly data: ProjectRulesData;
  /** Top-level fields a newer version wrote. */
  readonly rest: JsonObject;
  /** List entries this version cannot read, kept as they are. */
  readonly unread: { readonly [Key in keyof ProjectRulesData]: ReadonlyArray<unknown> };
  readonly problem: TeammateStorageProblem | null;
}

const FILE_NAME = "project-rules.json";
const MAX_SETTLED_QUESTIONS = 60;

const EMPTY: FileState = {
  data: { folders: [], questions: [] },
  rest: {},
  unread: { folders: [], questions: [] },
  problem: null,
};

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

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
  const { folders, questions, ...rest } = json;
  const readFolders = readList(ProjectRulesFolder, folders);
  const readQuestions = readList(StoredProjectRulesQuestion, questions);
  return {
    data: { folders: readFolders.read, questions: readQuestions.read },
    rest,
    unread: { folders: readFolders.unread, questions: readQuestions.unread },
    problem: null,
  };
}

const isSettled = ({ status, outgoing }: StoredProjectRulesQuestion) =>
  status !== "open" && outgoing === null;

const withinLimits = (data: ProjectRulesData): ProjectRulesData => {
  let extra = data.questions.filter(isSettled).length - MAX_SETTLED_QUESTIONS;
  if (extra <= 0) return data;
  return {
    ...data,
    questions: data.questions.filter((question) => !isSettled(question) || (extra -= 1) < 0),
  };
};

/**
 * Which folder holds each project's rules, and what agents asked that the rules do not answer. A
 * file for the reason `TeammateStore` gives. The rules themselves are notes.
 */
export class ProjectRulesStore extends Context.Service<
  ProjectRulesStore,
  {
    readonly read: Effect.Effect<ProjectRulesData>;
    /** The data now, then again after each change. */
    readonly changes: Stream.Stream<{
      readonly data: ProjectRulesData;
      readonly problem: TeammateStorageProblem | null;
    }>;
    /** Changes the data under the file's lock. It holds only once it is on disk. */
    readonly modify: <A, E, R>(
      change: (data: ProjectRulesData) => Effect.Effect<readonly [A, ProjectRulesData], E, R>,
    ) => Effect.Effect<A, E | ProjectRulesError, R>;
  }
>()("t3/projectRules/ProjectRulesStore") {}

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
        : Effect.logWarning("Could not read the file of the project rules.", { cause }).pipe(
            Effect.as<FileState>({ ...EMPTY, problem: "unreadable" }),
          ),
    ),
  );
  const state = yield* SubscriptionRef.make(yield* readFile);

  const storageError = (message: string) => (cause: unknown) =>
    new ProjectRulesError({ reason: "storage", message, cause });

  const writableState = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(state);
    const next = current.problem === "unreadable" ? yield* readFile : current;
    if (next.problem === "unreadable") {
      return yield* new ProjectRulesError({
        reason: "storage",
        message: "The file of the project rules cannot be read, so nothing was changed.",
      });
    }
    if (next.problem === "damaged") {
      const now = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
      yield* fileSystem
        .copyFile(filePath, path.join(stateDir, `project-rules.invalid-${now}.json`))
        .pipe(
          Effect.mapError(
            storageError(
              "The damaged file of the project rules could not be copied, so nothing was changed.",
            ),
          ),
        );
    }
    return next;
  });

  const modify: ProjectRulesStore["Service"]["modify"] = (change) =>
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
          folders: [...next.unread.folders, ...data.folders],
          questions: [...next.unread.questions, ...data.questions],
        }).pipe(
          Effect.flatMap((contents) =>
            writeFileStringAtomically({ filePath, contents: `${contents}\n` }),
          ),
          Effect.mapError(storageError("Could not save the file of the project rules.")),
          Effect.andThen(SubscriptionRef.set(state, next)),
          Effect.provideContext(context),
          Effect.uninterruptible,
        );
        return result;
      }),
    );

  return ProjectRulesStore.of({
    read: Effect.map(SubscriptionRef.get(state), ({ data }) => data),
    changes: SubscriptionRef.changes(state),
    modify,
  });
});

export const layer = Layer.effect(ProjectRulesStore, make);
