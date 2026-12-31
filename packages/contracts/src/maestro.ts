import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { Teammate, TeammateId, TeammateSaveInput, TeammateStorageProblem } from "./teammate.ts";
import { TeammateRequestId, TeammateRequestPerson } from "./teammateRequest.ts";

/** The `role` of the one teammate that splits work between the others. */
export const MAESTRO_ROLE = "maestro";
export const isMaestro = (teammate: Pick<Teammate, "role">): boolean =>
  teammate.role === MAESTRO_ROLE;

/** Heads what T3 Code writes to the Maestro. Clients match it to show it in the user's language. */
export const MAESTRO_NEWS_SUMMARY = "News from the teammates";

/** Jobs that run at the same time, over all plans. The others wait their turn. */
export const MAESTRO_MAX_PARALLEL_JOBS = 3;
export const MAESTRO_MAX_JOBS = 20;
export const MAESTRO_INSTRUCTION_MAX_CHARS = 4_000;
/** What a plan keeps of each result. The whole answer stays in the teammate's conversation. */
export const MAESTRO_RESULT_MAX_CHARS = 1_000;
export const MAESTRO_MAX_OWN_RULES = 10;
export const MAESTRO_OWN_RULE_MAX_LENGTH = 120;
/** In UTF-8 bytes, for all of them together: they share a context entry that Codex cuts at 4,000. */
export const MAESTRO_OWN_RULES_MAX_BYTES = 900;
export const MAESTRO_MAX_DECISIONS = 40;
export const MAESTRO_DECISION_MAX_LENGTH = 200;

const textEncoder = new TextEncoder();
export const maestroOwnRulesBytes = (rules: ReadonlyArray<string>): number =>
  rules.reduce((sum, rule) => sum + textEncoder.encode(rule).length, 0);

/** What the user can ask to be consulted about. `other` is for what is on no list. */
export const MaestroAction = Schema.Literals([
  "github",
  "deploy",
  "delete",
  "spend",
  "install",
  "other",
]);
export type MaestroAction = typeof MaestroAction.Type;

export const MAESTRO_RULE_ACTIONS = [
  "github",
  "deploy",
  "delete",
  "spend",
  "install",
] as const satisfies ReadonlyArray<MaestroAction>;

export const MaestroPlanPolicy = Schema.Literals(["several", "always", "never"]);
export type MaestroPlanPolicy = typeof MaestroPlanPolicy.Type;

export const MaestroPreferences = Schema.Struct({
  /** When a plan waits for the user: with more than one teammate, always, or never. */
  planPolicy: MaestroPlanPolicy,
  /** The listed actions that always need a yes. */
  askFor: Schema.Array(MaestroAction),
  /** The user's own additions to that list. */
  ownRules: Schema.Array(
    TrimmedNonEmptyString.check(Schema.isMaxLength(MAESTRO_OWN_RULE_MAX_LENGTH)),
  ).check(
    Schema.isMaxLength(MAESTRO_MAX_OWN_RULES),
    Schema.makeFilter(
      (rules) =>
        maestroOwnRulesBytes(rules) <= MAESTRO_OWN_RULES_MAX_BYTES ||
        `Expected at most ${MAESTRO_OWN_RULES_MAX_BYTES} bytes of text.`,
    ),
  ),
});
export type MaestroPreferences = typeof MaestroPreferences.Type;

export const DEFAULT_MAESTRO_PREFERENCES: MaestroPreferences = {
  planPolicy: "several",
  askFor: ["github", "deploy", "delete", "spend"],
  ownRules: [],
};

export const MaestroPlanId = TrimmedNonEmptyString.pipe(Schema.brand("MaestroPlanId"));
export type MaestroPlanId = typeof MaestroPlanId.Type;

export const MaestroJobStatus = Schema.Literals([
  /** Not sent: its plan is not approved, or it waits for a place or for another job. */
  "waiting",
  /** Written before anything goes out, so a restart asks for the same send again. */
  "sending",
  "queued",
  "working",
  /** The teammate waits for the user. */
  "needs-you",
  "done",
  "failed",
  "stopped",
  /** It never ran to its end: `reason` says why. */
  "not-done",
]);
export type MaestroJobStatus = typeof MaestroJobStatus.Type;

export const MaestroJob = Schema.Struct({
  /** Chosen by the plan, and unique in it. */
  id: TrimmedNonEmptyString,
  title: Schema.String,
  projectId: ProjectId,
  /** Copied, so the plan still reads right once the project or the teammate is gone. */
  projectTitle: Schema.String,
  person: TeammateRequestPerson,
  /** They were given the job as the project's lead. */
  lead: Schema.Boolean,
  instruction: Schema.String,
  after: Schema.Array(Schema.String),
  status: MaestroJobStatus,
  requestId: Schema.NullOr(TeammateRequestId),
  threadId: Schema.NullOr(ThreadId),
  /** The start of the teammate's answer. */
  result: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(
    Schema.Literals(["teammate-gone", "project-gone", "dependency", "maestro-gone", "lost"]),
  ),
  error: Schema.NullOr(Schema.String),
  /** When it was over. Unset before this was kept, and while it is not. */
  endedAt: Schema.optionalKey(IsoDateTime),
  /** `pair`: two teammates do it apart and two others review both without knowing who did which. */
  mode: Schema.optionalKey(Schema.Literal("pair")),
  /** Why the Maestro asked for a pair. Stays when the job runs with one. */
  modeReason: Schema.optionalKey(Schema.String),
});
export type MaestroJob = typeof MaestroJob.Type;

export const MaestroPlan = Schema.Struct({
  id: MaestroPlanId,
  /** The Maestro's conversation the plan was made in. */
  threadId: ThreadId,
  /** The user message the plan answers. Null for a turn that no message started. */
  messageId: Schema.NullOr(MessageId),
  status: Schema.Literals(["pending", "running", "done", "stopped", "replaced"]),
  jobs: Schema.Array(MaestroJob),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type MaestroPlan = typeof MaestroPlan.Type;

export const isMaestroPlanOpen = (plan: Pick<MaestroPlan, "status">): boolean =>
  plan.status === "pending" || plan.status === "running";

export const isMaestroJobOver = (job: Pick<MaestroJob, "status">): boolean =>
  job.status === "done" ||
  job.status === "failed" ||
  job.status === "stopped" ||
  job.status === "not-done";

export const MaestroAskId = TrimmedNonEmptyString.pipe(Schema.brand("MaestroAskId"));
export type MaestroAskId = typeof MaestroAskId.Type;

/** One action a teammate, or the Maestro itself, may not take before the user says yes. */
export const MaestroAsk = Schema.Struct({
  id: MaestroAskId,
  /** The Maestro's conversation, where the card is. */
  threadId: ThreadId,
  /** Null for the Maestro's own. */
  requestId: Schema.NullOr(TeammateRequestId),
  planId: Schema.NullOr(MaestroPlanId),
  person: TeammateRequestPerson,
  projectTitle: Schema.NullOr(Schema.String),
  /** Where the one who asks is working. */
  askerThreadId: ThreadId,
  action: MaestroAction,
  description: Schema.String,
  /** The action is on the user's list. */
  listed: Schema.Boolean,
  /** `gone`: the work it was for ended without an answer. */
  status: Schema.Literals(["open", "allowed", "refused", "gone"]),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type MaestroAsk = typeof MaestroAsk.Type;

export const MaestroDecisionId = TrimmedNonEmptyString.pipe(Schema.brand("MaestroDecisionId"));
export type MaestroDecisionId = typeof MaestroDecisionId.Type;

export const MaestroDecision = Schema.Struct({
  id: MaestroDecisionId,
  text: Schema.String,
  createdAt: IsoDateTime,
});
export type MaestroDecision = typeof MaestroDecision.Type;

export const MaestroSubscribeInput = Schema.Struct({});
export type MaestroSubscribeInput = typeof MaestroSubscribeInput.Type;

/** All plans first, then only those that changed. The rest is small and always whole. */
export const MaestroUpdate = Schema.Struct({
  reset: Schema.Boolean,
  preferences: MaestroPreferences,
  plans: ForwardCompatibleArray(MaestroPlan),
  removedPlanIds: Schema.Array(MaestroPlanId),
  asks: ForwardCompatibleArray(MaestroAsk),
  decisions: ForwardCompatibleArray(MaestroDecision),
  storageProblem: Schema.optionalKey(TeammateStorageProblem),
});
export type MaestroUpdate = typeof MaestroUpdate.Type;

export const MaestroSaveInput = Schema.Struct({
  id: TeammateId,
  /** The `updatedAt` an edit is based on. Omit to create. */
  expectedUpdatedAt: Schema.optionalKey(IsoDateTime),
  name: TeammateSaveInput.fields.name,
  /** Shown on its page. What the Maestro really does is fixed. */
  job: TeammateSaveInput.fields.job,
  face: TrimmedNonEmptyString,
  color: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  preferences: MaestroPreferences,
  /** The lead of each project named here. Projects left out keep theirs. */
  leads: Schema.Array(
    Schema.Struct({ projectId: ProjectId, teammateId: Schema.NullOr(TeammateId) }),
  ),
});
export type MaestroSaveInput = typeof MaestroSaveInput.Type;

export const MaestroSaveResult = Schema.Struct({ teammate: Teammate });
export type MaestroSaveResult = typeof MaestroSaveResult.Type;

export const MaestroDecidePlanInput = Schema.Struct({
  id: MaestroPlanId,
  /** `start` works once, on a plan that still waits. `stop` ends its open jobs. */
  action: Schema.Literals(["start", "stop"]),
});
export type MaestroDecidePlanInput = typeof MaestroDecidePlanInput.Type;

/** Works until the job starts. Two on a plan that already runs is the person's yes to it. */
export const MaestroSetJobModeInput = Schema.Struct({
  planId: MaestroPlanId,
  jobId: TrimmedNonEmptyString,
  mode: Schema.Literals(["pair", "single"]),
});
export type MaestroSetJobModeInput = typeof MaestroSetJobModeInput.Type;

export const MaestroAnswerAskInput = Schema.Struct({
  id: MaestroAskId,
  allow: Schema.Boolean,
});
export type MaestroAnswerAskInput = typeof MaestroAnswerAskInput.Type;

export const MaestroDeleteDecisionInput = Schema.Struct({ id: MaestroDecisionId });
export type MaestroDeleteDecisionInput = typeof MaestroDeleteDecisionInput.Type;

export class MaestroError extends Schema.TaggedError<MaestroError>()("MaestroError", {
  reason: Schema.Literals(["not-found", "not-allowed", "invalid-plan", "work", "storage"]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
