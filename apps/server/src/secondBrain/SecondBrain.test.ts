// oxlint-disable effecttsgo/node-builtin-import -- plants links and outside edits as another program would
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecondBrain from "./SecondBrain.ts";

const layerBase = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-second-brain-" }),
  ServerSettings.layerTest(),
  NodeCrypto.layerSecureRandom,
).pipe(Layer.provideMerge(NodeServices.layer));
const layer = SecondBrain.layer.pipe(Layer.provideMerge(layerBase));

const origin = { threadId: ThreadId.make("thread-1"), threadTitle: "Planejar viagem" };

/** A notes folder of its own, named the way OneDrive names them on a Portuguese Windows. */
const inFolder = <A, E>(
  use: (
    brain: SecondBrain.SecondBrain["Service"],
    folder: string,
    outside: string,
  ) => Effect.Effect<A, E, Layer.Success<typeof layer>>,
) =>
  Effect.gen(function* () {
    const base = yield* Effect.acquireRelease(
      Effect.sync(() =>
        NodeFS.realpathSync.native(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-notas-"))),
      ),
      (directory) => Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
    );
    const folder = NodePath.join(base, "Área de Trabalho", "Minhas anotações");
    const outside = NodePath.join(base, "fora");
    NodeFS.mkdirSync(folder, { recursive: true });
    NodeFS.mkdirSync(outside);
    const brain = yield* SecondBrain.SecondBrain;
    yield* brain.setFolder({ directory: folder });
    return yield* use(brain, folder, outside);
  }).pipe(Effect.scoped, Effect.provide(layer));

const failure = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error._tag),
  );
const onDisk = (folder: string, path: string) =>
  NodeFS.readFileSync(NodePath.join(folder, path), "utf8");
const plant = (folder: string, path: string, contents: string) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(folder, path)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(folder, path), contents);
};

it.live("opens the default folder without creating it, and creates it with the first note", () =>
  Effect.gen(function* () {
    const brain = yield* SecondBrain.SecondBrain;
    const status = yield* brain.status;
    assert.deepInclude(status, { isDefault: true, state: "not-created" });
    assert.strictEqual((yield* brain.list({ folder: "", offset: 0 })).total, 0);
    assert.isFalse(NodeFS.existsSync(status.directory));

    yield* brain.create({ path: "Olá.md", contents: "oi" });
    assert.strictEqual((yield* brain.status).state, "ready");
    assert.strictEqual(onDisk(status.directory, "Olá.md"), "oi");
  }).pipe(Effect.provide(layer)),
);

it.live("refuses folders that hold T3 Code's own state, a drive root or a network share", () =>
  Effect.gen(function* () {
    const brain = yield* SecondBrain.SecondBrain;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    NodeFS.mkdirSync(NodePath.join(stateDir, "secrets"), { recursive: true });
    for (const directory of [
      stateDir,
      NodePath.dirname(stateDir),
      NodePath.join(stateDir, "secrets"),
      NodePath.parse(stateDir).root,
      "//servidor/notas",
      "notas",
    ]) {
      const error = yield* brain.setFolder({ directory }).pipe(Effect.flip);
      assert.deepInclude(error, { _tag: "SecondBrainFolderUnavailableError", state: "refused" });
    }
    assert.isTrue((yield* brain.status).isDefault);
  }).pipe(Effect.provide(layer)),
);

it.live("keeps every path inside the notes folder", () =>
  inFolder((brain, folder, outside) =>
    Effect.gen(function* () {
      plant(outside, "segredo.md", "segredo");
      plant(folder, ".obsidian/config.md", "x");
      plant(folder, "nota.md", "x");
      // A junction needs no privilege on Windows; elsewhere the type is ignored.
      NodeFS.symlinkSync(outside, NodePath.join(folder, "atalho"), "junction");
      const paths = [
        "../fora/segredo.md",
        "a/../../fora/segredo.md",
        "/etc/segredo.md",
        NodePath.join(outside, "segredo.md"),
        "C:segredo.md",
        "nota.md:oculto.md",
        "..\\fora\\segredo.md",
        ".obsidian/config.md",
        "atalho/segredo.md",
        "nota.md/segredo.md",
        "nota.txt",
        "con.md",
        "nota.md ",
      ];
      for (const path of paths) {
        assert.strictEqual(
          yield* failure(brain.read(path)),
          "SecondBrainPathInvalidError",
          `read ${path}`,
        );
        assert.strictEqual(
          yield* failure(brain.create({ path, contents: "x" })),
          "SecondBrainPathInvalidError",
          `create ${path}`,
        );
        assert.strictEqual(
          yield* failure(brain.suggest({ ...origin, path, contents: "x", reason: "x" })),
          "SecondBrainPathInvalidError",
          `suggest ${path}`,
        );
      }
      const { revision } = yield* brain.read("nota.md");
      assert.strictEqual(
        yield* failure(brain.rename({ path: "nota.md", newPath: "atalho/nota.md", revision })),
        "SecondBrainPathInvalidError",
      );
      assert.deepStrictEqual(NodeFS.readdirSync(outside), ["segredo.md"]);
      const listed = yield* brain.list({ folder: "", offset: 0 });
      assert.deepStrictEqual(
        listed.entries.map((entry) => entry.path),
        ["nota.md"],
      );
      assert.deepStrictEqual((yield* brain.search("segredo")).matches, []);
    }),
  ),
);

it.live("never replaces an edit made outside T3 Code", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      const { revision } = yield* brain.create({ path: "Ideias/nota.md", contents: "um" });
      plant(folder, "Ideias/nota.md", "editada no Obsidian");
      const path = "Ideias/nota.md";
      for (const write of [
        Effect.asVoid(brain.save({ path, contents: "dois", revision })),
        Effect.asVoid(brain.rename({ path, newPath: "outra.md", revision })),
        Effect.asVoid(brain.remove({ path, revision })),
      ]) {
        assert.strictEqual(yield* failure(write), "SecondBrainNoteChangedError");
      }
      assert.strictEqual(
        yield* failure(brain.create({ path, contents: "x" })),
        "SecondBrainNoteExistsError",
      );
      assert.strictEqual(onDisk(folder, path), "editada no Obsidian");
      assert.deepStrictEqual(NodeFS.readdirSync(NodePath.join(folder, "Ideias")), ["nota.md"]);
    }),
  ),
);

it.live("keeps frontmatter, the byte order mark and line endings of the file", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      plant(
        folder,
        "nota.md",
        "\uFEFF---\r\ntitle: Título\r\nx-plugin: {a: 1}\r\n---\r\num\r\ndois\r\n",
      );
      const note = yield* brain.read("nota.md");
      assert.strictEqual(note.title, "Título");
      yield* brain.save({
        path: "nota.md",
        contents: note.contents.replaceAll("\r\n", "\n").replace("dois", "três"),
        revision: note.revision,
      });
      assert.strictEqual(
        onDisk(folder, "nota.md"),
        "\uFEFF---\r\ntitle: Título\r\nx-plugin: {a: 1}\r\n---\r\num\r\ntrês\r\n",
      );
    }),
  ),
);

it.live("finds notes by title and text, and links both ways", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      plant(folder, "Projetos/Café.md", "# Café especial\nTorra clara");
      plant(folder, "Diário.md", "Comprar [[café|grãos]] e ver [[Nada]]\n`[[Projetos/Café]]`");
      const byText = yield* brain.search("GRAOS comprar");
      assert.deepStrictEqual(
        byText.matches.map(({ path }) => path),
        ["Diário.md"],
      );
      assert.include(byText.matches[0]!.excerpt, "Comprar");
      const byTitle = yield* brain.search("cafe");
      assert.deepStrictEqual(
        byTitle.matches.map(({ path }) => path),
        ["Projetos/Café.md", "Diário.md"],
      );
      assert.deepInclude(yield* brain.search("inexistente"), { matches: [], partial: false });

      assert.deepStrictEqual((yield* brain.read("Diário.md")).links, [
        { target: "café", path: "Projetos/Café.md" },
        { target: "Nada", path: null },
      ]);
      assert.deepStrictEqual((yield* brain.read("Projetos/Café.md")).backlinks, [
        { path: "Diário.md", title: "Diário" },
      ]);
    }),
  ),
);

it.live("renames, deletes and restores a note without replacing another", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      const { revision } = yield* brain.create({ path: "a/nota.md", contents: "um" });
      yield* brain.create({ path: "ocupada.md", contents: "outra" });
      assert.strictEqual(
        yield* failure(brain.rename({ path: "a/nota.md", newPath: "ocupada.md", revision })),
        "SecondBrainNoteExistsError",
      );
      yield* brain.rename({ path: "a/nota.md", newPath: "a/Nota.md", revision });
      assert.deepStrictEqual(NodeFS.readdirSync(NodePath.join(folder, "a")), ["Nota.md"]);

      const deleted = yield* brain.remove({ path: "a/Nota.md", revision });
      assert.isFalse(NodeFS.existsSync(NodePath.join(folder, "a/Nota.md")));
      assert.deepStrictEqual((yield* brain.trash).items, [deleted]);

      yield* brain.create({ path: "a/Nota.md", contents: "nova" });
      assert.strictEqual(
        yield* failure(brain.restore({ id: deleted.id })),
        "SecondBrainNoteExistsError",
      );
      assert.strictEqual(
        yield* failure(brain.restore({ id: "../../fora" })),
        "SecondBrainNoteNotFoundError",
      );
      yield* brain.restore({ id: deleted.id, path: "a/Nota antiga.md" });
      assert.strictEqual(onDisk(folder, "a/Nota antiga.md"), "um");
      assert.strictEqual(onDisk(folder, "a/Nota.md"), "nova");
      assert.deepStrictEqual((yield* brain.trash).items, []);
      assert.deepStrictEqual(NodeFS.readdirSync(NodePath.join(folder, ".trash")), []);

      for (let index = 0; index < 201; index++) {
        const id = `t3-${1_790_000_000_000 + index}-${String(index).padStart(12, "0")}`;
        plant(folder, `.trash/${id}/Antiga ${index}.md`, "x");
      }
      const full = yield* brain.trash;
      assert.isTrue(full.truncated);
      assert.deepStrictEqual(
        [full.items.length, full.items[0]?.path, full.items.at(-1)?.path],
        [200, "Antiga 200.md", "Antiga 1.md"],
      );
    }),
  ),
);

it.live("writes a suggestion only once the user approves it", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      const suggested = yield* brain.suggest({
        ...origin,
        path: "Viagem.md",
        contents: "Lisboa",
        reason: "Resumo da conversa",
      });
      assert.deepStrictEqual(NodeFS.readdirSync(folder), []);
      assert.deepStrictEqual((yield* brain.suggestions).suggestions, [suggested]);

      const approvals = yield* Effect.forEach(
        [1, 2],
        () => Effect.exit(brain.approve({ id: suggested.id, revision: null })),
        { concurrency: "unbounded" },
      );
      assert.strictEqual(approvals.filter(Exit.isSuccess).length, 1);
      assert.strictEqual(onDisk(folder, "Viagem.md"), "Lisboa");
      assert.deepStrictEqual((yield* brain.suggestions).suggestions, []);

      const { revision } = yield* brain.read("Viagem.md");
      const change = { ...origin, path: "Viagem.md", reason: "Datas", revision };
      const edited = yield* brain.suggest({ ...change, contents: "Lisboa e Porto" });
      yield* brain.approve({ id: edited.id, revision, contents: "Lisboa, maio" });
      assert.strictEqual(onDisk(folder, "Viagem.md"), "Lisboa, maio");

      const latest = (yield* brain.read("Viagem.md")).revision;
      const refused = yield* brain.suggest({ ...change, revision: latest, contents: "nada" });
      yield* brain.reject(refused.id);
      assert.strictEqual(onDisk(folder, "Viagem.md"), "Lisboa, maio");
      assert.strictEqual(
        yield* failure(brain.approve({ id: refused.id, revision: latest })),
        "SecondBrainSuggestionNotFoundError",
      );
    }),
  ),
);

it.live("keeps a suggestion pending when its note changed, until the user sees the new text", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      const { revision } = yield* brain.create({ path: "nota.md", contents: "um" });
      const base = { ...origin, path: "nota.md", reason: "x" };
      const { id } = yield* brain.suggest({ ...base, contents: "um e dois", revision });
      plant(folder, "nota.md", "editada fora");

      assert.strictEqual(
        yield* failure(brain.approve({ id, revision })),
        "SecondBrainNoteChangedError",
      );
      assert.strictEqual(onDisk(folder, "nota.md"), "editada fora");
      assert.strictEqual(
        yield* failure(brain.suggest({ ...base, contents: "x", revision })),
        "SecondBrainNoteChangedError",
      );
      const detail = yield* brain.suggestion(id);
      assert.isTrue(detail.changedSince);
      assert.strictEqual(detail.current?.contents, "editada fora");
      yield* brain.approve({ id, revision: detail.current!.revision });
      assert.strictEqual(onDisk(folder, "nota.md"), "um e dois");

      // The write landed but the server stopped before it removed the suggestion.
      const next = (yield* brain.read("nota.md")).revision;
      const retried = yield* brain.suggest({ ...base, contents: "três", revision: next });
      plant(folder, "nota.md", "três");
      yield* brain.approve({ id: retried.id, revision: next });
      assert.deepStrictEqual((yield* brain.suggestions).suggestions, []);
    }),
  ),
);
