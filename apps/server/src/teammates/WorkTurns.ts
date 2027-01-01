import {
  CommandId,
  MessageId,
  type ProjectId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { PAIR_PROBLEMS } from "@t3tools/contracts/maestroPair";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { derive } from "@t3tools/provider-core/server/IdAllocator";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { neverStarted } from "../orchestration-v2/RestartBackgroundNote.ts";
import {
  CONTINUE_PROMPT,
  restartStopRequested,
  SERVER_RECOVERY_SIGNAL,
} from "../orchestration-v2/RestartContinuation.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";

const WAIT_MS = Duration.toMillis(Duration.hours(24));
/** A turn that ends the server each time is given up. */
const MAX_GO_ONS = 3;

export class WorkTurnError extends Schema.TaggedError<WorkTurnError>()("WorkTurnError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface TurnEnding {
  readonly outcome: "completed" | "failed" | "stopped";
  readonly text: string;
}

/**
 * Turns T3 Code starts and follows by itself, in conversations that belong to one job. Every
 * start names its own `key`: the same key twice, also after a restart, is the same turn.
 */
export class WorkTurns extends Context.Service<
  WorkTurns,
  {
    readonly start: (input: {
      readonly key: string;
      readonly projectId: ProjectId;
      readonly folder: string;
      readonly title: string;
      readonly text: string;
      readonly modelSelection: ModelSelection;
      readonly runtimeMode: RuntimeMode;
    }) => Effect.Effect<
      { readonly threadId: ThreadId; readonly messageId: MessageId },
      WorkTurnError
    >;
    readonly send: (input: {
      readonly key: string;
      readonly threadId: ThreadId;
      readonly text: string;
    }) => Effect.Effect<MessageId, WorkTurnError>;
    /**
     * Waits for the end of the turn a message started, and of what it delegated. One that the end
     * of the server cut goes on in the same conversation.
     */
    readonly settle: (
      threadId: ThreadId,
      messageId: MessageId,
    ) => Effect.Effect<TurnEnding, WorkTurnError>;
    /** Ends whatever runs in the conversation. */
    readonly interrupt: (threadId: ThreadId) => Effect.Effect<void>;
    /**
     * Lets go of the agent of a conversation that is over. Windows keeps a folder while an agent is
     * open in it. A later message opens it again.
     */
    readonly release: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/teammates/WorkTurns") {}

/** Known before the conversation is made, so what may be told in it is settled first. */
export const threadIdFor = (key: string) => ThreadId.make(`work:${key}`);
const messageIdFor = (key: string) => MessageId.make(`message:work:${key}`);

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const random = yield* SecureRandom.SecureRandom;
  const settings = yield* ServerSettings.ServerSettingsService;
  let activatedAt: DateTime.Utc | null = null;
  // The last server's turns are settled before this.
  yield* forkParked(
    Effect.map(DateTime.now, (at) => {
      activatedAt = at;
    }),
  );

  const failed = (fallback: string) => (cause: unknown) =>
    new WorkTurnError({ message: userFacingDispatchErrorMessage(cause) ?? fallback, cause });

  const readShell = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.mapError(failed("Could not read the conversation.")),
      Effect.filterOrFail(
        (shell) => shell !== null && shell.deletedAt === null,
        () => new WorkTurnError({ message: PAIR_PROBLEMS.deleted }),
      ),
      Effect.map((shell) => shell!),
    );

  const start: WorkTurns["Service"]["start"] = Effect.fn("WorkTurns.start")(function* (input) {
    const messageId = messageIdFor(input.key);
    const threadId = threadIdFor(input.key);
    yield* launches
      .launch({
        commandId: CommandId.make(`work:start:${input.key}`),
        threadId,
        projectId: input.projectId,
        title: input.title,
        titleRenamed: true,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "existing_worktree", worktreePath: input.folder },
        initialMessage: { messageId, text: input.text, attachments: [] },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(Effect.mapError(failed("Could not start the conversation for this job.")));
    return { threadId, messageId };
  });

  const send: WorkTurns["Service"]["send"] = Effect.fn("WorkTurns.send")(function* (input) {
    const messageId = messageIdFor(input.key);
    const { projectId } = yield* readShell(input.threadId);
    yield* threads
      .sendToThread({
        projectId,
        threadId: input.threadId,
        commandId: CommandId.make(`work:send:${input.key}`),
        messageId,
        text: input.text,
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(Effect.mapError(failed("The message could not be sent.")));
    return messageId;
  });

  /**
   * Whether the end of the server cut this turn and nothing continues it, as when it waited for an
   * approval. Someone who stopped it, or turned such continuations off, is not overruled.
   */
  const canGoOn = Effect.fn("WorkTurns.canGoOn")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    if (run.status !== "cancelled" || neverStarted(run)) return false;
    const { thread, turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
      turnItemRunIds: [run.id],
      turnItemTypes: ["system_notice"],
    });
    const notice = derive.runSignalTurnItem({ runId: run.id, signal: SERVER_RECOVERY_SIGNAL });
    if (!turnItems.some(({ id }) => id === notice)) return false;
    // This server is the one that ends, so the next one takes it from here.
    if (
      activatedAt !== null &&
      run.completedAt !== null &&
      DateTime.isGreaterThan(run.completedAt, activatedAt)
    ) {
      return yield* Effect.never;
    }
    const { continueThreadsAfterServerUpdate } = resolveProjectSettings(
      yield* settings.getSettings,
      thread.projectId,
    ).settings;
    return (
      continueThreadsAfterServerUpdate &&
      !(yield* restartStopRequested(threads.getThreadRecords, thread, run))
    );
  });

  const settleOne = Effect.fn("WorkTurns.settleOne")(function* (
    threadId: ThreadId,
    messageId: MessageId,
  ) {
    const { projectId } = yield* readShell(threadId);
    const { runs } = yield* threads
      .getThreadRecords(threadId, ["runs"], { runForMessageId: messageId })
      .pipe(Effect.mapError(failed("Could not read the conversation.")));
    const runId: RunId | undefined = runs[0]?.id;
    if (runId === undefined) {
      return yield* new WorkTurnError({
        message: "The turn is no longer in the conversation.",
      });
    }
    const result = yield* threads
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: WAIT_MS,
        untilDelegatedWorkSettled: true,
      })
      .pipe(
        Effect.retry({
          schedule: Schedule.exponential("2 seconds").pipe(
            Schedule.upTo({ duration: "10 minutes" }),
          ),
          while: (error) => error._tag === "ThreadManagementProjectionLoadError",
        }),
        Effect.repeat({ while: ({ timedOut }) => timedOut }),
        Effect.mapError(failed("The conversation could not be followed.")),
      );
    const run = result.resultRun ?? result.run;
    if (run === null) {
      return yield* new WorkTurnError({
        message: "The turn is no longer in the conversation.",
      });
    }
    if (
      yield* canGoOn(threadId, run).pipe(
        Effect.mapError(failed("The conversation could not be followed.")),
      )
    ) {
      return null;
    }
    const records = yield* threads
      .getThreadRecords(threadId, ["messages", "turnItems"], {
        messageRoles: ["assistant"],
        messageRunIds: [run.id],
        turnItemRunIds: [run.id],
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
      })
      .pipe(Effect.mapError(failed("Could not read the answer.")));
    const answer = subagentResultForRun({ ...records, providerTurns: [] }, run);
    return {
      outcome:
        run.status === "completed"
          ? ("completed" as const)
          : run.status === "failed"
            ? ("failed" as const)
            : ("stopped" as const),
      text: answer.messageId === null && answer.turnItemId === null ? "" : answer.text.trim(),
    };
  });

  const settle: WorkTurns["Service"]["settle"] = Effect.fn("WorkTurns.settle")(
    function* (threadId, messageId) {
      let following = messageId;
      for (let count = 1; ; count += 1) {
        const ending = yield* settleOne(threadId, following);
        if (ending !== null) return ending;
        if (count > MAX_GO_ONS) return { outcome: "stopped", text: "" };
        following = yield* send({
          key: `${messageId}:go-on:${count}`,
          threadId,
          text: CONTINUE_PROMPT,
        });
      }
    },
  );

  const interrupt: WorkTurns["Service"]["interrupt"] = Effect.fn("WorkTurns.interrupt")(
    function* (threadId) {
      const shell = yield* threads.getThreadShell(threadId);
      if (shell === null || shell.activeRunId === null) return;
      yield* threads.interruptThread({
        projectId: shell.projectId,
        commandId: CommandId.make(`work:stop:${yield* random.uuidV4()}`),
        threadId,
        runId: shell.activeRunId,
        followRestart: true,
      });
    },
    Effect.ignore({ log: true }),
  );

  const release: WorkTurns["Service"]["release"] = Effect.fn("WorkTurns.release")(
    function* (threadId) {
      const { providerSessions } = yield* threads.getThreadRecords(threadId, ["providerSessions"]);
      for (const { id, status } of providerSessions) {
        if (status === "stopped") continue;
        yield* threads.dispatch({
          type: "provider-session.detach",
          commandId: CommandId.make(`work:release:${yield* random.uuidV4()}`),
          threadId,
          providerSessionId: id,
        });
      }
    },
    Effect.ignore({ log: true }),
  );

  return WorkTurns.of({ start, send, settle, interrupt, release });
});

export const layer = Layer.effect(WorkTurns, make);
