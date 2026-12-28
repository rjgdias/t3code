import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2LinkOrigin } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SecondBrain from "../../../secondBrain/SecondBrain.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell, liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as SecondBrainHandlers from "./handlers.ts";
import { SecondBrainToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:notes");

const layerNotes = SecondBrain.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-note-tools-" }),
      ServerSettings.layerTest(),
      NodeCrypto.layerSecureRandom,
    ),
  ),
  Layer.provide(NodeServices.layer),
);

/** The note tools as an agent in "Planejar viagem" calls them. */
const layerCaller = (linkOrigin?: OrchestrationV2LinkOrigin) => {
  const layerThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (id) =>
          Effect.succeed({
            ...liveThreadShell(id),
            title: "Planejar viagem",
            ...(linkOrigin === undefined ? {} : { linkOrigin }),
          }),
      }),
    ),
  ).pipe(Layer.provide(liveThreadsLayer));
  const layerBase = Layer.mergeAll(
    layerNotes,
    layerThreads,
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("env-notes"),
      requestNamespace: "provider:notes",
      thread: {
        threadId,
        providerSessionId: "provider:notes",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
  );
  return McpToolAccess.HandlersLayer.layer(SecondBrainHandlers.layer).pipe(
    Layer.provideMerge(layerBase),
  );
};

const call = Effect.fnUntraced(function* <Name extends keyof typeof SecondBrainToolkit.tools>(
  name: Name,
  params: Effect.Success<typeof SecondBrainToolkit>["handle"] extends (
    name: Name,
    params: infer P,
  ) => unknown
    ? P
    : never,
) {
  const toolkit = yield* SecondBrainToolkit;
  const parts = yield* toolkit.handle(name, params).pipe(Stream.unwrap, Stream.runCollect);
  return parts.at(-1)?.result;
});

it.live("search says when no note matches, and read continues a long note where it stopped", () =>
  Effect.gen(function* () {
    const brain = yield* SecondBrain.SecondBrain;
    const contents = `# Viagem\n${"praia ".repeat(15_000)}fim`;
    yield* brain.create({ path: "Projetos/Viagem.md", contents });

    expect(yield* call("t3_note_search", { query: "praia" })).toMatchObject({
      matches: [{ path: "Projetos/Viagem.md" }],
      result: "Found 1 note.",
    });
    expect(yield* call("t3_note_search", { query: "orçamento" })).toEqual({
      matches: [],
      result: "No relevant note exists. Tell the user so if they expected one.",
    });

    const first = yield* call("t3_note_read", { path: "Projetos/Viagem.md" });
    expect(first).toMatchObject({ contents: contents.slice(0, 60_000), nextOffset: 60_000 });
    const rest = yield* call("t3_note_read", { path: "Projetos/Viagem.md", offset: 60_000 });
    expect(rest).toMatchObject({ contents: contents.slice(60_000) });
    expect(rest).not.toHaveProperty("nextOffset");

    expect(yield* call("t3_note_read", { path: "../fora.md" })).toMatchObject({
      _tag: "OrchestratorMcpFailure",
      code: "invalid_request",
    });
  }).pipe(Effect.provide(layerCaller())),
);

it.live("suggest records the calling thread and writes no note", () =>
  Effect.gen(function* () {
    const brain = yield* SecondBrain.SecondBrain;
    yield* brain.create({ path: "Casa.md", contents: "antes" });
    const suggested = { contents: "depois", reason: "Você pediu para anotar." };

    // Without the revision it read, an agent cannot replace a note.
    expect(yield* call("t3_note_suggest", { path: "Casa.md", ...suggested })).toMatchObject({
      _tag: "OrchestratorMcpFailure",
      message: expect.stringContaining("pass its `revision`"),
    });
    const { revision } = yield* brain.read("Casa.md");
    expect(
      yield* call("t3_note_suggest", { path: "Casa.md", revision, ...suggested }),
    ).toMatchObject({ status: expect.stringContaining("Nothing was written yet") });

    expect((yield* brain.suggestions).suggestions).toMatchObject([
      { path: "Casa.md", kind: "change", threadId, threadTitle: "Planejar viagem" },
    ]);
    expect((yield* brain.read("Casa.md")).contents).toBe("antes");
  }).pipe(Effect.provide(layerCaller())),
);

it.live("work from a link below full access reaches no note", () =>
  Effect.gen(function* () {
    const brain = yield* SecondBrain.SecondBrain;
    yield* brain.create({ path: "Casa.md", contents: "particular" });
    for (const result of [
      yield* call("t3_note_search", { query: "particular" }),
      yield* call("t3_note_read", { path: "Casa.md" }),
      yield* call("t3_note_suggest", { path: "Nova.md", contents: "x", reason: "y" }),
    ]) {
      expect(result).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
        message: expect.stringContaining("Notebook"),
      });
    }
    expect((yield* brain.suggestions).suggestions).toEqual([]);
  }).pipe(
    Effect.provide(
      layerCaller({ sessionId: "link-1", label: "Notebook", access: "auto-accept-edits" }),
    ),
  ),
);
