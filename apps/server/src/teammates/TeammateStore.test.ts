import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type Teammate, TeammateId } from "@t3tools/contracts/teammate";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as TeammateStore from "./TeammateStore.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const teammate = (id: string): Teammate => ({
  id: TeammateId.make(id),
  name: id,
  job: "Review changes",
  face: "smile",
  color: "blue",
  hidden: false,
  projectId: ProjectId.make("project"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
  mainThreadId: ThreadId.make(`main-${id}`),
  memoryFolder: `Colegas/${id}`,
  teamThreadIds: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const add = (store: TeammateStore.TeammateStore["Service"], id: string) =>
  store.modify((teammates) => Effect.succeed([undefined, [...teammates, teammate(id)]] as const));

/** Runs a store over a state folder that holds `contents`, and hands out a way to read it back. */
const withFile = <A, E>(
  contents: string | null,
  use: (input: {
    readonly store: TeammateStore.TeammateStore["Service"];
    readonly readSaved: Effect.Effect<unknown>;
    readonly copies: Effect.Effect<ReadonlyArray<string>>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const filePath = path.join(stateDir, "teammates.json");
    yield* fileSystem.makeDirectory(stateDir, { recursive: true });
    if (contents !== null) yield* fileSystem.writeFileString(filePath, contents);
    const readFile = (name: string) => fileSystem.readFileString(path.join(stateDir, name));
    return yield* Effect.gen(function* () {
      return yield* use({
        store: yield* TeammateStore.TeammateStore,
        readSaved: Effect.orDie(Effect.map(readFile("teammates.json"), decodeJson)),
        copies: Effect.orDie(
          Effect.flatMap(fileSystem.readDirectory(stateDir), (names) =>
            Effect.forEach(
              names.filter((name) => name.startsWith("teammates.invalid-")),
              readFile,
            ),
          ),
        ),
      });
    }).pipe(Effect.provide(TeammateStore.layer));
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-teammates-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

it.effect("keeps entries and fields it cannot read when it saves", () => {
  const unknownEntry = { id: "future", shape: "unknown" };
  return withFile(
    encodeJson({ version: 1, later: true, teammates: [unknownEntry, teammate("lia")] }),
    ({ store, readSaved }) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* store.list, [teammate("lia")]);
        yield* add(store, "noa");
        assert.deepStrictEqual(yield* readSaved, {
          version: 1,
          later: true,
          teammates: [unknownEntry, teammate("lia"), teammate("noa")],
        });
      }),
  );
});

it.effect(
  "gives teammates saved before memory existed a folder each, and keeps it on a rename",
  () => {
    const { memoryFolder: _none, ...before } = teammate("lia");
    const saved = [
      { ...before, id: "one", name: "Lia" },
      { ...before, id: "two", name: "LIA" },
      { ...before, id: "three", name: "CON" },
      { ...before, id: "four", name: "../a:b? 🦊." },
      { ...teammate("five"), name: "Noa", memoryFolder: "Colegas/lia 2" },
    ];
    const foldersOf = (teammates: ReadonlyArray<Teammate>) =>
      teammates.map(({ memoryFolder }) => memoryFolder);
    const expected = [
      "Colegas/Lia",
      "Colegas/LIA 3",
      "Colegas/Colega CON",
      "Colegas/a b 🦊",
      "Colegas/lia 2",
    ];
    return withFile(encodeJson({ teammates: saved }), ({ store, readSaved }) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(foldersOf(yield* store.list), expected);
        yield* store.modify((teammates) =>
          Effect.succeed([
            undefined,
            teammates.map((entry) => (entry.id === "one" ? { ...entry, name: "Bia" } : entry)),
          ] as const),
        );
        const after = (yield* readSaved) as { readonly teammates: ReadonlyArray<Teammate> };
        assert.deepStrictEqual(foldersOf(after.teammates), expected);
      }),
    );
  },
);

it.effect("copies a damaged file aside before it writes over it", () =>
  withFile('{"teammates": [', ({ store, copies }) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* store.list, []);
      assert.deepStrictEqual(yield* copies, []);
      yield* add(store, "lia");
      yield* add(store, "noa");
      assert.deepStrictEqual(yield* copies, ['{"teammates": [']);
      assert.lengthOf(yield* store.list, 2);
    }),
  ),
);

it.effect("loses no concurrent change", () =>
  withFile(null, ({ store, readSaved }) =>
    Effect.gen(function* () {
      const ids = ["a", "b", "c", "d", "e"];
      yield* Effect.forEach(ids, (id) => add(store, id), { concurrency: "unbounded" });
      assert.sameMembers(
        (yield* store.list).map(({ id }) => id as string),
        ids,
      );
      assert.deepStrictEqual(yield* readSaved, { version: 1, teammates: yield* store.list });
    }),
  ),
);

it.effect("adds what a teammate's threads launch to its team, and nothing else", () =>
  withFile(encodeJson({ teammates: [teammate("lia"), teammate("noa")] }), ({ store }) =>
    Effect.gen(function* () {
      const [first, second, other] = ["first", "second", "other"].map((id) => ThreadId.make(id));
      yield* store.joinTeamOf(ThreadId.make("main-lia"), first!);
      // A thread of the team launches the next one.
      yield* store.joinTeamOf(first!, second!);
      yield* store.joinTeamOf(ThreadId.make("unrelated"), other!);
      const teams = (yield* store.list).map(({ teamThreadIds }) => teamThreadIds);
      assert.deepStrictEqual(teams, [[second!, first!], []]);
    }),
  ),
);
