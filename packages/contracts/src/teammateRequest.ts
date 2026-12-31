import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { TeammateId } from "./teammate.ts";

export const TeammateRequestId = TrimmedNonEmptyString.pipe(Schema.brand("TeammateRequestId"));
export type TeammateRequestId = typeof TeammateRequestId.Type;

/** How many teammates one message may call. */
export const MAX_TEAMMATE_MENTIONS = 3;
/** How often teammates may hand one request to each other before a person decides. */
export const TEAMMATE_PASS_LIMIT = 6;
/** What a request keeps of a teammate's answer. The whole answer stays in their conversation. */
export const TEAMMATE_ANSWER_MAX_CHARS = 8_000;
const TEAMMATE_REQUEST_TEXT_MAX_CHARS = 120_000;
/** How long the canvas still draws a request that is over. It stays in the conversations. */
export const TEAMMATE_REQUEST_LINGER_MS = 60 * 60 * 1_000;

/** Kept as it was, so a request still shows who worked on it after a teammate is deleted. */
export const TeammateRequestPerson = Schema.Struct({
  teammateId: TeammateId,
  name: Schema.String,
  face: Schema.String,
  color: Schema.String,
});
export type TeammateRequestPerson = typeof TeammateRequestPerson.Type;

/** One turn of the request: the person's message, or one teammate passing the work to another. */
export const TeammateRequestRun = Schema.Struct({
  person: TeammateRequestPerson,
  /** The teammate that passed the work on. Null for a person, unset before this was kept. */
  from: Schema.optionalKey(Schema.NullOr(TeammateRequestPerson)),
  threadId: ThreadId,
  projectId: ProjectId,
  messageId: MessageId,
  /** Null until the message is accepted. */
  runId: Schema.NullOr(RunId),
  started: Schema.Boolean,
  ended: Schema.Boolean,
});
export type TeammateRequestRun = typeof TeammateRequestRun.Type;

export const TeammateRequestStatus = Schema.Literals([
  "sending",
  "queued",
  "working",
  /** Paused at the pass limit or on a disagreement, until a person decides. */
  "needs-decision",
  "done",
  "failed",
  "stopped",
]);
export type TeammateRequestStatus = typeof TeammateRequestStatus.Type;

export const TeammateRequestDecision = Schema.Struct({
  /** `approval`: a teammate asks for a yes to one action. Only `maestro.answerAsk` settles it. */
  reason: Schema.Literals(["limit", "disagreement", "approval"]),
  /** Who stopped, and who goes on if the person says so. */
  person: TeammateRequestPerson,
  summary: Schema.String,
  /**
   * An `approval` that is really a question about the project's rules: `projectRules.answer` settles
   * it. Not a reason of its own, because an older client refuses the whole list over one it does
   * not know.
   */
  questionId: Schema.optionalKey(Schema.String),
});
export type TeammateRequestDecision = typeof TeammateRequestDecision.Type;

export const TeammateRequestAnswer = Schema.Struct({
  person: TeammateRequestPerson,
  threadId: ThreadId,
  /** Empty when the turn ended without writing anything. */
  text: Schema.String,
  truncated: Schema.Boolean,
});
export type TeammateRequestAnswer = typeof TeammateRequestAnswer.Type;

export const TeammateRequest = Schema.Struct({
  id: TeammateRequestId,
  /** Shared by the requests that one message made. */
  groupId: TrimmedNonEmptyString,
  /** Null when no thread called the teammate, such as for work passed on from a routine. */
  originThreadId: Schema.NullOr(ThreadId),
  /** The project that thread was in when it asked. Unset before this was kept. */
  originProjectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  /** The plan of the Maestro this is a job of. A string: `maestro.ts` builds on this file. */
  planId: Schema.optionalKey(Schema.String),
  /** The teammate that was asked. */
  person: TeammateRequestPerson,
  excerpt: Schema.String,
  runs: Schema.Array(TeammateRequestRun),
  passes: NonNegativeInt,
  maxPasses: NonNegativeInt,
  status: TeammateRequestStatus,
  decision: Schema.NullOr(TeammateRequestDecision),
  answer: Schema.NullOr(TeammateRequestAnswer),
  error: Schema.NullOr(Schema.String),
  /** The message never reached the teammate. A turn that failed is not sent again. */
  canRetry: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type TeammateRequest = typeof TeammateRequest.Type;

export const isTeammateRequestOpen = (request: Pick<TeammateRequest, "status">): boolean =>
  request.status !== "done" && request.status !== "failed" && request.status !== "stopped";

/**
 * An older server knows only `threadId`; `teammateCanvas` says it takes a project, and `maestro`
 * that it takes all of them.
 */
export const TeammateRequestSubscribeInput = Schema.Union([
  Schema.Struct({ threadId: ThreadId }),
  Schema.Struct({ projectId: ProjectId }),
  Schema.Struct({ all: Schema.Literal(true) }),
]);
export type TeammateRequestSubscribeInput = typeof TeammateRequestSubscribeInput.Type;

/**
 * The requests a thread made or takes part in, or those of a project that are open or ended within
 * `TEAMMATE_REQUEST_LINGER_MS`: all of them first, then only what changed.
 */
export const TeammateRequestListResult = Schema.Struct({
  reset: Schema.Boolean,
  requests: ForwardCompatibleArray(TeammateRequest),
  removedIds: Schema.Array(TeammateRequestId),
});
export type TeammateRequestListResult = typeof TeammateRequestListResult.Type;

export const TeammateMentionSendInput = Schema.Struct({
  /** Chosen by the client, so sending the same message again reaches nobody twice. */
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  originThreadId: ThreadId,
  teammateIds: Schema.Array(TeammateId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_TEAMMATE_MENTIONS),
    Schema.isUnique(),
  ),
  text: Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(TEAMMATE_REQUEST_TEXT_MAX_CHARS),
  ),
  attachments: Schema.Array(ChatAttachment),
  context: Schema.optionalKey(OrchestrationMessageContext),
});
export type TeammateMentionSendInput = typeof TeammateMentionSendInput.Type;

export const TeammateMentionSendResult = Schema.Struct({
  requests: Schema.Array(TeammateRequest),
});
export type TeammateMentionSendResult = typeof TeammateMentionSendResult.Type;

export const TeammateRequestActionInput = Schema.Struct({ id: TeammateRequestId });
export type TeammateRequestActionInput = typeof TeammateRequestActionInput.Type;

export const TeammateRequestDecideInput = Schema.Struct({
  id: TeammateRequestId,
  action: Schema.Literals(["continue", "end"]),
});
export type TeammateRequestDecideInput = typeof TeammateRequestDecideInput.Type;

export const TeammateRequestResult = Schema.Struct({ request: TeammateRequest });
export type TeammateRequestResult = typeof TeammateRequestResult.Type;

export class TeammateRequestError extends Schema.TaggedError<TeammateRequestError>()(
  "TeammateRequestError",
  {
    reason: Schema.Literals(["not-found", "not-allowed", "pass-refused", "thread", "storage"]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
