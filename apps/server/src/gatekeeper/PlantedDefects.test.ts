import { assert, it } from "@effect/vitest";
import { isPlantedRunOver, type PlantedRun, PlantedRunId } from "@t3tools/contracts/plantedDefects";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { codeProjectId, type Server, setupCode, TEAM } from "../../testkit/FactoryHarness.ts";
import { boot, run } from "../../testkit/TeammateHarness.ts";

const id = PlantedRunId.make("try");

const untilRun = (server: Server, test: (run: PlantedRun) => boolean) =>
  server.plantedStore.changes.pipe(
    Stream.map(({ data }) => data.plantedRuns.find((entry) => entry.id === id)),
    Stream.filter((entry) => entry !== undefined && test(entry)),
    Stream.runHead,
    Effect.map((entry) => Option.getOrThrow(entry)!),
  );

/** One function its check looks at, and one that nothing looks at. */
const setupChecks = Effect.fnUntraced(function* (test: string) {
  const made = yield* setupCode([...TEAM, ["gatekeeper", "Porteiro"]]);
  const { server, cwd, git, write } = made;
  yield* write(
    cwd,
    "limits.cjs",
    `exports.isFull = (count) => {
  return count >= 10;
};
exports.isNew = (days) => {
  return days < 7;
};
`,
  );
  yield* write(cwd, "test.cjs", test);
  yield* git(cwd, "add", "-A");
  yield* git(cwd, "commit", "--quiet", "-m", "Limits");
  yield* server.gatekeeper.configure({
    projectId: codeProjectId,
    enabled: true,
    branch: "main",
    prepare: null,
    checks: [{ command: "node test.cjs", minutes: 1, name: "Tests" }],
    confirmed: true,
  });
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const planted = path.join(server.config.stateDir, "planted");
  const everything = Effect.all([
    git(cwd, "for-each-ref"),
    git(cwd, "status", "--porcelain"),
    git(cwd, "worktree", "list", "--porcelain"),
    fileSystem.readDirectory(planted).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
  ]);
  return { ...made, everything, before: yield* everything };
});

it.live("tells the error a check catches from the one it misses, and leaves nothing behind", () =>
  run(
    Effect.gen(function* () {
      const { server, everything, before } = yield* setupChecks(
        `const { isFull } = require("./limits.cjs");
if (isFull(9) || !isFull(10) || !isFull(11)) { console.log("wrong limit"); process.exit(1); }
`,
      );
      yield* server.planted.act({ action: "start", id, projectId: codeProjectId });
      const done = yield* untilRun(server, isPlantedRunOver);
      assert.strictEqual(done.status, "done");
      const outcomeAt = (at: number) =>
        done.defects.find(({ file, line }) => file === "limits.cjs" && line === at)?.outcome;
      assert.deepStrictEqual([outcomeAt(2), outcomeAt(5)], ["caught", "missed"]);
      // Only what the checks say about the project itself is kept as their result.
      const { checkRecords } = yield* server.gatekeeperStore.read;
      assert.deepStrictEqual(
        checkRecords[0]!.results.map(({ outcome, source }) => [outcome, source]),
        [["passed", "planted-base"]],
      );
      const missed = done.defects.find(({ before }) => before.includes("days < 7"))!;
      const { diff } = yield* server.planted.readDiff({
        kind: "planted",
        runId: id,
        defectId: missed.id,
      });
      assert.include(diff, "-  return days < 7;");
      // The next start waits for the last one's cleanup.
      yield* server.planted.act({
        action: "start",
        id: PlantedRunId.make("next"),
        projectId: codeProjectId,
      });
      yield* server.plantedStore.changes.pipe(
        Stream.filter(({ data }) => data.plantedRuns[1]?.status === "planting"),
        Stream.runHead,
      );
      yield* server.planted.act({ action: "stop", id: PlantedRunId.make("next") });
      assert.deepStrictEqual(yield* everything, before);
      const { changes, batches, deliveries } = yield* server.gatekeeperStore.read;
      assert.deepStrictEqual([changes, batches, deliveries], [[], [], []]);
    }),
  ),
);

it.live("plants nothing when the checks already fail", () =>
  run(
    Effect.gen(function* () {
      const { server, everything, before } = yield* setupChecks(
        `console.log("broken before"); process.exit(1);\n`,
      );
      yield* server.planted.act({ action: "start", id, projectId: codeProjectId });
      const failed = yield* untilRun(server, isPlantedRunOver);
      assert.strictEqual(failed.status, "base-fails");
      assert.include(failed.problem ?? "", "broken before");
      assert.deepStrictEqual(failed.defects, []);
      yield* server.planted.act({ action: "stop", id });
      assert.deepStrictEqual(yield* everything, before);
    }),
  ),
);

it.live("ends a try that the server left open, and removes its folder", () =>
  run(
    Effect.gen(function* () {
      // Never ends by itself, so the server stops in the middle of it.
      const { world, server, everything, before } = yield* setupChecks(
        `setInterval(() => {}, 1000);\n`,
      );
      yield* server.planted.act({ action: "start", id, projectId: codeProjectId });
      yield* untilRun(server, ({ status, queued }) => status === "checking-base" && !queued);
      yield* server.crash;
      const next = yield* boot(world);
      const ended = yield* untilRun(
        next,
        ({ status, leftover }) => status === "interrupted" && !leftover,
      );
      assert.isNotNull(ended.endedAt);
      assert.deepStrictEqual((yield* everything)[3], []);
      assert.deepStrictEqual((yield* everything).slice(0, 2), before.slice(0, 2));
    }),
  ),
);

it.live("looks at more files than fit in one command line", () =>
  run(
    Effect.gen(function* () {
      const { server, cwd, write } = yield* setupChecks("");
      yield* write(cwd, ".gitignore", "*made-*\n");
      yield* write(cwd, ".gitattributes", "*.gen.js linguist-generated\n");
      const long = "a-folder-with-a-long-name/".repeat(4);
      const names = Array.from({ length: 1_000 }, (_, index) => `${long}${index}.js`);
      const left = [`${long}made-1.js`, `${long}é.gen.js`, ":made-2.js"];
      assert.isAbove(names.join(" ").length, 32_767 * 2);
      const found = yield* server.work.notWritten(cwd, [...names, ...left, ":kept.js"]);
      assert.deepStrictEqual([...found].toSorted(), left.toSorted());
    }),
  ),
);
