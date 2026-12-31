import {
  CommandId,
  MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { isMaestro } from "@t3tools/contracts/maestro";
import { PROJECT_RULES_ANSWER_MESSAGE_PREFIX } from "@t3tools/contracts/projectRules";
import type { Teammate, TeammateId } from "@t3tools/contracts/teammate";
import {
  isTeammateRequestOpen,
  TEAMMATE_ANSWER_MAX_CHARS,
  TEAMMATE_PASS_LIMIT,
  TEAMMATE_REQUEST_LINGER_MS,
  type TeammateMentionSendInput,
  type TeammateMentionSendResult,
  type TeammateRequest,
  type TeammateRequestDecideInput,
  TeammateRequestError,
  TeammateRequestId,
  type TeammateRequestListResult,
  type TeammateRequestPerson,
  type TeammateRequestResult,
  type TeammateRequestRun,
  type TeammateRequestSubscribeInput,
} from "@t3tools/contracts/teammateRequest";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import { GATEKEEPER_ROLE } from "@t3tools/contracts/gatekeeper";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import { resumeMessage } from "./maestro.logic.ts";
import * as TeammateRequestStore from "./TeammateRequestStore.ts";
import type { StoredTeammateRequest } from "./TeammateRequestStore.ts";
import * as TeammateService from "./TeammateService.ts";
import * as TeammateStore from "./TeammateStore.ts";

const WAIT_MS = Duration.toMillis(Duration.hours(24));
const EXCERPT_MAX_CHARS = 400;
const SUMMARY_MAX_CHARS = 1_000;
const REPORT_MAX_CHARS = 4_000;

/** What an agent's send needs to know about the request it counts against. */
export interface TeammatePass {
  readonly requestId: TeammateRequestId;
  readonly messageId: MessageId;
}

/**
 * Follows what a person asked a teammate for with @, and counts how often teammates pass it on.
 * It starts and stops work only through the threads' own queue. The answer is kept here and not
 * sent to the thread that asked: a message there would start that thread's agent.
 */
export class TeammateRequestService extends Context.Service<
  TeammateRequestService,
  {
    readonly changes: (
      input: TeammateRequestSubscribeInput,
    ) => Stream.Stream<TeammateRequestListResult>;
    /** For people only. Sending the same `requestId` again reaches nobody twice. */
    readonly send: (
      input: TeammateMentionSendInput,
    ) => Effect.Effect<TeammateMentionSendResult, TeammateRequestError>;
    readonly retry: (
      id: TeammateRequestId,
    ) => Effect.Effect<TeammateRequestResult, TeammateRequestError>;
    /** Ends this request's turns, queued or running, and no other work of the same teammates. */
    readonly stop: (
      id: TeammateRequestId,
    ) => Effect.Effect<TeammateRequestResult, TeammateRequestError>;
    readonly decide: (
      input: TeammateRequestDecideInput,
    ) => Effect.Effect<TeammateRequestResult, TeammateRequestError>;
    /**
     * Counts an agent's message from one teammate to another before it is sent, or refuses it. Null
     * when it is not one. The same `messageId` counts once.
     */
    readonly admitPass: (input: {
      readonly senderThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly messageId: MessageId;
    }) => Effect.Effect<TeammatePass | null, TeammateRequestError>;
    /** Ties an admitted pass to its turn. With null, takes it back unless its message arrived. */
    readonly settlePass: (pass: TeammatePass, runId: RunId | null) => Effect.Effect<void>;
    /** A teammate stops passing the work on and leaves the choice to the person. */
    readonly askDecision: (input: {
      readonly senderThreadId: ThreadId;
      readonly summary: string;
    }) => Effect.Effect<void, TeammateRequestError>;
    /**
     * Sends one job of the Maestro's plan, as the Maestro and never as the person. The id is the
     * job's own, so a repeat finds what the first one made.
     */
    readonly sendJob: (input: {
      readonly id: TeammateRequestId;
      readonly planId: string;
      readonly teammateId: TeammateId;
      readonly originThreadId: ThreadId;
      readonly title: string;
      readonly text: string;
    }) => Effect.Effect<void, TeammateRequestError>;
    /** Pauses the Maestro's job a teammate works on until the person answers `summary`. */
    readonly askApproval: (input: {
      readonly senderThreadId: ThreadId;
      readonly summary: string;
      readonly askId: string;
    }) => Effect.Effect<StoredTeammateRequest, TeammateRequestError>;
    /**
     * The same pause for a question about the project's rules. Null when the sender works on no job
     * of the Maestro, so there is nothing to pause.
     */
    readonly askQuestion: (input: {
      readonly senderThreadId: ThreadId;
      readonly summary: string;
      readonly questionId: string;
    }) => Effect.Effect<StoredTeammateRequest | null, TeammateRequestError>;
    /** `answerApproval` for that question. An answer to an earlier one settles nothing. */
    readonly answerQuestion: (
      id: TeammateRequestId,
      questionId: string,
      text: string,
    ) => Effect.Effect<void, TeammateRequestError>;
    /** Gives the person's answer to whoever asked. Does nothing once the job no longer waits. */
    readonly answerApproval: (
      id: TeammateRequestId,
      text: string,
    ) => Effect.Effect<void, TeammateRequestError>;
  }
>()("t3/teammates/TeammateRequestService") {}

const personOf = (teammate: Teammate): TeammateRequestPerson => ({
  teammateId: teammate.id,
  name: teammate.name,
  face: teammate.face,
  color: teammate.color,
});

const cut = (text: string, max: number) =>
  text.length <= max ? text : `${graphemePrefix(text, max - 1)}…`;

/** Chip references read as their labels. */
const excerptOf = (text: string) => {
  let plain = text;
  for (const { source, label } of collectComposerContextReferences(text)) {
    plain = plain.replace(source, label);
  }
  return cut(plain.trim(), EXCERPT_MAX_CHARS);
};

/** The Maestro is told of a job that could not be sent, and plans it again. */
const canRetry = ({ status, outgoing, planId }: StoredTeammateRequest) =>
  status === "failed" && outgoing !== null && planId === undefined;

const shown = (stored: StoredTeammateRequest): TeammateRequest => {
  const {
    outgoing: _outgoing,
    askId: _askId,
    reports: _reports,
    owesResume: _owesResume,
    ...request
  } = stored;
  return { ...request, canRetry: canRetry(stored) };
};

const refusal = (message: string) => new TeammateRequestError({ reason: "pass-refused", message });

/** Sent whole first, then only the requests that changed or left the list. */
const asUpdates = <E, R>(requests: Stream.Stream<ReadonlyArray<StoredTeammateRequest>, E, R>) =>
  requests.pipe(
    Stream.mapAccum(
      (): ReadonlyArray<StoredTeammateRequest> | null => null,
      (previous, current) => {
        const before = new Map(previous?.map((request) => [request.id, request]));
        const changed = current.filter((request) => before.get(request.id) !== request);
        for (const { id } of current) before.delete(id);
        const update: TeammateRequestListResult = {
          reset: previous === null,
          requests: changed.map(shown),
          removedIds: [...before.keys()],
        };
        const quiet = previous !== null && changed.length === 0 && before.size === 0;
        return [current as typeof previous, quiet ? [] : [update]] as const;
      },
    ),
  );

/** Still going, or over for so short a time that the project's canvas draws it. */
const isRecent = (request: StoredTeammateRequest, nowMs: number) =>
  isTeammateRequestOpen(request) ||
  request.runs.some((run) => !run.ended) ||
  Date.parse(request.updatedAt) > nowMs - TEAMMATE_REQUEST_LINGER_MS;

/** Asked from the project, worked on in it, or for a teammate that is in it today. */
const touchesProject = (
  request: StoredTeammateRequest,
  projectId: ProjectId,
  members: ReadonlySet<TeammateRequestPerson["teammateId"]>,
) =>
  request.originProjectId === projectId ||
  members.has(request.person.teammateId) ||
  request.runs.some((run) => run.projectId === projectId || members.has(run.person.teammateId));

const withRun = (
  request: StoredTeammateRequest,
  messageId: MessageId,
  change: Partial<TeammateRequestRun>,
): StoredTeammateRequest => ({
  ...request,
  runs: request.runs.map((run) => (run.messageId === messageId ? { ...run, ...change } : run)),
});

/** `queued` until one of its turns starts. Left alone while a person has to act, or it is over. */
const withProgress = (request: StoredTeammateRequest): StoredTeammateRequest => {
  if (!isTeammateRequestOpen(request) || request.status === "needs-decision") return request;
  if (request.outgoing !== null) return request;
  return {
    ...request,
    status: request.runs.some((run) => run.started) ? "working" : "queued",
  };
};

/** Works on a job of the Maestro that somebody else answers for. */
const helpsWith = (request: StoredTeammateRequest, person: TeammateRequestPerson) =>
  request.planId !== undefined && person.teammateId !== request.person.teammateId;

/** Gives the job back to the one who answers for it, with what the others said. */
const backToResponsible = (request: StoredTeammateRequest): StoredTeammateRequest => ({
  ...request,
  status: "sending",
  error: null,
  reports: [],
  owesResume: false,
  outgoing: {
    teammateId: request.person.teammateId,
    messageId: MessageId.make(
      `message:teammate-request:${request.id}:resume:${request.runs.length}`,
    ),
    attempt: 0,
    text: resumeMessage(request.excerpt, request.reports ?? []),
    attachments: [],
    context: null,
    ...(request.originThreadId === null ? {} : { senderThreadId: request.originThreadId }),
  },
});

const make = Effect.gen(function* () {
  const store = yield* TeammateRequestStore.TeammateRequestStore;
  const teammateStore = yield* TeammateStore.TeammateStore;
  const teammates = yield* TeammateService.TeammateService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const random = yield* SecureRandom.SecureRandom;
  const intake = yield* Effect.context<
    | ThreadManagementService.ThreadManagementService
    | DocumentText.DocumentText
    | FileSystem.FileSystem
    | Path.Path
    | ServerConfig.ServerConfig
  >();
  const deliveries = yield* KeyedLock.make<TeammateRequestId>();
  // Ends with this service, before the services it reads, so a shutdown leaves requests open.
  const follows = yield* FiberMap.make<string>();

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const find = (id: TeammateRequestId) =>
    Effect.flatMap(store.list, (requests) => {
      const request = requests.find((candidate) => candidate.id === id);
      return request === undefined
        ? Effect.fail(
            new TeammateRequestError({
              reason: "not-found",
              message: "This request is no longer here.",
            }),
          )
        : Effect.succeed(request);
    });

  /** Changes one request and returns it as saved, or null when it is gone. */
  const update = (
    id: TeammateRequestId,
    change: (request: StoredTeammateRequest) => StoredTeammateRequest,
  ) =>
    Effect.flatMap(now, (updatedAt) =>
      store.modify((requests) => {
        const current = requests.find((candidate) => candidate.id === id);
        if (current === undefined) return Effect.succeed([null, requests] as const);
        const changed = change(current);
        if (changed === current) return Effect.succeed([current, requests] as const);
        const next = { ...changed, updatedAt };
        return Effect.succeed([
          next,
          requests.map((request) => (request.id === id ? next : request)),
        ] as const);
      }),
    );

  const threadError = (fallback: string) => (cause: unknown) =>
    new TeammateRequestError({
      reason: "thread",
      message: userFacingDispatchErrorMessage(cause) ?? fallback,
      cause,
    });

  const readShell = (threadId: ThreadId) =>
    threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(threadError("Could not read the conversation.")));

  const folderOf = (shell: OrchestrationV2ThreadShell) =>
    shell.worktreePath === null
      ? projects.getById(shell.projectId).pipe(
          Effect.map(
            Option.match({ onNone: () => null, onSome: (project) => project.workspaceRoot }),
          ),
          Effect.orElseSucceed(() => null),
        )
      : Effect.succeed(shell.worktreePath);

  const answerOf = Effect.fn("TeammateRequestService.answerOf")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const records = yield* threads.getThreadRecords(threadId, ["messages", "turnItems"], {
      messageRoles: ["assistant"],
      messageRunIds: [run.id],
      turnItemRunIds: [run.id],
      turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
    });
    const result = subagentResultForRun({ ...records, providerTurns: [] }, run);
    // Without a message, `text` only says how the turn ended.
    return result.messageId === null && result.turnItemId === null ? "" : result.text.trim();
  });

  type Ending = { readonly run: OrchestrationV2Run; readonly text: string } | { error: string };

  /**
   * Ends the request once nothing of it is left to run or to send. A job of the Maestro ends only
   * with the answer of the one who got it, who is sent for when somebody else ended last.
   */
  const endRun = (
    id: TeammateRequestId,
    messageId: MessageId,
    ending: Ending,
  ): Effect.Effect<void, TeammateRequestError> =>
    update(id, (request) => {
      const current = request.runs.find((run) => run.messageId === messageId);
      if (current === undefined || current.ended) return request;
      const next = withProgress(withRun(request, messageId, { started: true, ended: true }));
      const completed = "run" in ending && ending.run.status === "completed";
      const failure =
        "error" in ending ? ending.error : ending.run.status === "failed" ? ending.text : null;
      const helps = helpsWith(request, current.person);
      const answer =
        completed && !helps && "text" in ending && (ending.text !== "" || next.answer === null)
          ? {
              person: current.person,
              threadId: current.threadId,
              text: cut(ending.text, TEAMMATE_ANSWER_MAX_CHARS),
              truncated: ending.text.length > TEAMMATE_ANSWER_MAX_CHARS,
            }
          : next.answer;
      const settled: StoredTeammateRequest = {
        ...next,
        answer,
        error: failure,
        ...(helps
          ? {
              reports: [
                ...(next.reports ?? []).filter(
                  ({ teammateId }) => teammateId !== current.person.teammateId,
                ),
                {
                  teammateId: current.person.teammateId,
                  name: current.person.name,
                  text: cut(
                    failure === null
                      ? "text" in ending
                        ? ending.text
                        : ""
                      : `The turn failed: ${failure}`,
                    REPORT_MAX_CHARS,
                  ),
                },
              ],
            }
          : {}),
      };
      if (
        !isTeammateRequestOpen(next) ||
        next.status === "needs-decision" ||
        next.outgoing !== null ||
        next.runs.some((run) => !run.ended)
      ) {
        return settled;
      }
      if (helps ? completed || failure !== null : completed && settled.owesResume === true) {
        return backToResponsible(settled);
      }
      return {
        ...settled,
        status: failure !== null ? "failed" : completed ? "done" : "stopped",
      };
    }).pipe(
      Effect.flatMap((request) =>
        request?.status === "sending" ? Effect.asVoid(deliver(id)) : Effect.void,
      ),
    );

  const followRun = Effect.fn("TeammateRequestService.followRun")(function* (
    id: TeammateRequestId,
    messageId: MessageId,
  ) {
    const request = yield* find(id);
    const tracked = request.runs.find((run) => run.messageId === messageId);
    if (tracked === undefined || tracked.runId === null || tracked.ended) return;
    const { runId, threadId } = tracked;
    const wait = (until: { untilStarted?: true; untilDelegatedWorkSettled?: true }) =>
      threads.getThreadShell(threadId).pipe(
        // The teammate may have been moved to another project since.
        Effect.flatMap((shell) =>
          threads.waitForThread({
            projectId: shell?.projectId ?? tracked.projectId,
            threadId,
            runId,
            timeoutMs: WAIT_MS,
            ...until,
          }),
        ),
        Effect.retry({
          schedule: Schedule.exponential("2 seconds").pipe(
            Schedule.upTo({ duration: "10 minutes" }),
          ),
          while: (error) =>
            error._tag === "ThreadManagementProjectionLoadError" ||
            error._tag === "OrchestratorProjectionError",
        }),
        Effect.repeat({ while: (result) => result.timedOut }),
      );
    if (!tracked.started) {
      yield* wait({ untilStarted: true });
      yield* update(id, (current) => withProgress(withRun(current, messageId, { started: true })));
    }
    const result = yield* wait({ untilDelegatedWorkSettled: true });
    const run = result.resultRun ?? result.run;
    if (run === null) {
      yield* endRun(id, messageId, { error: "The turn is no longer in the conversation." });
      return;
    }
    yield* endRun(id, messageId, { run, text: yield* answerOf(threadId, run) });
  });

  const follow = (id: TeammateRequestId, messageId: MessageId) =>
    followRun(id, messageId).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Lost track of a teammate's turn", { cause }).pipe(
              Effect.andThen(
                endRun(id, messageId, {
                  error: "The conversation could not be read. Open it to see what happened.",
                }),
              ),
            ),
      ),
      Effect.ignoreCause({ log: true }),
      withoutParentSpan,
      (effect) => FiberMap.run(follows, `${id}:${messageId}`, effect, { onlyIfMissing: true }),
      Effect.asVoid,
    );

  const cancelRun = Effect.fn("TeammateRequestService.cancelRun")(
    function* (run: TeammateRequestRun) {
      if (run.runId === null || run.ended) return;
      const shell = yield* threads.getThreadShell(run.threadId);
      yield* threads.interruptThread({
        projectId: shell?.projectId ?? run.projectId,
        commandId: CommandId.make(`teammate-request:stop:${yield* random.uuidV4()}`),
        threadId: run.threadId,
        runId: run.runId,
        followRestart: true,
      });
    },
    Effect.ignore({ log: true }),
  );

  /** Ties a turn to its message, unless the request was stopped while it was on its way. */
  const attach = Effect.fn("TeammateRequestService.attach")(function* (
    id: TeammateRequestId,
    messageId: MessageId,
    change: Pick<TeammateRequestRun, "started"> & { readonly runId: RunId },
  ) {
    const request = yield* update(id, (current) =>
      withProgress(
        withRun(
          current.outgoing?.messageId === messageId ? { ...current, outgoing: null } : current,
          messageId,
          change,
        ),
      ),
    );
    const run = request?.runs.find((candidate) => candidate.messageId === messageId);
    if (request?.status === "stopped" && run !== undefined) yield* cancelRun(run);
    yield* follow(id, messageId);
  });

  /** Sends what a request still owes. Its ids are the request's own, so a repeat is a replay. */
  const deliver = (id: TeammateRequestId) =>
    deliveries.withLock(
      id,
      Effect.gen(function* () {
        const request = yield* find(id);
        const { outgoing } = request;
        if (outgoing === null || request.status !== "sending") return;
        const { threadId } = yield* teammates.openConversation({ id: outgoing.teammateId });
        const teammate = (yield* teammateStore.list).find(({ id }) => id === outgoing.teammateId);
        const shell = yield* readShell(threadId);
        if (shell === null || teammate === undefined) {
          return yield* new TeammateRequestError({
            reason: "not-found",
            message: "This teammate no longer exists.",
          });
        }
        const planned: TeammateRequestRun = {
          person: personOf(teammate),
          from: null,
          threadId,
          projectId: shell.projectId,
          messageId: outgoing.messageId,
          runId: null,
          started: false,
          ended: false,
        };
        const recorded = yield* update(id, (current) =>
          current.status !== "sending"
            ? current
            : {
                ...current,
                runs: [
                  ...current.runs.filter((run) => run.messageId !== outgoing.messageId),
                  planned,
                ],
              },
        );
        if (recorded?.status !== "sending") return;
        const sent = yield* ThreadMessageIntake.sendToThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(
            `teammate-request:send:${outgoing.messageId}:${outgoing.attempt}`,
          ),
          messageId: outgoing.messageId,
          text: outgoing.text,
          attachments: outgoing.attachments,
          ...(outgoing.context === null ? {} : { context: outgoing.context }),
          mode: "queue",
          ...(outgoing.senderThreadId === undefined
            ? { createdBy: "user", creationSource: "web" }
            : {
                createdBy: "agent",
                creationSource: "mcp",
                senderThreadId: outgoing.senderThreadId,
              }),
        }).pipe(Effect.provideContext(intake));
        yield* attach(id, outgoing.messageId, {
          runId: sent.run.id,
          started: sent.delivery !== "queued",
        });
      }).pipe(
        Effect.catch((cause) =>
          update(id, (current) =>
            current.status !== "sending" || current.outgoing === null
              ? current
              : {
                  ...current,
                  runs: current.runs.filter((run) => run.runId !== null),
                  status: "failed",
                  error:
                    cause._tag === "TeammateError" || cause._tag === "TeammateRequestError"
                      ? cause.message
                      : (userFacingDispatchErrorMessage(cause) ?? "The message could not be sent."),
                },
          ),
        ),
      ),
    );

  const send: TeammateRequestService["Service"]["send"] = Effect.fn("TeammateRequestService.send")(
    function* (input) {
      const origin = yield* readShell(input.originThreadId);
      if (origin === null || origin.deletedAt !== null) {
        return yield* new TeammateRequestError({
          reason: "not-allowed",
          message: "The thread you are writing in no longer exists.",
        });
      }
      const known = yield* teammateStore.list;
      const asked = input.teammateIds.flatMap((id) => known.filter((entry) => entry.id === id));
      if (asked.length !== input.teammateIds.length) {
        return yield* new TeammateRequestError({
          reason: "not-found",
          message: "A teammate you called no longer exists. Remove the mention and try again.",
        });
      }
      if (asked.some(({ mainThreadId }) => mainThreadId === origin.id)) {
        return yield* new TeammateRequestError({
          reason: "not-allowed",
          message: "You are already in this teammate's conversation. Send the message without @.",
        });
      }
      const record = threadContextRecord({ environmentId, threadId: origin.id }, origin.title);
      const folder = yield* folderOf(origin);
      const where =
        folder === null
          ? ""
          : ` That thread works in \`${folder}\`${origin.worktreePath === null ? "" : ", a separate worktree"}; you work in your own folder.`;
      const text = `${input.text.trim()}\n\n(Sent from ${formatComposerContextReference(record)}.${where} Your final answer is shown there.)`;
      const context = {
        ...(input.context ?? { version: 1 as const }),
        records: [...(input.context?.records ?? []), record],
      };
      const createdAt = yield* now;
      const ids = asked.map((teammate) =>
        TeammateRequestId.make(`${origin.id}:${input.requestId}:${teammate.id}`),
      );
      // Saved together before the first send: a restart then owes all of them, not some.
      yield* store.modify((requests) => {
        const made = asked.flatMap((teammate, index): ReadonlyArray<StoredTeammateRequest> => {
          const id = ids[index]!;
          if (requests.some((request) => request.id === id)) return [];
          return [
            {
              id,
              groupId: `${origin.id}:${input.requestId}`,
              originThreadId: origin.id,
              originProjectId: origin.projectId,
              person: personOf(teammate),
              excerpt: excerptOf(input.text),
              runs: [],
              passes: 0,
              maxPasses: TEAMMATE_PASS_LIMIT,
              status: "sending",
              decision: null,
              answer: null,
              error: null,
              createdAt,
              updatedAt: createdAt,
              outgoing: {
                teammateId: teammate.id,
                messageId: MessageId.make(`message:teammate-request:${id}`),
                attempt: 0,
                text,
                attachments: input.attachments,
                context,
              },
            },
          ];
        });
        return Effect.succeed([
          undefined,
          made.length === 0 ? requests : [...requests, ...made],
        ] as const);
      });
      yield* Effect.forEach(ids, deliver, { discard: true });
      return { requests: (yield* Effect.forEach(ids, find)).map(shown) };
    },
    // The person sees the message leave their composer: it is sent even if they go away.
    Effect.uninterruptible,
  );

  const retry: TeammateRequestService["Service"]["retry"] = Effect.fn(
    "TeammateRequestService.retry",
  )(function* (id) {
    const request = yield* find(id);
    const { outgoing } = request;
    if (outgoing === null || !canRetry(request)) {
      return yield* new TeammateRequestError({
        reason: "not-allowed",
        message: "This request cannot be sent again. Write a new message instead.",
      });
    }
    // An accepted send whose answer was lost is replayed under its own id, not sent a second time.
    const accepted = yield* threads.hasAcceptedReceipt(
      CommandId.make(`teammate-request:send:${outgoing.messageId}:${outgoing.attempt}`),
    );
    yield* update(id, (current) =>
      current.outgoing === null || !canRetry(current)
        ? current
        : {
            ...current,
            status: "sending",
            error: null,
            outgoing: { ...current.outgoing, attempt: outgoing.attempt + (accepted ? 0 : 1) },
          },
    );
    yield* deliver(id);
    return { request: shown(yield* find(id)) };
  }, Effect.uninterruptible);

  const stop: TeammateRequestService["Service"]["stop"] = Effect.fn("TeammateRequestService.stop")(
    function* (id) {
      yield* find(id);
      // First the mark, so a teammate still running cannot pass the work on meanwhile.
      const request = yield* update(id, (current) =>
        isTeammateRequestOpen(current)
          ? { ...current, status: "stopped", outgoing: null, decision: null, error: null }
          : current,
      );
      if (request?.status === "stopped") {
        yield* Effect.forEach(request.runs, cancelRun, { discard: true });
      }
      return { request: shown(yield* find(id)) };
    },
    Effect.uninterruptible,
  );

  const decide: TeammateRequestService["Service"]["decide"] = Effect.fn(
    "TeammateRequestService.decide",
  )(function* ({ id, action }) {
    const { decision, status } = yield* find(id);
    if (decision === null || status !== "needs-decision") {
      return yield* new TeammateRequestError({
        reason: "not-allowed",
        message: "This was already decided.",
      });
    }
    if (decision.reason === "approval") {
      return yield* new TeammateRequestError({
        reason: "not-allowed",
        message: "Answer this on its card.",
      });
    }
    if (action === "end") return yield* stop(id);
    yield* update(id, (current) =>
      current.status !== "needs-decision" || current.decision === null
        ? current
        : {
            ...current,
            status: "sending",
            decision: null,
            maxPasses: current.passes + TEAMMATE_PASS_LIMIT,
            ...(helpsWith(current, current.decision.person) ? { owesResume: true } : {}),
            outgoing: {
              teammateId: current.decision.person.teammateId,
              messageId: MessageId.make(
                `message:teammate-request:${id}:continue:${current.runs.length}`,
              ),
              attempt: 0,
              text: `Go on with the request you stopped at: "${current.excerpt}". You and the other teammates may pass it to each other up to ${TEAMMATE_PASS_LIMIT} more times. Settle what was open yourself where you can.`,
              attachments: [],
              context: null,
            },
          },
    );
    yield* deliver(id);
    return { request: shown(yield* find(id)) };
  }, Effect.uninterruptible);

  /** The turn a teammate's agent is calling from, and the message that started it. */
  const readSender = Effect.fn("TeammateRequestService.readSender")(function* (
    threadId: ThreadId,
    known: ReadonlyArray<Teammate>,
  ) {
    const shell = yield* readShell(threadId);
    if (shell === null) return null;
    // A subagent acts for the thread it was started from.
    const teammate =
      TeammateStore.teammateOf(known, threadId) ??
      TeammateStore.teammateOf(known, shell.lineage.rootThreadId);
    if (teammate === undefined) return null;
    const run = ThreadManagementService.latestActiveRun(
      yield* threads
        .getThreadRecords(threadId, ["runs"], {
          runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
        })
        .pipe(Effect.mapError(threadError("Could not read the teammate's turn."))),
    );
    const message =
      run === undefined
        ? undefined
        : (yield* threads
            .getMessagesById(threadId, [run.userMessageId])
            .pipe(Effect.mapError(threadError("Could not read the teammate's turn.")))).get(
            run.userMessageId,
          );
    return { teammate, shell, run, message };
  });
  type Sender = NonNullable<Effect.Success<ReturnType<typeof readSender>>>;

  /**
   * The request a teammate is working on. A turn no message of a request started, such as one after
   * a restart, belongs to the teammate's newest open request, unless a person or routine began it.
   */
  const requestOf = (
    requests: ReadonlyArray<StoredTeammateRequest>,
    { teammate, run, message }: Sender,
  ) =>
    requests.findLast((request) =>
      request.runs.some((entry) => entry.messageId === run?.userMessageId),
    ) ??
    (message?.createdBy === "user" || message?.scheduledTaskId !== undefined
      ? undefined
      : requests.findLast(
          (request) =>
            isTeammateRequestOpen(request) &&
            request.runs.some((entry) => entry.person.teammateId === teammate.id),
        ));

  const admitPass: TeammateRequestService["Service"]["admitPass"] = Effect.fn(
    "TeammateRequestService.admitPass",
  )(function* ({ senderThreadId, targetThreadId, messageId }) {
    const known = yield* teammateStore.list;
    const target = TeammateStore.teammateOf(known, targetThreadId);
    if (target === undefined) return null;
    const sender = yield* readSender(senderThreadId, known);
    if (sender === null || sender.teammate.id === target.id) return null;
    if (isMaestro(target)) {
      return yield* refusal(
        "Do not write to the Maestro. Your final answer reaches them by itself when this job ends. Finish your turn with it.",
      );
    }
    if (target.role === GATEKEEPER_ROLE) {
      return yield* refusal(
        "The gatekeeper takes no messages: T3 Code queues finished work for it by itself.",
      );
    }
    if (isMaestro(sender.teammate)) {
      return yield* refusal("Give work out with `t3_maestro_plan`, not with a message.");
    }
    const targetShell = yield* readShell(targetThreadId);
    if (targetShell === null) return null;
    const at = yield* now;
    const newId = TeammateRequestId.make(`pass:${messageId}`);
    const admitted = yield* store.modify((requests) => {
      const replayed = requests.find((request) =>
        request.runs.some((run) => run.messageId === messageId),
      );
      if (replayed !== undefined) return Effect.succeed([replayed.id, requests] as const);
      const current = requestOf(requests, sender);
      if (current?.status === "stopped") {
        return Effect.succeed([
          refusal("The user stopped this request. Do not pass it on. End your turn."),
          requests,
        ] as const);
      }
      if (current?.status === "needs-decision") {
        return Effect.succeed([
          refusal(
            `This request waits for the user's decision. Do not pass it on. Say where it stands and end your turn.${current.planId === undefined ? "" : " T3 Code writes to you when you can go on."}`,
          ),
          requests,
        ] as const);
      }
      const run: TeammateRequestRun = {
        person: personOf(target),
        from: personOf(sender.teammate),
        threadId: targetThreadId,
        projectId: targetShell.projectId,
        messageId,
        runId: null,
        started: false,
        ended: false,
      };
      if (current === undefined) {
        const own: ReadonlyArray<TeammateRequestRun> =
          sender.run === undefined
            ? []
            : [
                {
                  person: personOf(sender.teammate),
                  from: null,
                  threadId: senderThreadId,
                  projectId: sender.shell.projectId,
                  messageId: sender.run.userMessageId,
                  runId: sender.run.id,
                  started: true,
                  ended: false,
                },
              ];
        const made: StoredTeammateRequest = {
          id: newId,
          groupId: newId,
          originThreadId: null,
          originProjectId: null,
          person: personOf(sender.teammate),
          excerpt: excerptOf(sender.message?.text ?? sender.shell.title),
          runs: [...own, run],
          passes: 1,
          maxPasses: TEAMMATE_PASS_LIMIT,
          status: "working",
          decision: null,
          answer: null,
          error: null,
          createdAt: at,
          updatedAt: at,
          outgoing: null,
        };
        return Effect.succeed([made.id, [...requests, made]] as const);
      }
      const atLimit = current.passes >= current.maxPasses;
      const next: StoredTeammateRequest = atLimit
        ? {
            ...current,
            status: "needs-decision",
            decision: { reason: "limit", person: personOf(sender.teammate), summary: "" },
            updatedAt: at,
          }
        : {
            ...current,
            runs: [...current.runs, run],
            passes: current.passes + 1,
            status: "working",
            updatedAt: at,
          };
      return Effect.succeed([
        atLimit
          ? refusal(
              `This request was already passed between teammates ${current.passes} times, which is the limit. It now waits for the user. Do not pass it on another way. Say where it stands, what is still open and what you suggest, then end your turn.`,
            )
          : current.id,
        requests.map((request) => (request.id === current.id ? next : request)),
      ] as const);
    });
    if (typeof admitted !== "string") return yield* admitted;
    if (admitted === newId && sender.run !== undefined) {
      yield* follow(newId, sender.run.userMessageId);
    }
    return { requestId: admitted, messageId };
  });

  /** Forgets a pass that never arrived, and ends the request when nothing else is left of it. */
  const dropPass = Effect.fn("TeammateRequestService.dropPass")(function* (pass: TeammatePass) {
    const at = yield* now;
    yield* store.modify((requests) => {
      const current = requests.find((request) => request.id === pass.requestId);
      const run = current?.runs.find((entry) => entry.messageId === pass.messageId);
      if (current === undefined || run === undefined || run.runId !== null) {
        return Effect.succeed([undefined, requests] as const);
      }
      const runs = current.runs.filter((entry) => entry !== run);
      const passes = Math.max(0, current.passes - 1);
      if (current.originThreadId === null && passes === 0) {
        return Effect.succeed([
          undefined,
          requests.filter((request) => request !== current),
        ] as const);
      }
      const left = { ...current, runs, passes, updatedAt: at };
      const over = current.status === "working" && runs.every((entry) => entry.ended);
      const next: StoredTeammateRequest = !over
        ? left
        : current.owesResume === true || (current.reports ?? []).length > 0
          ? backToResponsible(left)
          : { ...left, status: current.error === null ? "done" : "failed" };
      return Effect.succeed([
        undefined,
        requests.map((request) => (request === current ? next : request)),
      ] as const);
    });
    yield* deliver(pass.requestId);
  });

  const settlePass: TeammateRequestService["Service"]["settlePass"] = Effect.fn(
    "TeammateRequestService.settlePass",
  )(
    function* (pass, sentRunId) {
      const run = (yield* find(pass.requestId)).runs.find(
        (entry) => entry.messageId === pass.messageId,
      );
      if (run === undefined) return;
      // A send can fail, or the server stop, after the message was accepted.
      const runId =
        sentRunId ??
        (yield* threads.getMessagesById(run.threadId, [run.messageId])).get(run.messageId)?.runId ??
        null;
      yield* runId === null
        ? dropPass(pass)
        : attach(pass.requestId, pass.messageId, { runId, started: false });
    },
    Effect.ignore({ log: true }),
    Effect.uninterruptible,
  );

  const askDecision: TeammateRequestService["Service"]["askDecision"] = Effect.fn(
    "TeammateRequestService.askDecision",
  )(function* ({ senderThreadId, summary }) {
    const sender = yield* readSender(senderThreadId, yield* teammateStore.list);
    const at = yield* now;
    const asked = yield* store.modify((requests) => {
      const current = sender === null ? undefined : requestOf(requests, sender);
      if (sender === null || current === undefined || !isTeammateRequestOpen(current)) {
        return Effect.succeed([false, requests] as const);
      }
      const next: StoredTeammateRequest = {
        ...current,
        status: "needs-decision",
        decision: {
          reason: "disagreement",
          person: personOf(sender.teammate),
          summary: cut(summary.trim(), SUMMARY_MAX_CHARS),
        },
        updatedAt: at,
      };
      return Effect.succeed([
        true,
        requests.map((request) => (request === current ? next : request)),
      ] as const);
    });
    if (!asked) {
      return yield* refusal(
        "You are not working on a request shared with another teammate. Ask the user in your answer instead.",
      );
    }
  });

  const sendJob: TeammateRequestService["Service"]["sendJob"] = Effect.fn(
    "TeammateRequestService.sendJob",
  )(function* (input) {
    const teammate = (yield* teammateStore.list).find(({ id }) => id === input.teammateId);
    if (teammate === undefined) {
      return yield* new TeammateRequestError({
        reason: "not-found",
        message: "This teammate no longer exists.",
      });
    }
    const origin = yield* readShell(input.originThreadId);
    const createdAt = yield* now;
    yield* store.modify((requests) =>
      Effect.succeed([
        undefined,
        requests.some(({ id }) => id === input.id)
          ? requests
          : [
              ...requests,
              {
                id: input.id,
                groupId: input.planId,
                originThreadId: input.originThreadId,
                originProjectId: origin?.projectId ?? null,
                planId: input.planId,
                person: personOf(teammate),
                excerpt: excerptOf(input.title),
                runs: [],
                passes: 0,
                maxPasses: TEAMMATE_PASS_LIMIT,
                status: "sending",
                decision: null,
                answer: null,
                error: null,
                createdAt,
                updatedAt: createdAt,
                outgoing: {
                  teammateId: teammate.id,
                  messageId: MessageId.make(`message:teammate-request:${input.id}`),
                  attempt: 0,
                  text: input.text,
                  attachments: [],
                  context: null,
                  senderThreadId: input.originThreadId,
                },
              } satisfies StoredTeammateRequest,
            ],
      ] as const),
    );
    yield* deliver(input.id);
  }, Effect.uninterruptible);

  /** Null when the sender works on no job of the Maestro. */
  const pauseJob = Effect.fn("TeammateRequestService.pauseJob")(function* (
    senderThreadId: ThreadId,
    summary: string,
    waitsFor: { readonly askId: string } | { readonly questionId: string },
  ) {
    const sender = yield* readSender(senderThreadId, yield* teammateStore.list);
    const at = yield* now;
    return yield* store.modify((requests) => {
      const current = sender === null ? undefined : requestOf(requests, sender);
      if (
        sender === null ||
        current === undefined ||
        current.planId === undefined ||
        !isTeammateRequestOpen(current)
      ) {
        return Effect.succeed([null, requests] as const);
      }
      if (current.status === "needs-decision") {
        return Effect.fail(refusal("This job already waits for the user. End your turn."));
      }
      const next: StoredTeammateRequest = {
        ...current,
        status: "needs-decision",
        decision: {
          reason: "approval",
          person: personOf(sender.teammate),
          summary: cut(summary.trim(), SUMMARY_MAX_CHARS),
          ...("questionId" in waitsFor ? { questionId: waitsFor.questionId } : {}),
        },
        ...("askId" in waitsFor ? { askId: waitsFor.askId } : {}),
        updatedAt: at,
      };
      return Effect.succeed([
        next,
        requests.map((request) => (request === current ? next : request)),
      ] as const);
    });
  });

  const askApproval: TeammateRequestService["Service"]["askApproval"] = Effect.fn(
    "TeammateRequestService.askApproval",
  )(function* ({ senderThreadId, summary, askId }) {
    const paused = yield* pauseJob(senderThreadId, summary, { askId });
    if (paused !== null) return paused;
    return yield* refusal(
      "You are not working on a job from the Maestro. Ask the user in your answer instead.",
    );
  });

  const askQuestion: TeammateRequestService["Service"]["askQuestion"] = ({
    senderThreadId,
    summary,
    questionId,
  }) => pauseJob(senderThreadId, summary, { questionId });

  const resumeJob = Effect.fn("TeammateRequestService.resumeJob")(function* (
    id: TeammateRequestId,
    questionId: string | undefined,
    text: string,
  ) {
    yield* update(id, (current) =>
      current.status !== "needs-decision" ||
      current.decision?.reason !== "approval" ||
      current.decision.questionId !== questionId
        ? current
        : {
            ...current,
            status: "sending",
            decision: null,
            ...(helpsWith(current, current.decision.person) ? { owesResume: true } : {}),
            outgoing: {
              teammateId: current.decision.person.teammateId,
              messageId: MessageId.make(
                questionId === undefined
                  ? `message:teammate-request:${id}:answer:${current.runs.length}`
                  : `${PROJECT_RULES_ANSWER_MESSAGE_PREFIX}${questionId}`,
              ),
              attempt: 0,
              text,
              attachments: [],
              context: null,
            },
          },
    );
    yield* deliver(id);
  }, Effect.uninterruptible);

  const answerApproval: TeammateRequestService["Service"]["answerApproval"] = (id, text) =>
    resumeJob(id, undefined, text);
  const answerQuestion: TeammateRequestService["Service"]["answerQuestion"] = resumeJob;

  /** Every request that is open or ended a short while ago, for the canvas of all projects. */
  const allChanges = store.changes.pipe(
    Stream.mapEffect((requests) =>
      Effect.map(DateTime.now, ({ epochMilliseconds }) =>
        requests.filter((request) => isRecent(request, epochMilliseconds)),
      ),
    ),
  );

  const projectChanges = (projectId: ProjectId) => {
    const members = teammateStore.changes.pipe(
      Stream.map(
        (list) =>
          new Set(list.teammates.flatMap((one) => (one.projectId === projectId ? [one.id] : []))),
      ),
      Stream.changesWith(
        (left, right) => left.size === right.size && [...left].every((id) => right.has(id)),
      ),
    );
    return Stream.zipLatest(store.changes, members).pipe(
      Stream.mapEffect(([requests, ids]) =>
        Effect.map(DateTime.now, ({ epochMilliseconds }) =>
          requests.filter(
            (request) =>
              isRecent(request, epochMilliseconds) && touchesProject(request, projectId, ids),
          ),
        ),
      ),
    );
  };

  const changes: TeammateRequestService["Service"]["changes"] = (input) =>
    asUpdates(
      "all" in input
        ? allChanges
        : "projectId" in input
          ? projectChanges(input.projectId)
          : store.changes.pipe(
              Stream.map((requests) =>
                requests.filter(
                  (request) =>
                    request.originThreadId === input.threadId ||
                    request.runs.some((run) => run.threadId === input.threadId),
                ),
              ),
            ),
    );

  /** Picks a request up where the last server left it. */
  const resume = Effect.fn("TeammateRequestService.resume")(function* (
    request: StoredTeammateRequest,
  ) {
    if (request.outgoing !== null && request.status === "sending") yield* deliver(request.id);
    for (const run of request.runs) {
      if (run.ended || run.messageId === request.outgoing?.messageId) continue;
      if (run.runId !== null) {
        if (request.status === "stopped") yield* cancelRun(run);
        yield* follow(request.id, run.messageId);
        continue;
      }
      yield* settlePass({ requestId: request.id, messageId: run.messageId }, null);
    }
  });

  yield* forkParked(
    Effect.flatMap(store.list, (requests) =>
      Effect.forEach(
        requests.filter(
          (request) => isTeammateRequestOpen(request) || request.runs.some((run) => !run.ended),
        ),
        (request) => resume(request).pipe(Effect.ignoreCause({ log: true })),
        { discard: true },
      ),
    ),
  );

  return TeammateRequestService.of({
    changes,
    send,
    retry,
    stop,
    decide,
    admitPass,
    settlePass,
    askDecision,
    sendJob,
    askApproval,
    askQuestion,
    answerApproval,
    answerQuestion,
  });
});

export const layer = Layer.effect(TeammateRequestService, make);

/**
 * Sends an agent's message to another thread, counted when it goes from one teammate to another.
 * Those are always queued: a message steered into a running turn would have no turn of its own.
 */
export const sendAsPass = Effect.fn("TeammateRequestService.sendAsPass")(function* <
  A extends { readonly run: { readonly id: RunId } },
  E,
  R,
  E2,
>(
  input: {
    readonly senderThreadId: ThreadId | undefined;
    readonly targetThreadId: ThreadId;
    readonly messageId: MessageId;
    readonly onRefused: (message: string) => E2;
  },
  send: (options: { readonly queue: boolean }) => Effect.Effect<A, E, R>,
) {
  const service = Option.getOrUndefined(yield* Effect.serviceOption(TeammateRequestService));
  if (service === undefined || input.senderThreadId === undefined) {
    return yield* send({ queue: false });
  }
  const pass = yield* service
    .admitPass({
      senderThreadId: input.senderThreadId,
      targetThreadId: input.targetThreadId,
      messageId: input.messageId,
    })
    .pipe(Effect.mapError((error) => input.onRefused(error.message)));
  if (pass === null) return yield* send({ queue: false });
  return yield* send({ queue: true }).pipe(
    Effect.tap(({ run }) => service.settlePass(pass, run.id)),
    Effect.onError(() => service.settlePass(pass, null)),
  );
});
