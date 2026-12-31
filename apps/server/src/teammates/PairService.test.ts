import { assert, it } from "@effect/vitest";
import type { MaestroPair, PairDefect, PairVote } from "@t3tools/contracts/maestroPair";
import type { TeammateRequestPerson } from "@t3tools/contracts/teammateRequest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";

import {
  codeJob,
  endTurn,
  type Server,
  setupCode,
  TEAM,
  untilFollowed,
  untilPair,
  untilPhase,
} from "../../testkit/FactoryHarness.ts";
import { boot, run, type World } from "../../testkit/TeammateHarness.ts";
import { roundOutcome } from "./pair.logic.ts";
import * as PairStore from "./PairStore.ts";
import type { StoredPair } from "./PairStore.ts";

const person = {
  teammateId: "x",
  name: "X",
  face: "smile",
  color: "blue",
} as TeammateRequestPerson;
const defect = (version: 1 | 2, severity: PairDefect["severity"]): PairDefect => ({
  version,
  file: "app.txt",
  line: 1,
  severity,
  text: "Wrong",
});
const vote = (preferred: 1 | 2 | null, ...defects: ReadonlyArray<PairDefect>): PairVote => ({
  preferred,
  letterA: 1,
  reason: "Because",
  defects,
});
const reviewed = (
  round: number,
  votes: ReadonlyArray<PairVote | null>,
  finished: ReadonlyArray<1 | 2> = [1, 2],
): Pick<MaestroPair, "round" | "writers" | "reviewers"> => ({
  round,
  writers: ([1, 2] as const).map((version) => ({
    version,
    person,
    threadId: null,
    state: "done",
    commit: finished.includes(version) ? "abc" : null,
    files: 1,
    additions: 1,
    deletions: 0,
    checks: [],
    result: null,
    error: null,
  })),
  reviewers: votes.map((one) => ({
    person,
    threadId: null,
    state: "done",
    vote: one,
    error: null,
  })),
});

it("decides a round from the votes that arrived, and asks the person for the rest", () => {
  const [light, serious] = [defect(1, "light"), defect(1, "serious")];
  const cases: ReadonlyArray<readonly [Parameters<typeof reviewed>, object]> = [
    [[1, [vote(1), vote(1)]], { next: "chosen", version: 1, by: "reviewers" }],
    // What is wrong with the version nobody wants changes nothing.
    [[1, [vote(2, serious), vote(2)]], { next: "chosen", version: 2, by: "reviewers" }],
    [[1, [vote(1, light), vote(1, serious)]], { next: "fixing", version: 1 }],
    [[2, [vote(1, light), vote(1)]], { next: "chosen", version: 1 }],
    [[2, [vote(1, serious), vote(1)]], { next: "needs-person", question: "serious-defect" }],
    [
      [1, [vote(1), vote(2, defect(1, "light"))]],
      { next: "needs-person", question: "disagreement" },
    ],
    // Nothing is wrong with either, so it is no question for the person.
    [[1, [vote(2), vote(1)]], { next: "chosen", version: 1, by: "reviewers" }],
    [[1, [vote(2), null]], { next: "chosen", version: 2 }],
    [[1, [null, null]], { next: "needs-person", question: "no-review" }],
    [[1, [vote(null), vote(null)], [2]], { next: "chosen", version: 2, by: "only" }],
    [[1, [vote(null, defect(2, "serious")), vote(null)], [2]], { next: "fixing", version: 2 }],
  ];
  for (const [input, expected] of cases) {
    assert.deepInclude(roundOutcome(reviewed(...input)), expected);
  }
});

/** Both write something, and the pair goes on to its review. */
const writeBoth = Effect.fnUntraced(function* (
  world: World,
  server: Server,
  write: (
    folder: string,
    file: string,
    text: string,
  ) => Effect.Effect<void, PlatformError.PlatformError>,
) {
  const pair = yield* untilPhase(server, "writing");
  for (const { version, threadId } of pair.writers) {
    const folder = pair.folders.find((entry) => entry.version === version)!.path;
    yield* write(folder, "app.txt", `version ${version}\n`).pipe(Effect.orDie);
    yield* endTurn(world, server, threadId!, `I, version ${version}, did it`);
  }
  return yield* untilPhase(server, "reviewing");
});

/** Hands in a review that prefers a version, whatever letter this reviewer knows it by. */
const prefer = (
  server: Server,
  pair: StoredPair,
  index: number,
  version: 1 | 2,
  severity?: PairDefect["severity"],
) => {
  const { threadId, letterA } = pair.reviews[index]!;
  const letter = letterA === version ? ("A" as const) : ("B" as const);
  return server.pairs.submitReview(threadId, {
    preferred: letter,
    reason: `${letter} is clearer`,
    defects:
      severity === undefined
        ? []
        : [{ version: letter, file: `${letter}/app.txt`, line: 1, severity, text: "Loses data" }],
  });
};

it.live(
  "keeps two authors and their reviewers from each other, and goes on with what both chose",
  () =>
    run(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { world, server, cwd, git, write, maestro } = yield* setupCode();
        const plan = yield* server.maestro.propose(maestro, { jobs: [codeJob("a", true)] });
        // Two always wait for the yes, even under "never".
        assert.strictEqual(plan.status, "pending");
        assert.deepStrictEqual((yield* server.pairStore.read).pairs, []);
        yield* server.maestro.decidePlan({ id: plan.id, action: "start" });

        const pair = yield* writeBoth(world, server, write);
        const [first, second] = pair.writers.map(({ threadId }) => threadId!);
        const [toFirst, toSecond] = [
          yield* server.messages(first!),
          yield* server.messages(second!),
        ];
        const [oneFolder, twoFolder] = pair.folders;
        assert.strictEqual(
          toFirst[0]!.replaceAll(oneFolder!.branch, "BRANCH"),
          toSecond[0]!.replaceAll(twoFolder!.branch, "BRANCH"),
        );
        const bases = yield* Effect.forEach(pair.folders, (folder) =>
          git(folder.path, "merge-base", "HEAD", "main"),
        );
        assert.deepStrictEqual(bases, [pair.baseCommit, pair.baseCommit]);

        // Nothing a reviewer can read in its folder or its message leads to an author.
        const hidden = [
          ...TEAM.map(([, name]) => name),
          "Real Person",
          "real@example.invalid",
          cwd,
          ...pair.folders.flatMap((folder) => [
            folder.path,
            path.basename(folder.path),
            folder.branch,
          ]),
          ...pair.writers.flatMap((writer) => [writer.threadId!, writer.commit!]),
          "gpt-5.5",
          "version 1, did it",
        ];
        for (const [index, review] of pair.reviews.entries()) {
          yield* untilFollowed(world, review.threadId);
          const [message] = yield* server.messages(review.threadId);
          const shell = (yield* server.threads.getThreadShell(review.threadId))!;
          assert.strictEqual(shell.worktreePath, review.folder);
          const files = yield* fileSystem.readDirectory(review.folder);
          assert.includeMembers(files, ["A", "B", "base", "A.diff", "B.diff"]);
          const texts = yield* Effect.forEach(["A.diff", "B.diff", "A.checks.txt"], (file) =>
            fileSystem.readFileString(path.join(review.folder, file)),
          );
          const log = yield* git(review.folder, "log", "--all", "--format=%an %ae %cn %s %D");
          const seen = [message!, review.folder, shell.title, log, ...texts].join("\n");
          const own = TEAM[index + 2]![1];
          for (const text of hidden) {
            if (text !== own) assert.notInclude(seen, text);
          }
          assert.strictEqual(
            yield* fileSystem.readFileString(path.join(review.folder, "A", "app.txt")),
            `version ${review.letterA}\n`,
          );
        }
        assert.strictEqual(
          PairStore.blindRoleOf(yield* server.pairStore.read, pair.reviews[0]!.threadId),
          "reviewer",
        );

        // Only the conversation that was given the review can answer, once, about files that exist.
        const draft = { preferred: "A" as const, reason: "Better", defects: [] };
        for (const caller of [first!, maestro]) {
          const refused = yield* server.pairs.submitReview(caller, draft).pipe(Effect.flip);
          assert.strictEqual(refused.reason, "not-allowed");
        }
        const missing = yield* server.pairs
          .submitReview(pair.reviews[0]!.threadId, {
            ...draft,
            defects: [{ version: "A", file: "nope.txt", severity: "light", text: "?" }],
          })
          .pipe(Effect.flip);
        assert.strictEqual(missing.reason, "invalid");
        yield* prefer(server, pair, 0, 2);
        assert.strictEqual(
          (yield* prefer(server, pair, 0, 1).pipe(Effect.flip)).reason,
          "not-allowed",
        );
        yield* prefer(server, pair, 1, 2);
        for (const { threadId } of pair.reviews) yield* endTurn(world, server, threadId, "Done");

        const chosen = yield* untilPhase(server, "chosen");
        assert.include(chosen, { chosen: 2, chosenBy: "reviewers" });
        const done = yield* server.untilPlanDone(plan.id);
        assert.include(done.jobs[0], { status: "done", threadId: second!, mode: "pair" });
        assert.strictEqual(done.jobs[0]!.result, "I, version 2, did it");
        assert.strictEqual(done.jobs[0]!.person.name, "Zuleica");
        // The other version stays until the person throws it away, and the chosen one cannot be.
        assert.isTrue(yield* fileSystem.exists(oneFolder!.path));
        yield* server.pairs.discard({ id: pair.id, version: 2 }).pipe(Effect.flip);
        yield* server.pairs.discard({ id: pair.id, version: 1 });
        assert.isFalse(yield* fileSystem.exists(oneFolder!.path));
        assert.strictEqual(yield* git(cwd, "status", "--porcelain"), "");
      }),
    ),
);

it.live("sends a defect to its author alone, and leaves a second serious one to the person", () =>
  run(
    Effect.gen(function* () {
      const { world, server, write, maestro } = yield* setupCode();
      const plan = yield* server.maestro.propose(maestro, { jobs: [codeJob("a", true)] });
      yield* server.maestro.decidePlan({ id: plan.id, action: "start" });
      const pair = yield* writeBoth(world, server, write);
      yield* prefer(server, pair, 0, 1, "serious");
      yield* prefer(server, pair, 1, 1);
      for (const { threadId } of pair.reviews) yield* endTurn(world, server, threadId, "Done");

      yield* untilPhase(server, "fixing", 2);
      const [author, other] = pair.writers.map(({ threadId }) => threadId!);
      yield* write(pair.folders[0]!.path, "app.txt", "version 1 again\n");
      yield* endTurn(world, server, author!, "Fixed", 2);
      const again = yield* untilPhase(server, "reviewing", 2);
      const fix = (yield* server.messages(author!))[1]!;
      assert.include(fix, "app.txt:1: Loses data");
      for (const [, name] of TEAM) assert.notInclude(fix, name);
      assert.lengthOf(yield* server.messages(other!), 1);

      yield* prefer(server, again, 0, 1, "serious");
      yield* prefer(server, again, 1, 1);
      for (const { threadId } of again.reviews) yield* endTurn(world, server, threadId, "Done");
      const waits = yield* untilPhase(server, "needs-person", 2);
      assert.strictEqual(waits.question, "serious-defect");
      yield* server.untilJob(plan.id, "a", "needs-you");

      yield* server.pairs.decide({ id: pair.id, version: 2 });
      const refused = yield* server.pairs.decide({ id: pair.id, version: 1 }).pipe(Effect.flip);
      assert.strictEqual(refused.reason, "stale");
      yield* server.untilJob(plan.id, "a", "done");
      assert.include(yield* untilPhase(server, "chosen", 2), { chosen: 2, chosenBy: "person" });
    }),
  ),
);

it.live("says that a version was not corrected, never that its defect is serious", () =>
  run(
    Effect.gen(function* () {
      const { world, server, write, maestro } = yield* setupCode();
      const plan = yield* server.maestro.propose(maestro, { jobs: [codeJob("a", true)] });
      yield* server.maestro.decidePlan({ id: plan.id, action: "start" });
      const pair = yield* writeBoth(world, server, write);
      yield* prefer(server, pair, 0, 1, "light");
      yield* prefer(server, pair, 1, 1);
      for (const { threadId } of pair.reviews) yield* endTurn(world, server, threadId, "Done");
      yield* untilPhase(server, "fixing", 2);
      yield* endTurn(world, server, pair.writers[0]!.threadId!, "Limit reached", 2, "failed");
      const waits = yield* untilPhase(server, "needs-person", 2);
      assert.strictEqual(waits.question, "not-corrected");
      yield* server.pairs.decide({ id: pair.id, version: 1 });
      yield* server.untilJob(plan.id, "a", "done");
    }),
  ),
);

it.live("goes on after a restart in each phase, and never sends the same twice", () =>
  run(
    Effect.gen(function* () {
      const first = yield* setupCode();
      const { world, write, maestro } = first;
      const plan = yield* first.server.maestro.propose(maestro, { jobs: [codeJob("a", true)] });
      yield* first.server.maestro.decidePlan({ id: plan.id, action: "start" });
      const started = yield* untilPhase(first.server, "writing");
      yield* write(started.folders[0]!.path, "app.txt", "version 1\n");
      yield* endTurn(world, first.server, started.writers[0]!.threadId!, "One");
      yield* untilPair(first.server, (pair) => pair.writers[0]!.state === "done");
      yield* first.server.crash;

      const second = yield* boot(world);
      yield* write(started.folders[1]!.path, "app.txt", "version 2\n");
      yield* endTurn(world, second, started.writers[1]!.threadId!, "Two");
      const reviewing = yield* untilPhase(second, "reviewing");
      yield* prefer(second, reviewing, 0, 1);
      yield* endTurn(world, second, reviewing.reviews[0]!.threadId, "Done");
      yield* untilPair(second, (pair) => pair.reviewers[0]!.state === "done");
      yield* second.crash;

      const third = yield* boot(world);
      const resumed = yield* untilPhase(third, "reviewing");
      assert.deepStrictEqual(resumed.reviews, reviewing.reviews);
      yield* prefer(third, resumed, 1, 1);
      yield* endTurn(world, third, resumed.reviews[1]!.threadId, "Done");
      yield* third.untilPlanDone(plan.id);
      for (const { threadId } of [...started.writers, ...reviewing.reviews]) {
        assert.lengthOf(yield* third.messages(threadId!), 1);
      }
    }),
  ),
);

it.live("goes on with who is left, says who failed, and stops all of it with the plan", () =>
  run(
    Effect.gen(function* () {
      const { world, server, write, maestro } = yield* setupCode();
      const plan = yield* server.maestro.propose(maestro, {
        jobs: [codeJob("a", true), codeJob("b", true)],
      });
      yield* server.maestro.decidePlan({ id: plan.id, action: "start" });
      const pair = yield* untilPair(
        server,
        ({ jobId, phase }) => jobId === "a" && phase === "writing",
      );
      yield* endTurn(world, server, pair.writers[0]!.threadId!, "Limit reached", 1, "failed");
      yield* write(pair.folders[1]!.path, "app.txt", "version 2\n");
      yield* endTurn(world, server, pair.writers[1]!.threadId!, "Did it");
      const alone = yield* untilPair(
        server,
        ({ jobId, phase }) => jobId === "a" && phase === "reviewing",
      );
      assert.deepStrictEqual(alone.reviews[0]!.letters, ["A"]);
      yield* server.pairs.submitReview(alone.reviews[0]!.threadId, {
        preferred: null,
        reason: "Fine",
        defects: [],
      });
      yield* endTurn(world, server, alone.reviews[0]!.threadId, "Done");
      // The other one forgets the tool, is reminded once, and then no longer counts.
      yield* endTurn(world, server, alone.reviews[1]!.threadId, "Looks good");
      yield* endTurn(world, server, alone.reviews[1]!.threadId, "Still good", 2);
      const chosen = yield* untilPair(server, ({ phase }) => phase === "chosen");
      assert.include(chosen, { chosen: 2, chosenBy: "only" });
      assert.isNotNull(chosen.reviewers[1]!.error);

      const other = yield* untilPair(
        server,
        ({ jobId, phase }) => jobId === "b" && phase === "writing",
      );
      yield* server.maestro.decidePlan({ id: plan.id, action: "stop" });
      yield* untilPair(server, ({ jobId, phase }) => jobId === "b" && phase === "stopped");
      assert.lengthOf(world.stopped, 2);
      const fileSystem = yield* FileSystem.FileSystem;
      for (const folder of other.folders) assert.isTrue(yield* fileSystem.exists(folder.path));
    }),
  ),
);

it.live(
  "lets the person choose one or two before the start, and says when someone is missing",
  () =>
    run(
      Effect.gen(function* () {
        const { server, maestro, hire } = yield* setupCode(TEAM.slice(0, 3));
        const short = yield* server.maestro.propose(maestro, { jobs: [codeJob("a", true)] });
        assert.include(short.jobs[0], { modeReason: "Everyone signs in with it" });
        assert.notProperty(short.jobs[0], "mode");

        yield* hire("reviewer-2", "Berenice");
        const plan = yield* server.maestro.propose(maestro, {
          jobs: [codeJob("a", true), codeJob("b", false, ["a"])],
        });
        yield* server.maestro.setJobMode({ planId: plan.id, jobId: "a", mode: "single" });
        yield* server.maestro.setJobMode({ planId: plan.id, jobId: "b", mode: "pair" });
        const { jobs } = (yield* server.maestroStore.read).plans.find(({ id }) => id === plan.id)!;
        assert.deepStrictEqual(
          jobs.map(({ mode }) => mode),
          [undefined, "pair"],
        );
        yield* server.maestro.decidePlan({ id: plan.id, action: "start" });
        const late = yield* server.maestro
          .setJobMode({ planId: plan.id, jobId: "a", mode: "pair" })
          .pipe(Effect.result);
        assert.isTrue(Result.isFailure(late));
      }),
    ),
);
