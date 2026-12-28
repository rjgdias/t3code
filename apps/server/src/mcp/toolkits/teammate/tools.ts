import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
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

export const TeammateToolkit = Toolkit.make(TeammateListTool);
