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

it.live("reads tags as Obsidian does, and filters notes by them", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      plant(
        folder,
        "Viagem.md",
        '---\r\ntags:\r\n  - Projeto/Casa\r\n  - "#praia"\r\naliases: [x]\r\n---\r\n# Roteiro #titulo\r\nIr com #família e #praia, sala #1984 e #y1984.\r\n' +
          "`#codigo` https://t3.gg/#url [ver #link](x) [[Nota #secao]]\r\n```sh\r\n#bloco\r\n```\r\nSub #sublinhado\r\n---\r\n",
      );
      plant(folder, "Casa.md", "---\ntags: [projeto, 'obra', 2024]\n---\nPiso");
      plant(folder, "a/Vírgula.md", "---\ntags: obra, PROJETO\n---\nPintura");
      assert.deepStrictEqual(yield* brain.tags, {
        tags: [
          { name: "projeto", count: 3 },
          { name: "obra", count: 2 },
          { name: "família", count: 1 },
          { name: "praia", count: 1 },
          { name: "Projeto/Casa", count: 1 },
          { name: "y1984", count: 1 },
        ],
        partial: false,
      });
      const tagged = (tag: string) =>
        brain
          .list({ folder: "", offset: 0, tag })
          .pipe(Effect.map(({ entries }) => entries.map((entry) => entry.path)));
      assert.deepStrictEqual(yield* tagged("Projeto"), ["Casa.md", "Viagem.md", "a/Vírgula.md"]);
      assert.deepStrictEqual(yield* tagged("projeto/casa"), ["Viagem.md"]);
      assert.deepStrictEqual(
        (yield* brain.search("p", "obra")).matches.map(({ path }) => path),
        ["Casa.md", "a/Vírgula.md"],
      );
    }),
  ),
);

it.live("sends the graph again only when titles, links or tags changed", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      plant(folder, "A.md", "# Início\n[[B]] [[b|de novo]] [[A]] [[Falta]] #casa");
      plant(folder, "B.md", "[[falta#x]] [[A]]");
      const first = yield* brain.graph(null);
      assert.deepStrictEqual(first.graph, {
        paths: ["A.md", "B.md"],
        titles: ["Início", null],
        missing: ["Falta"],
        links: [0, 1, 0, 2, 1, 2, 1, 0],
        tags: ["casa"],
        noteTags: [0, 0],
        partial: false,
        truncated: false,
      });
      const { revision } = yield* brain.read("B.md");
      const { revision: edited } = yield* brain.save({
        path: "B.md",
        contents: "Só texto. [[falta#x]] [[A]]",
        revision,
      });
      assert.deepStrictEqual(yield* brain.graph(first.revision), {
        revision: first.revision,
        graph: null,
      });
      yield* brain.save({ path: "B.md", contents: "sem links", revision: edited });
      assert.deepStrictEqual((yield* brain.graph(first.revision)).graph?.links, [0, 1, 0, 2]);
    }),
  ),
);

it.live("keeps every link on its note after a rename, and changes nothing else in the text", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      const rich =
        '\uFEFF---\r\nrelated: "[[Plano]]"\r\n---\r\n| [[Plano\\|o plano]] | ![[plano.md#Meta ]] |\n' +
        "Ver [[ Projetos/Plano |  Plano  ]] e [[Plano#A|a]].\r\n`[[Plano]]`\r\n```\r\n[[Plano]]\r\n```\r\n[[Outra]]";
      plant(folder, "Rica.md", rich);
      plant(folder, "Projetos/Plano.md", "# Plano\n[[Vizinha]] [[#Meta]] [[Plano]]");
      plant(folder, "Projetos/Vizinha.md", "[[Plano]]");
      plant(folder, "a/Vizinha.md", "outra");
      // Its links would open the renamed note, which takes the same name on a shorter path.
      plant(folder, "z/longe/Meta anual.md", "homônima");
      plant(folder, "Homônima.md", "[[Meta anual]]");
      const from = "Projetos/Plano.md";
      const to = "Arq/Meta anual.md";

      const preview = yield* brain.linkUpdates({ from, to });
      assert.deepStrictEqual(
        Object.fromEntries(preview.notes.map((note) => [note.path, note.links])),
        {
          "Homônima.md": 1,
          "Projetos/Plano.md": 2,
          "Projetos/Vizinha.md": 1,
          "Rica.md": 5,
        },
      );
      assert.strictEqual(
        yield* failure(brain.relink({ from, to, notes: [] })),
        "SecondBrainNoteNotFoundError",
      );

      const { revision } = yield* brain.read(from);
      yield* brain.rename({ path: from, newPath: to, revision });
      plant(folder, "Projetos/Vizinha.md", "editada fora [[Plano]]");
      const notes = preview.notes.map((note) => ({
        path: note.path === from ? to : note.path,
        revision: note.revision,
      }));
      const { updated, failed } = yield* brain.relink({
        from,
        to,
        notes: [
          ...notes,
          { path: "sumiu.md", revision: "x" },
          { path: "../fora/segredo.md", revision: "x" },
        ],
      });
      assert.strictEqual(updated, 3);
      assert.deepStrictEqual(failed, [
        { path: "Projetos/Vizinha.md", reason: "changed" },
        { path: "sumiu.md", reason: "missing" },
        { path: "../fora/segredo.md", reason: "unsupported" },
      ]);
      assert.strictEqual(
        onDisk(folder, "Rica.md"),
        rich
          .replace('"[[Plano]]"', '"[[Arq/Meta anual]]"')
          .replace("[[Plano\\|", "[[Arq/Meta anual\\|")
          .replace("[[plano.md#", "[[Arq/Meta anual.md#")
          .replace("[[ Projetos/Plano |", "[[ Arq/Meta anual |")
          .replace("[[Plano#A", "[[Arq/Meta anual#A"),
      );
      assert.strictEqual(
        onDisk(folder, to),
        "# Plano\n[[Projetos/Vizinha]] [[#Meta]] [[Arq/Meta anual]]",
      );
      assert.strictEqual(onDisk(folder, "Homônima.md"), "[[z/longe/Meta anual]]");
      assert.strictEqual(onDisk(folder, "Projetos/Vizinha.md"), "editada fora [[Plano]]");

      // Asked again after the rename, only what is left shows up.
      const rest = yield* brain.linkUpdates({ from, to });
      assert.deepStrictEqual(
        rest.notes.map(({ path, links }) => [path, links]),
        [["Projetos/Vizinha.md", 1]],
      );
      assert.deepStrictEqual(yield* brain.relink({ from, to, notes: rest.notes }), {
        updated: 1,
        failed: [],
      });
      assert.deepStrictEqual((yield* brain.linkUpdates({ from, to })).notes, []);
      assert.isFalse((yield* brain.linkUpdates({ from: to, to: "C#.md" })).linkable);
    }),
  ),
);

it.live("keeps a short link short when only one note has the name", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      plant(folder, "Plano.md", "x");
      plant(folder, "Diário.md", "[[Plano]] [[Outra]]");
      const from = "Plano.md";
      assert.deepStrictEqual((yield* brain.linkUpdates({ from, to: "a/Plano.md" })).notes, []);
      const { notes } = yield* brain.linkUpdates({ from, to: "a/Meta.md" });
      const { revision } = yield* brain.read(from);
      yield* brain.rename({ path: from, newPath: "a/Meta.md", revision });
      yield* brain.relink({ from, to: "a/Meta.md", notes });
      assert.strictEqual(onDisk(folder, "Diário.md"), "[[Meta]] [[Outra]]");
    }),
  ),
);

it.live("keeps quoted frontmatter valid when the new name holds a quote", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      const text = `---\nup: '[[Plano]]'\nlist: ['x''y', "[[Plano]]", '[[Plano|d''ele]]']\n---\nd'água '[[Plano]]'`;
      plant(folder, "Plano.md", "x");
      plant(folder, "Diário.md", text);
      const move = (from: string, to: string) =>
        Effect.gen(function* () {
          const { notes } = yield* brain.linkUpdates({ from, to });
          assert.deepStrictEqual(
            notes.map((note) => note.links),
            [4],
          );
          const { revision } = yield* brain.read(from);
          yield* brain.rename({ path: from, newPath: to, revision });
          yield* brain.relink({ from, to, notes });
        });
      yield* move("Plano.md", "Copo d'água.md");
      assert.strictEqual(
        onDisk(folder, "Diário.md"),
        `---\nup: '[[Copo d''água]]'\nlist: ['x''y', "[[Copo d'água]]", '[[Copo d''água|d''ele]]']\n---\nd'água '[[Copo d'água]]'`,
      );
      yield* move("Copo d'água.md", "Plano.md");
      assert.strictEqual(onDisk(folder, "Diário.md"), text);
    }),
  ),
);

it.live("leaves a note alone when its frontmatter cannot hold the new name", () =>
  inFolder((brain, folder) =>
    Effect.gen(function* () {
      const header = (link: string) => `---\nref: ${link}\n---\n[[Plano]]`;
      const plain = header("[[Plano]]");
      const wrapped = `---\nref: 'começa aqui\n  e cita [[Plano]] depois'\n---`;
      const commented = "---\nref: x # [[Plano]]\nmore: |\n  d'água [[Plano]]\n---";
      plant(folder, "Plano.md", "x");
      plant(folder, "Solta.md", plain);
      plant(folder, "Quebrada.md", wrapped);
      plant(folder, "Texto.md", commented);
      plant(folder, "Frase.md", header("veja [[Plano]] aqui"));
      const from = "Plano.md";
      for (const [to, blocked] of [
        ["Copo d'água.md", []],
        ["Um, dois.md", ["Solta.md"]],
        ["'Plano.md", ["Solta.md"]],
      ] as const) {
        const { notes } = yield* brain.linkUpdates({ from, to });
        assert.strictEqual(notes.length, 4);
        assert.deepStrictEqual(
          notes.filter((note) => note.blocked).map((note) => note.path),
          [...blocked],
          to,
        );
      }
      const to = "'Plano.md";
      const { notes } = yield* brain.linkUpdates({ from, to });
      const { revision } = yield* brain.read(from);
      yield* brain.rename({ path: from, newPath: to, revision });
      assert.deepStrictEqual(yield* brain.relink({ from, to, notes }), {
        updated: 3,
        failed: [{ path: "Solta.md", reason: "frontmatter" }],
      });
      assert.strictEqual(onDisk(folder, "Solta.md"), plain);
      assert.strictEqual(onDisk(folder, "Quebrada.md"), wrapped.replace("[[Plano", "[[''Plano"));
      assert.strictEqual(onDisk(folder, "Texto.md"), commented.replaceAll("[[Plano", "[['Plano"));
      // The rewritten links are still read as links.
      assert.strictEqual((yield* brain.read(to)).backlinkCount, 3);
    }),
  ),
);
