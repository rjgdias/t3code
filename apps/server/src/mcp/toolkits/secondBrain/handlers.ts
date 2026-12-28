import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { SecondBrainError } from "@t3tools/contracts/secondBrain";
import * as Effect from "effect/Effect";

import * as SecondBrain from "../../../secondBrain/SecondBrain.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { loadCaller } from "../../threadAccess.ts";
import { SecondBrainToolkit } from "./tools.ts";

/** One read's share of a note, so a long one does not fill the agent's context. */
const READ_LENGTH = 60_000;

const hints: Partial<Record<SecondBrainError["_tag"], string>> = {
  SecondBrainNoteChangedError: "Read it again and base the suggestion on the new text.",
  SecondBrainNoteExistsError: "Read it and pass its `revision` to suggest a change.",
  SecondBrainNoteNotFoundError: "Search with `t3_note_search`.",
  SecondBrainFolderUnavailableError: "The user has to fix the folder on the Second Brain page.",
};

const toFailure = (error: SecondBrainError) =>
  new OrchestratorMcpFailure({
    code: error._tag === "SecondBrainOperationError" ? "orchestration_error" : "invalid_request",
    message: [error.message, hints[error._tag]].filter(Boolean).join(" "),
  });

/** The calling thread, unless a linked environment started its work: the notes are this owner's. */
const callingThread = Effect.gen(function* () {
  const caller = yield* loadCaller();
  yield* assertNotLinked(caller, "use this environment's notes");
  const { thread } = yield* McpInvocationContext.requireThreadScope(caller.scope, "This tool");
  return { id: thread.threadId, title: caller.caller?.title ?? "" };
});

export const layer = McpToolAccess.toLayer(SecondBrainToolkit, {
  t3_note_search: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      yield* callingThread;
      const brain = yield* SecondBrain.SecondBrain;
      const { matches, truncated, partial } = yield* brain
        .search(query)
        .pipe(Effect.mapError(toFailure));
      const found =
        matches.length > 0
          ? `Found ${matches.length} ${matches.length === 1 ? "note" : "notes"}${truncated ? ", and more matched. Add words to narrow it" : ""}.`
          : partial
            ? "No match in the notes read so far."
            : "No relevant note exists. Tell the user so if they expected one.";
      return {
        matches,
        result: partial
          ? `${found} Some notes could not be read in time, so there can be others. Search again later.`
          : found,
      };
    }),
  ),
  t3_note_read: McpToolAccess.readsAsCaller(({ path, offset = 0 }) =>
    Effect.gen(function* () {
      yield* callingThread;
      const brain = yield* SecondBrain.SecondBrain;
      const note = yield* brain.read(path).pipe(Effect.mapError(toFailure));
      const end = offset + READ_LENGTH;
      return {
        ...note,
        contents: note.contents.slice(offset, end),
        ...(end < note.contents.length ? { nextOffset: end } : {}),
      };
    }),
  ),
  t3_note_suggest: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      const brain = yield* SecondBrain.SecondBrain;
      const { id } = yield* brain
        .suggest({ ...input, threadId: thread.id, threadTitle: thread.title })
        .pipe(Effect.mapError(toFailure));
      return {
        suggestionId: id,
        status: "Waiting for the user on the Second Brain page. Nothing was written yet.",
      };
    }),
  ),
});
