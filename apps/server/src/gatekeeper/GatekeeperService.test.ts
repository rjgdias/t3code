import { assert, it } from "@effect/vitest";
import {
  type GatekeeperBatch,
  GatekeeperChangeId,
  type GatekeeperConfigureInput,
} from "@t3tools/contracts/gatekeeper";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  codeJob,
  codeProjectId,
  endTurn,
  type Server,
  setupCode,
  TEAM,
  untilFollowed,
  untilGate,
  untilPair,
} from "../../testkit/FactoryHarness.ts";
import { boot, run } from "../../testkit/TeammateHarness.ts";
import { nextProbe, probeKey } from "./gatekeeper.logic.ts";
import type { GatekeeperData } from "./GatekeeperStore.ts";

const [a, b, c] = [
  GatekeeperChangeId.make("a"),
  GatekeeperChangeId.make("b"),
  GatekeeperChangeId.make("c"),
] as const;
const ids = [a, b, c];

/** Follows the probes to their end, with checks that fail when `breaks` says so. */
const search = (breaks: (some: ReadonlyArray<string>) => boolean) => {
  const passed = new Map<string, boolean>();
  while (true) {
    const step = nextProbe(ids, passed);
    if (step.type !== "check") return { step, runs: passed.size };
    passed.set(probeKey(step.ids), !breaks(step.ids));
  }
};

it("finds the change that breaks a batch, and blames nobody for a branch that fails alone", () => {
  assert.deepStrictEqual(
    search(() => false),
    { step: { type: "ready" }, runs: 1 },
  );
  assert.deepStrictEqual(search((some) => some.includes("b")).step, {
    type: "culprit",
    id: b,
  });
  assert.deepStrictEqual(search((some) => some.includes("a") && some.includes("c")).step, {
    type: "culprit",
    id: c,
  });
  assert.deepStrictEqual(search((some) => some.length === 3).step, { type: "culprit", id: c });
  assert.deepStrictEqual(
    search(() => true),
    { step: { type: "branch-fails" }, runs: 2 },
  );
});

const check = { command: "node check.cjs", minutes: 1 };
const config: GatekeeperConfigureInput = {
  projectId: codeProjectId,
  enabled: true,
  branch: "main",
  prepare: null,
  checks: [check],
  confirmed: true,
};

const setupGate = Effect.gen(function* () {
  const made = yield* setupCode([...TEAM, ["gatekeeper", "Porteiro"]]);
  const { server } = made;
  // Its job alone turns nothing on, and unread commands never run.
  assert.deepStrictEqual((yield* server.gatekeeperStore.read).configs, []);
  const unread = yield* server.gatekeeper
    .configure({ ...config, confirmed: false })
    .pipe(Effect.flip);
  assert.strictEqual(unread.reason, "not-allowed");
  yield* server.gatekeeper.configure(config);
  return made;
});
type Made = Effect.Success<typeof setupGate>;

/** Runs a plan of jobs that each write one file. `finish` ends one of them. */
const startJobs = Effect.fnUntraced(function* (
  { world, server, write, maestro }: Pick<Made, "world" | "server" | "write" | "maestro">,
  files: Readonly<Record<string, string>>,
) {
  const plan = yield* server.maestro.propose(maestro, {
    jobs: Object.keys(files).map((id) => codeJob(id, false)),
  });
  assert.strictEqual(plan.status, "running");
  const jobs = yield* Effect.forEach(Object.entries(files), ([id, file]) =>
    untilPair(server, (pair) => pair.jobId === id && pair.phase === "writing").pipe(
      Effect.tap((pair) => write(pair.folders[0]!.path, file, `${id}\n`)),
    ),
  );
  const finish = (id: string) =>
    endTurn(world, server, jobs.find(({ jobId }) => jobId === id)!.writers[0]!.threadId!, "Did it");
  return { plan, jobs, finish };
});

const titles = ({ changes }: GatekeeperData, status: string) =>
  changes.flatMap((change) => (change.status === status ? [change.title] : [])).toSorted();
const untilBatch = (server: Server, status: GatekeeperBatch["status"]) =>
  untilGate(server, ({ batches }) => batches.at(-1)?.status === status).pipe(
    Effect.map((data) => ({ data, batch: data.batches.at(-1)! })),
  );
const decision = (batch: GatekeeperBatch) => ({
  batchId: batch.id,
  commit: batch.commit,
  changeIds: batch.changeIds,
  comment: "",
});

it.live(
  "returns only the change that fails, and lets the rest in with the person's yes alone",
  () =>
    run(
      Effect.gen(function* () {
        const made = yield* setupGate;
        const { world, server, cwd, git, write } = made;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const start = yield* git(cwd, "rev-parse", "main");
        const files = { first: "first.txt", good: "good.txt", wrong: "bad.txt" };
        const { plan, jobs, finish } = yield* startJobs(made, files);
        yield* finish("first");
        const { batch } = yield* untilBatch(server, "awaiting-yes");
        // Both wait for the person's answer to the one before, and are then checked together.
        yield* finish("good");
        yield* finish("wrong");
        yield* untilGate(server, (data) => titles(data, "queued").length === 2);
        yield* server.untilPlanDone(plan.id);
        assert.strictEqual(yield* git(cwd, "rev-parse", "main"), start);
        const other = yield* server.gatekeeper
          .decide({ ...decision(batch), commit: start, action: "merge" })
          .pipe(Effect.flip);
        assert.strictEqual(other.reason, "stale");
        yield* server.gatekeeper.decide({ ...decision(batch), action: "merge-and-push" });
        const pushed = yield* untilGate(server, ({ batches }) => batches[0]!.push === "pushed");
        const tip = pushed.deliveries[0]!.commit;
        assert.strictEqual(yield* git(cwd, "rev-parse", "main"), tip);
        assert.include(yield* git(cwd, "ls-remote", "origin", "main"), tip);
        assert.isTrue(yield* fileSystem.exists(path.join(cwd, "first.txt")));

        const next = yield* untilGate(
          server,
          ({ batches }) => batches.length === 2 && batches[1]!.status === "awaiting-yes",
        );
        assert.deepStrictEqual(titles(next, "returned"), ["Job wrong"]);
        assert.deepStrictEqual(titles(next, "in-batch"), ["Job good"]);
        const wrong = jobs.find(({ jobId }) => jobId === "wrong")!;
        const author = wrong.writers[0]!.threadId!;
        yield* fileSystem.remove(path.join(wrong.folders[0]!.path, "bad.txt"));
        yield* write(wrong.folders[0]!.path, "fine.txt", "ok\n");
        yield* endTurn(world, server, author, "Fixed it", 2);
        assert.include((yield* server.messages(author))[1], "found bad");
        yield* untilGate(server, (data) => titles(data, "queued")[0] === "Job wrong");
        assert.strictEqual(yield* git(cwd, "status", "--porcelain"), "");
      }),
    ),
);

it.live("checks again when the branch moved, and touches nothing the person has not saved", () =>
  run(
    Effect.gen(function* () {
      const made = yield* setupGate;
      const { server, cwd, git, write } = made;
      const { finish } = yield* startJobs(made, { edit: "app.txt" });
      yield* finish("edit");
      const first = (yield* untilBatch(server, "awaiting-yes")).batch;
      yield* write(cwd, "news.txt", "news\n");
      yield* git(cwd, "add", "news.txt");
      yield* git(cwd, "commit", "--quiet", "-m", "News");
      yield* server.gatekeeper.decide({ ...decision(first), action: "merge" });
      const again = yield* untilGate(
        server,
        ({ batches }) => batches[0]!.status === "awaiting-yes" && batches[0]!.moved,
      );
      const second = again.batches[0]!;
      assert.notStrictEqual(second.commit, first.commit);
      assert.deepStrictEqual(again.deliveries, []);

      yield* write(cwd, "app.txt", "mine\n");
      yield* server.gatekeeper.decide({ ...decision(second), action: "merge" });
      const { batch: held } = yield* untilBatch(server, "blocked");
      assert.include(held.problem, { reason: "unsaved-changes" });
      assert.deepStrictEqual(held.problem!.files, ["app.txt"]);
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const read = fileSystem.readFileString(path.join(cwd, "app.txt"));
      assert.strictEqual(yield* read, "mine\n");

      yield* git(cwd, "checkout", "--", "app.txt");
      yield* server.gatekeeper.decide({ ...decision(held), action: "retry" });
      yield* untilBatch(server, "delivered");
      assert.strictEqual(yield* read, "edit\n");
    }),
  ),
);

it.live(
  "says when the branch fails by itself, and finishes a delivery a stopped server began",
  () =>
    run(
      Effect.gen(function* () {
        const made = yield* setupGate;
        const { world, server, cwd, git, write } = made;
        yield* write(cwd, "bad-on-main.txt", "bad\n");
        yield* git(cwd, "add", "-A");
        yield* git(cwd, "commit", "--quiet", "-m", "Break it");
        const { finish } = yield* startJobs(made, { good: "good.txt" });
        yield* finish("good");
        const { data, batch } = yield* untilBatch(server, "blocked");
        assert.include(batch.problem, { reason: "branch-fails" });
        assert.deepStrictEqual(titles(data, "returned"), []);
        yield* git(cwd, "rm", "--quiet", "bad-on-main.txt");
        yield* git(cwd, "commit", "--quiet", "-m", "Mend it");
        yield* server.gatekeeper.decide({ ...decision(batch), action: "retry" });
        const { batch: ready } = yield* untilBatch(server, "awaiting-yes");

        // As a crash between the merge and its record leaves it.
        yield* server.crash;
        yield* git(cwd, "merge", "--quiet", "--ff-only", ready.commit!);
        const file = `${server.config.stateDir}/gatekeeper.json`;
        const fileSystem = yield* FileSystem.FileSystem;
        const saved = yield* fileSystem.readFileString(file);
        yield* fileSystem.writeFileString(file, saved.replace('"awaiting-yes"', '"delivering"'));
        const next = yield* boot(world);
        const { data: after } = yield* untilBatch(next, "delivered");
        assert.lengthOf(after.deliveries, 1);
        assert.strictEqual(yield* git(cwd, "rev-parse", "main"), ready.commit);
      }),
    ),
);

/** Does what a job that builds on others is told to, then writes its own file. */
const buildOn = Effect.fnUntraced(function* (
  { world, server, git, write }: Pick<Made, "world" | "server" | "git" | "write">,
  id: string,
  file: string,
  text: string,
) {
  const pair = yield* untilPair(server, ({ jobId, phase }) => jobId === id && phase === "writing");
  const folder = pair.folders[0]!.path;
  yield* untilFollowed(world, pair.writers[0]!.threadId!);
  const [message] = yield* server.messages(pair.writers[0]!.threadId!);
  for (const [, commit] of message!.matchAll(/`git merge --no-edit (\w+)`/g)) {
    yield* git(folder, "merge", "--no-edit", commit!);
  }
  yield* write(folder, file, text);
  return pair.writers[0]!.threadId!;
});
const after = (id: string, before: ReadonlyArray<string>) => codeJob(id, false, before);
const waitingBatch = (server: Server, ...jobs: ReadonlyArray<string>) =>
  untilGate(
    server,
    (data) =>
      data.batches.at(-1)?.status === "awaiting-yes" &&
      titles(data, "in-batch").join() === jobs.map((id) => `Job ${id}`).join(),
  ).pipe(Effect.map((data) => ({ data, batch: data.batches.at(-1)! })));

it.live("lets a job build on the same file of another that waits, or that is in by then", () =>
  run(
    Effect.gen(function* () {
      const made = yield* setupGate;
      const { world, server, cwd, git, maestro } = made;
      const plan = yield* server.maestro.propose(maestro, {
        jobs: [after("a", []), after("b", ["a"]), after("c", ["b"])],
      });
      assert.strictEqual(plan.status, "running");
      yield* endTurn(world, server, yield* buildOn(made, "a", "app.txt", "a\n"), "Did it");
      const first = yield* waitingBatch(server, "a");
      // The first one still waits for the yes.
      yield* endTurn(world, server, yield* buildOn(made, "b", "app.txt", "a\nb\n"), "Did it");
      const held = yield* untilGate(server, (data) => titles(data, "queued").length === 1);
      assert.include(held.changes[1]!, { files: 1, additions: 1, deletions: 0 });
      yield* server.gatekeeper.decide({ ...decision(first.batch), action: "merge" });
      const second = yield* waitingBatch(server, "b");
      yield* server.gatekeeper.decide({ ...decision(second.batch), action: "merge" });
      yield* untilGate(server, ({ deliveries }) => deliveries.length === 2);
      // Both are in, though this one was told of them before.
      yield* endTurn(world, server, yield* buildOn(made, "c", "app.txt", "a\nb\nc\n"), "Did it");
      const third = yield* waitingBatch(server, "c");
      yield* server.gatekeeper.decide({ ...decision(third.batch), action: "merge" });
      const { changes } = yield* untilGate(server, ({ deliveries }) => deliveries.length === 3);
      assert.deepStrictEqual(
        changes.map(({ returns }) => returns),
        [0, 0, 0],
      );
      assert.strictEqual(yield* git(cwd, "show", "main:app.txt"), "a\nb\nc");
    }),
  ),
);

it.live("never lets in what the person refused along with work that was built on it", () =>
  run(
    Effect.gen(function* () {
      const made = yield* setupGate;
      const { world, server, cwd, git, maestro } = made;
      yield* server.maestro.propose(maestro, {
        jobs: [after("x", []), after("a", []), after("b", ["a"])],
      });
      yield* endTurn(world, server, yield* buildOn(made, "x", "x.txt", "x\n"), "Did it");
      const first = yield* waitingBatch(server, "x");
      const author = yield* buildOn(made, "a", "a.txt", "a\n");
      yield* endTurn(world, server, author, "Did it");
      yield* endTurn(world, server, yield* buildOn(made, "b", "b.txt", "b\n"), "Did it");
      yield* untilGate(server, (data) => titles(data, "queued").length === 2);
      yield* server.gatekeeper.decide({ ...decision(first.batch), action: "merge" });
      const { batch } = yield* waitingBatch(server, "a", "b");
      yield* server.gatekeeper.decide({
        ...decision(batch),
        changeIds: [batch.changeIds[0]!],
        action: "return",
        comment: "Not like this",
      });
      const waits = yield* untilGate(server, (data) => titles(data, "returned").length === 1);
      assert.deepStrictEqual(titles(waits, "queued"), ["Job b"]);
      yield* endTurn(world, server, author, "I cannot", 2, "failed");
      const { changes } = yield* untilGate(server, (data) => titles(data, "blocked").length === 1);
      yield* server.gatekeeper.changeAction({ id: changes[1]!.id, action: "discard" });
      const last = yield* waitingBatch(server, "b");
      yield* server.gatekeeper.decide({ ...decision(last.batch), action: "merge" });
      yield* untilGate(server, ({ deliveries }) => deliveries.length === 2);
      assert.strictEqual(
        yield* git(cwd, "ls-tree", "--name-only", "main"),
        "app.txt\nb.txt\ncheck.cjs\nx.txt",
      );
    }),
  ),
);

it.live("keeps the work a change was built on when only that change fails its checks", () =>
  run(
    Effect.gen(function* () {
      const made = yield* setupGate;
      const { world, server, cwd, git, maestro } = made;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* server.maestro.propose(maestro, {
        jobs: [after("x", []), after("a", []), after("b", ["a"])],
      });
      yield* endTurn(world, server, yield* buildOn(made, "x", "x.txt", "x\n"), "Did it");
      const first = yield* waitingBatch(server, "x");
      yield* endTurn(world, server, yield* buildOn(made, "a", "a.txt", "a\n"), "Did it");
      const author = yield* buildOn(made, "b", "bad.txt", "b\n");
      yield* endTurn(world, server, author, "Did it");
      yield* untilGate(server, (data) => titles(data, "queued").length === 2);
      yield* server.gatekeeper.decide({ ...decision(first.batch), action: "merge" });

      const second = yield* waitingBatch(server, "a");
      assert.deepStrictEqual(titles(second.data, "returned"), ["Job b"]);
      yield* untilFollowed(world, author, 2);
      assert.notInclude((yield* server.messages(author)).at(-1)!, "git merge --no-edit");
      const folder = (yield* server.pairStore.read).pairs.find(({ jobId }) => jobId === "b")!
        .folders[0]!.path;
      yield* fileSystem.rename(`${folder}/bad.txt`, `${folder}/b.txt`);
      yield* endTurn(world, server, author, "Mended it", 2);
      yield* untilGate(server, (data) => titles(data, "queued")[0] === "Job b");
      yield* server.gatekeeper.decide({ ...decision(second.batch), action: "merge" });
      const last = yield* waitingBatch(server, "b");
      yield* server.gatekeeper.decide({ ...decision(last.batch), action: "merge" });
      yield* untilGate(server, ({ deliveries }) => deliveries.length === 3);
      assert.strictEqual(
        yield* git(cwd, "ls-tree", "--name-only", "main"),
        "a.txt\napp.txt\nb.txt\ncheck.cjs\nx.txt",
      );
    }),
  ),
);

/** Does what an author is told when work that theirs was built on has to go. */
const setApart = Effect.fnUntraced(function* (
  { server, git, write }: Pick<Made, "server" | "git" | "write">,
  thread: ThreadId,
  text: string,
) {
  const { pairs } = yield* server.pairStore.read;
  const pair = pairs.find(({ writers }) => writers[0]!.threadId === thread)!;
  const folder = pair.folders[0]!.path;
  const told = (yield* server.messages(thread)).at(-1)!;
  yield* git(folder, "add", "-A");
  yield* git(folder, "commit", "--quiet", "-m", "Mine");
  const commit = /`git merge --no-edit (\w+)`/.exec(told)![1]!;
  yield* git(folder, "merge", "--no-edit", commit).pipe(Effect.flip);
  yield* write(folder, "app.txt", text);
  yield* git(folder, "add", "-A");
  yield* git(folder, "commit", "--quiet", "-m", "Settled");
  return told;
});

it.live(
  "asks to take out refused work that clashes, and never lets it in under another title",
  () =>
    run(
      Effect.gen(function* () {
        const made = yield* setupGate;
        const { world, server, cwd, git, write, maestro } = made;
        yield* server.maestro.propose(maestro, { jobs: [after("a", []), after("b", ["a"])] });
        const first = yield* buildOn(made, "a", "app.txt", "refused\n");
        const { pairs } = yield* server.pairStore.read;
        yield* write(pairs.find(({ jobId }) => jobId === "a")!.folders[0]!.path, "a.txt", "a\n");
        yield* endTurn(world, server, first, "Did it");
        const { batch } = yield* waitingBatch(server, "a");
        const author = yield* buildOn(made, "b", "app.txt", "refused\nmine\n");
        yield* endTurn(world, server, author, "Did it");
        yield* untilGate(server, (data) => titles(data, "queued").length === 1);
        yield* server.gatekeeper.decide({ ...decision(batch), action: "discard" });
        yield* untilGate(server, (data) => data.changes[1]!.returns === 1);

        // A change that keeps the refused work comes back again. It is not taken for the author's own.
        yield* untilFollowed(world, author, 2);
        const folder = (yield* server.pairStore.read).pairs.find(({ jobId }) => jobId === "b")!
          .folders[0]!.path;
        yield* write(folder, "b.txt", "b\n");
        yield* endTurn(world, server, author, "Added a file", 2);
        yield* untilGate(server, (data) => data.changes[1]!.returns === 2);
        yield* untilFollowed(world, author, 3);
        const told = yield* setApart(made, author, "mine\n");
        assert.include(told, "The user refused this work");
        assert.include(told, "Job a");
        yield* endTurn(world, server, author, "Took it out", 3);
        const last = yield* waitingBatch(server, "b");
        assert.deepStrictEqual(last.data.changes[1]!.needs, []);
        yield* server.gatekeeper.decide({ ...decision(last.batch), action: "merge" });
        yield* untilGate(server, ({ deliveries }) => deliveries.length === 1);
        assert.strictEqual(yield* git(cwd, "show", "main:app.txt"), "mine");
        assert.strictEqual(
          yield* git(cwd, "ls-tree", "--name-only", "main"),
          "app.txt\nb.txt\ncheck.cjs",
        );
      }),
    ),
);

it.live("does not bring back what a corrected change dropped before it entered", () =>
  run(
    Effect.gen(function* () {
      const made = yield* setupGate;
      const { world, server, cwd, git, write, maestro } = made;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* server.maestro.propose(maestro, { jobs: [after("a", []), after("b", ["a"])] });
      const first = yield* buildOn(made, "a", "app.txt", "old\n");
      const folder = (yield* server.pairStore.read).pairs.find(({ jobId }) => jobId === "a")!
        .folders[0]!.path;
      yield* write(folder, "a.txt", "a\n");
      yield* endTurn(world, server, first, "Did it");
      const { batch } = yield* waitingBatch(server, "a");
      const author = yield* buildOn(made, "b", "app.txt", "old\nmine\n");
      yield* endTurn(world, server, author, "Did it");
      yield* untilGate(server, (data) => titles(data, "queued").length === 1);
      yield* server.gatekeeper.decide({
        ...decision(batch),
        action: "return",
        comment: "No a.txt",
      });
      yield* untilFollowed(world, first, 2);
      yield* fileSystem.remove(`${folder}/a.txt`);
      yield* write(folder, "app.txt", "new\n");
      yield* endTurn(world, server, first, "Dropped it", 2);
      const again = yield* waitingBatch(server, "a");
      yield* server.gatekeeper.decide({ ...decision(again.batch), action: "merge" });
      yield* untilGate(server, (data) => titles(data, "returned")[0] === "Job b");
      yield* untilFollowed(world, author, 2);
      assert.notInclude(yield* setApart(made, author, "new\nmine\n"), "The user refused");
      yield* endTurn(world, server, author, "Settled", 2);
      const last = yield* waitingBatch(server, "b");
      yield* server.gatekeeper.decide({ ...decision(last.batch), action: "merge" });
      yield* untilGate(server, ({ deliveries }) => deliveries.length === 2);
      assert.strictEqual(yield* git(cwd, "show", "main:app.txt"), "new\nmine");
      assert.strictEqual(yield* git(cwd, "ls-tree", "--name-only", "main"), "app.txt\ncheck.cjs");
    }),
  ),
);

it.live("asks an author to settle a clash only once the other change is in the branch", () =>
  run(
    Effect.gen(function* () {
      const made = yield* setupGate;
      const { world, server, cwd, git, write } = made;
      const files = { x: "x.txt", left: "app.txt", right: "app.txt" };
      const { jobs, finish } = yield* startJobs(made, files);
      yield* finish("x");
      const first = yield* waitingBatch(server, "x");
      for (const [index, id] of ["left", "right"].entries()) {
        yield* finish(id);
        yield* untilGate(server, (data) => titles(data, "queued").length === index + 1);
      }
      yield* server.gatekeeper.decide({ ...decision(first.batch), action: "merge" });
      const second = yield* waitingBatch(server, "left");
      assert.include(second.data.changes[2]!, { title: "Job right", status: "queued", returns: 0 });
      yield* server.gatekeeper.decide({ ...decision(second.batch), action: "merge" });
      yield* untilGate(server, (data) => titles(data, "returned")[0] === "Job right");

      const right = jobs.find(({ jobId }) => jobId === "right")!;
      const folder = right.folders[0]!.path;
      yield* git(folder, "commit", "--quiet", "-am", "Mine");
      yield* git(folder, "merge", "--no-edit", "main").pipe(Effect.flip);
      yield* write(folder, "app.txt", "left\nright\n");
      yield* git(folder, "commit", "--quiet", "-am", "Both");
      yield* endTurn(world, server, right.writers[0]!.threadId!, "Settled", 2);
      const third = yield* waitingBatch(server, "right");
      yield* server.gatekeeper.decide({ ...decision(third.batch), action: "merge" });
      yield* untilGate(server, ({ deliveries }) => deliveries.length === 3);
      assert.strictEqual(yield* git(cwd, "show", "main:app.txt"), "left\nright");
    }),
  ),
);

it.live("holds a change that only fails beside another, and tells the person of lost work", () =>
  run(
    Effect.gen(function* () {
      const made = yield* setupGate;
      const { server } = made;
      const { jobs, finish } = yield* startJobs(made, {
        x: "x.txt",
        one: "one.txt",
        two: "two.txt",
      });
      yield* finish("x");
      const first = yield* waitingBatch(server, "x");
      yield* finish("one");
      yield* untilGate(server, (data) => titles(data, "queued").length === 1);
      yield* finish("two");
      yield* untilGate(server, (data) => titles(data, "queued").length === 2);
      yield* server.gatekeeper.decide({ ...decision(first.batch), action: "merge" });
      const second = yield* waitingBatch(server, "one");
      assert.include(second.data.changes[2]!, { title: "Job two", status: "queued", returns: 0 });
      yield* server.gatekeeper.decide({ ...decision(second.batch), action: "merge" });
      yield* untilGate(server, (data) => titles(data, "returned")[0] === "Job two");

      const { projectId, writers } = jobs[0]!;
      const { person, threadId, additions, deletions, files } = writers[0]!;
      yield* server.gatekeeper.enqueue({
        projectId,
        title: "Lost",
        person,
        threadId: threadId!,
        additions,
        deletions,
        files,
        id: GatekeeperChangeId.make("lost"),
        folder: `${made.cwd}-gone`,
        commit: first.batch.commit!,
      });
      const { changes } = yield* server.gatekeeperStore.read;
      assert.include(changes.at(-1), { title: "Lost", status: "blocked", reason: "not-taken" });
    }),
  ),
);
