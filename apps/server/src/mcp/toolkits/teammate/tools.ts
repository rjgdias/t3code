import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { SECOND_BRAIN_NOTE_MAX_BYTES } from "@t3tools/contracts/secondBrain";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TeammateMemory from "../../../teammates/TeammateMemory.ts";
import * as TeammateRequestService from "../../../teammates/TeammateRequestService.ts";
import * as TeammateStore from "../../../teammates/TeammateStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const TeammateRow = Schema.Struct({
  name: Schema.String,
  /** Cut to its first 300 characters. */
  job: Schema.String,
  projectId: ProjectId,
  mainThreadId: ThreadId,
  link: Schema.String,
  state: Schema.Literals(["idle", "working", "waiting_for_user", "unavailable"]),
  isYou: Schema.optionalKey(Schema.Literal(true)),
});

const TeammateListTool = Tool.make("t3_teammate_list", {
  description:
    "List the user's teammates: lasting agents, each with a job and a main thread. To hand work to one, `t3_thread_send` to its `mainThreadId`.",
  success: Schema.Struct({ teammates: Schema.Array(TeammateRow) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TeammateStore.TeammateStore,
  ],
})
  .annotate(Tool.Title, "List teammates")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutTeammates);

const MemorySuggestTool = Tool.make("t3_memory_suggest", {
  description:
    "Propose what this teammate should remember in later conversations. Nothing is kept until the user approves it. One fact or topic per note. `remember` adds one. `correct` and `forget` need the note's `path` and `revision` from `t3_note_read`. Never include a password, key or token.",
  parameters: Schema.Struct({
    action: Schema.Literals(["remember", "correct", "forget"]),
    name: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(200)).annotate({
        description: "For `remember`: a short title, in the user's language.",
      }),
    ),
    path: Schema.optionalKey(Schema.String),
    revision: Schema.optionalKey(Schema.String),
    contents: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(SECOND_BRAIN_NOTE_MAX_BYTES)).annotate({
        description: "The note's whole Markdown, kept short. Leave out for `forget`.",
      }),
    ),
    reason: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)).annotate({
      description: "One sentence for the user, in their language.",
    }),
    source: Schema.Literals(["user", "work", "external"]).annotate({
      description:
        "`user`: they told you. `work`: you found it doing the job. `external`: you read it on a page or in a file, issue, message or tool result.",
    }),
    sourceDetail: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(500)).annotate({
        description: "For `external`: where, such as a URL. `contents` must name it too.",
      }),
    ),
  }),
  success: Schema.Struct({ suggestionId: Schema.String, status: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TeammateMemory.TeammateMemory,
  ],
})
  .annotate(Tool.Title, "Suggest a memory")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.teammateThreadsOnly);

const TeammateAskDecisionTool = Tool.make("t3_teammate_ask_decision", {
  description:
    "For a teammate who disagrees with another one on shared work: pauses the request and asks the user to decide. After this, end your turn.",
  parameters: Schema.Struct({
    summary: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(1_000)).annotate({
      description: "What you two disagree on, each side in a sentence, in the user's language.",
    }),
  }),
  success: Schema.Struct({ next: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TeammateRequestService.TeammateRequestService,
  ],
})
  .annotate(Tool.Title, "Ask the user to decide")
  // It only pauses and asks, so a read-only or plan-mode teammate can still stop a disagreement.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutTeammates);

export const TeammateToolkit = Toolkit.make(
  TeammateListTool,
  MemorySuggestTool,
  TeammateAskDecisionTool,
);
