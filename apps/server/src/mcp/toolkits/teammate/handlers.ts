import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as TeammateMemory from "../../../teammates/TeammateMemory.ts";
import * as TeammateRequestService from "../../../teammates/TeammateRequestService.ts";
import * as TeammateStore from "../../../teammates/TeammateStore.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { callingThread, toNoteFailure } from "../secondBrain/noteAccess.ts";
import { TeammateToolkit } from "./tools.ts";

const JOB_PREVIEW_LENGTH = 300;

const stateOf = (shell: OrchestrationV2ThreadShell | null) => {
  if (shell === null || shell.deletedAt !== null) return "unavailable" as const;
  if (shell.pendingRuntimeRequest !== null) return "waiting_for_user" as const;
  return shell.activeRunId === null ? ("idle" as const) : ("working" as const);
};

export const layer = McpToolAccess.toLayer(TeammateToolkit, {
  t3_teammate_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      yield* assertNotLinked(caller, "read this environment's teammates");
      const teammates = yield* (yield* TeammateStore.TeammateStore).list;
      const rows = yield* Effect.forEach(teammates, (teammate) =>
        caller.threads.getThreadShell(teammate.mainThreadId).pipe(
          Effect.mapError(unavailable),
          Effect.map((shell) => {
            const job = Array.from(teammate.job);
            return {
              name: teammate.name,
              job:
                job.length > JOB_PREVIEW_LENGTH
                  ? `${job.slice(0, JOB_PREVIEW_LENGTH - 1).join("")}…`
                  : teammate.job,
              projectId: shell?.projectId ?? teammate.projectId,
              mainThreadId: teammate.mainThreadId,
              link: McpInvocationContext.threadLinkFor(
                caller.scope,
                teammate.mainThreadId,
                teammate.name,
              ),
              state: stateOf(shell),
              ...(caller.scope.thread?.threadId === teammate.mainThreadId
                ? { isYou: true as const }
                : {}),
            };
          }),
        ),
      );
      return { teammates: rows };
    }),
  ),
  t3_memory_suggest: McpToolAccess.actsAsCaller(({ source, sourceDetail, ...input }) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      const memory = yield* TeammateMemory.TeammateMemory;
      const { id } = yield* memory
        .suggest({
          ...input,
          source: { kind: source, ...(sourceDetail === undefined ? {} : { detail: sourceDetail }) },
          threadId: thread.id,
          threadTitle: thread.title,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "TeammateMemoryRefusedError"
              ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
              : toNoteFailure(error),
          ),
        );
      return {
        suggestionId: id,
        status: "Waiting for the user on this teammate's page. It is not remembered yet.",
      };
    }),
  ),
  t3_teammate_ask_decision: McpToolAccess.writes(({ summary }) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      yield* assertNotLinked(caller, "pause this environment's teammates");
      const senderThreadId = caller.scope.thread?.threadId;
      if (senderThreadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only a teammate's own agent can call this.",
        });
      }
      const requests = yield* TeammateRequestService.TeammateRequestService;
      yield* requests
        .askDecision({ senderThreadId, summary })
        .pipe(
          Effect.mapError(
            ({ message }) => new OrchestratorMcpFailure({ code: "invalid_request", message }),
          ),
        );
      return { next: "The user was asked. Say where the work stands and end your turn." };
    }),
  ),
});
