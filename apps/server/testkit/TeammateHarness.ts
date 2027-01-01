import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { MaestroJobStatus, MaestroPlan, MaestroPlanId } from "@t3tools/contracts/maestro";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TeammateId } from "@t3tools/contracts/teammate";
import { type TeammateRequestStatus } from "@t3tools/contracts/teammateRequest";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { makeScheduledTaskServiceLayer } from "./ScheduledTaskHarness.ts";
import * as ServerConfig from "../src/config.ts";
import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import { SERVER_RECOVERY_SIGNAL } from "../src/orchestration-v2/RestartContinuation.ts";
import * as ThreadLaunchService from "../src/orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../src/orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../src/project/ManagedProjectFolders.ts";
import * as ProjectService from "../src/project/ProjectService.ts";
import * as ThreadWorkspaceService from "../src/project/ThreadWorkspaceService.ts";
import * as DocumentText from "../src/provider/DocumentText.ts";
import * as ProjectRules from "../src/projectRules/ProjectRules.ts";
import * as ProjectRulesService from "../src/projectRules/ProjectRulesService.ts";
import * as ProjectRulesStore from "../src/projectRules/ProjectRulesStore.ts";
import * as SecondBrain from "../src/secondBrain/SecondBrain.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import * as CheckRunner from "../src/gatekeeper/CheckRunner.ts";
import * as GatekeeperService from "../src/gatekeeper/GatekeeperService.ts";
import * as GatekeeperStore from "../src/gatekeeper/GatekeeperStore.ts";
import * as PlantedDefects from "../src/gatekeeper/PlantedDefects.ts";
import * as PlantedDefectsStore from "../src/gatekeeper/PlantedDefectsStore.ts";
import * as WorkGit from "../src/gatekeeper/WorkGit.ts";
import * as ProcessRunner from "../src/processRunner.ts";
import * as ProviderRegistry from "../src/provider/ProviderRegistry.ts";
import * as PairService from "../src/teammates/PairService.ts";
import * as PairStore from "../src/teammates/PairStore.ts";
import * as RuleTrialService from "../src/teammates/RuleTrialService.ts";
import * as RuleTrialStore from "../src/teammates/RuleTrialStore.ts";
import * as TeamProposalService from "../src/teammates/TeamProposalService.ts";
import * as TeamProposalStore from "../src/teammates/TeamProposalStore.ts";
import * as WorkTurns from "../src/teammates/WorkTurns.ts";
import * as GitVcsDriver from "../src/vcs/GitVcsDriver.ts";
import * as MaestroService from "../src/teammates/MaestroService.ts";
import * as MaestroStore from "../src/teammates/MaestroStore.ts";
import * as TeammateMemory from "../src/teammates/TeammateMemory.ts";
import * as TeammateRequestService from "../src/teammates/TeammateRequestService.ts";
import * as TeammateRequestStore from "../src/teammates/TeammateRequestStore.ts";
import * as TeammateService from "../src/teammates/TeammateService.ts";
import * as TeammateStore from "../src/teammates/TeammateStore.ts";

export const projectId = ProjectId.make("project");
/** Where the Maestro's own conversation lives. */
export const homeProjectId = ProjectId.make("home");
export const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
export const LIA = TeammateId.make("lia");
export const NOA = TeammateId.make("noa");

interface Ending {
  readonly status: OrchestrationV2Run["status"];
  readonly text: string;
}

/** The one model of these tests, as a provider that can run it. */
const layerOneModel = Layer.effect(
  ProviderRegistry.ProviderRegistry,
  Effect.map(Effect.service(ProviderRegistry.ProviderRegistry), (empty) =>
    ProviderRegistry.ProviderRegistry.of({
      ...empty,
      getProviders: Effect.succeed([
        {
          instanceId: modelSelection.instanceId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-01-01T00:00:00.000Z",
          models: [
            { slug: modelSelection.model, name: "GPT", isCustom: false, capabilities: null },
          ],
          slashCommands: [],
          skills: [],
        },
      ]),
    }),
  ),
).pipe(Layer.provide(ProviderRegistry.layerEmpty));

/** What outlives a server, and how the turns no provider runs here end. */
export const makeWorld = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return {
    sql: yield* SqlClient.SqlClient,
    baseDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-teammate-requests-" }),
    endings: new Map<string, Deferred.Deferred<Ending>>(),
    answers: new Map<string, string>(),
    /** Turns the end of a server cut, which nothing else continues. */
    cut: new Set<string>(),
    providers: layerOneModel,
    /** Every turn the server waits for, oldest first. */
    followed: yield* SubscriptionRef.make<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly runId: RunId }>
    >([]),
    stopped: [] as Array<string | undefined>,
    /** Conversations whose agent was let go. */
    released: [] as Array<ThreadId>,
    beforeSend: Effect.void as Effect.Effect<void>,
    afterSend: Effect.void as Effect.Effect<void>,
  };
});
export type World = Effect.Success<typeof makeWorld>;

const endingOf = (world: World, runId: string) => {
  const known = world.endings.get(runId);
  if (known !== undefined) return known;
  const made = Deferred.makeUnsafe<Ending>();
  world.endings.set(runId, made);
  return made;
};

export const layerHomeProject = Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
  scratchRoot: Effect.succeedNone,
  settledScratchRoot: Effect.succeedNone,
  relocateScratchProject: Effect.void,
  ensureScratchProject: Effect.succeed({ projectId: homeProjectId }),
  isScratchProject: (id) => Effect.succeed(id === homeProjectId),
  folderForThread: () => Effect.succeedNone,
  namedProjectsRoot: "/projects",
  createNamedProject: () => Effect.die("unused"),
});

const layerNotes = SecondBrain.layer.pipe(
  Layer.provide(Layer.merge(ServerSettings.layerTest(), NodeCrypto.layerSecureRandom)),
);

export const boot = Effect.fnUntraced(function* (world: World) {
  const layerGit = Layer.mergeAll(GitVcsDriver.layer, ProcessRunner.layer);
  const layerFactory = Layer.mergeAll(
    RuleTrialService.layer.pipe(Layer.provideMerge(PairService.layer)),
    GatekeeperService.layer,
    PlantedDefects.layer,
    TeamProposalService.layer.pipe(Layer.provide(world.providers)),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        PairStore.layer,
        GatekeeperStore.layer,
        TeamProposalStore.layer,
        PlantedDefectsStore.layer,
        RuleTrialStore.layer,
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(WorkGit.layer, CheckRunner.layer, WorkTurns.layer)),
    Layer.provideMerge(layerGit),
  );
  const layer = Layer.merge(MaestroService.layer, ProjectRulesService.layer).pipe(
    Layer.provideMerge(layerFactory),
    Layer.provideMerge(ProjectRules.layer),
    Layer.provideMerge(ProjectRulesStore.layer),
    Layer.provideMerge(
      ProjectStore.layer.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, world.sql))),
    ),
    Layer.provideMerge(TeammateRequestService.layer),
    Layer.provideMerge(MaestroStore.layer),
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
          dispatch: (command) =>
            command.type === "provider-session.detach"
              ? Effect.sync(() => {
                  world.released.push(command.threadId);
                  return { sequence: 0, storedEvents: [] } as never;
                })
              : real.dispatch(command),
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
              yield* SubscriptionRef.update(world.followed, (all) =>
                all.some(({ runId }) => runId === run.id)
                  ? all
                  : [...all, { threadId: input.threadId, runId: run.id }],
              );
              const ending = yield* Deferred.await(endingOf(world, run.id));
              world.answers.set(run.id, ending.text);
              return {
                threadId: input.threadId,
                run: {
                  ...run,
                  status: ending.status,
                  ...(world.cut.has(run.id)
                    ? { startedAt: run.requestedAt, completedAt: run.requestedAt }
                    : {}),
                },
                timedOut: false,
              };
            }),
          // A run ended here is over for the thread too, and the one queued behind it has begun.
          getThreadShell: (threadId) =>
            Effect.map(real.getThreadShell(threadId), (shell) =>
              shell !== null && shell.activeRunId !== null && world.answers.has(shell.activeRunId)
                ? { ...shell, activeRunId: null }
                : shell,
            ),
          getThreadRecords: (threadId, fields, filter) =>
            real
              .getThreadRecords(
                threadId,
                fields,
                filter?.runStatuses === undefined
                  ? filter
                  : { ...filter, runStatuses: [...filter.runStatuses, "queued"] },
              )
              .pipe(
                Effect.map((records) => {
                  if (fields.length === 1 && fields[0] === "providerSessions") {
                    const providerSessions = [{ id: `session:${threadId}`, status: "ready" }];
                    return { ...records, providerSessions };
                  }
                  if (filter?.runStatuses !== undefined) {
                    return {
                      ...records,
                      runs: (records as unknown as { runs: ReadonlyArray<OrchestrationV2Run> }).runs
                        .filter(({ id }) => !world.answers.has(id))
                        .slice(0, 1)
                        .map((run) =>
                          run.status === "queued" ? { ...run, status: "running" } : run,
                        ),
                    };
                  }
                  const cutId = filter?.messageRunIds ? null : filter?.turnItemRunIds?.[0];
                  if (cutId != null && filter?.turnItemTypes?.includes("system_notice")) {
                    const id = derive.runSignalTurnItem({
                      runId: cutId,
                      signal: SERVER_RECOVERY_SIGNAL,
                    });
                    return { ...records, turnItems: world.cut.has(cutId) ? [{ id }] : [] };
                  }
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
    Layer.provideMerge(Layer.merge(DocumentText.layer, ServerSettings.layerTest())),
    Layer.provideMerge(layerHomeProject),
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
  const context = yield* Layer.buildWithScope(layer, scope).pipe(
    Effect.provideService(MaestroService.MaestroNoticeWindow, Duration.millis(50)),
  );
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
  const maestroStore = Context.get(context, MaestroStore.MaestroStore);
  const untilPlan = (id: MaestroPlanId, test: (plan: MaestroPlan) => boolean) =>
    maestroStore.changes.pipe(
      Stream.map(({ data }) => data.plans.find((plan) => plan.id === id)),
      Stream.filter((plan) => plan !== undefined && test(plan)),
      Stream.runHead,
      Effect.map((found) => Option.getOrThrow(found)!),
    );
  let passes = 0;
  return {
    config: Context.get(context, ServerConfig.ServerConfig),
    requests,
    store,
    threads,
    maestro: Context.get(context, MaestroService.MaestroService),
    rules: Context.get(context, ProjectRulesService.ProjectRulesService),
    rulesStore: Context.get(context, ProjectRulesStore.ProjectRulesStore),
    rulesText: Context.get(context, ProjectRules.ProjectRules),
    brain: Context.get(context, SecondBrain.SecondBrain),
    pairs: Context.get(context, PairService.PairService),
    pairStore: Context.get(context, PairStore.PairStore),
    gatekeeper: Context.get(context, GatekeeperService.GatekeeperService),
    gatekeeperStore: Context.get(context, GatekeeperStore.GatekeeperStore),
    planted: Context.get(context, PlantedDefects.PlantedDefects),
    plantedStore: Context.get(context, PlantedDefectsStore.PlantedDefectsStore),
    trials: Context.get(context, RuleTrialService.RuleTrialService),
    trialStore: Context.get(context, RuleTrialStore.RuleTrialStore),
    proposals: Context.get(context, TeamProposalService.TeamProposalService),
    proposalStore: Context.get(context, TeamProposalStore.TeamProposalStore),
    git: Context.get(context, GitVcsDriver.GitVcsDriver),
    work: Context.get(context, WorkGit.WorkGit),
    maestroStore,
    teammateStore: Context.get(context, TeammateStore.TeammateStore),
    until,
    untilJob: (id: MaestroPlanId, jobId: string, status: MaestroJobStatus) =>
      untilPlan(id, ({ jobs }) => jobs.find((job) => job.id === jobId)?.status === status),
    untilPlanDone: (id: MaestroPlanId) => untilPlan(id, ({ status }) => status === "done"),
    untilStatus: (status: TeammateRequestStatus, teammateId?: TeammateId) =>
      until((request) => request.status === status, teammateId),
    teammates: Context.get(context, TeammateService.TeammateService),
    projects: Context.get(context, ProjectService.ProjectService),
    launches: Context.get(context, ThreadLaunchService.ThreadLaunchService),
    crash: Scope.close(scope, Exit.void),
    end: (runId: RunId | null | undefined, text: string, status: Ending["status"] = "completed") =>
      Effect.sync(() => world.answers.set(runId!, text)).pipe(
        Effect.andThen(Deferred.succeed(endingOf(world, runId!), { status, text })),
      ),
    /** What a start does with a turn that waited for an approval when the last server ended. */
    cutTurn: (runId: RunId) =>
      Effect.sync(() => world.cut.add(runId).size).pipe(
        Effect.andThen(
          Deferred.succeed(endingOf(world, runId), { status: "cancelled" as const, text: "" }),
        ),
      ),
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

export const setup = Effect.gen(function* () {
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

export const run = <A, E>(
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
