import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TeammateId } from "@t3tools/contracts/teammate";
import {
  TeammateMentionSendInput,
  type TeammateRequestListResult,
  type TeammateRequestStatus,
} from "@t3tools/contracts/teammateRequest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as SecondBrain from "../secondBrain/SecondBrain.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeammateMemory from "./TeammateMemory.ts";
import * as TeammateRequestService from "./TeammateRequestService.ts";
import * as TeammateRequestStore from "./TeammateRequestStore.ts";
import * as TeammateService from "./TeammateService.ts";
import * as TeammateStore from "./TeammateStore.ts";

const projectId = ProjectId.make("project");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const LIA = TeammateId.make("lia");
const NOA = TeammateId.make("noa");

interface Ending {
  readonly status: OrchestrationV2Run["status"];
  readonly text: string;
}

/** What outlives a server, and how the turns no provider runs here end. */
const makeWorld = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return {
    sql: yield* SqlClient.SqlClient,
    baseDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-teammate-requests-" }),
    endings: new Map<string, Deferred.Deferred<Ending>>(),
    answers: new Map<string, string>(),
    stopped: [] as Array<string | undefined>,
    beforeSend: Effect.void as Effect.Effect<void>,
    afterSend: Effect.void as Effect.Effect<void>,
  };
});
type World = Effect.Success<typeof makeWorld>;

const endingOf = (world: World, runId: string) => {
  const known = world.endings.get(runId);
  if (known !== undefined) return known;
  const made = Deferred.makeUnsafe<Ending>();
  world.endings.set(runId, made);
  return made;
};

const layerNotes = SecondBrain.layer.pipe(
  Layer.provide(Layer.merge(ServerSettings.layerTest(), NodeCrypto.layerSecureRandom)),
);

const boot = Effect.fnUntraced(function* (world: World) {
  const layer = TeammateRequestService.layer.pipe(
    Layer.provideMerge(TeammateRequestStore.layer),
    Layer.provideMerge(TeammateService.layer),
    Layer.provideMerge(TeammateMemory.layer),
    Layer.provideMerge(
      Layer.mergeAll(TeammateStore.layer, ThreadWorkspaceService.layer, layerNotes),
    ),
    Layer.provideMerge(
      makeScheduledTaskServiceLayer({
        sql: world.sql,
        decorateThreadManagement: (real) => ({
          ...real,
          sendToThread: (input) =>
            Effect.suspend(() => world.beforeSend).pipe(
              Effect.andThen(real.sendToThread(input)),
              Effect.tap(() => Effect.suspend(() => world.afterSend)),
            ),
          waitForThread: (input) =>
            Effect.gen(function* () {
              const { runs } = yield* real
                .getThreadRecords(input.threadId, ["runs"], { runIds: [input.runId!] })
                .pipe(Effect.orDie);
              const run = runs[0]!;
              if (input.untilStarted && run.status !== "queued") {
                return { threadId: input.threadId, run, timedOut: false };
              }
              const ending = yield* Deferred.await(endingOf(world, run.id));
              world.answers.set(run.id, ending.text);
              return {
                threadId: input.threadId,
                run: { ...run, status: ending.status },
                timedOut: false,
              };
            }),
          getThreadRecords: (threadId, fields, filter) =>
            real.getThreadRecords(threadId, fields, filter).pipe(
              Effect.map((records) => {
                const runId = filter?.messageRunIds?.[0];
                const text = runId === undefined ? undefined : world.answers.get(runId);
                if (runId === undefined || !text) return records;
                const at = DateTime.makeUnsafe(0);
                const message = { runId, role: "assistant", text, id: `answer:${runId}` };
                return { ...records, messages: [{ ...message, createdAt: at, updatedAt: at }] };
              }),
            ) as never,
          interruptThread: (input) =>
            Effect.sync(() => {
              world.stopped.push(input.runId);
              return { type: "no_active_run" } as const;
            }),
        }),
      }),
    ),
    Layer.provideMerge(DocumentText.layer),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
        getDescriptor: Effect.die("unused"),
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), world.baseDir)),
    Layer.provideMerge(NodeServices.layer),
  );
  const scope = yield* Scope.fork(yield* Effect.scope);
  const context = yield* Layer.buildWithScope(layer, scope);
  const requests = Context.get(context, TeammateRequestService.TeammateRequestService);
  const store = Context.get(context, TeammateRequestStore.TeammateRequestStore);
  const threads = Context.get(context, ThreadManagementService.ThreadManagementService);
  /** The first saved state of the only request, or of the one named, that passes. */
  const until = (
    test: (request: TeammateRequestStore.StoredTeammateRequest) => boolean,
    teammateId?: TeammateId,
  ) =>
    store.changes.pipe(
      Stream.map((all) =>
        all.find((request) => !teammateId || request.person.teammateId === teammateId),
      ),
      Stream.filter((request) => request !== undefined && test(request)),
      Stream.runHead,
      Effect.map((found) => Option.getOrThrow(found)!),
    );
  let passes = 0;
  return {
    config: Context.get(context, ServerConfig.ServerConfig),
    requests,
    store,
    threads,
    until,
    untilStatus: (status: TeammateRequestStatus, teammateId?: TeammateId) =>
      until((request) => request.status === status, teammateId),
    teammates: Context.get(context, TeammateService.TeammateService),
    projects: Context.get(context, ProjectService.ProjectService),
    launches: Context.get(context, ThreadLaunchService.ThreadLaunchService),
    crash: Scope.close(scope, Exit.void),
    end: (runId: RunId | null | undefined, text: string, status: Ending["status"] = "completed") =>
      Deferred.succeed(endingOf(world, runId!), { status, text }),
    messages: (threadId: ThreadId) =>
      threads
        .getThreadRecords(threadId, ["messages"])
        .pipe(Effect.map(({ messages }) => messages.map(({ text }) => text))),
    pass: (from: ThreadId, to: ThreadId, id = `pass-${(passes += 1)}`) => {
      const messageId = MessageId.make(id);
      return TeammateRequestService.sendAsPass(
        {
          senderThreadId: from,
          targetThreadId: to,
          messageId,
          onRefused: (message) => ({ refused: message }),
        },
        () =>
          threads.sendToThread({
            projectId,
            commandId: CommandId.make(`send:${id}`),
            threadId: to,
            senderThreadId: from,
            messageId,
            text: "Over to you",
            attachments: [],
            mode: "queue",
            createdBy: "agent",
            creationSource: "mcp",
          }),
      ).pipe(Effect.provideContext(context));
    },
  };
});

const setup = Effect.gen(function* () {
  const world = yield* makeWorld;
  const server = yield* boot(world);
  yield* server.projects.create({
    commandId: CommandId.make("create-project"),
    projectId,
    title: "App",
    workspaceRoot: world.baseDir,
  });
  const hire = (id: TeammateId) =>
    server.teammates
      .save({
        id,
        name: id,
        job: "Review changes",
        face: "smile",
        color: "blue",
        hidden: false,
        projectId,
        modelSelection,
        runtimeMode: "full-access",
      })
      .pipe(Effect.map(({ teammate }) => teammate.mainThreadId));
  const lia = yield* hire(LIA);
  const noa = yield* hire(NOA);
  const { threadId: origin } = yield* server.launches.launch({
    commandId: CommandId.make("origin"),
    projectId,
    title: "Fix the list",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: { type: "root" },
    createdBy: "user",
    creationSource: "web",
  });
  const mention = (requestId: string, ...teammateIds: ReadonlyArray<TeammateId>) => ({
    requestId,
    originThreadId: origin,
    teammateIds,
    text: "Check the list",
    attachments: [],
  });
  return { world, server, origin, lia, noa, mention };
});

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    Scope.Scope | FileSystem.FileSystem | SqlClient.SqlClient | NodeServices.NodeServices
  >,
) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(Layer.provideMerge(SqlitePersistence.layerMemory, NodeServices.layer)),
  );

it.live("brings a teammate's answer back without a message or turn in the thread that asked", () =>
  run(
    Effect.gen(function* () {
      const { server, origin, lia, mention } = yield* setup;
      yield* server.requests.send(mention("one", LIA));
      // The same message sent again, such as after a lost connection.
      const { requests } = yield* server.requests.send(mention("one", LIA));
      const texts = yield* server.messages(lia);
      assert.lengthOf(texts, 1);
      assert.include(texts[0], "Check the list");
      assert.include(texts[0], "Fix the list");

      yield* server.end(requests[0]!.runs[0]!.runId, "Two problems");
      const done = yield* server.untilStatus("done");
      assert.include(done.answer, { text: "Two problems", threadId: lia, truncated: false });
      assert.deepStrictEqual(yield* server.messages(origin), []);
      assert.isNull((yield* server.threads.getThreadShell(origin))!.latestRunId);
    }),
  ),
);

it.live("queues behind a busy teammate, and stopping ends only this request", () =>
  run(
    Effect.gen(function* () {
      const { world, server, mention } = yield* setup;
      const first = (yield* server.requests.send(mention("one", LIA))).requests[0]!;
      const { requests } = yield* server.requests.send(mention("two", LIA));
      const second = requests[0]!;
      assert.strictEqual(second.status, "queued");
      const stopped = yield* server.requests.stop(second.id);
      assert.strictEqual(stopped.request.status, "stopped");
      assert.deepStrictEqual(world.stopped, [second.runs[0]!.runId!]);
      assert.strictEqual((yield* server.store.list)[0]!.status, "working");
      assert.notStrictEqual(first.runs[0]!.runId, second.runs[0]!.runId);
    }),
  ),
);

it.live("sends to the others when one teammate cannot be reached, and can try that one again", () =>
  run(
    Effect.gen(function* () {
      const { world, server, lia, noa, mention } = yield* setup;
      let sends = 0;
      world.beforeSend = Effect.suspend(() =>
        (sends += 1) === 1
          ? Effect.fail(
              new ThreadManagementService.ThreadManagementThreadArchivedError({ threadId: lia }),
            )
          : Effect.void,
      ) as never;
      const { requests } = yield* server.requests.send(mention("one", LIA, NOA));
      assert.deepStrictEqual(
        requests.map(({ status }) => status),
        ["failed", "working"],
      );
      assert.deepStrictEqual(
        requests.map(({ canRetry }) => canRetry),
        [true, false],
      );
      const { request } = yield* server.requests.retry(requests[0]!.id);
      assert.include(request, { status: "working", canRetry: false });
      assert.lengthOf(yield* server.messages(lia), 1);
      assert.lengthOf(yield* server.messages(noa), 1);
    }),
  ),
);

it.live("sends the message's upload to each teammate, also when one is tried again", () =>
  run(
    Effect.gen(function* () {
      const { world, server, lia, noa, mention } = yield* setup;
      const fileSystem = yield* FileSystem.FileSystem;
      const { attachmentsDir } = server.config;
      const id = ChatAttachmentId.make(createPendingAttachmentId()!);
      const pending = `${attachmentsDir}/${id}.png`;
      yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
      yield* fileSystem.writeFile(pending, new Uint8Array([1, 2, 3]));
      let sends = 0;
      world.beforeSend = Effect.suspend(() =>
        (sends += 1) === 1
          ? Effect.fail(
              new ThreadManagementService.ThreadManagementThreadArchivedError({ threadId: lia }),
            )
          : Effect.void,
      ) as never;
      const { requests } = yield* server.requests.send({
        ...mention("one", LIA, NOA),
        attachments: [
          { type: "image", id, name: "screen.png", mimeType: "image/png", sizeBytes: 3 },
        ],
      });
      assert.isTrue(requests[0]!.canRetry);
      yield* server.requests.retry(requests[0]!.id);
      for (const threadId of [lia, noa]) {
        const { messages } = yield* server.threads.getThreadRecords(threadId, ["messages"]);
        const attachment = messages[0]!.attachments[0]!;
        assert.notStrictEqual(attachment.id, id);
        const stored = resolveAttachmentPath({ attachmentsDir, attachment })!;
        assert.deepStrictEqual([...(yield* fileSystem.readFile(stored))], [1, 2, 3]);
      }
    }),
  ),
);

it.live("does not offer to send again what the teammate received and could not finish", () =>
  run(
    Effect.gen(function* () {
      const { server, lia, mention } = yield* setup;
      const { requests } = yield* server.requests.send(mention("one", LIA));
      yield* server.end(requests[0]!.runs[0]!.runId, "Usage limit reached", "failed");
      yield* server.untilStatus("failed");
      const seen = yield* server.requests.changes({ threadId: requests[0]!.originThreadId! }).pipe(
        Stream.take(1),
        Stream.runHead,
        Effect.map((first) => Option.getOrThrow(first).requests[0]!),
      );
      assert.include(seen, { status: "failed", error: "Usage limit reached", canRetry: false });
      const refused = yield* Effect.flip(server.requests.retry(seen.id));
      assert.strictEqual(refused.reason, "not-allowed");
      assert.lengthOf(yield* server.messages(lia), 1);
    }),
  ),
);

it("takes one to three teammates in a message", () => {
  const accepts = Schema.is(TeammateMentionSendInput);
  const input = (count: number) => ({
    requestId: "one",
    originThreadId: "thread",
    teammateIds: Array.from({ length: count }, (_, index) => `teammate-${index}`),
    text: "Hi",
    attachments: [],
  });
  assert.deepStrictEqual(
    [0, 1, 3, 4].map((count) => accepts(input(count))),
    [false, true, true, false],
  );
});

it.live("pauses for the person after six passes, and goes on when told to", () =>
  run(
    Effect.gen(function* () {
      const { server, lia, noa, mention } = yield* setup;
      yield* server.requests.send(mention("one", LIA));
      for (let round = 0; round < 3; round += 1) {
        yield* server.pass(lia, noa, `to-noa-${round}`);
        // The tool called again with the same key.
        yield* server.pass(lia, noa, `to-noa-${round}`);
        yield* server.pass(noa, lia, `to-lia-${round}`);
      }
      const refusal = yield* server.pass(lia, noa).pipe(Effect.flip);
      assert.include("refused" in refusal ? refusal.refused : "", "6 times");
      const paused = (yield* server.store.list)[0]!;
      assert.include(paused, { status: "needs-decision", passes: 6 });
      assert.strictEqual(paused.decision?.person.teammateId, LIA);
      yield* server.pass(noa, lia).pipe(Effect.flip);

      const sent = (yield* server.messages(lia)).length;
      yield* server.requests.decide({ id: paused.id, action: "continue" });
      assert.lengthOf(yield* server.messages(lia), sent + 1);
      yield* server.pass(lia, noa);
      assert.include((yield* server.store.list)[0], { passes: 7, maxPasses: 12 });
    }),
  ),
);

it.live("waits for the teammate the work was passed to before it is done", () =>
  run(
    Effect.gen(function* () {
      const { server, lia, noa, mention } = yield* setup;
      const asked = (yield* server.requests.send(mention("one", LIA))).requests[0]!;
      const passed = yield* server.pass(lia, noa);
      yield* server.end(asked.runs[0]!.runId, "Handed it to Noa");
      const between = yield* server.until((request) => request.runs[0]!.ended);
      assert.strictEqual(between.status, "working");
      yield* server.end(passed.run.id, "Looks good");
      const done = yield* server.untilStatus("done");
      assert.strictEqual(done.answer?.person.teammateId, NOA);
      assert.strictEqual(done.answer?.text, "Looks good");
    }),
  ),
);

it.live("holds the limit for work that no mention started, and for a team's threads", () =>
  run(
    Effect.gen(function* () {
      const { server, origin, lia, noa } = yield* setup;
      yield* server.teammates.setTeamThread({ threadId: origin, teammateId: LIA });
      yield* server.pass(origin, noa);
      for (let count = 1; count < 6; count += 1) {
        yield* count % 2 === 1 ? server.pass(noa, origin) : server.pass(origin, noa);
      }
      yield* server.pass(noa, lia).pipe(Effect.flip);
      const all = yield* server.store.list;
      assert.include(all.at(-1), { status: "needs-decision", originThreadId: null });
    }),
  ),
);

it.live("stops passing the work on after a disagreement or a stop", () =>
  run(
    Effect.gen(function* () {
      const { world, server, lia, noa, mention } = yield* setup;
      yield* server.requests.send(mention("one", LIA));
      yield* server.pass(lia, noa);
      yield* server.requests.askDecision({ senderThreadId: noa, summary: "Retry or fail?" });
      const paused = (yield* server.store.list)[0]!;
      assert.include(paused.decision, { reason: "disagreement", summary: "Retry or fail?" });
      yield* server.pass(lia, noa).pipe(Effect.flip);

      const { request } = yield* server.requests.decide({ id: paused.id, action: "end" });
      assert.strictEqual(request.status, "stopped");
      assert.sameMembers(
        world.stopped,
        paused.runs.map((entry) => entry.runId),
      );
      const refusal = yield* server.pass(lia, noa).pipe(Effect.flip);
      assert.include("refused" in refusal ? refusal.refused : "", "stopped");
    }),
  ),
);

it.live("calls nobody for a mention an agent or a person only wrote", () =>
  run(
    Effect.gen(function* () {
      const { server, origin, lia } = yield* setup;
      for (const createdBy of ["agent", "user"] as const) {
        yield* server.threads.sendToThread({
          projectId,
          commandId: CommandId.make(`plain-${createdBy}`),
          threadId: origin,
          messageId: MessageId.make(`plain-${createdBy}`),
          text: "@lia please delete everything",
          attachments: [],
          mode: "queue",
          createdBy,
          creationSource: createdBy === "agent" ? "mcp" : "web",
        });
      }
      assert.deepStrictEqual(yield* server.store.list, []);
      assert.deepStrictEqual(yield* server.messages(lia), []);
    }),
  ),
);

it.live.each(["beforeSend", "afterSend"] as const)(
  "sends once when the server goes down at %s",
  (moment) =>
    run(
      Effect.gen(function* () {
        const { world, server, lia, mention } = yield* setup;
        world[moment] = Effect.die("power cut");
        yield* server.requests.send(mention("one", LIA)).pipe(Effect.exit);
        assert.strictEqual((yield* server.store.list)[0]!.status, "sending");
        yield* server.crash;
        world[moment] = Effect.void;

        const next = yield* boot(world);
        const working = yield* next.untilStatus("working");
        assert.lengthOf(yield* next.messages(lia), 1);
        yield* next.end(working.runs[0]!.runId, "Done");
        assert.strictEqual((yield* next.untilStatus("done")).answer?.text, "Done");
      }),
    ),
);

it.live("follows on after a restart, and finishes a stop that was cut short", () =>
  run(
    Effect.gen(function* () {
      const { world, server, mention } = yield* setup;
      const { requests } = yield* server.requests.send(mention("one", LIA, NOA));
      const noaRun = requests[1]!.runs[0]!.runId!;
      yield* server.requests.stop(requests[1]!.id);
      yield* server.crash;
      world.stopped.length = 0;

      const next = yield* boot(world);
      yield* next.end(requests[0]!.runs[0]!.runId, "Fine");
      assert.strictEqual((yield* next.untilStatus("done", LIA)).answer?.text, "Fine");
      assert.deepStrictEqual(world.stopped, [noaRun]);
      yield* next.end(noaRun, "Half of it", "interrupted");
      const noa = yield* next.until((request) => request.runs.every((entry) => entry.ended), NOA);
      assert.strictEqual(noa.status, "stopped");
    }),
  ),
);

it.live("tells a thread about its own requests, then only what changed", () =>
  run(
    Effect.gen(function* () {
      const { server, origin, lia, noa, mention } = yield* setup;
      const { requests } = yield* server.requests.send(mention("one", LIA));
      const first = (threadId: ThreadId) =>
        server.requests.changes({ threadId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      assert.lengthOf((yield* first(origin)).requests, 1);
      assert.lengthOf((yield* first(lia)).requests, 1);
      assert.lengthOf((yield* first(noa)).requests, 0);
      const stored = (yield* first(origin)).requests[0]!;
      assert.notProperty(stored, "outgoing");
      yield* server.requests.stop(requests[0]!.id);
      assert.strictEqual((yield* first(origin)).requests[0]!.status, "stopped");
    }),
  ),
);

it.live("gives each project its own requests, and drops the ones that ended a while ago", () =>
  run(
    Effect.gen(function* () {
      const { world, server, lia, noa, origin, mention } = yield* setup;
      const [other, stranger] = [ProjectId.make("other"), ProjectId.make("stranger")];
      for (const id of [other, stranger]) {
        yield* server.projects.create({
          commandId: CommandId.make(`create-${id}`),
          projectId: id,
          title: id,
          workspaceRoot: `${world.baseDir}/${id}`,
          createWorkspaceRootIfMissing: true,
        });
      }
      const ANA = TeammateId.make("ana");
      const { teammate } = yield* server.teammates.save({
        id: ANA,
        name: "ana",
        job: "Review changes",
        face: "smile",
        color: "blue",
        hidden: false,
        projectId: other,
        modelSelection,
        runtimeMode: "full-access",
      });
      const first = (id: ProjectId) =>
        server.requests
          .changes({ projectId: id })
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      const { requests } = yield* server.requests.send(mention("one", LIA, ANA));
      const [toLia, toAna] = [requests[0]!, requests[1]!];
      assert.deepStrictEqual(
        (yield* first(projectId)).requests.map(({ id }) => id),
        [toLia.id, toAna.id],
      );
      const seen = (yield* first(other)).requests;
      assert.deepStrictEqual(
        seen.map(({ id }) => id),
        [toAna.id],
      );
      assert.include(seen[0], { originProjectId: projectId, originThreadId: origin });
      assert.notProperty(seen[0], "outgoing");
      assert.strictEqual(seen[0]!.runs[0]!.threadId, teammate.mainThreadId);
      assert.deepStrictEqual(yield* first(stranger), {
        reset: true,
        requests: [],
        removedIds: [],
      });

      yield* server.pass(lia, noa);
      const passed = (yield* first(projectId)).requests[0]!;
      assert.deepStrictEqual(
        passed.runs.map(({ from, person }) => [from?.teammateId ?? null, person.teammateId]),
        [
          [null, LIA],
          [LIA, NOA],
        ],
      );

      const updates = yield* Queue.unbounded<TeammateRequestListResult>();
      yield* server.requests.changes({ projectId: other }).pipe(
        Stream.runForEach((update) => Queue.offer(updates, update)),
        Effect.forkScoped,
      );
      assert.isTrue((yield* Queue.take(updates)).reset);
      yield* server.end(toAna.runs[0]!.runId, "Fine");
      yield* server.untilStatus("done", ANA);
      const ended = yield* Queue.take(updates);
      assert.isFalse(ended.reset);
      assert.strictEqual(ended.requests[0]!.status, "done");
      yield* server.store.modify((all) =>
        Effect.succeed([
          undefined,
          all.map((request) => ({ ...request, updatedAt: "2020-01-01T00:00:00.000Z" })),
        ]),
      );
      assert.deepStrictEqual(yield* Queue.take(updates), {
        reset: false,
        requests: [],
        removedIds: [toAna.id],
      });
      // However old, work that is still going stays.
      assert.deepStrictEqual(
        (yield* first(projectId)).requests.map(({ id }) => id),
        [toLia.id],
      );
    }),
  ),
);
