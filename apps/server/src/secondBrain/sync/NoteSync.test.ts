// oxlint-disable effecttsgo/node-builtin-import -- edits notes and repositories as another program and another computer would
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, assert, describe, it } from "@effect/vitest";
import type { NoteSyncErrorReason } from "@t3tools/contracts/secondBrainSync";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SourceControlProviderError,
  SourceControlProviderKind,
} from "@t3tools/contracts/sourceControl";
import * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ServerConfig from "../../config.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as SecondBrain from "../SecondBrain.ts";
import { NoteSyncProtocols } from "./NoteRepository.ts";
import * as NoteSync from "./NoteSync.ts";

const home = NodeFS.realpathSync.native(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-note-sync-")),
);
NodeFS.writeFileSync(NodePath.join(home, "gitconfig"), "");
process.env["GIT_CONFIG_GLOBAL"] = NodePath.join(home, "gitconfig");
process.env["GIT_CONFIG_NOSYSTEM"] = "1";
afterAll(() => NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=Outro", "-c", "user.email=outro@example.com", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
const addressOf = (directory: string) => NodeURL.pathToFileURL(directory).href;

let count = 0;
const makeDirectory = (name: string) => {
  count += 1;
  const directory = NodePath.join(home, `${count}-${name}`);
  NodeFS.mkdirSync(directory);
  return directory;
};
const makeRemote = () => {
  const directory = makeDirectory("remoto.git");
  git(directory, "init", "--quiet", "--bare", "--initial-branch=main");
  return directory;
};

const write = (folder: string, path: string, contents: string | Uint8Array) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(folder, path)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(folder, path), contents);
};
const read = (folder: string, path: string) =>
  NodeFS.readFileSync(NodePath.join(folder, path), "utf8");
const notesIn = (folder: string) =>
  NodeFS.readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".md") && !path.startsWith("."))
    .sort();
const inRepository = (remote: string) =>
  git(remote, "-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "main")
    .split("\n")
    .filter(Boolean);

/** Changes the repository the way someone without T3 Code would. */
const changeRemotely = (remote: string, change: (clone: string) => void) => {
  const clone = makeDirectory("clone");
  git(clone, "clone", "--quiet", remote, ".");
  change(clone);
  git(clone, "add", "--all");
  git(clone, "commit", "--quiet", "--message", "de fora");
  git(clone, "push", "--quiet", "origin", "HEAD:main");
};

const project = (workspaceRoot: string): ProjectStore.ProjectRow => ({
  projectId: ProjectId.make(workspaceRoot),
  title: "Projeto",
  hasCustomTitle: false,
  workspaceRoot,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});

interface ComputerOptions {
  readonly folder?: string;
  readonly projects?: ReadonlyArray<string>;
  /** What GitHub answers at the moment it is asked, or null for no answer. */
  readonly visibility?: () => "private" | "public" | null;
}

/** A computer of its own: another state directory, notes folder and service. */
const computer = (options: ComputerOptions = {}) =>
  Effect.gen(function* () {
    const folder = options.folder ?? makeDirectory("notas");
    const created = makeRemote();
    const stateRoot = makeDirectory("estado");
    const unexpected = Effect.die("not a part of syncing notes");
    const provider = SourceControlProvider.SourceControlProvider.of({
      kind: SourceControlProviderKind.make("github"),
      listChangeRequests: () => unexpected,
      getChangeRequest: () => unexpected,
      createChangeRequest: () => unexpected,
      getRepositoryCloneUrls: () => unexpected,
      getDefaultBranch: () => unexpected,
      checkoutChangeRequest: () => unexpected,
      getRepositoryVisibility: () =>
        Effect.suspend(() => {
          const visibility = options.visibility?.() ?? null;
          return visibility === null
            ? Effect.fail(
                new SourceControlProviderError({
                  provider: SourceControlProviderKind.make("github"),
                  operation: "getRepositoryVisibility",
                  cwd: stateRoot,
                  detail: "GitHub did not answer.",
                }),
              )
            : Effect.succeed(visibility);
        }),
      createRepository: ({ repository, visibility }) => {
        assert.strictEqual(visibility, "private");
        const url = addressOf(created);
        return Effect.succeed({ nameWithOwner: `eu/${repository}`, url, sshUrl: url });
      },
    });
    const layerDependencies = Layer.mergeAll(
      Layer.succeed(
        ProjectStore.ProjectStoreV2,
        ProjectStore.ProjectStoreV2.of({
          apply: () => unexpected,
          get: () => unexpected,
          list: () => Effect.succeed((options.projects ?? []).map(project)),
          findActiveByWorkspaceRoot: () => unexpected,
          getShell: () => unexpected,
          listShells: () => unexpected,
        }),
      ),
      RepositoryIdentityResolver.layer,
      Layer.succeed(
        SourceControlProviderRegistry.SourceControlProviderRegistry,
        SourceControlProviderRegistry.SourceControlProviderRegistry.of({
          resolveLink: () => Effect.undefined,
          get: () => Effect.succeed(provider),
          resolveHandle: () => Effect.succeed({ provider, context: null }),
          resolve: () => Effect.succeed(provider),
          discover: Effect.succeed([]),
        }),
      ),
      SecondBrain.layer,
    ).pipe(
      Layer.provideMerge(GitVcsDriver.layer),
      Layer.provideMerge(VcsProcess.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), stateRoot),
          ServerSettings.layerTest(),
          NodeCrypto.layer,
          Layer.succeed(NoteSyncProtocols, "https:ssh:file"),
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
    );
    const scope = yield* Scope.Scope;
    const services = yield* Layer.buildWithScope(
      NoteSync.layer.pipe(Layer.provideMerge(layerDependencies)),
      scope,
    );
    const brain = Context.get(services, SecondBrain.SecondBrain);
    const sync = Context.get(services, NoteSync.NoteSync);
    yield* brain.setFolder({ directory: folder });
    return {
      brain,
      sync,
      folder,
      created,
      stateRoot,
      now: sync.now({}),
      link: (remote: string) =>
        Effect.gen(function* () {
          const preview = yield* sync.preview({ kind: "existing", address: addressOf(remote) });
          yield* sync.connect({ previewId: preview.id, released: [], acceptsVisibility: true });
          yield* sync.now({});
          return preview;
        }),
    };
  });

const refusal = <A, E extends { readonly reason: NoteSyncErrorReason }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

/** Two computers that already share the notes in `notes`. */
const pair = (notes: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const remote = makeRemote();
    const one = yield* computer();
    for (const [path, text] of Object.entries(notes)) write(one.folder, path, text);
    yield* one.link(remote);
    const two = yield* computer();
    yield* two.link(remote);
    assert.deepStrictEqual(notesIn(two.folder), Object.keys(notes).sort());
    return { remote, one, two };
  });

// Every step waits for git, so the computers of one test need not wait for those of another.
describe.concurrent("NoteSync", () => {
  it.live("creates a private repository from the notes that exist", () =>
    Effect.gen(function* () {
      const { sync, folder, created } = yield* computer();
      write(folder, "Olá, mundo.md", "oi\r\n");
      write(folder, "Projetos/Casa.md", "telhado");
      write(folder, ".obsidian/app.json", "{}");
      write(folder, ".trash/velha.md", "velha");
      write(folder, "foto.png", "não vai");
      const preview = yield* sync.preview({ kind: "create", name: "notas" });
      assert.deepInclude(preview, { here: 2, there: 0, visibility: "private" });
      assert.throws(() => git(created, "rev-parse", "--verify", "main"));

      yield* sync.connect({ previewId: preview.id, released: [], acceptsVisibility: false });
      const state = yield* sync.now({});
      assert.deepInclude(state, { problem: null, pending: 0, conflicts: [] });
      assert.isNotNull(state.link?.lastSyncedAt);
      assert.deepStrictEqual(inRepository(created), ["Olá, mundo.md", "Projetos/Casa.md"]);
      assert.strictEqual(git(created, "show", "main:Olá, mundo.md"), "oi\r\n");
      assert.strictEqual(git(created, "log", "-1", "--format=%an", "main").trim(), "T3 Code");
    }).pipe(Effect.scoped),
  );

  it.live("joins an existing repository without deleting anything on either side", () =>
    Effect.gen(function* () {
      const remote = makeRemote();
      changeRemotely(remote, (clone) => {
        write(clone, "igual.md", "a\nb\n");
        write(clone, "difere.md", "de lá");
        write(clone, "só lá.md", "lá");
        write(clone, "anexos/foto.png", Buffer.from([0x89, 0x50, 0, 1, 2]));
        write(clone, ".obsidian/app.json", "{}");
      });
      const { folder, link, sync } = yield* computer();
      write(folder, "igual.md", "a\r\nb\r\n");
      write(folder, "difere.md", "daqui");
      write(folder, "só aqui.md", "aqui");
      assert.deepInclude(yield* link(remote), {
        here: 3,
        there: 3,
        same: 1,
        different: 1,
        joined: 0,
        visibility: "unknown",
      });
      const { conflicts } = yield* sync.state;
      assert.lengthOf(conflicts, 1);
      assert.strictEqual(read(folder, "difere.md"), "de lá");
      assert.strictEqual(read(folder, conflicts[0]!.copy), "daqui");
      assert.strictEqual(read(folder, "igual.md"), "a\r\nb\r\n");
      assert.strictEqual(git(remote, "show", "main:igual.md"), "a\nb\n");
      assert.strictEqual(NodeFS.statSync(NodePath.join(folder, "anexos/foto.png")).size, 5);
      assert.isFalse(NodeFS.existsSync(NodePath.join(folder, ".obsidian")));
      assert.includeMembers(inRepository(remote), [
        ".obsidian/app.json",
        "só aqui.md",
        "só lá.md",
        conflicts[0]!.copy,
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("asks before linking a repository whose readers it does not know", () =>
    Effect.gen(function* () {
      const { sync } = yield* computer();
      const preview = yield* sync.preview({ kind: "existing", address: addressOf(makeRemote()) });
      const input = { previewId: preview.id, released: [] };
      assert.strictEqual(
        yield* refusal(sync.connect({ ...input, acceptsVisibility: false })),
        "needs-confirmation",
      );
      assert.isNull((yield* sync.state).link);
      yield* sync.connect({ ...input, acceptsVisibility: true });
      assert.isTrue((yield* sync.state).link?.enabled);
    }).pipe(Effect.scoped),
  );

  it.live("asks again when who can read the repository changed after the preview", () =>
    Effect.gen(function* () {
      const remote = makeRemote();
      const address = "https://github.com/eu/notas-que-mudam";
      NodeFS.appendFileSync(
        NodePath.join(home, "gitconfig"),
        `[url "${addressOf(remote)}"]\n\tinsteadOf = ${address}\n`,
      );
      let visibility: "public" | null = null;
      const { sync, folder } = yield* computer({ visibility: () => visibility });
      write(folder, "a.md", "só minha");
      const unknown = yield* sync.preview({ kind: "existing", address });
      assert.strictEqual(unknown.visibility, "unknown");

      visibility = "public";
      const accepted = { released: [], acceptsVisibility: true };
      assert.strictEqual(
        yield* refusal(sync.connect({ ...accepted, previewId: unknown.id })),
        "preview-expired",
      );
      assert.isNull((yield* sync.state).link);
      assert.throws(() => git(remote, "rev-parse", "--verify", "main"));
      // The old answer stays of no use, even once it would be true again.
      visibility = null;
      assert.strictEqual(
        yield* refusal(sync.connect({ ...accepted, previewId: unknown.id })),
        "preview-expired",
      );

      visibility = "public";
      const open = yield* sync.preview({ kind: "existing", address });
      assert.strictEqual(open.visibility, "public");
      assert.strictEqual(
        yield* refusal(sync.connect({ ...accepted, previewId: open.id, acceptsVisibility: false })),
        "needs-confirmation",
      );
      yield* sync.connect({ ...accepted, previewId: open.id });
      assert.strictEqual((yield* sync.now({})).link?.visibility, "public");
      assert.deepStrictEqual(inRepository(remote), ["a.md"]);
    }).pipe(Effect.scoped),
  );

  it.live("asks again when the notes on either side changed after the preview", () =>
    Effect.gen(function* () {
      const remote = makeRemote();
      changeRemotely(remote, (clone) => write(clone, "de lá.md", "lá"));
      const { sync, folder } = yield* computer();
      write(folder, "a.md", "daqui");
      const review = sync.preview({ kind: "existing", address: addressOf(remote) });
      const connect = (previewId: string) =>
        sync.connect({ previewId, released: [], acceptsVisibility: true });
      const refusedUnchanged = (previewId: string) =>
        Effect.gen(function* () {
          const before = [git(remote, "rev-parse", "main"), notesIn(folder)];
          assert.strictEqual(yield* refusal(connect(previewId)), "preview-expired");
          assert.isNull((yield* sync.state).link);
          assert.deepStrictEqual([git(remote, "rev-parse", "main"), notesIn(folder)], before);
        });

      const first = yield* review;
      assert.strictEqual(first.different, 0);
      changeRemotely(remote, (clone) => write(clone, "a.md", "de outro computador"));
      yield* refusedUnchanged(first.id);

      const second = yield* review;
      assert.strictEqual(second.different, 1);
      write(folder, "particular.md", "não revisada");
      yield* refusedUnchanged(second.id);

      // The counts stay equal, and the text that would be sent does not.
      const third = yield* review;
      write(folder, "particular.md", "outra coisa");
      yield* refusedUnchanged(third.id);

      yield* connect((yield* review).id);
      assert.lengthOf((yield* sync.now({})).conflicts, 1);
      assert.include(inRepository(remote), "particular.md");
    }).pipe(Effect.scoped),
  );

  it.live("carries new, changed, renamed and deleted notes both ways", () =>
    Effect.gen(function* () {
      const { remote, one, two } = yield* pair({
        "a.md": "a",
        "b.md": "b",
        "Colegas/Ana/x.md": "x",
      });
      const { revision } = yield* one.brain.read("a.md");
      yield* one.brain.save({ path: "a.md", contents: "a mudou", revision });
      NodeFS.renameSync(NodePath.join(one.folder, "b.md"), NodePath.join(one.folder, "c.md"));
      write(one.folder, "Colegas/Ana/y.md", "y");
      yield* one.now;
      yield* two.now;
      assert.deepStrictEqual(notesIn(two.folder), notesIn(one.folder));
      assert.strictEqual(read(two.folder, "a.md"), "a mudou");
      assert.lengthOf((yield* two.brain.trash).items, 1);

      NodeFS.rmSync(NodePath.join(two.folder, "c.md"));
      write(two.folder, "a.md", "a de novo");
      yield* two.now;
      yield* one.now;
      assert.deepStrictEqual(notesIn(one.folder), ["Colegas/Ana/x.md", "Colegas/Ana/y.md", "a.md"]);
      assert.strictEqual(read(one.folder, "a.md"), "a de novo");
      const before = git(remote, "rev-parse", "main");
      yield* one.now;
      yield* two.now;
      assert.strictEqual(git(remote, "rev-parse", "main"), before);
    }).pipe(Effect.scoped),
  );

  it.live("keeps working offline and sends once the repository is back", () =>
    Effect.gen(function* () {
      const { remote, one, two } = yield* pair({ "a.md": "a" });
      NodeFS.renameSync(remote, `${remote}.fora`);
      write(one.folder, "a.md", "sem rede");
      write(one.folder, "nova.md", "sem rede");
      const offline = yield* one.now;
      assert.isNotNull(offline.problem);
      assert.isNotNull(offline.retryAt);
      assert.strictEqual(offline.pending, 2);
      assert.strictEqual(read(one.folder, "a.md"), "sem rede");
      NodeFS.renameSync(`${remote}.fora`, remote);
      assert.deepInclude(yield* one.now, { problem: null, pending: 0 });
      yield* two.now;
      assert.strictEqual(read(two.folder, "nova.md"), "sem rede");
    }).pipe(Effect.scoped),
  );

  it.live("joins edits in different parts of a note", () =>
    Effect.gen(function* () {
      const { one, two } = yield* pair({ "a.md": "um\r\n\r\ndois\r\n\r\ntrês\r\n" });
      write(one.folder, "a.md", "UM\r\n\r\ndois\r\n\r\ntrês\r\n");
      yield* one.now;
      write(two.folder, "a.md", "um\r\n\r\ndois\r\n\r\nTRÊS\r\n");
      assert.deepInclude(yield* two.now, { conflicts: [] });
      yield* one.now;
      assert.strictEqual(read(two.folder, "a.md"), "UM\r\n\r\ndois\r\n\r\nTRÊS\r\n");
      assert.strictEqual(read(one.folder, "a.md"), read(two.folder, "a.md"));
    }).pipe(Effect.scoped),
  );

  it.live("keeps both versions when two computers change the same part", () =>
    Effect.gen(function* () {
      const { one, two } = yield* pair({ "a.md": "base" });
      write(one.folder, "a.md", "do primeiro");
      yield* one.now;
      write(two.folder, "a.md", "do segundo");
      const [conflict] = (yield* two.now).conflicts;
      assert.isDefined(conflict);
      assert.match(conflict.copy, /^a \(conflito \d{4}-\d{2}-\d{2} \d{2}h\d{2}, .+\)\.md$/);
      assert.strictEqual(read(two.folder, "a.md"), "do primeiro");
      assert.strictEqual(read(two.folder, conflict.copy), "do segundo");
      yield* one.now;
      assert.strictEqual(read(one.folder, conflict.copy), "do segundo");
      for (const folder of [one.folder, two.folder]) {
        for (const path of notesIn(folder)) assert.notInclude(read(folder, path), "<<<<");
      }
      assert.lengthOf((yield* two.sync.dismiss(conflict.id)).conflicts, 0);
    }).pipe(Effect.scoped),
  );

  it.live("keeps the edited note when the other computer deleted it", () =>
    Effect.gen(function* () {
      const { one, two } = yield* pair({ "a.md": "a", "b.md": "b", "c.md": "c" });
      NodeFS.rmSync(NodePath.join(one.folder, "a.md"));
      write(one.folder, "b.md", "b editada");
      yield* one.now;
      write(two.folder, "a.md", "a editada");
      NodeFS.rmSync(NodePath.join(two.folder, "b.md"));
      yield* two.now;
      yield* one.now;
      for (const { folder } of [one, two]) {
        assert.strictEqual(read(folder, "a.md"), "a editada");
        assert.strictEqual(read(folder, "b.md"), "b editada");
      }
    }).pipe(Effect.scoped),
  );

  it.live("keeps both versions of a large attachment without stopping the notes", () =>
    Effect.gen(function* () {
      const file = (fill: number) => Buffer.concat([Buffer.from([0]), Buffer.alloc(3 << 20, fill)]);
      const remote = makeRemote();
      changeRemotely(remote, (clone) => {
        write(clone, "a.md", "a");
        write(clone, "anexos/planta.pdf", file(1));
      });
      const one = yield* computer();
      yield* one.link(remote);
      const two = yield* computer();
      yield* two.link(remote);

      write(one.folder, "anexos/planta.pdf", file(2).subarray(0, 100));
      yield* one.now;
      write(two.folder, "anexos/planta.pdf", file(3));
      write(two.folder, "nova.md", "nova");
      const state = yield* two.now;
      assert.deepInclude(state, { problem: null, pending: 0 });
      assert.lengthOf(state.conflicts, 1);
      const bytes = (path: string) => NodeFS.readFileSync(NodePath.join(two.folder, path));
      assert.isTrue(bytes("anexos/planta.pdf").equals(file(2).subarray(0, 100)));
      assert.isTrue(bytes(state.conflicts[0]!.copy).equals(file(3)));
      assert.includeMembers(inRepository(remote), ["nova.md", "anexos/planta.pdf"]);
    }).pipe(Effect.scoped),
  );

  it.live("goes on after a sync that was cut short", () =>
    Effect.gen(function* () {
      const { remote, one, two } = yield* pair({ "a.md": "a", "b.md": "b" });
      // What a stop between writing the notes and noting it down leaves: the notes, and an old base.
      const bases = () =>
        [one, two].flatMap(({ stateRoot }) =>
          NodeFS.readdirSync(stateRoot, { recursive: true, encoding: "utf8" })
            .filter((name) => name.endsWith("base.json"))
            .map((name) => NodePath.join(stateRoot, name)),
        );
      const old = bases().map((file) => [file, NodeFS.readFileSync(file)] as const);
      write(one.folder, "a.md", "a do primeiro");
      write(one.folder, "nova.md", "nova");
      yield* one.now;
      write(two.folder, "a.md", "a do segundo");
      yield* two.now;
      for (const [file, contents] of old) NodeFS.writeFileSync(file, contents);
      const before = notesIn(two.folder);
      assert.deepInclude(yield* two.now, { problem: null });
      assert.deepInclude(yield* one.now, { problem: null });
      assert.deepStrictEqual(notesIn(two.folder), before);
      assert.deepStrictEqual(notesIn(one.folder), before);
      assert.lengthOf(before, 4);
      git(remote, "fsck", "--strict");
    }).pipe(Effect.scoped),
  );

  it.live("holds back a note with a secret until it is released", () =>
    Effect.gen(function* () {
      const remote = makeRemote();
      const { folder, link, sync, now } = yield* computer();
      const secret = `ghp_${"a1B2c3D4e5F6g7H8i9J0".repeat(2).slice(0, 36)}`;
      write(folder, "acesso.md", `token ${secret}`);
      write(folder, "normal.md", "normal");
      const preview = yield* link(remote);
      assert.deepStrictEqual(
        preview.withheld.map(({ path }) => path),
        ["acesso.md"],
      );
      const state = yield* sync.state;
      assert.deepInclude(state, { withheldTotal: 1, pending: 0 });
      assert.notInclude(JSON.stringify([preview, state]), secret);
      assert.deepStrictEqual(inRepository(remote), ["normal.md"]);
      yield* now;
      assert.deepStrictEqual(inRepository(remote), ["normal.md"]);
      yield* sync.release({ ids: state.withheld.map(({ id }) => id) });
      assert.deepStrictEqual(inRepository(remote), ["acesso.md", "normal.md"]);
    }).pipe(Effect.scoped),
  );

  it.live("refuses folders and repositories that belong to code", () =>
    Effect.gen(function* () {
      const project = makeDirectory("projeto");
      git(project, "init", "--quiet");
      git(project, "remote", "add", "origin", "https://github.com/eu/projeto.git");
      const inside = NodePath.join(project, "notas");
      NodeFS.mkdirSync(inside);
      const create = { kind: "create", name: "notas" } as const;
      const within = yield* computer({ folder: inside });
      assert.strictEqual(yield* refusal(within.sync.preview(create)), "folder-in-repository");

      const worktree = makeDirectory("arvore");
      NodeFS.writeFileSync(NodePath.join(worktree, ".git"), "gitdir: ../outro");
      const linked = yield* computer({ folder: worktree });
      assert.strictEqual(yield* refusal(linked.sync.preview(create)), "folder-is-worktree");

      const plain = makeDirectory("aberto");
      const open = yield* computer({ folder: plain, projects: [plain] });
      assert.strictEqual(yield* refusal(open.sync.preview(create)), "folder-is-project");

      const code = makeRemote();
      changeRemotely(code, (clone) => {
        write(clone, "package.json", "{}");
        write(clone, "README.md", "código");
      });
      const { sync, stateRoot } = yield* computer({ projects: [project] });
      const existing = (address: string) => refusal(sync.preview({ kind: "existing", address }));
      assert.strictEqual(yield* existing(addressOf(code)), "repository-is-code");
      assert.isFalse(
        NodeFS.readdirSync(stateRoot, { recursive: true, encoding: "utf8" }).some((path) =>
          path.endsWith("repo.git"),
        ),
        "the refused download is gone",
      );
      assert.strictEqual(yield* existing("git@github.com:eu/projeto.git"), "repository-is-project");
      assert.strictEqual(yield* existing("https://eu:senha@github.com/a/b"), "address-has-login");
      assert.strictEqual(yield* existing("ext::sh -c calc"), "address-invalid");
      assert.strictEqual(yield* existing("--upload-pack=calc"), "address-invalid");
    }).pipe(Effect.scoped),
  );

  it.live("takes over a vault that is a repository and leaves its git data alone", () =>
    Effect.gen(function* () {
      const remote = makeRemote();
      changeRemotely(remote, (clone) => {
        write(clone, "a.md", "um\n\ndois\n\ntrês\n");
        write(clone, "b.md", "b\n");
      });
      const vault = makeDirectory("cofre");
      git(vault, "clone", "--quiet", addressOf(remote), ".");
      const head = git(vault, "rev-parse", "HEAD");
      changeRemotely(remote, (clone) => write(clone, "a.md", "UM\n\ndois\n\ntrês\n"));
      write(vault, "a.md", "um\n\ndois\n\nTRÊS\n");
      const { sync, link } = yield* computer({ folder: vault });
      assert.strictEqual((yield* sync.state).detected, addressOf(remote));
      assert.deepInclude(yield* link(remote), { different: 0, joined: 1, same: 1 });
      assert.strictEqual(read(vault, "a.md"), "UM\n\ndois\n\nTRÊS\n");
      assert.strictEqual(git(vault, "rev-parse", "HEAD"), head);
      assert.strictEqual(git(remote, "show", "main:a.md"), "UM\n\ndois\n\nTRÊS\n");
    }).pipe(Effect.scoped),
  );

  it.live("leaves files that Git LFS holds as they are on both sides", () =>
    Effect.gen(function* () {
      const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 5\n`;
      const remote = makeRemote();
      changeRemotely(remote, (clone) => {
        write(clone, "a.md", "a");
        write(clone, "foto.png", pointer);
        write(clone, ".gitattributes", "*.jpg filter=lfs\n");
      });
      const { folder, link, now } = yield* computer();
      write(folder, "foto.png", "a foto");
      yield* link(remote);
      write(folder, "a.md", "a2");
      assert.deepInclude(yield* now, { problem: null, conflicts: [] });
      assert.strictEqual(read(folder, "foto.png"), "a foto");
      assert.strictEqual(git(remote, "show", "main:foto.png"), pointer);
      assert.strictEqual(git(remote, "show", "main:a.md"), "a2");
    }).pipe(Effect.scoped),
  );

  it.live("never empties a side because the other lost all of its notes", () =>
    Effect.gen(function* () {
      const names = ["1.md", "2.md", "3.md", "4.md", "5.md"];
      const { remote, one, two } = yield* pair(
        Object.fromEntries(names.map((name) => [name, name])),
      );
      for (const name of names) NodeFS.rmSync(NodePath.join(one.folder, name));
      assert.deepInclude(yield* one.now, { restored: true, problem: null });
      assert.deepStrictEqual(notesIn(one.folder), names);

      changeRemotely(remote, (clone) => {
        for (const name of names) NodeFS.rmSync(NodePath.join(clone, name));
        write(clone, "leia.txt", "vazio");
      });
      assert.deepInclude(yield* two.now, { problem: "repository-emptied" });
      assert.deepStrictEqual(notesIn(two.folder), names);

      const off = yield* two.sync.disconnect;
      assert.isFalse(off.link?.enabled);
      assert.deepStrictEqual(notesIn(two.folder), names);
      yield* two.link(remote);
      assert.includeMembers(inRepository(remote), names);
    }).pipe(Effect.scoped),
  );
});
