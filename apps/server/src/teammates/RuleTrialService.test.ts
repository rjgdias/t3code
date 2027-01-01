import { assert, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type RuleTrialActInput, RuleTrialId } from "@t3tools/contracts/ruleTrial";
import { TeammateId } from "@t3tools/contracts/teammate";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import {
  codeProjectId,
  endTurn,
  type Server,
  setupCode,
  untilFollowed,
  untilPair,
} from "../../testkit/FactoryHarness.ts";
import { boot, run, type World } from "../../testkit/TeammateHarness.ts";
import { CONTINUE_PROMPT } from "../orchestration-v2/RestartContinuation.ts";
import * as PairStore from "./PairStore.ts";
import type { StoredRuleTrial } from "./RuleTrialStore.ts";

const id = RuleTrialId.make("trial");
const RULE = "Say what failed";

const started = (...tasks: ReadonlyArray<string>): RuleTrialActInput => ({
  action: "start",
  id,
  projectId: codeProjectId,
  rule: { origin: "new", text: RULE },
  tasks: tasks.map((text) => ({ source: "written", text })),
});

const untilTrial = (server: Server, status: StoredRuleTrial["status"]) =>
  server.trialStore.changes.pipe(
    Stream.map(({ data }) => data.ruleTrials.find((trial) => trial.id === id)),
    Stream.filter((trial) => trial?.status === status),
    Stream.runHead,
    Effect.map((trial) => Option.getOrThrow(trial)!),
  );
const pairOf = (server: Server, task: number, phase: string) =>
  untilPair(server, (pair) => pair.id === `trial:${id}:${task}` && pair.phase === phase);

/** Both versions are written, and both reviewers prefer the one named. */
const playTask = Effect.fnUntraced(function* (
  world: World,
  server: Server,
  task: number,
  prefers: 1 | 2,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const writing = yield* pairOf(server, task, "writing");
  for (const { version, threadId } of writing.writers) {
    const folder = writing.folders.find((entry) => entry.version === version)!.path;
    yield* fileSystem.writeFileString(path.join(folder, "app.txt"), `${task}.${version}\n`);
    yield* endTurn(world, server, threadId!, "Did it");
  }
  const reviewing = yield* pairOf(server, task, "reviewing");
  for (const { threadId, letterA } of reviewing.reviews) {
    yield* untilFollowed(world, threadId);
    yield* server.pairs.submitReview(threadId, {
      preferred: letterA === prefers ? "A" : "B",
      reason: "Clearer",
      defects: [],
    });
    yield* endTurn(world, server, threadId, "Done");
  }
  return reviewing;
});

it.live("tries a rule without telling anyone, and writes it only once the user keeps it", () =>
  run(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { world, server, cwd, git } = yield* setupCode();
      const head = yield* git(cwd, "rev-parse", "main");
      yield* server.trials.act(started("Write the list", "Write the form"));
      // The same click twice, and another trial meanwhile.
      yield* server.trials.act(started("Write the list", "Write the form"));
      const busy = yield* server.trials
        .act({ ...started("Other"), id: RuleTrialId.make("other") } as RuleTrialActInput)
        .pipe(Effect.flip);
      assert.strictEqual(busy.reason, "not-allowed");

      const first = yield* playTask(world, server, 1, 1);
      const pairs = yield* server.pairStore.read;
      const [withRule, without] = first.writers.map(({ threadId }) =>
        PairStore.trialRulesOf(pairs, threadId!),
      );
      assert.include(withRule!, RULE);
      assert.notInclude(without!, RULE);
      for (const { threadId } of [...first.writers, ...first.reviews]) {
        const seen = (yield* server.messages(threadId!)).join("\n");
        assert.notInclude(seen, RULE);
        assert.notMatch(seen, /\brule\b|trial/i);
      }
      // Reviewers judge by what both versions were given.
      assert.notInclude(PairStore.trialRulesOf(pairs, first.reviews[0]!.threadId) ?? "", RULE);

      yield* playTask(world, server, 2, 1);
      const ready = yield* untilTrial(server, "ready");
      assert.strictEqual(ready.result, "won");
      assert.deepStrictEqual(
        ready.tasks.map(({ outcome }) => outcome),
        ["with", "with"],
      );
      const { diff } = yield* server.trials.readDiff({
        kind: "trial",
        trialId: id,
        taskId: "1",
        view: "between",
      });
      assert.include(diff, "-1.2\n+1.1");
      assert.isNull((yield* server.rulesText.principles(codeProjectId)).contents);

      yield* server.trials.decide({ id, choice: "keep" });
      // An answer that was lost is given again.
      yield* server.trials.decide({ id, choice: "keep" });
      assert.include((yield* server.rulesText.principles(codeProjectId)).contents, `- ${RULE}`);
      assert.deepStrictEqual((yield* server.pairStore.read).pairs, []);
      assert.includeMembers(
        world.released,
        first.writers.map(({ threadId }) => threadId!),
      );
      for (const { path } of first.folders) assert.isFalse(yield* fileSystem.exists(path));
      const { changes, batches } = yield* server.gatekeeperStore.read;
      assert.deepStrictEqual([changes, batches], [[], []]);
      assert.strictEqual(yield* git(cwd, "rev-parse", "main"), head);
      assert.strictEqual(yield* git(cwd, "status", "--porcelain"), "");
    }),
  ),
);

it.live("takes out a rule that lost, and not from a note that changed in the meantime", () =>
  run(
    Effect.gen(function* () {
      const { world, server } = yield* setupCode();
      yield* server.rulesText.writePrinciples({
        projectId: codeProjectId,
        contents: `# Principles\n\n- Keep it small\n- ${RULE}\n`,
        revision: null,
      });
      const rule = { origin: "active", text: RULE } as const;
      const options = yield* server.trials.options({ projectId: codeProjectId, rule });
      assert.deepInclude(options, {
        blocked: null,
        rules: ["Keep it small", RULE],
        warnings: ["full-access"],
        missingRoles: [],
      });
      // The one without the rule would read it in its task.
      const repeated = yield* server.trials
        .act({ ...started(`Write the list. ${RULE}!`), rule } as RuleTrialActInput)
        .pipe(Effect.flip);
      assert.strictEqual(repeated.reason, "invalid");
      yield* server.trials.act({ ...started("Write the list"), rule } as RuleTrialActInput);
      yield* playTask(world, server, 1, 2);
      assert.strictEqual((yield* untilTrial(server, "ready")).result, "lost");

      const note = yield* server.rulesText.principles(codeProjectId);
      const edit = (contents: string, revision: string | null) =>
        server.rulesText.writePrinciples({ projectId: codeProjectId, contents, revision });
      yield* edit(`${note.contents}- One more\n`, note.revision);
      const stale = yield* server.trials.decide({ id, choice: "discard" }).pipe(Effect.flip);
      assert.strictEqual(stale.reason, "stale");
      const changed = yield* server.rulesText.principles(codeProjectId);
      assert.include(changed.contents, RULE);
      assert.isTrue((yield* untilTrial(server, "ready")).noteChanged);

      yield* edit(note.contents!, changed.revision);
      yield* server.trials.decide({ id, choice: "discard" });
      const { contents } = yield* server.rulesText.principles(codeProjectId);
      assert.include(contents, "- Keep it small");
      assert.notInclude(contents, RULE);
    }),
  ),
);

it.live("goes on after a restart without sending twice, and names no winner when one fails", () =>
  run(
    Effect.gen(function* () {
      const { world, server } = yield* setupCode();
      yield* server.trials.act(started("Write the list", "Write the form"));
      const writing = yield* pairOf(server, 1, "writing");
      for (const { threadId } of writing.writers) yield* untilFollowed(world, threadId!);
      yield* server.crash;
      const next = yield* boot(world);
      for (const { threadId } of writing.writers) {
        assert.lengthOf(yield* next.messages(threadId!), 1);
      }
      yield* endTurn(world, next, writing.writers[0]!.threadId!, "", 1, "failed");
      yield* endTurn(world, next, writing.writers[1]!.threadId!, "Did it");
      const failed = yield* untilTrial(next, "failed");
      assert.isNull(failed.result);
      assert.strictEqual(failed.tasks[1]!.outcome, null);
      const kept = yield* next.trials.decide({ id, choice: "keep" }).pipe(Effect.flip);
      assert.strictEqual(kept.reason, "stale");
      yield* next.trials.decide({ id, choice: "close" });
      assert.isNull((yield* next.rulesText.principles(codeProjectId)).contents);
      assert.deepStrictEqual((yield* next.pairStore.read).pairs, []);
    }),
  ),
);

it.live("reaches its result over restarts that cut the writers and then the reviewers", () =>
  run(
    Effect.gen(function* () {
      const { world, server } = yield* setupCode();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      /** Ends the server under these turns and starts the next one. */
      const restart = Effect.fnUntraced(function* (current: Server, ids: ReadonlyArray<ThreadId>) {
        const runs = yield* Effect.forEach(ids, (threadId) => untilFollowed(world, threadId));
        yield* current.crash;
        const next = yield* boot(world);
        yield* Effect.forEach(runs, next.cutTurn);
        return next;
      });
      yield* server.trials.act(started("Write the list"));
      const { writers, folders } = yield* pairOf(server, 1, "writing");
      const writing = writers.map(({ threadId }) => threadId!);
      const second = yield* restart(server, writing);
      for (const { version, path: folder } of folders) {
        yield* fileSystem.writeFileString(path.join(folder, "app.txt"), `${version}\n`);
      }
      for (const threadId of writing) yield* endTurn(world, second, threadId, "Did it", 2);

      const { reviews } = yield* pairOf(second, 1, "reviewing");
      const reviewing = reviews.map(({ threadId }) => threadId);
      const third = yield* restart(second, reviewing);
      for (const { threadId, letterA } of reviews) {
        yield* untilFollowed(world, threadId, 2);
        yield* third.pairs.submitReview(threadId, {
          preferred: letterA === 1 ? "A" : "B",
          reason: "Clearer",
          defects: [],
        });
        yield* endTurn(world, third, threadId, "Done", 2);
      }
      assert.strictEqual((yield* untilTrial(third, "ready")).result, "won");
      for (const threadId of [...writing, ...reviewing]) {
        const [task, goOn, ...more] = yield* third.messages(threadId);
        assert.notStrictEqual(task, CONTINUE_PROMPT);
        assert.deepStrictEqual([goOn, more], [CONTINUE_PROMPT, []]);
      }
    }),
  ),
);

it.live("lets a teammate only suggest, and holds back the note's own answer during a trial", () =>
  run(
    Effect.gen(function* () {
      const { server } = yield* setupCode();
      const teammate = yield* server.teammateStore.list.pipe(
        Effect.map((all) => all.find((one) => one.id === TeammateId.make("programmer"))!),
      );
      const caller = teammate.mainThreadId;
      const suggestion = yield* server.rulesText.suggest({
        projectId: codeProjectId,
        kind: "principles",
        contents: `# Principles\n\n- ${RULE}\n`,
        reason: "It helps",
        source: { kind: "work" },
        threadId: caller,
        threadTitle: "Work",
      });
      yield* server.trials.suggest(caller, {
        rule: RULE,
        reason: "To be sure",
        suggestionId: suggestion.id,
      });
      const [waiting] = (yield* server.trialStore.read).ruleTrials;
      assert.include(waiting, { status: "suggested", origin: "suggestion" });
      assert.deepStrictEqual((yield* server.pairStore.read).pairs, []);
      yield* server.trials.assertNotOnTrial(suggestion.id);

      const input = {
        ...started("Write the list"),
        id: waiting!.id,
        rule: { origin: "suggestion", suggestionId: suggestion.id },
      } as RuleTrialActInput;
      yield* server.trials.act(input);
      yield* server.trials.assertNotOnTrial(suggestion.id).pipe(Effect.flip);
      yield* server.trials.act({ action: "stop", id: waiting!.id });
      const stopped = (yield* server.trialStore.read).ruleTrials[0]!;
      assert.include(stopped, { status: "stopped", result: null });
      assert.deepStrictEqual((yield* server.pairStore.read).pairs, []);
      // Ended without a change, so it waits with the notes as before.
      yield* server.trials.assertNotOnTrial(suggestion.id);
      assert.lengthOf((yield* server.brain.suggestions).suggestions, 1);
    }),
  ),
);
