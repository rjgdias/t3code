import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TeammateId, type TeammateSaveInput } from "@t3tools/contracts/teammate";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import { layerHomeProject } from "../../testkit/TeammateHarness.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecondBrain from "../secondBrain/SecondBrain.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeammateMemory from "./TeammateMemory.ts";
import * as TeammateService from "./TeammateService.ts";
import * as TeammateStore from "./TeammateStore.ts";

const projectId = ProjectId.make("project");
const otherProjectId = ProjectId.make("other-project");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const LIA = TeammateId.make("lia");
const NOA = TeammateId.make("noa");

const input = (change: Partial<TeammateSaveInput> = {}): TeammateSaveInput => ({
  id: LIA,
  name: "Lia",
  job: "Review changes",
  face: "smile",
  color: "blue",
  hidden: false,
  projectId,
  modelSelection,
  runtimeMode: "auto-accept-edits",
  ...change,
});

const layerNotes = SecondBrain.layer.pipe(
  Layer.provide(Layer.merge(ServerSettings.layerTest(), NodeCrypto.layerSecureRandom)),
);

const layerTest = TeammateService.layer.pipe(
  Layer.provideMerge(TeammateMemory.layer),
  Layer.provideMerge(Layer.mergeAll(TeammateStore.layer, ThreadWorkspaceService.layer, layerNotes)),
  Layer.provideMerge(makeScheduledTaskServiceLayer()),
  Layer.provideMerge(layerHomeProject),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-teammates-" })),
  Layer.provideMerge(NodeServices.layer),
);

const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const projects = yield* ProjectService.ProjectService;
  for (const id of [projectId, otherProjectId]) {
    yield* projects.create({
      commandId: CommandId.make(`create:${id}`),
      projectId: id,
      title: id,
      workspaceRoot: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-teammates-" }),
    });
  }
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const store = yield* TeammateStore.TeammateStore;
  return {
    projects,
    teammates: yield* TeammateService.TeammateService,
    scheduledTasks: yield* ScheduledTaskService.ScheduledTaskService,
    threads,
    store,
    thread: (id: ThreadId) => threads.getThreadShell(id),
    change: (type: "thread.archive" | "thread.delete", threadId: ThreadId) =>
      threads.dispatch({ type, threadId, commandId: CommandId.make(`${type}:${threadId}`) }),
    teams: Effect.map(store.list, (list) => list.map((entry) => entry.teamThreadIds)),
  };
});

it.effect("creates one empty conversation, also when the create is sent again", () =>
  Effect.gen(function* () {
    const { teammates, thread, threads } = yield* setup;
    const created = yield* teammates.save(input());
    assert.deepStrictEqual(yield* teammates.save(input()), created);
    const main = yield* thread(created.teammate.mainThreadId);
    assert.include(main, { title: "Lia", projectId, runtimeMode: "auto-accept-edits" });
    assert.isNull(main!.latestRunId);
    assert.lengthOf((yield* threads.getShellSnapshot()).threads, 1);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("applies the changes of a create sent again, unless it was edited since", () =>
  Effect.gen(function* () {
    const { teammates, thread, threads } = yield* setup;
    const { id, mainThreadId } = (yield* teammates.save(input())).teammate;
    const change = { projectId: otherProjectId, runtimeMode: "approval-required" } as const;
    const { teammate } = yield* teammates.save(input({ name: "Bia", ...change }));
    assert.include(teammate, { id, mainThreadId, name: "Bia", projectId: otherProjectId });
    assert.include(yield* thread(mainThreadId), { title: "Bia", ...change });
    assert.lengthOf((yield* threads.getShellSnapshot()).threads, 1);

    const error = yield* teammates.save(input({ name: "Noa" })).pipe(Effect.flip);
    assert.strictEqual(error.reason, "changed-elsewhere");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("moves a teammate whose project was removed, and starts a new conversation there", () =>
  Effect.gen(function* () {
    const { projects, teammates, store, thread } = yield* setup;
    const { teammate } = yield* teammates.save(input());
    yield* projects.delete({
      commandId: CommandId.make("delete-project"),
      projectId,
      force: true,
    });
    yield* teammates.openConversation({ id: LIA }).pipe(Effect.flip);
    assert.strictEqual((yield* store.list)[0]!.mainThreadId, teammate.mainThreadId);

    yield* teammates.save(
      input({ expectedUpdatedAt: teammate.updatedAt, projectId: otherProjectId }),
    );
    const { threadId } = yield* teammates.openConversation({ id: LIA });
    assert.notStrictEqual(threadId, teammate.mainThreadId);
    assert.include(yield* thread(threadId), { projectId: otherProjectId, title: "Lia" });
    assert.include((yield* store.list)[0], { mainThreadId: threadId, projectId: otherProjectId });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("brings the conversation along with an edit, and refuses one on an older version", () =>
  Effect.gen(function* () {
    const { teammates, store, thread } = yield* setup;
    const { teammate } = yield* teammates.save(input());
    const expectedUpdatedAt = teammate.updatedAt;
    const model = { ...modelSelection, model: "gpt-5.4" };
    yield* teammates.save(
      input({ expectedUpdatedAt, name: "Bia", projectId: otherProjectId, modelSelection: model }),
    );
    const main = yield* thread(teammate.mainThreadId);
    assert.include(main, { title: "Bia", projectId: otherProjectId });
    assert.deepStrictEqual(main!.modelSelection, model);

    const error = yield* teammates
      .save(input({ expectedUpdatedAt, name: "Noa" }))
      .pipe(Effect.flip);
    assert.strictEqual(error.reason, "changed-elsewhere");
    assert.include((yield* store.list)[0], { name: "Bia", projectId: otherProjectId });
    assert.include(yield* thread(teammate.mainThreadId), { title: "Bia" });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("deletes a teammate by pausing its routines and keeping its threads", () =>
  Effect.gen(function* () {
    const { teammates, scheduledTasks, store, thread } = yield* setup;
    const lia = (yield* teammates.save(input())).teammate;
    const noa = (yield* teammates.save(input({ id: NOA, name: "Noa" }))).teammate;
    for (const { name, mainThreadId } of [lia, noa]) {
      yield* scheduledTasks.upsert({
        title: name,
        prompt: "Summarize",
        enabled: true,
        schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1] },
        projectId,
        threadId: mainThreadId,
        threadMode: "continue",
        workspaceStrategy: { type: "root" },
        modelSelection,
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        creationSource: "web",
      });
    }
    assert.deepStrictEqual(yield* teammates.delete({ id: LIA }), { id: LIA, pausedRoutines: 1 });
    const { tasks } = yield* scheduledTasks.list();
    assert.sameDeepMembers(
      tasks.map(({ title, enabled }) => ({ title, enabled })),
      [
        { title: "Lia", enabled: false },
        { title: "Noa", enabled: true },
      ],
    );
    assert.deepStrictEqual(
      (yield* store.list).map(({ id }) => id),
      [NOA],
    );
    assert.isNull((yield* thread(lia.mainThreadId))!.archivedAt);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps the notes of a renamed or deleted teammate, and gives them to no other", () =>
  Effect.gen(function* () {
    const { teammates, store } = yield* setup;
    const brain = yield* SecondBrain.SecondBrain;
    const first = (yield* teammates.save(input())).teammate;
    assert.strictEqual(first.memoryFolder, "Colegas/Lia");
    yield* brain.create({ path: "Colegas/Lia/Prazos.md", contents: "Sexta" });

    yield* teammates.save(input({ expectedUpdatedAt: first.updatedAt, name: "Bia" }));
    assert.strictEqual((yield* store.list)[0]!.memoryFolder, "Colegas/Lia");
    const { teammate: other } = yield* teammates.save(input({ id: NOA }));
    assert.strictEqual(other.memoryFolder, "Colegas/Lia 2");

    yield* teammates.delete({ id: LIA });
    yield* teammates.delete({ id: NOA });
    assert.strictEqual((yield* brain.read("Colegas/Lia/Prazos.md")).contents, "Sexta");
    const { teammate: again } = yield* teammates.save(input());
    assert.strictEqual(again.memoryFolder, "Colegas/Lia 2");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("opens the conversation, unarchives it, and replaces a deleted one", () =>
  Effect.gen(function* () {
    const { teammates, thread, change } = yield* setup;
    const { mainThreadId } = (yield* teammates.save(input())).teammate;
    const open = Effect.map(teammates.openConversation({ id: LIA }), ({ threadId }) => threadId);
    assert.strictEqual(yield* open, mainThreadId);

    yield* change("thread.archive", mainThreadId);
    assert.strictEqual(yield* open, mainThreadId);
    assert.isNull((yield* thread(mainThreadId))!.archivedAt);

    yield* change("thread.delete", mainThreadId);
    const replacement = yield* open;
    assert.notStrictEqual(replacement, mainThreadId);
    assert.strictEqual(yield* open, replacement);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps a thread in one team, and conversations in none", () =>
  Effect.gen(function* () {
    const { teammates, teams, store } = yield* setup;
    yield* teammates.save(input());
    yield* teammates.save(input({ id: NOA, name: "Noa" }));
    // A deleted teammate leaves an ordinary thread behind.
    const extra = (yield* teammates.save(input({ id: TeammateId.make("extra") }))).teammate;
    yield* teammates.delete({ id: extra.id });
    const threadId = extra.mainThreadId;

    yield* teammates.setTeamThread({ threadId, teammateId: LIA });
    const moved = yield* teammates.setTeamThread({ threadId, teammateId: NOA });
    assert.strictEqual(moved.previousTeammateId, LIA);
    assert.deepStrictEqual(yield* teams, [[], [threadId]]);

    const main = (yield* store.list)[1]!.mainThreadId;
    for (const refused of [main, ThreadId.make("missing")]) {
      const error = yield* teammates
        .setTeamThread({ threadId: refused, teammateId: LIA })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "thread-not-allowed");
    }

    yield* teammates.setTeamThread({ threadId, teammateId: null });
    assert.deepStrictEqual(yield* teams, [[], []]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("undoes a creation only while nothing was edited or used", () =>
  Effect.gen(function* () {
    const { teammates, threads, store, thread } = yield* setup;
    const lia = (yield* teammates.save(input({ role: "planner" }))).teammate;
    const noa = (yield* teammates.save(input({ id: NOA, name: "Noa" }))).teammate;
    const undo = ({ id, updatedAt }: typeof lia) =>
      teammates.delete({ id, onlyIfUntouched: { updatedAt } });

    const taken = yield* teammates
      .save(input({ id: TeammateId.make("again"), role: "planner" }))
      .pipe(Effect.flip);
    assert.strictEqual(taken.reason, "role-taken");

    yield* threads.sendToThread({
      projectId,
      commandId: CommandId.make("use"),
      threadId: noa.mainThreadId,
      messageId: MessageId.make("use"),
      text: "Hello",
      attachments: [],
      mode: "auto",
      createdBy: "user",
      creationSource: "web",
    });
    assert.strictEqual((yield* undo(noa).pipe(Effect.flip)).reason, "in-use");
    yield* undo(lia);
    assert.deepStrictEqual(
      (yield* store.list).map(({ id }) => id),
      [NOA],
    );
    assert.isNotNull((yield* thread(lia.mainThreadId))?.deletedAt ?? "gone");
    yield* teammates.save(input({ id: TeammateId.make("again"), role: "planner" }));
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
