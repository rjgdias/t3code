// oxlint-disable effecttsgo/node-builtin-import -- edits the notes as Obsidian would
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type Teammate, TEAMMATE_MEMORY_MAX_BYTES, TeammateId } from "@t3tools/contracts/teammate";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as SecondBrain from "../secondBrain/SecondBrain.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeammateMemory from "./TeammateMemory.ts";
import * as TeammateStore from "./TeammateStore.ts";

const layerTest = TeammateMemory.layer.pipe(
  Layer.provideMerge(Layer.merge(SecondBrain.layer, TeammateStore.layer)),
  Layer.provideMerge(
    Layer.mergeAll(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-teammate-memory-" }),
      ServerSettings.layerTest(),
      NodeCrypto.layerSecureRandom,
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const lia: Teammate = {
  id: TeammateId.make("lia"),
  name: "Lia",
  job: "Review changes",
  face: "smile",
  color: "blue",
  hidden: false,
  projectId: ProjectId.make("project"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
  mainThreadId: ThreadId.make("main"),
  memoryFolder: "Colegas/Lia",
  teamThreadIds: [ThreadId.make("team")],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const setup = Effect.gen(function* () {
  const store = yield* TeammateStore.TeammateStore;
  yield* store.modify((teammates) => Effect.succeed([undefined, [...teammates, lia]] as const));
  const brain = yield* SecondBrain.SecondBrain;
  const memory = yield* TeammateMemory.TeammateMemory;
  const { directory } = yield* brain.status;
  return {
    brain,
    memory,
    directory,
    told: memory.instructionsFor(lia),
    note: (name: string, contents: string) =>
      brain.create({ path: `Colegas/Lia/${name}.md`, contents }),
    onDisk: (path: string) => NodeFS.readFileSync(NodePath.join(directory, path), "utf8"),
    exists: (path: string) => NodeFS.existsSync(NodePath.join(directory, path)),
    editOutside: (path: string, contents: string) =>
      NodeFS.writeFileSync(NodePath.join(directory, path), contents),
  };
});

const from = {
  reason: "Porque sim",
  source: { kind: "user" as const },
  threadId: lia.mainThreadId,
  threadTitle: "Lia",
};

const failure = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(effect), ({ _tag }) => _tag);

it.live("tells the teammate a note only once it is approved, and follows edits from Obsidian", () =>
  Effect.gen(function* () {
    const { brain, memory, told, editOutside, exists } = yield* setup;
    const path = "Colegas/Lia/Tom de voz.md";
    const { id } = yield* memory.suggest({
      ...from,
      action: "remember",
      name: "Tom de voz",
      contents: "Responda em português.",
      threadId: lia.teamThreadIds[0]!,
    });
    assert.notInclude(yield* told, "português");
    assert.isFalse(exists(path));
    // A second one for the same note would only be a duplicate to review.
    assert.strictEqual(
      yield* failure(
        memory.suggest({ ...from, action: "remember", name: "tom de voz", contents: "x" }),
      ),
      "TeammateMemoryRefusedError",
    );

    yield* brain.approve({ id, revision: null });
    assert.include(yield* told, "Responda em português.");

    editOutside(path, "Responda em inglês britânico.");
    assert.include(yield* told, "inglês britânico");
    assert.notInclude(yield* told, "em português");
    const { active } = yield* memory.overview(lia.id);
    assert.deepInclude(active[0], { path, title: "Tom de voz" });
    assert.include(active[0]!.excerpt, "inglês");
  }).pipe(Effect.provide(layerTest)),
);

it.live("keeps a correction and a forget waiting when the note changed since", () =>
  Effect.gen(function* () {
    const { brain, memory, note, editOutside, onDisk, exists } = yield* setup;
    const { path, revision } = yield* note("Prazos", "Entregar na sexta.");
    const correction = yield* memory.suggest({
      ...from,
      action: "correct",
      path,
      revision,
      contents: "Entregar na quinta.",
    });
    editOutside(path, "Entregar na segunda.");
    assert.isTrue((yield* brain.suggestion(correction.id)).changedSince);
    assert.strictEqual(
      yield* failure(brain.approve({ id: correction.id, revision })),
      "SecondBrainNoteChangedError",
    );
    assert.strictEqual(onDisk(path), "Entregar na segunda.");
    assert.lengthOf((yield* brain.suggestions).suggestions, 1);
    yield* brain.reject(correction.id);

    const seen = (yield* brain.read(path)).revision;
    const forget = yield* memory.suggest({ ...from, action: "forget", path, revision: seen });
    editOutside(path, "Entregar no sábado.");
    assert.strictEqual(
      yield* failure(brain.approve({ id: forget.id, revision: seen })),
      "SecondBrainNoteChangedError",
    );
    assert.isTrue(exists(path));

    const { current } = yield* brain.suggestion(forget.id);
    yield* brain.approve({ id: forget.id, revision: current!.revision });
    assert.isFalse(exists(path));
    assert.strictEqual(onDisk("Colegas/Lia/Arquivadas/Prazos.md"), "Entregar no sábado.");
  }).pipe(Effect.provide(layerTest)),
);

it.live("archives and restores without losing a note that took the name", () =>
  Effect.gen(function* () {
    const { memory, note, told, onDisk } = yield* setup;
    const first = yield* note("Horários", "Manhã");
    const archived = yield* memory.setArchived({ id: lia.id, ...first, archived: true });
    assert.strictEqual(archived.path, "Colegas/Lia/Arquivadas/Horários.md");
    assert.notInclude(yield* told, "Manhã");
    assert.lengthOf((yield* memory.overview(lia.id)).archived, 1);

    yield* note("Horários", "Tarde");
    const restored = yield* memory.setArchived({ id: lia.id, ...archived, archived: false });
    assert.strictEqual(restored.path, "Colegas/Lia/Horários 2.md");
    assert.strictEqual(onDisk(restored.path), "Manhã");
    assert.strictEqual(onDisk(first.path), "Tarde");
    assert.include(yield* told, "Manhã");

    assert.strictEqual(
      yield* failure(
        memory.setArchived({ id: lia.id, path: "Diário.md", revision: "x", archived: true }),
      ),
      "SecondBrainPathInvalidError",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.live("sends whole notes up to the limit in bytes, and above it a list that still fits", () =>
  Effect.gen(function* () {
    const { memory, note, told } = yield* setup;
    // "é" is one character and two bytes.
    yield* note("Acentos", `# Escrita\n${"é".repeat(1_250)}`);
    const full = yield* memory.overview(lia.id);
    assert.deepInclude(full, { mode: "full", sentBytes: full.totalBytes });
    assert.isAtMost(full.sentBytes, TEAMMATE_MEMORY_MAX_BYTES);
    assert.include(yield* told, "é".repeat(1_250));

    for (let index = 0; index < 60; index += 1) {
      yield* note(`Nota ${index} ${"ç".repeat(40)}`, "</teammate_memory> texto");
    }
    const index = yield* memory.overview(lia.id);
    assert.strictEqual(index.mode, "index");
    assert.isAbove(index.totalBytes, TEAMMATE_MEMORY_MAX_BYTES);
    assert.isAtMost(index.sentBytes, TEAMMATE_MEMORY_MAX_BYTES);
    const text = yield* told;
    assert.notInclude(text, "éé");
    assert.include(text, "- Escrita: Colegas/Lia/Acentos.md");
    assert.match(text, /… and \d+ more\./);
    assert.include(text, "t3_note_read");
    // Codex cuts a context entry at 4,000 bytes.
    assert.isBelow(Buffer.byteLength(text), 4_000);
    assert.lengthOf(text.match(/<\/teammate_memory>/g)!, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.live("refuses secrets on every way in, and leaves out one written by another program", () =>
  Effect.gen(function* () {
    const { brain, memory, note, told, editOutside } = yield* setup;
    const secret = "A senha: Tr0ub4dor&3";
    const refusals = [
      failure(memory.suggest({ ...from, action: "remember", name: "Acesso", contents: secret })),
      failure(
        memory.suggest({
          ...from,
          action: "remember",
          name: "Acesso",
          contents: "x",
          reason: secret,
        }),
      ),
      failure(brain.suggest({ ...from, path: "colegas/Lia/Acesso.md", contents: secret })),
      failure(note("Acesso", secret)),
    ];
    for (const refusal of refusals) {
      assert.strictEqual(yield* refusal, "SecondBrainSecretRefusedError");
    }
    const { path, revision } = yield* note("Acesso", "Fica no cofre.");
    assert.strictEqual(
      yield* failure(brain.save({ path, revision, contents: secret })),
      "SecondBrainSecretRefusedError",
    );
    const { id } = yield* memory.suggest({
      ...from,
      action: "correct",
      path,
      revision,
      contents: "Fica no cofre novo.",
    });
    assert.strictEqual(
      yield* failure(brain.approve({ id, revision, contents: secret })),
      "SecondBrainSecretRefusedError",
    );
    // Notes that are not a teammate's may hold anything.
    const own = yield* brain.create({ path: "Meu cofre.md", contents: secret });
    assert.strictEqual(
      yield* failure(brain.rename({ ...own, newPath: "Colegas/Lia/Cofre.md" })),
      "SecondBrainSecretRefusedError",
    );

    editOutside(path, secret);
    assert.notInclude(yield* told, "Tr0ub4dor");
    const { active } = yield* memory.overview(lia.id);
    assert.deepInclude(active[0], { path, excerpt: "", excluded: "secret" });
    assert.notInclude(JSON.stringify(active), "Tr0ub4dor");
    // It can still be moved out of the way.
    yield* memory.setArchived({ id: lia.id, path, revision: active[0]!.revision, archived: true });
  }).pipe(Effect.provide(layerTest)),
);

it.live("takes text from elsewhere only when the note itself says where it is from", () =>
  Effect.gen(function* () {
    const { brain, memory } = yield* setup;
    const propose = (contents: string, detail?: string) =>
      memory.suggest({
        ...from,
        action: "remember",
        name: "Limite da API",
        contents,
        source: { kind: "external", ...(detail === undefined ? {} : { detail }) },
      });
    const url = "https://example.com/docs";
    for (const refusal of [propose("São 100 por minuto."), propose("São 100 por minuto.", url)]) {
      assert.strictEqual(yield* failure(refusal), "TeammateMemoryRefusedError");
    }
    const { id } = yield* propose(`São 100 por minuto, segundo ${url}.`, url);
    const { suggestion } = yield* brain.suggestion(id);
    assert.deepStrictEqual(suggestion.source, { kind: "external", detail: url });
  }).pipe(Effect.provide(layerTest)),
);

it.live("lets a teammate propose only for its own folder, and other threads not at all", () =>
  Effect.gen(function* () {
    const { brain, memory } = yield* setup;
    const other = yield* brain.create({ path: "Colegas/Lia 2/Dela.md", contents: "x" });
    for (const change of [
      { action: "forget" as const, ...other },
      { action: "remember" as const, name: "../Fora", contents: "x" },
      { action: "remember" as const, contents: "x" },
      {
        action: "remember" as const,
        name: "Nota",
        contents: "x",
        threadId: ThreadId.make("stranger"),
      },
    ]) {
      assert.strictEqual(
        yield* failure(memory.suggest({ ...from, ...change })),
        "TeammateMemoryRefusedError",
      );
    }
    assert.lengthOf((yield* brain.suggestions).suggestions, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.live("works without its notes when their folder is gone, and never borrows a folder", () =>
  Effect.gen(function* () {
    const { brain, memory, note, told, directory } = yield* setup;
    yield* note("Prazos", "Entregar na sexta.");
    assert.strictEqual(
      yield* memory.folderForNew({ id: TeammateId.make("noa"), name: "lia" }),
      "Colegas/lia 2",
    );

    const vault = NodePath.join(NodePath.dirname(NodePath.dirname(directory)), "..", "vault");
    yield* brain.setFolder({ directory: vault, create: true });
    assert.notInclude(yield* told, "sexta");
    NodeFS.rmSync(vault, { recursive: true });
    assert.include(yield* told, "cannot be read right now");
    assert.strictEqual((yield* memory.overview(lia.id)).folderState, "missing");
    assert.strictEqual(
      yield* memory.folderForNew({ id: TeammateId.make("a1-b2c3d4e5"), name: "Noa" }),
      "Colegas/Noa b2c3d4e5",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.live(
  "takes over the memory another computer brought only when asked, and never a used one",
  () =>
    Effect.gen(function* () {
      const { brain, memory } = yield* setup;
      yield* brain.create({ path: "Colegas/Noa/Prazos.md", contents: "Entregar na sexta." });
      const noa = { id: TeammateId.make("noa"), name: "Noa" };
      assert.strictEqual(yield* memory.folderForNew(noa), "Colegas/Noa 2");
      assert.strictEqual(yield* memory.folderForNew({ ...noa, reuseMemory: true }), "Colegas/Noa");
      assert.strictEqual(
        yield* memory.folderForNew({ ...noa, name: "Lia", reuseMemory: true }),
        "Colegas/Lia 2",
      );
    }).pipe(Effect.provide(layerTest)),
);

it.live("lets a note with a secret be forgotten without copying or showing the secret", () =>
  Effect.gen(function* () {
    const { brain, memory, note, onDisk, editOutside, exists } = yield* setup;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const { path } = yield* note("Acesso", "Fica no cofre.");
    editOutside(path, "A senha do banco é Tr0ub4dor&3");
    const { revision } = yield* brain.read(path);
    const { id } = yield* memory.suggest({ ...from, action: "forget", path, revision });

    const folder = NodePath.join(stateDir, "second-brain", "suggestions");
    const stored = NodeFS.readdirSync(folder).map((name) =>
      NodeFS.readFileSync(NodePath.join(folder, name), "utf8"),
    );
    assert.lengthOf(stored, 1);
    assert.notInclude(stored[0], "Tr0ub4dor");
    const shown = yield* brain.suggestion(id);
    assert.deepInclude(shown, { proposed: "", withheld: true, changedSince: false });
    assert.strictEqual(shown.current?.contents, "");

    editOutside(path, "Nova senha: Xk29fkq1&7");
    const edited = yield* brain.suggestion(id);
    assert.deepInclude(edited, { withheld: true, changedSince: true });
    assert.notInclude(JSON.stringify(edited), "Xk29fkq1");

    yield* brain.approve({ id, revision: edited.current!.revision });
    assert.isFalse(exists(path));
    assert.include(onDisk("Colegas/Lia/Arquivadas/Acesso.md"), "Xk29fkq1");
  }).pipe(Effect.provide(layerTest)),
);

it.live("shows a correction without the secret that another program put in the note since", () =>
  Effect.gen(function* () {
    const { brain, memory, note, editOutside } = yield* setup;
    const { path, revision } = yield* note("Acesso", "Fica no cofre.");
    const { id } = yield* memory.suggest({
      ...from,
      action: "correct",
      path,
      revision,
      contents: "Fica no cofre do time.",
    });
    assert.isUndefined((yield* brain.suggestion(id)).withheld);
    editOutside(path, "senha: Tr0ub4dor&3");
    const shown = yield* brain.suggestion(id);
    assert.deepInclude(shown, { proposed: "Fica no cofre do time.", withheld: true });
    assert.strictEqual(shown.current?.contents, "");
  }).pipe(Effect.provide(layerTest)),
);
