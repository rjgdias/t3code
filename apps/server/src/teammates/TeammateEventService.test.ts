import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { TeammateId } from "@t3tools/contracts/teammate";
import type { TeammateEventSaveInput } from "@t3tools/contracts/teammateEvents";
import {
  type RepositoryEvent,
  RepositoryEventsError,
  type RepositoryEventsInput,
} from "@t3tools/source-control-core/server/repositoryEvents";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import { layerHomeProject } from "../../testkit/TeammateHarness.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecondBrain from "../secondBrain/SecondBrain.ts";
import * as ServerSettings from "../serverSettings.ts";
import { fromInstances, SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import * as TeammateEventService from "./TeammateEventService.ts";
import * as TeammateEventStore from "./TeammateEventStore.ts";
import * as TeammateMemory from "./TeammateMemory.ts";
import * as TeammateService from "./TeammateService.ts";
import * as TeammateStore from "./TeammateStore.ts";

const START = Date.parse("2026-12-01T12:00:00.000Z");
const MINUTE = 60_000;
const layerNotes = SecondBrain.layer.pipe(
  Layer.provide(Layer.merge(ServerSettings.layerTest(), NodeCrypto.layerSecureRandom)),
);
const LIA = TeammateId.make("lia");
const projectId = ProjectId.make("project");

const identity: RepositoryIdentity = {
  canonicalKey: "github.com/acme/app",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "https://github.com/acme/app.git",
  },
  provider: SourceControlProviderKind.make("github"),
  owner: "acme",
  name: "app",
  displayName: "acme/app",
};

const settings = (change: Partial<TeammateEventSaveInput> = {}): TeammateEventSaveInput => ({
  commandId: CommandId.make("create"),
  teammateId: LIA,
  title: "Explain comments",
  instructions: "Explain what was asked.",
  trigger: "pull-request-feedback",
  scope: "pull-requests",
  filters: { who: "anyone" },
  limits: { perHour: 4, perDay: 12 },
  ...change,
});

const comment = (
  id: number,
  at: number,
  change: Partial<RepositoryEvent> = {},
): RepositoryEvent => ({
  key: `comment:${id}`,
  topic: "feedback",
  kind: "pull-request-comment",
  occurredAt: DateTime.formatIso(DateTime.makeUnsafe(at)),
  actor: "ana",
  subject: {
    kind: "pull-request",
    number: 7,
    title: "Fix the list",
    url: "https://github.com/acme/app/pull/7",
    author: "gabi",
    branch: "main",
    labels: [],
  },
  url: `https://github.com/acme/app/pull/7#issuecomment-${id}`,
  excerpt: `Comment ${id}`,
  commit: null,
  failedChecks: [],
  ...change,
});

/** What outlives a server: its database, its state folder, and GitHub. */
const makeWorld = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  const fileSystem = yield* FileSystem.FileSystem;
  const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-teammate-events-" });
  const world = {
    sql: yield* SqlClient.SqlClient,
    baseDir,
    identity: identity as RepositoryIdentity | null,
    gitStuck: false,
    resolved: 0,
    diskFull: false,
    events: [] as Array<RepositoryEvent>,
    failure: null as RepositoryEventsError | null,
    reads: [] as Array<RepositoryEventsInput>,
    sent: [] as Array<string>,
    beforeSend: Effect.void as Effect.Effect<void>,
  };
  return world;
});
type World = Effect.Success<typeof makeWorld>;

const boot = Effect.fnUntraced(function* (world: World) {
  let tick: Effect.Effect<void> = Effect.void;
  const reader = {
    read: (input: RepositoryEventsInput) =>
      Effect.gen(function* () {
        world.reads.push(input);
        if (world.failure !== null) return yield* world.failure;
        return {
          cursor: { reads: world.events.length },
          now: DateTime.formatIso(yield* DateTime.now),
          account: "gabi",
          events: world.events,
          missed: [],
        };
      }),
  };
  const layerSources = Layer.mergeAll(
    Layer.succeed(
      RepositoryIdentityResolver.RepositoryIdentityResolver,
      RepositoryIdentityResolver.RepositoryIdentityResolver.of({
        resolve: () =>
          Effect.suspend(() => {
            world.resolved++;
            return world.gitStuck
              ? Effect.fail(
                  new RepositoryIdentityResolver.RepositoryIdentityUnavailableError({
                    cwd: world.baseDir,
                  }),
                )
              : Effect.succeed(world.identity);
          }),
      }),
    ),
    Layer.succeed(
      SourceControlDrivers,
      fromInstances([
        { ...fakeSourceControlDriverInstance("github"), repositoryEvents: reader },
        fakeSourceControlDriverInstance("gitlab"),
      ]),
    ),
  );
  const layer = TeammateEventService.layer.pipe(
    Layer.provide(layerSources),
    Layer.provideMerge(
      TeammateEventStore.layer.pipe(
        Layer.provide(
          Layer.effect(
            FileSystem.FileSystem,
            Effect.map(FileSystem.FileSystem, (real) =>
              FileSystem.FileSystem.of({
                ...real,
                makeTempDirectory: (options) =>
                  world.diskFull
                    ? Effect.fail(
                        PlatformError.systemError({
                          _tag: "Unknown",
                          module: "FileSystem",
                          method: "makeTempDirectory",
                          description: "No space left",
                        }),
                      )
                    : real.makeTempDirectory(options),
              }),
            ),
          ),
        ),
      ),
    ),
    Layer.provideMerge(TeammateService.layer),
    Layer.provideMerge(TeammateMemory.layer),
    Layer.provide(layerHomeProject),
    Layer.provideMerge(
      Layer.mergeAll(TeammateStore.layer, ThreadWorkspaceService.layer, layerNotes),
    ),
    Layer.provideMerge(
      makeScheduledTaskServiceLayer({
        sql: world.sql,
        scheduler: {
          register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
            Effect.gen(function* () {
              const context = yield* Effect.context<R>();
              if (name === "teammate-events") {
                tick = work.pipe(Effect.provideContext(context), Effect.orDie);
              }
            }),
        },
        decorateThreadManagement: (real) => ({
          ...real,
          sendToThread: (input) =>
            Effect.suspend(() => world.beforeSend).pipe(
              Effect.andThen(real.sendToThread(input)),
              Effect.tap(() => Effect.sync(() => world.sent.push(input.text))),
            ),
        }),
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), world.baseDir)),
    Layer.provideMerge(NodeServices.layer),
  );
  const context = yield* Layer.build(layer);
  const get = <I, S>(key: Parameters<typeof Effect.service<I, S>>[0]) =>
    Effect.service(key).pipe(Effect.provideContext(context as never)) as Effect.Effect<S>;
  const events = yield* get(TeammateEventService.TeammateEventService);
  return {
    events,
    tasks: yield* get(ScheduledTaskService.ScheduledTaskService),
    store: yield* get(TeammateEventStore.TeammateEventStore),
    teammates: yield* get(TeammateService.TeammateService),
    projects: yield* get(ProjectService.ProjectService),
    /** Moves the clock and runs what the scheduler would. */
    after: (minutes: number) =>
      TestClock.adjust(minutes * MINUTE).pipe(Effect.andThen(Effect.suspend(() => tick))),
    routines: Effect.map(Stream.runHead(events.changes), (first) =>
      Option.getOrThrow(first).routines.map(({ status }) => status.state),
    ),
    results: (taskId: ScheduledTaskId) =>
      Effect.map(events.history({ taskId }), ({ entries }) =>
        entries.map(({ result, reason }) => (reason === null ? result : `${result}:${reason}`)),
      ),
  };
});

const addTeammate = Effect.fnUntraced(function* (
  server: Effect.Success<ReturnType<typeof boot>>,
  baseDir: string,
) {
  yield* server.projects.create({
    commandId: CommandId.make("create-project"),
    projectId,
    title: "Project",
    workspaceRoot: baseDir,
  });
  return (yield* server.teammates.save({
    id: LIA,
    name: "Lia",
    job: "Review changes",
    face: "smile",
    color: "blue",
    hidden: false,
    projectId,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    runtimeMode: "approval-required",
  })).teammate;
});

const layerWorld = Layer.merge(SqlitePersistence.layerMemory, NodeServices.layer);
const at = (minutes: number) => START + minutes * MINUTE;

it.effect("fires once for a new event, in the teammate's conversation, also after a restart", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    let taskId!: ScheduledTaskId;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* boot(world);
        const teammate = yield* addTeammate(server, world.baseDir);
        yield* server.after(5);
        assert.strictEqual(world.resolved, 0);
        assert.lengthOf(world.reads, 0);

        world.events = [comment(1, START)];
        ({ taskId } = yield* server.events.save(settings()));
        assert.deepStrictEqual(yield* server.events.save(settings()), { taskId });
        assert.deepStrictEqual(yield* server.routines, ["checking-first-time"]);
        yield* server.after(0);
        assert.deepStrictEqual([...world.reads[0]!.restart], ["feedback"]);
        assert.deepStrictEqual(yield* server.routines, ["active"]);

        world.events = [comment(1, START), comment(2, at(6)), comment(3, at(6))];
        yield* server.after(3);
        assert.lengthOf(world.sent, 0);
        yield* server.after(1);
        assert.lengthOf(world.sent, 1);
        assert.include(world.sent[0], "Explain what was asked.");
        assert.include(world.sent[0], "Comment 3");
        assert.notInclude(world.sent[0], "Comment 1");
        const { entries } = yield* server.events.history({ taskId });
        assert.deepStrictEqual(
          entries.map(({ result, threadId }) => [result, threadId]),
          [
            ["joined", teammate.mainThreadId],
            ["started", teammate.mainThreadId],
          ],
        );
      }),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* boot(world);
        yield* server.after(3);
        yield* server.after(3);
        assert.isAbove(world.reads.length, 2);
        assert.lengthOf(world.sent, 1);
        assert.deepStrictEqual(yield* server.results(taskId), ["joined", "started"]);
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect.each(["before", "after"] as const)(
  "sends exactly once when the server stops right %s the message goes out",
  (moment) =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const fileSystem = yield* FileSystem.FileSystem;
      let file = "";
      let reserved = "";
      yield* Effect.scoped(
        Effect.gen(function* () {
          const server = yield* boot(world);
          yield* addTeammate(server, world.baseDir);
          yield* server.events.save(settings());
          yield* server.after(0);
          file = `${world.baseDir}/${(yield* fileSystem.readDirectory(world.baseDir, { recursive: true })).find((path) => path.endsWith("teammate-events.json"))!}`;
          world.beforeSend = fileSystem.readFileString(file).pipe(
            Effect.orDie,
            Effect.flatMap((text) => {
              reserved = text;
              return moment === "before" ? Effect.die("stopped") : Effect.void;
            }),
          );
          world.events = [comment(2, at(1))];
          yield* server.after(2.5);
          yield* server.after(2);
        }),
      );
      assert.include(reserved, `"phase":"dispatching"`);
      assert.lengthOf(world.sent, moment === "before" ? 0 : 1);
      // Nothing the first server wrote after this point reached the disk.
      yield* fileSystem.writeFileString(file, reserved);
      world.beforeSend = Effect.void;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const server = yield* boot(world);
          yield* server.after(0);
          yield* server.after(5);
          assert.lengthOf(world.sent, 1);
          const [routine] = (yield* server.store.read).routines.values();
          assert.deepStrictEqual(routine!.batches, []);
          assert.deepStrictEqual(yield* server.results(routine!.taskId), ["started"]);
          assert.notInclude(yield* fileSystem.readFileString(file), "Comment 2");
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("starts over when resumed, so what happened while paused starts nothing", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = yield* boot(world);
    yield* addTeammate(server, world.baseDir);
    const { taskId } = yield* server.events.save(settings());
    yield* server.after(0);
    yield* server.tasks.setEnabled({ id: taskId, enabled: false });
    yield* server.after(3);
    const reads = world.reads.length;
    yield* server.after(3);
    assert.lengthOf(world.reads, reads);
    assert.deepStrictEqual(yield* server.routines, ["paused"]);
    assert.include(
      yield* server.events.test({ taskId, commandId: CommandId.make("test") }).pipe(Effect.flip),
      { reason: "paused" },
    );

    world.events = [comment(2, at(5))];
    yield* server.tasks.setEnabled({ id: taskId, enabled: true });
    yield* server.after(1);
    assert.deepStrictEqual([...world.reads.at(-1)!.restart], ["feedback"]);
    yield* server.after(3);
    yield* server.after(3);
    assert.deepStrictEqual([...world.reads.at(-1)!.restart], []);
    assert.lengthOf(world.sent, 0);
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("keeps its place and what waits while git does not answer, also after a restart", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    let taskId!: ScheduledTaskId;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* boot(world);
        yield* addTeammate(server, world.baseDir);
        world.gitStuck = true;
        assert.include(yield* server.events.save(settings()).pipe(Effect.flip), {
          reason: "repository-unavailable",
        });
        world.gitStuck = false;
        ({ taskId } = yield* server.events.save(settings()));
        yield* server.after(0);

        world.gitStuck = true;
        world.events = [comment(1, at(1))];
        yield* server.after(3);
        assert.deepStrictEqual(yield* server.routines, ["active"]);
        assert.deepStrictEqual([...world.reads.at(-1)!.restart], []);
        assert.deepStrictEqual(yield* server.results(taskId), ["waiting"]);
      }),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* boot(world);
        const [reads, resolved] = [world.reads.length, world.resolved];
        yield* server.after(3);
        assert.deepStrictEqual(yield* server.routines, ["repository-unavailable"]);
        yield* server.after(0.5);
        assert.strictEqual(world.resolved, resolved + 1);
        assert.lengthOf(world.reads, reads);
        assert.deepStrictEqual(yield* server.results(taskId), ["waiting"]);

        world.gitStuck = false;
        world.events = [comment(1, at(1)), comment(2, at(5))];
        yield* server.after(1);
        assert.deepStrictEqual([...world.reads.at(-1)!.restart], []);
        assert.deepStrictEqual(yield* server.routines, ["active"]);
        yield* server.after(3);
        assert.lengthOf(world.sent, 1);
        assert.include(world.sent[0], "Comment 1");
        assert.include(world.sent[0], "Comment 2");

        world.identity = null;
        yield* server.after(3);
        assert.deepStrictEqual(yield* server.routines, ["no-remote"]);
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("reads a repository once for all its routines, and waits longer after each failure", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = yield* boot(world);
    yield* addTeammate(server, world.baseDir);
    yield* server.events.save(settings());
    yield* server.events.save(
      settings({ commandId: CommandId.make("second"), trigger: "issue-opened", title: "Issues" }),
    );
    yield* server.after(0);
    assert.lengthOf(world.reads, 1);
    assert.deepStrictEqual([...world.reads[0]!.topics].sort(), ["feedback", "issues"]);

    world.failure = new RepositoryEventsError({ reason: "offline" });
    const readsAfter = Effect.fnUntraced(function* (minutes: number) {
      const before = world.reads.length;
      yield* server.after(minutes);
      return world.reads.length - before;
    });
    assert.strictEqual(yield* readsAfter(3), 1);
    assert.deepStrictEqual(yield* server.routines, ["offline", "offline"]);
    assert.strictEqual(yield* readsAfter(1), 0);
    assert.strictEqual(yield* readsAfter(1.5), 1);
    assert.strictEqual(yield* readsAfter(3), 0);
    assert.strictEqual(yield* readsAfter(2), 1);
    world.failure = new RepositoryEventsError({ reason: "rate-limited", retryAt: at(60) });
    assert.strictEqual(yield* readsAfter(10), 1);
    assert.strictEqual(yield* readsAfter(20), 0);
    assert.deepStrictEqual(yield* server.routines, ["rate-limited", "rate-limited"]);
    // An edit does not get around the limit.
    yield* server.events.save(settings({ trigger: "issue-assigned" }));
    assert.strictEqual(yield* readsAfter(1), 0);
    world.failure = null;
    assert.strictEqual(yield* readsAfter(25), 1);
    assert.deepStrictEqual(yield* server.routines, ["active", "active"]);
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("ignores what its own account does while it works, but not what others do", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = yield* boot(world);
    yield* addTeammate(server, world.baseDir);
    const { taskId } = yield* server.events.save(settings());
    yield* server.after(0);
    world.events = [comment(1, at(1), { actor: "gabi" })];
    yield* server.after(2.5);
    yield* server.after(1.5);
    // No run was going, so this was the person.
    assert.lengthOf(world.sent, 1);
    world.events = [comment(2, at(5), { actor: "Gabi" }), comment(3, at(5))];
    yield* server.after(3);
    assert.deepStrictEqual(yield* server.results(taskId), [
      "waiting",
      "ignored:own-action",
      "started",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("refuses anything sent to the routine's public address", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = yield* boot(world);
    yield* addTeammate(server, world.baseDir);
    const { taskId } = yield* server.events.save(settings());
    const task = (yield* server.tasks.find(taskId))!;
    const body = new TextEncoder().encode(`{"events":[]}`);
    const result = yield* server.tasks.triggerWebhook({
      hookId: taskId,
      token: task.webhook!.path.split("/").at(-1)!,
      method: "POST",
      path: "/",
      query: "",
      headers: { "x-t3-repository-event": "deadbeef" },
      body,
      bodyText: `{"events":[]}`,
    });
    assert.strictEqual(result._tag, "rejected_signature");
    assert.lengthOf(world.sent, 0);
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("sends a made-up event on request, without touching the limits", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = yield* boot(world);
    const { mainThreadId } = yield* addTeammate(server, world.baseDir);
    const { taskId } = yield* server.events.save(settings());
    const { prompt } = yield* server.events.preview(settings());
    assert.include(prompt, "Nothing happened on GitHub");
    assert.lengthOf(world.sent, 0);
    const input = { taskId, commandId: CommandId.make("test") };
    assert.deepStrictEqual(yield* server.events.test(input), { threadId: mainThreadId });
    yield* server.events.test(input);
    assert.lengthOf(world.sent, 1);
    const [routine] = (yield* server.store.read).routines.values();
    assert.deepStrictEqual(routine!.runs, []);
    assert.lengthOf(routine!.history, 1);
    assert.include(routine!.history[0], { test: true, result: "started", url: null });
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("leaves events to a webhook that already brings them to the conversation", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = yield* boot(world);
    const { mainThreadId } = yield* addTeammate(server, world.baseDir);
    const { taskId } = yield* server.events.save(settings());
    const routineTask = (yield* server.tasks.find(taskId))!;
    const { task: hook } = yield* server.tasks.upsert({
      title: "Comments hook",
      prompt: "{{body}}",
      enabled: true,
      schedule: {
        type: "webhook",
        filters: [
          {
            path: "headers.x-github-event",
            op: "in",
            value: ["issue_comment", "pull_request_review", "pull_request_review_comment"],
          },
        ],
      },
      projectId,
      threadId: mainThreadId,
      threadMode: "continue",
      workspaceStrategy: { type: "root" },
      modelSelection: routineTask.modelSelection,
      runtimeMode: routineTask.runtimeMode,
      interactionMode: "default",
    });
    yield* server.after(1);
    assert.deepStrictEqual(yield* server.routines, ["covered-by-webhook"]);
    assert.lengthOf(world.reads, 0);
    yield* server.tasks.setEnabled({ id: hook.id, enabled: false });
    yield* server.after(1);
    assert.deepStrictEqual(yield* server.routines, ["active"]);
    assert.deepStrictEqual([...world.reads[0]!.restart], ["feedback"]);
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("explains why a routine cannot be saved, and leaves nothing behind", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = yield* boot(world);
    yield* addTeammate(server, world.baseDir);
    const refused = (change: Partial<TeammateEventSaveInput> = {}) =>
      Effect.map(server.events.save(settings(change)).pipe(Effect.flip), ({ reason }) => reason);
    assert.strictEqual(
      yield* refused({ instructions: "Read {{body.secret}}" }),
      "invalid-instructions",
    );
    assert.strictEqual(yield* refused({ teammateId: TeammateId.make("noa") }), "not-found");
    world.identity = null;
    assert.strictEqual(yield* refused(), "no-remote");
    world.identity = { ...identity, provider: SourceControlProviderKind.make("gitlab") };
    assert.strictEqual(yield* refused(), "unsupported-host");
    assert.strictEqual((yield* server.store.read).routines.size, 0);
    assert.lengthOf((yield* server.tasks.list()).tasks, 0);
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("copies a damaged file aside, and sends nothing while it cannot save", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const fileSystem = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), world.baseDir)),
    );
    const file = `${config.stateDir}/teammate-events.json`;
    yield* fileSystem.makeDirectory(config.stateDir, { recursive: true });
    yield* fileSystem.writeFileString(file, "{");
    const server = yield* boot(world);
    yield* addTeammate(server, world.baseDir);
    yield* server.events.save(settings());
    const files = yield* fileSystem.readDirectory(config.stateDir);
    assert.isTrue(files.some((name) => name.startsWith("teammate-events.invalid-")));
    yield* server.after(0);
    world.events = [comment(2, at(1))];
    yield* server.after(2.5);

    world.diskFull = true;
    yield* server.after(2);
    assert.lengthOf(world.sent, 0);
    assert.deepStrictEqual(yield* server.routines, ["storage-problem"]);
    world.diskFull = false;
    yield* server.after(2);
    assert.lengthOf(world.sent, 1);
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);

it.effect("forgets a routine once its task is gone", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = yield* boot(world);
    yield* addTeammate(server, world.baseDir);
    const { taskId } = yield* server.events.save(settings());
    yield* server.after(0);
    yield* server.tasks.delete({ id: taskId });
    yield* server.after(3);
    assert.strictEqual((yield* server.store.read).routines.size, 0);
  }).pipe(Effect.scoped, Effect.provide(layerWorld)),
);
