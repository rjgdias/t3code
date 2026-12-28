import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { SecondBrainError } from "@t3tools/contracts/secondBrain";
import * as Effect from "effect/Effect";

import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { loadCaller } from "../../threadAccess.ts";

const hints: Partial<Record<SecondBrainError["_tag"], string>> = {
  SecondBrainNoteChangedError: "Read it again and base the suggestion on the new text.",
  SecondBrainNoteExistsError: "Read it and pass its `revision` to suggest a change.",
  SecondBrainNoteNotFoundError: "Search with `t3_note_search`.",
  SecondBrainFolderUnavailableError: "The user has to fix the folder on the Second Brain page.",
  SecondBrainSecretRefusedError: "Suggest it again without that text, or say where it is kept.",
};

export const toNoteFailure = (error: SecondBrainError) =>
  new OrchestratorMcpFailure({
    code: error._tag === "SecondBrainOperationError" ? "orchestration_error" : "invalid_request",
    message: [error.message, hints[error._tag]].filter(Boolean).join(" "),
  });

/** The calling thread, unless a linked environment started its work: the notes are this owner's. */
export const callingThread = Effect.gen(function* () {
  const caller = yield* loadCaller();
  yield* assertNotLinked(caller, "use this environment's notes");
  const { thread } = yield* McpInvocationContext.requireThreadScope(caller.scope, "This tool");
  return { id: thread.threadId, title: caller.caller?.title ?? "" };
});
