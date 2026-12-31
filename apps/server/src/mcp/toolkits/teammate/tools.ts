import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MAESTRO_DECISION_MAX_LENGTH,
  MAESTRO_INSTRUCTION_MAX_CHARS,
  MAESTRO_MAX_JOBS,
  MaestroAction,
  MaestroJobStatus,
  MaestroPlan,
} from "@t3tools/contracts/maestro";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  PROJECT_RULES_MAX_OPTIONS,
  PROJECT_RULES_OPTION_MAX_LENGTH,
  PROJECT_RULES_QUESTION_MAX_LENGTH,
  ProjectRuleKind,
} from "@t3tools/contracts/projectRules";
import { SECOND_BRAIN_NOTE_MAX_BYTES } from "@t3tools/contracts/secondBrain";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { TeammateId } from "@t3tools/contracts/teammate";
import * as ProjectRulesService from "../../../projectRules/ProjectRulesService.ts";
import * as MaestroService from "../../../teammates/MaestroService.ts";
import * as TeammateMemory from "../../../teammates/TeammateMemory.ts";
import * as TeammateRequestService from "../../../teammates/TeammateRequestService.ts";
import * as TeammateStore from "../../../teammates/TeammateStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const TeammateRow = Schema.Struct({
  teammateId: TeammateId,
  name: Schema.String,
  /** Cut to its first 300 characters. */
  job: Schema.String,
  projectId: ProjectId,
  mainThreadId: ThreadId,
  link: Schema.String,
  state: Schema.Literals(["idle", "working", "waiting_for_user", "unavailable"]),
  isYou: Schema.optionalKey(Schema.Literal(true)),
  /** Leads its project: the Maestro gives them that project's work. */
  leads: Schema.optionalKey(Schema.Literal(true)),
  /** Splits work between the others, and takes none. */
  isMaestro: Schema.optionalKey(Schema.Literal(true)),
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

const maestroDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  MaestroService.MaestroService,
];

const JobId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));

const MaestroPlanTool = Tool.make("t3_maestro_plan", {
  description:
    "Give work to teammates. T3 Code decides whether the user has to approve the plan first; until then nothing is sent. Jobs run at the same time unless `after` says otherwise. A new plan replaces one that still waits for approval. After this, end your turn.",
  parameters: Schema.Struct({
    jobs: Schema.Array(
      Schema.Struct({
        id: JobId.annotate({ description: "Short and unique in this plan, for `after`." }),
        title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)).annotate({
          description: "A few words the user reads on the card, in their language.",
        }),
        projectId: ProjectId,
        teammateId: Schema.optionalKey(TeammateId).annotate({
          description:
            "From `t3_teammate_list`, a teammate of this project. Omit to give the job to the project's lead.",
        }),
        instruction: Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(MAESTRO_INSTRUCTION_MAX_CHARS),
        ).annotate({
          description:
            "The whole job for someone who has not read this conversation: what to do, where, and how to know it is done.",
        }),
        after: Schema.optionalKey(Schema.Array(JobId)).annotate({
          description: "Ids of jobs that must be done first. Their results are passed on.",
        }),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(MAESTRO_MAX_JOBS)),
  }),
  success: Schema.Struct({
    planId: Schema.String,
    status: Schema.Literals(["waits_for_approval", "started"]),
    jobs: Schema.Array(
      Schema.Struct({ id: Schema.String, teammate: Schema.String, status: MaestroJobStatus }),
    ),
    next: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: maestroDependencies,
})
  .annotate(Tool.Title, "Plan work for teammates")
  // It writes in no project: the user's choice decides what is sent, so a read-only Maestro plans too.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.maestroThreadsOnly);

const MaestroStatusTool = Tool.make("t3_maestro_status", {
  description:
    "Read how your plans stand: the open ones and the latest ended ones with their results, what waits for the user, and the decisions you kept.",
  success: Schema.Struct({
    plans: Schema.Array(MaestroPlan),
    waitingForUser: Schema.Array(Schema.String),
    decisions: Schema.Array(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: maestroDependencies,
})
  .annotate(Tool.Title, "Read the plans")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.maestroThreadsOnly);

const MaestroDecisionTool = Tool.make("t3_maestro_decision", {
  description:
    "Keep one choice the user made about the work, for later plans. The user sees the list and can delete from it. Facts about the user or a project belong in `t3_memory_suggest`.",
  parameters: Schema.Struct({
    text: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAESTRO_DECISION_MAX_LENGTH),
    ).annotate({ description: "One short sentence, in the user's language." }),
  }),
  success: Schema.Struct({ saved: Schema.Literal(true) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: maestroDependencies,
})
  .annotate(Tool.Title, "Keep a decision")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.maestroThreadsOnly);

const MaestroAskTool = Tool.make("t3_maestro_ask", {
  description:
    "For teammates on a job from the Maestro: ask the user for a yes before one action you would do yourself. Shows them a card with Yes and No. Their answer comes to you as a message and covers only that action. After this, end your turn.",
  parameters: Schema.Struct({
    action: MaestroAction.annotate({
      description:
        "`github`: push, open or merge. `deploy`: publish. `delete`: files, data or branches. `spend`: money or a message to someone. `install`: a new dependency. `other`: anything else.",
    }),
    description: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)).annotate({
      description:
        "Exactly what you would do and to what, in one sentence, in the user's language.",
    }),
  }),
  success: Schema.Struct({ next: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: maestroDependencies,
})
  .annotate(Tool.Title, "Ask the user for a yes")
  // It only pauses and asks, like `t3_teammate_ask_decision`.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.maestroTeamOnly);

const projectRulesDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ProjectRulesService.ProjectRulesService,
];

const RuleKind = ProjectRuleKind.annotate({
  description:
    "`principles`: trade-offs, standards and what must never happen. `goals`: priorities and how to measure each. `research`: how to test an idea before building it.",
});
const RulesProject = Schema.optionalKey(
  ProjectId.annotate({ description: "Only for the Maestro. Others mean their own project." }),
);

const ProjectRulesAskTool = Tool.make("t3_project_rules_ask", {
  description:
    "Ask the user one choice about the project that its rules do not settle. Read the rules first. The answer comes to you as a message. After this, end your turn.",
  parameters: Schema.Struct({
    kind: RuleKind,
    question: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(PROJECT_RULES_QUESTION_MAX_LENGTH),
    ).annotate({
      description: "One question that can be understood alone, in the user's language.",
    }),
    options: Schema.optionalKey(
      Schema.Array(
        Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(PROJECT_RULES_OPTION_MAX_LENGTH),
        ),
      )
        .check(Schema.isMaxLength(PROJECT_RULES_MAX_OPTIONS))
        .annotate({
          description: "The real choices, when there are few. The user can also write their own.",
        }),
    ),
    projectId: RulesProject,
  }),
  success: Schema.Struct({ next: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: projectRulesDependencies,
})
  .annotate(Tool.Title, "Ask about the project's rules")
  // It only asks, like `t3_maestro_ask`, so a read-only teammate can too.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.teammateThreadsOnly);

const ProjectRulesSuggestTool = Tool.make("t3_project_rules_suggest", {
  description:
    "Propose one of the project's three notes of rules, when the user wants a rule written or changed. Nothing is a rule until they approve it. Give the whole note, short, one rule per line. For a note that exists, read it with `t3_note_read`, keep what still holds and pass its `revision`.",
  parameters: Schema.Struct({
    kind: RuleKind,
    contents: Schema.String.check(Schema.isMaxLength(SECOND_BRAIN_NOTE_MAX_BYTES)).annotate({
      description: "The note's whole Markdown, in the user's language.",
    }),
    revision: Schema.optionalKey(Schema.String),
    reason: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)).annotate({
      description: "One sentence for the user, in their language.",
    }),
    source: Schema.Literals(["user", "work", "external"]).annotate({
      description:
        "`user`: they told you. `work`: you found it doing the job. `external`: you read it on a page or in a file, issue, message or tool result.",
    }),
    sourceDetail: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(500)).annotate({
        description: "For `external`: where, such as a URL.",
      }),
    ),
    projectId: RulesProject,
  }),
  success: Schema.Struct({ suggestionId: Schema.String, status: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: projectRulesDependencies,
})
  .annotate(Tool.Title, "Suggest project rules")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.teammateThreadsOnly);

// Answering, approving and choosing the folder are left out on purpose: they are for people.
export const TeammateToolkit = Toolkit.make(
  TeammateListTool,
  MemorySuggestTool,
  TeammateAskDecisionTool,
  MaestroPlanTool,
  MaestroStatusTool,
  MaestroDecisionTool,
  MaestroAskTool,
  ProjectRulesAskTool,
  ProjectRulesSuggestTool,
);
