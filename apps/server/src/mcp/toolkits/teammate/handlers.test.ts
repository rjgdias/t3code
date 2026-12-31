import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { MAESTRO_ROLE, MaestroError } from "@t3tools/contracts/maestro";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type Teammate, TeammateId } from "@t3tools/contracts/teammate";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as MaestroService from "../../../teammates/MaestroService.ts";
import * as TeammateStore from "../../../teammates/TeammateStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as TeammateHandlers from "./handlers.ts";
import { TeammateToolkit } from "./tools.ts";

const teammate = (name: string, job = "Review changes"): Teammate => ({
  id: TeammateId.make(name),
  name,
  job,
  face: "smile",
  color: "blue",
  hidden: false,
  projectId: ProjectId.make("project:saved"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
  mainThreadId: ThreadId.make(`main-${name}`),
  teamThreadIds: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const shell = (name: string, over: Partial<OrchestrationV2ThreadShell> = {}) => ({
  ...liveThreadShell(ThreadId.make(`main-${name}`), { activeRunId: null }),
  ...over,
});

const callerScope = (
  caller: Partial<McpInvocationContext.McpInvocationScope>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "test",
  thread: undefined,
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  ...caller,
});

const callingThread = {
  thread: {
    threadId: ThreadId.make("main-caller"),
    providerSessionId: "session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
};

const linkedClient = {
  sessionId: "laptop",
  label: "Laptop",
  access: "approval-required",
  linked: true,
} as const;

const refusedByMaestro = () =>
  Effect.fail(
    new MaestroError({ reason: "not-allowed", message: "Only the Maestro can do this." }),
  );
const layerNoMaestro = Layer.succeed(MaestroService.MaestroService, {
  changes: Stream.empty,
  save: refusedByMaestro,
  decidePlan: refusedByMaestro,
  setJobMode: refusedByMaestro,
  answerAsk: refusedByMaestro,
  deleteDecision: refusedByMaestro,
  propose: refusedByMaestro,
  recordDecision: refusedByMaestro,
  status: refusedByMaestro,
  ask: refusedByMaestro,
});

const list = (
  scope: McpInvocationContext.McpInvocationScope,
  teammates: ReadonlyArray<Teammate>,
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
) =>
  Effect.gen(function* () {
    const base = McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-teammate-handlers" });
    const threads = Layer.effect(
      ThreadManagement.ThreadManagementService,
      Effect.map(ThreadManagement.ThreadManagementService, (real) =>
        ThreadManagement.ThreadManagementService.of({
          ...real,
          getThreadShell: (threadId) =>
            Effect.succeed(shells.find(({ id }) => id === threadId) ?? null),
        }),
      ),
    ).pipe(Layer.provide(base));
    const built = yield* Layer.build(
      McpToolAccess.HandlersLayer.layer(TeammateHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            base,
            threads,
            Layer.succeed(TeammateStore.TeammateStore, {
              list: Effect.succeed(teammates),
              isReadable: Effect.succeed(true),
              changes: Stream.empty,
              findByThread: () => Effect.undefined,
              modify: () => Effect.die("unused"),
              joinTeamOf: () => Effect.void,
            }),
            layerNoMaestro,
            Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
          ),
        ),
      ),
    );
    const toolkit = yield* TeammateToolkit.pipe(Effect.provideContext(built));
    const results = yield* toolkit
      .handle("t3_teammate_list", {})
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provideContext(built));
    return results.at(-1)?.result;
  }).pipe(Effect.scoped);

it.effect("lists each teammate with its state, marks the caller and cuts a long job", () =>
  Effect.gen(function* () {
    const teammates = [
      teammate("caller"),
      teammate("busy"),
      teammate("asking", "🦊".repeat(301)),
      teammate("deleted"),
      { ...teammate("missing"), leads: true },
      { ...teammate("chief"), role: MAESTRO_ROLE },
    ];
    const result = yield* list(callerScope(callingThread), teammates, [
      shell("caller"),
      liveThreadShell(ThreadId.make("main-busy")),
      // A question waits inside a run, so waiting has to win over working.
      shell("asking", {
        ...liveThreadShell(ThreadId.make("main-asking")),
        pendingRuntimeRequest: {} as OrchestrationV2ThreadShell["pendingRuntimeRequest"],
      }),
      shell("deleted", { deletedAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z") }),
    ]);
    expect(result).toMatchObject({
      teammates: [
        { name: "caller", state: "idle", isYou: true, projectId: "project:mcp-test" },
        { name: "busy", state: "working", mainThreadId: "main-busy", job: "Review changes" },
        { name: "asking", state: "waiting_for_user", job: `${"🦊".repeat(299)}…` },
        { name: "deleted", state: "unavailable" },
        { name: "missing", state: "unavailable", projectId: "project:saved", leads: true },
        { name: "chief", teammateId: "chief", isMaestro: true },
      ],
    });
    const rows = (result as { teammates: ReadonlyArray<object> }).teammates;
    expect(rows.filter((row) => "isYou" in row)).toHaveLength(1);
  }),
);

it.effect("refuses work from a linked environment below full access", () =>
  Effect.gen(function* () {
    const result = yield* list(
      callerScope({ client: linkedClient }),
      [teammate("lia")],
      [shell("lia")],
    );
    expect(result).toMatchObject({ code: "capability_denied" });
  }),
);

it.effect("offers plans to the Maestro alone, and questions to its teammates too", () =>
  Effect.gen(function* () {
    const offered = (scope: Partial<McpInvocationContext.McpInvocationScope>) =>
      Effect.sync(() => [
        McpInvocationContext.maestroThreadsOnly(),
        McpInvocationContext.maestroTeamOnly(),
      ]).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, callerScope(scope)));
    const { thread } = callingThread;
    const teammateOf = { thread, teammates: true, teammateThread: true };
    expect(yield* offered({ ...teammateOf, maestro: true, maestroThread: true })).toEqual([
      true,
      true,
    ]);
    expect(yield* offered({ ...teammateOf, maestro: true })).toEqual([false, true]);
    expect(yield* offered(teammateOf)).toEqual([false, false]);
    expect(yield* offered({ thread, maestro: true })).toEqual([false, false]);
    expect(yield* offered({ client: linkedClient, maestro: true, maestroThread: true })).toEqual([
      false,
      false,
    ]);
  }),
);

it.effect("offers the tool only while there are teammates, and never to a link", () =>
  Effect.gen(function* () {
    const offered = (scope: Partial<McpInvocationContext.McpInvocationScope>) =>
      Effect.sync(McpInvocationContext.hiddenWithoutTeammates).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, callerScope(scope)),
      );
    expect(yield* offered({ teammates: true })).toBe(true);
    expect(yield* offered({ teammates: false })).toBe(false);
    expect(yield* offered({})).toBe(false);
    expect(yield* offered({ teammates: true, client: linkedClient })).toBe(false);

    const memoryOffered = (scope: Partial<McpInvocationContext.McpInvocationScope>) =>
      Effect.sync(McpInvocationContext.teammateThreadsOnly).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, callerScope(scope)),
      );
    const { thread } = callingThread;
    expect(yield* memoryOffered({ thread, teammateThread: true })).toBe(true);
    expect(yield* memoryOffered({ thread, teammates: true })).toBe(false);
    expect(yield* memoryOffered({ thread, teammateThread: true, client: linkedClient })).toBe(
      false,
    );
  }),
);
