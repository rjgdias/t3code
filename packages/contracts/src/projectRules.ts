import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { SecondBrainFolderState } from "./secondBrain.ts";
import { TeammateId, TeammateStorageProblem } from "./teammate.ts";
import { TeammateRequestPerson } from "./teammateRequest.ts";

/** Holds a folder of rules per project, inside the notes folder. */
export const PROJECT_RULES_ROOT = "Regras";

/** `principles`: trade-offs and what must never happen. `goals`: priorities. `research`: how to test an idea. */
export const ProjectRuleKind = Schema.Literals(["principles", "goals", "research"]);
export type ProjectRuleKind = typeof ProjectRuleKind.Type;
export const PROJECT_RULE_KINDS = ProjectRuleKind.literals;

/** Without accents, which macOS and Windows may write in two ways when the folder is synced. */
export const PROJECT_RULE_FILES: Record<ProjectRuleKind, string> = {
  principles: "principios.md",
  goals: "metas.md",
  research: "pesquisa.md",
};
export const PROJECT_RULE_TITLES: Record<ProjectRuleKind, string> = {
  principles: "Princípios",
  goals: "Metas",
  research: "Pesquisa",
};

/** Heads the answer T3 Code sends to the agent. Clients match it to show it in the user's language. */
export const PROJECT_RULES_ANSWER_SUMMARY = "Your answer about the project's rules";
/** Starts the id of every message that carries such an answer, so guests are not shown it. */
export const PROJECT_RULES_ANSWER_MESSAGE_PREFIX = "message:project-rules-answer:";

export const PROJECT_RULES_QUESTION_MAX_LENGTH = 500;
export const PROJECT_RULES_OPTION_MAX_LENGTH = 160;
export const PROJECT_RULES_MAX_OPTIONS = 4;
export const PROJECT_RULES_ANSWER_MAX_LENGTH = 2_000;

export const ProjectRulesQuestionId = TrimmedNonEmptyString.pipe(
  Schema.brand("ProjectRulesQuestionId"),
);
export type ProjectRulesQuestionId = typeof ProjectRulesQuestionId.Type;

/** What came of turning an answer into a rule. A failed one can be tried again. */
export const ProjectRuleDraft = Schema.Union([
  Schema.Struct({ status: Schema.Literal("suggested"), suggestionId: Schema.String }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    /** `busy`: another suggestion for the note waits. `folder`: the user has to choose a folder. */
    problem: Schema.Literals(["busy", "folder", "secret", "failed"]),
  }),
]);
export type ProjectRuleDraft = typeof ProjectRuleDraft.Type;

/** A choice the project's rules do not settle, which an agent left to the user. */
export const ProjectRulesQuestion = Schema.Struct({
  id: ProjectRulesQuestionId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  /** The conversation that waits for the answer. */
  threadId: ThreadId,
  person: TeammateRequestPerson,
  /** The note the answer would belong in. */
  kind: ProjectRuleKind,
  question: Schema.String,
  options: Schema.Array(Schema.String),
  /** `gone`: the work it was for ended without an answer. */
  status: Schema.Literals(["open", "answered", "gone"]),
  /** Null while open, and when the user chose not to answer. */
  answer: Schema.NullOr(Schema.String),
  /** Null when the answer was not meant to become a rule. */
  rule: Schema.NullOr(ProjectRuleDraft),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ProjectRulesQuestion = typeof ProjectRulesQuestion.Type;

export const ProjectRuleNote = Schema.Struct({
  kind: ProjectRuleKind,
  /** Null until the project has a folder. */
  path: Schema.NullOr(Schema.String),
  /** Null when nothing is written yet. */
  updatedAt: Schema.NullOr(IsoDateTime),
  /** Why agents are not given this note. */
  excluded: Schema.optionalKey(Schema.Literals(["secret", "unreadable"])),
  /** A change to this note that waits for the user. */
  suggestionId: Schema.NullOr(Schema.String),
});
export type ProjectRuleNote = typeof ProjectRuleNote.Type;

export const ProjectRulesState = Schema.Struct({
  projectId: ProjectId,
  /** Belongs to the project, whatever it is called later. Null until the first rule. */
  folder: Schema.NullOr(Schema.String),
  /**
   * Folders that no project here uses and that may hold these rules. Without a `folder` the user has
   * to choose first. With one, they are offered only while it has no rules, as after a rename.
   */
  folderChoices: Schema.Array(Schema.String),
  folderState: SecondBrainFolderState,
  notes: Schema.Array(ProjectRuleNote),
});
export type ProjectRulesState = typeof ProjectRulesState.Type;

export const ProjectRulesSubscribeInput = Schema.Struct({
  /** The project whose notes are wanted. Null for the questions alone. */
  projectId: Schema.NullOr(ProjectId),
});
export type ProjectRulesSubscribeInput = typeof ProjectRulesSubscribeInput.Type;

export const ProjectRulesUpdate = Schema.Struct({
  /** Every open question and the latest answered ones, of all projects, oldest first. */
  questions: ForwardCompatibleArray(ProjectRulesQuestion),
  /** Null without a project, and while the notes folder cannot be read. */
  project: Schema.NullOr(ProjectRulesState),
  /** Which folder holds the rules of which project, to tell whose note a suggestion is for. */
  folders: Schema.optionalKey(
    Schema.Array(Schema.Struct({ projectId: ProjectId, folder: Schema.String })),
  ),
  storageProblem: Schema.optionalKey(TeammateStorageProblem),
});
export type ProjectRulesUpdate = typeof ProjectRulesUpdate.Type;

export const ProjectRulesSetFolderInput = Schema.Struct({
  projectId: ProjectId,
  /** One of `folderChoices`, with its notes. Null makes one, unless the project has one already. */
  folder: Schema.NullOr(Schema.String),
});
export type ProjectRulesSetFolderInput = typeof ProjectRulesSetFolderInput.Type;

export const ProjectRulesSetFolderResult = Schema.Struct({ folder: Schema.String });
export type ProjectRulesSetFolderResult = typeof ProjectRulesSetFolderResult.Type;

export const ProjectRulesAnswerInput = Schema.Struct({
  id: ProjectRulesQuestionId,
  /** Null lets the agent go on without an answer. */
  answer: Schema.NullOr(
    TrimmedNonEmptyString.check(Schema.isMaxLength(PROJECT_RULES_ANSWER_MAX_LENGTH)),
  ),
  /** Suggests the answer as a rule, which the user still has to approve. */
  makeRule: Schema.Boolean,
});
export type ProjectRulesAnswerInput = typeof ProjectRulesAnswerInput.Type;

export const ProjectRulesQuestionInput = Schema.Struct({ id: ProjectRulesQuestionId });
export type ProjectRulesQuestionInput = typeof ProjectRulesQuestionInput.Type;

/** The question as it stands: an answer given in another window first is the one that holds. */
export const ProjectRulesQuestionResult = Schema.Struct({ question: ProjectRulesQuestion });
export type ProjectRulesQuestionResult = typeof ProjectRulesQuestionResult.Type;

export const ProjectRulesInterviewInput = Schema.Struct({
  projectId: ProjectId,
  /** Chosen by the client, so a second click starts nothing. */
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  /** The user's own message, in their language. */
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
});
export type ProjectRulesInterviewInput = typeof ProjectRulesInterviewInput.Type;

export const ProjectRulesInterviewResult = Schema.Struct({
  teammateId: TeammateId,
  threadId: ThreadId,
});
export type ProjectRulesInterviewResult = typeof ProjectRulesInterviewResult.Type;

export class ProjectRulesError extends Schema.TaggedError<ProjectRulesError>()(
  "ProjectRulesError",
  {
    /** `no-interviewer`: neither a planner in the project nor a Maestro. */
    reason: Schema.Literals([
      "not-found",
      "not-allowed",
      "folder",
      "no-interviewer",
      "work",
      "storage",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
