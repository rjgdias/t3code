// oxlint-disable effecttsgo/node-builtin-import -- junctions, which Windows makes without special permission, are a Node option
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { GitHubSkillPreview, SkillsError } from "@t3tools/contracts/agentSkills";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSkills from "./AgentSkills.ts";
import { areSafeSkillPaths } from "./skillDocument.ts";

const claude = (skills: ReadonlyArray<{ name: string; path: string }> = []) =>
  ({
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    enabled: true,
    installed: true,
    supportsSkillDisable: true,
    skills: skills.map((skill) => ({ ...skill, scope: "user", enabled: true })),
  }) as unknown as ServerProvider;

const layerPlatform = Layer.merge(NodeServices.layer, NodeCrypto.layer);

const link = (target: string, at: string) =>
  Effect.promise(() => NodeFSP.symlink(target, at, "junction"));

const offline = () => new Response("", { status: 500 });

interface Harness {
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly respond?: (url: string) => Response;
  readonly fileSystem?: (fs: FileSystem.FileSystem) => FileSystem.FileSystem;
}

/** The service over real files in a home folder whose name has accents and spaces. */
const withSkills = <A, E>(
  { providers = [claude()], respond = offline, fileSystem = (fs) => fs }: Harness,
  use: (
    skills: AgentSkills.AgentSkills["Service"],
    home: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const home = path.join(base, "José da Silva", "Área de trabalho");
    yield* fs.makeDirectory(home, { recursive: true });
    const layer = AgentSkills.layer.pipe(
      Layer.provide([
        Layer.effect(
          ProviderRegistry.ProviderRegistry,
          Effect.map(ProviderRegistry.ProviderRegistry, (registry) => ({
            ...registry,
            getProviders: Effect.succeed(providers),
          })),
        ).pipe(Layer.provide(ProviderRegistry.layerEmpty)),
        ProviderInstanceRegistry.layerEmpty,
        Layer.succeed(
          ProjectService.ProjectService,
          // These lists name no project, so nothing reads one.
          {} as ProjectService.ProjectService["Service"],
        ),
        ServerSettings.layerTest(),
        ServerConfig.layerTest(home, path.join(base, "state")),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => HttpClientResponse.fromWeb(request, respond(request.url))),
          ),
        ),
        Layer.succeed(FileSystem.FileSystem, fileSystem(fs)),
      ]),
    );
    return yield* Effect.flatMap(AgentSkills.AgentSkills, (skills) => use(skills, home)).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, {}),
    );
  }).pipe(Effect.scoped, Effect.provide(layerPlatform));

const reasonOf = <A, R>(effect: Effect.Effect<A, SkillsError, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ reason }) => reason),
  );

const review = {
  name: "revisao-de-codigo",
  description: "Quando pedirem: revisão",
  instructions: "Leia o diff.",
};

describe("AgentSkills", () => {
  it.effect("writes a copy per agent folder and edits only its own fields", () =>
    withSkills({}, (skills, home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* skills.create(review);
        const files = [".agents", ".claude"].map((folder) =>
          path.join(home, folder, "skills", review.name, "SKILL.md"),
        );
        for (const file of files) {
          const text = yield* fs.readFileString(file);
          yield* fs.writeFileString(file, text.replace("---\n", "---\nlicense: MIT\n"));
        }
        const opened = yield* skills.read(review.name);
        assert.deepInclude(opened, review);
        yield* skills.update({ ...review, instructions: "Leia tudo.", revision: opened.revision });
        for (const file of files) {
          const text = yield* fs.readFileString(file);
          assert.include(text, "license: MIT");
          assert.include(text, "Leia tudo.");
        }
        // The file changed after `opened` was read, so that edit would undo the newer one.
        const stale = skills.update({ ...review, revision: opened.revision });
        assert.strictEqual(yield* reasonOf(stale), "changed");
        // Nothing half-written stays next to the folders agents scan.
        assert.deepStrictEqual(yield* fs.readDirectory(path.join(home, ".agents")), ["skills"]);
      }),
    ),
  );

  it.effect("changes only skills it wrote, and refuses names already in use", () =>
    withSkills(
      { providers: [claude([{ name: "Plugin-Own", path: "/plugins/own/SKILL.md" }])] },
      (skills, home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const own = path.join(home, ".claude", "skills", "Minha");
          yield* fs.makeDirectory(own, { recursive: true });
          yield* fs.writeFileString(path.join(own, "SKILL.md"), "mine");
          const create = (name: string) => reasonOf(skills.create({ ...review, name }));
          assert.strictEqual(yield* create("minha"), "name-taken");
          assert.strictEqual(yield* create("plugin-own"), "name-taken");
          assert.strictEqual(yield* create("../fora"), "invalid-name");
          assert.strictEqual(yield* create("con"), "reserved-name");
          assert.strictEqual(yield* reasonOf(skills.remove("minha")), "not-managed");
          assert.strictEqual(yield* reasonOf(skills.read("__proto__")), "not-managed");
          assert.strictEqual(yield* fs.readFileString(path.join(own, "SKILL.md")), "mine");
          assert.isFalse(yield* fs.exists(path.join(home, ".agents", "skills", "minha")));
        }),
    ),
  );

  it.effect("leaves nothing behind when a later copy can't be written", () =>
    withSkills(
      {
        fileSystem: (fs) => ({
          ...fs,
          rename: (from, to) =>
            to.includes(".claude")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "Unknown",
                    module: "FileSystem",
                    method: "rename",
                  }),
                )
              : fs.rename(from, to),
        }),
      },
      (skills, home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          assert.strictEqual(yield* reasonOf(skills.create(review)), "write-failed");
          for (const folder of [".agents", ".claude"]) {
            const left = yield* fs.readDirectory(path.join(home, folder, "skills"));
            assert.deepStrictEqual(left, []);
          }
          assert.strictEqual(yield* reasonOf(skills.read(review.name)), "not-managed");
        }),
    ),
  );

  it.effect("never writes, edits or moves through a link", () =>
    withSkills({}, (skills, home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* skills.create(review);
        const outside = path.join(home, "documentos");
        yield* fs.makeDirectory(outside);
        yield* fs.writeFileString(path.join(outside, "carta.txt"), "privado");
        yield* link(outside, path.join(home, ".claude", "skills", review.name, "extra"));
        const { revision } = yield* skills
          .read(review.name)
          .pipe(Effect.orElseSucceed(() => ({ revision: "" })));
        assert.strictEqual(
          yield* reasonOf(skills.update({ ...review, revision })),
          "unsafe-folder",
        );
        assert.strictEqual(yield* reasonOf(skills.remove(review.name)), "unsafe-folder");
        assert.strictEqual(yield* fs.readFileString(path.join(outside, "carta.txt")), "privado");
        yield* fs.remove(path.join(home, ".claude", "skills"), { recursive: true });
        yield* link(outside, path.join(home, ".claude", "skills"));
        const other = skills.create({ ...review, name: "outra" });
        assert.strictEqual(yield* reasonOf(other), "unsafe-folder");
        assert.deepStrictEqual(yield* fs.readDirectory(outside), ["carta.txt"]);
      }),
    ),
  );

  it.effect("restores a removed skill with the user's own changes, unless its name is taken", () =>
    withSkills({}, (skills, home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const folder = path.join(home, ".agents", "skills", review.name);
        yield* skills.create(review);
        yield* fs.writeFileString(path.join(folder, "notas.md"), "minhas notas");
        const removed = yield* skills.remove(review.name);
        assert.isFalse(yield* fs.exists(folder));
        assert.deepStrictEqual((yield* skills.list({})).removed, [removed]);

        yield* skills.create(review);
        assert.strictEqual(yield* reasonOf(skills.restore(removed.id)), "name-taken");
        yield* skills.remove(review.name);
        yield* skills.restore(removed.id);
        assert.strictEqual(yield* fs.readFileString(path.join(folder, "notas.md")), "minhas notas");
        const { skills: listed } = yield* skills.list({});
        assert.deepStrictEqual(
          listed.map(({ name, managed }) => ({ name, managed })),
          [{ name: review.name, managed: { type: "created" } }],
        );
      }),
    ),
  );

  it.effect("deletes a removed skill for good once its 30 days are over", () =>
    withSkills({}, (skills, home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* skills.create(review);
        const { id } = yield* skills.remove(review.name);
        const kept = (yield* fs.readDirectory(path.dirname(path.dirname(home)), {
          recursive: true,
        })).filter((entry) => entry.includes(id));
        assert.isAbove(kept.length, 0);
        yield* TestClock.adjust("29 days");
        assert.lengthOf((yield* skills.list({})).removed, 1);
        yield* TestClock.adjust("1 day");
        assert.lengthOf((yield* skills.list({})).removed, 0);
        assert.strictEqual(yield* reasonOf(skills.restore(id)), "not-found");
        const left = yield* fs.readDirectory(path.dirname(path.dirname(home)), { recursive: true });
        assert.isFalse(left.some((entry) => entry.includes(id)));
      }),
    ),
  );

  it.effect("finishes a creation and a removal whose last record was never saved", () => {
    let writesLeft = Number.POSITIVE_INFINITY;
    return withSkills(
      {
        fileSystem: (fs) => ({
          ...fs,
          rename: (from, to) => {
            if (to.endsWith("managed.json") && writesLeft-- <= 0) {
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "Unknown",
                  module: "FileSystem",
                  method: "rename",
                }),
              );
            }
            return fs.rename(from, to);
          },
        }),
      },
      (skills) =>
        Effect.gen(function* () {
          writesLeft = 1;
          yield* skills.create(review);
          // The record still says the copies are on their way.
          writesLeft = 2;
          const removed = yield* skills.remove(review.name);
          assert.deepStrictEqual((yield* skills.list({})).removed, []);
          writesLeft = Number.POSITIVE_INFINITY;
          yield* skills.restore(removed.id);
          assert.deepInclude(yield* skills.read(review.name), review);
        }),
    );
  });

  it.effect("finishes a removal to another volume that was cut off after copying", () => {
    let writesLeft = Number.POSITIVE_INFINITY;
    let cutOff = false;
    const inState = (file: string) => /[\\/]state[\\/]/.test(file);
    const refused = (cause?: Error) =>
      Effect.fail(
        PlatformError.systemError({
          _tag: "Unknown",
          module: "FileSystem",
          method: "rename",
          cause,
        }),
      );
    return withSkills(
      {
        fileSystem: (fs) => ({
          ...fs,
          rename: (from, to) => {
            if (to.endsWith("managed.json") && writesLeft-- <= 0) return refused();
            return inState(from) === inState(to)
              ? fs.rename(from, to)
              : refused(Object.assign(new Error("EXDEV"), { code: "EXDEV" }));
          },
          // The server stops here, so the original stays beside its finished copy.
          remove: (target, options) =>
            cutOff && target.endsWith(review.name) ? Effect.void : fs.remove(target, options),
        }),
      },
      (skills, home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const original = path.join(home, ".claude", "skills", review.name);
          const removed = path.join(path.dirname(path.dirname(home)), "state", "skills", "removed");
          yield* skills.create(review);
          const stale = path.join(removed, ".t3-moving-0");
          yield* fs.makeDirectory(stale, { recursive: true });
          yield* fs.writeFileString(path.join(stale, "resto.md"), "metade");
          writesLeft = 1;
          cutOff = true;
          const { id } = yield* skills.remove(review.name);
          assert.isTrue(yield* fs.exists(original));
          writesLeft = Number.POSITIVE_INFINITY;
          cutOff = false;
          yield* skills.create({ ...review, name: "outra" });
          assert.isFalse(yield* fs.exists(original));
          assert.lengthOf((yield* skills.list({})).removed, 1);
          yield* skills.restore(id);
          assert.deepInclude(yield* skills.read(review.name), review);
          assert.deepStrictEqual(yield* fs.readDirectory(original), ["SKILL.md"]);
        }),
    );
  });
});

const commit = "a".repeat(40);
const skillFile =
  "---\nname: notas\ndescription: Para notas\nallowed-tools: Bash\n---\n\nEscreva.\n";

const blobSha = (text: string) =>
  Effect.flatMap(Digest.Digest, (digest) => {
    const bytes = new TextEncoder().encode(text);
    const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
    return digest.digest(Digest.sha1, new Uint8Array([...header, ...bytes]));
  }).pipe(Effect.map(Hex.encode), Effect.provide(layerPlatform));

type TreeEntry = { path: string; mode?: string; type?: string; size?: number; sha?: string };

const repository =
  (
    sha: string,
    {
      extra = [],
      truncated = false,
      raw,
    }: {
      extra?: ReadonlyArray<TreeEntry>;
      truncated?: boolean;
      raw?: (url: string) => Response;
    } = {},
  ) =>
  (url: string) => {
    // The branch is "feature/x", which a link can't tell apart from a folder.
    if (url.endsWith("/commits/feature")) return new Response("", { status: 422 });
    if (url.endsWith("/commits/feature/x")) return new Response(commit);
    if (url === `https://api.github.com/repos/dono/repo/git/trees/${commit}?recursive=1`) {
      const tree = [{ path: "skills/notas/SKILL.md", sha }, ...extra].map((entry) => ({
        mode: "100644",
        type: "blob",
        size: 10,
        sha: "0".repeat(40),
        ...entry,
      }));
      return Response.json({ truncated, tree });
    }
    if (url === `https://raw.githubusercontent.com/dono/repo/${commit}/skills/notas/SKILL.md`) {
      return raw?.(url) ?? new Response(skillFile);
    }
    return new Response("", { status: 404 });
  };

const branchLink = "https://github.com/dono/repo/tree/feature/x/skills/notas";
const location = { owner: "dono", repo: "repo", commit, path: "skills/notas" };

describe("AgentSkills from GitHub", () => {
  it.effect("shows a branch's skill pinned to its commit and installs exactly that", () =>
    Effect.gen(function* () {
      const script = "echo oi\n";
      const respond = (url: string) =>
        url.endsWith("/skills/notas/rodar.sh")
          ? new Response(script)
          : repository(sha, { extra: [{ path: "skills/notas/rodar.sh", sha: scriptSha }] })(url);
      const sha = yield* blobSha(skillFile);
      const scriptSha = yield* blobSha(script);
      yield* withSkills({ respond }, (skills, home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const preview: GitHubSkillPreview = yield* skills.previewGitHub(branchLink);
          assert.deepInclude(preview, {
            type: "skill",
            ...location,
            name: "notas",
            risks: ["scripts", "allowed-tools"],
            nameTaken: false,
          });
          assert.deepStrictEqual(
            preview.type === "skill" && preview.files.map((file) => [file.path, file.runnable]),
            [
              ["SKILL.md", false],
              ["rodar.sh", true],
            ],
          );
          const file = path.join(home, ".claude", "skills", "notas", "SKILL.md");
          assert.isFalse(yield* fs.exists(file));
          yield* skills.installGitHub(location);
          assert.strictEqual(yield* fs.readFileString(file), skillFile);
          assert.deepInclude(yield* skills.previewGitHub(branchLink), { nameTaken: true });
        }),
      );
    }),
  );

  it.effect("refuses what it can't show or check in full", () =>
    Effect.gen(function* () {
      const sha = yield* blobSha(skillFile);
      const inSkill = (entry: Omit<TreeEntry, "path">) => ({
        extra: [{ path: "skills/notas/extra", ...entry }],
      });
      const cases = [
        [repository("b".repeat(40)), "github-changed"],
        [repository(sha, inSkill({ mode: "120000" })), "github-unsafe-files"],
        [repository(sha, inSkill({ mode: "160000", type: "commit" })), "github-unsafe-files"],
        [repository(sha, inSkill({ size: 600 * 1024 })), "github-too-large"],
        [repository(sha, { truncated: true }), "github-too-large"],
        [
          repository(sha, { raw: () => new Response(new Uint8Array(600 * 1024)) }),
          "github-too-large",
        ],
        [
          repository(sha, {
            raw: () =>
              new Response("", { status: 302, headers: { location: "https://evil.example" } }),
          }),
          "github-not-found",
        ],
      ] as const;
      for (const [respond, reason] of cases) {
        yield* withSkills({ respond }, (skills, home) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            assert.strictEqual(yield* reasonOf(skills.installGitHub(location)), reason);
            assert.isFalse(yield* fs.exists(path.join(home, ".agents", "skills", "notas")));
          }),
        );
      }
    }),
  );

  it.effect("reads only github.com links without credentials", () =>
    withSkills({}, (skills) =>
      Effect.gen(function* () {
        for (const url of [
          "http://github.com/dono/repo",
          "https://user:token@github.com/dono/repo",
          "https://github.com.evil.example/dono/repo",
          "https://gitlab.com/dono/repo",
          "https://github.com/dono/repo/tree/main/%2e%2e%2fsegredo",
        ]) {
          assert.strictEqual(yield* reasonOf(skills.previewGitHub(url)), "github-url");
        }
      }),
    ),
  );

  it("refuses file names that land elsewhere on some system", () => {
    assert.isTrue(areSafeSkillPaths(["SKILL.md", "docs/guia rápido.md"]));
    for (const paths of [
      ["../fora"],
      ["a//b"],
      ["a\\b"],
      ["C:x"],
      ["aux.txt"],
      ["fim."],
      [".git/config"],
      ["Guia.md", "guia.md"],
      ["A/x", "a/y"],
      ["a", "a/b"],
    ]) {
      assert.isFalse(areSafeSkillPaths(paths), paths.join(" "));
    }
  });
});
