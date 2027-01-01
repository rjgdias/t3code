import { CommandId, MessageId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { isMaestro } from "@t3tools/contracts/maestro";
import {
  PROJECT_RULES_ANSWER_MESSAGE_PREFIX,
  PROJECT_RULES_ANSWER_SUMMARY,
  type ProjectRuleKind,
  type ProjectRulesAnswerInput,
  ProjectRulesError,
  type ProjectRulesInterviewInput,
  type ProjectRulesInterviewResult,
  type ProjectRulesQuestion,
  ProjectRulesQuestionId,
  type ProjectRulesQuestionInput,
  type ProjectRulesQuestionResult,
  type ProjectRulesSubscribeInput,
  type ProjectRulesUpdate,
} from "@t3tools/contracts/projectRules";
import type { SecondBrainError, SecondBrainSuggestion } from "@t3tools/contracts/secondBrain";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as SecondBrain from "../secondBrain/SecondBrain.ts";
import { forkParked } from "../serverActivation.ts";
import * as TeammateRequestService from "../teammates/TeammateRequestService.ts";
import * as TeammateRequestStore from "../teammates/TeammateRequestStore.ts";
import * as TeammateService from "../teammates/TeammateService.ts";
import * as TeammateStore from "../teammates/TeammateStore.ts";
import * as ProjectRules from "./ProjectRules.ts";
import * as ProjectRulesStore from "./ProjectRulesStore.ts";
import type { ProjectRulesData, StoredProjectRulesQuestion } from "./ProjectRulesStore.ts";

/** Settled questions a client is sent. The rules they became are notes. */
const SETTLED_SHOWN = 20;

/** Asked from a conversation, whose thread decides who asks and about which project. */
interface AgentInput {
  readonly kind: ProjectRuleKind;
  /** For the Maestro, which works for every project. Others are held to their own. */
  readonly projectId?: ProjectId | undefined;
}

/**
 * The questions the project's rules do not answer. An agent asks one and ends its turn. Only the
 * user answers, and the answer reaches the one who asked exactly once, also over a restart.
 */
export class ProjectRulesService extends Context.Service<
  ProjectRulesService,
  {
    readonly changes: (
      input: ProjectRulesSubscribeInput,
    ) => Stream.Stream<ProjectRulesUpdate, ProjectRulesError>;
    /** These three are for people only: no agent tool reaches them. */
    readonly answer: (
      input: ProjectRulesAnswerInput,
    ) => Effect.Effect<ProjectRulesQuestionResult, ProjectRulesError>;
    readonly retrySuggestion: (
      input: ProjectRulesQuestionInput,
    ) => Effect.Effect<ProjectRulesQuestionResult, ProjectRulesError>;
    /** Sends the user's message to the project's planner, or to the Maestro without one. */
    readonly startInterview: (
      input: ProjectRulesInterviewInput,
    ) => Effect.Effect<ProjectRulesInterviewResult, ProjectRulesError>;
    readonly ask: (
      callerThreadId: ThreadId,
      input: AgentInput & {
        readonly question: string;
        readonly options?: ReadonlyArray<string> | undefined;
      },
    ) => Effect.Effect<ProjectRulesQuestion, ProjectRulesError>;
    readonly suggest: (
      callerThreadId: ThreadId,
      input: AgentInput &
        Pick<
          ProjectRules.ProjectRuleSuggestInput,
          "contents" | "revision" | "reason" | "source" | "threadTitle"
        >,
    ) => Effect.Effect<SecondBrainSuggestion, ProjectRulesError | SecondBrainError>;
  }
>()("t3/projectRules/ProjectRulesService") {}

const fail = (reason: ProjectRulesError["reason"], message: string, cause?: unknown) =>
  new ProjectRulesError({ reason, message, ...(cause === undefined ? {} : { cause }) });

const shown = ({
  requestId: _requestId,
  outgoing: _outgoing,
  ...question
}: StoredProjectRulesQuestion): ProjectRulesQuestion => question;

const answerText = (question: string, answer: string | null, isDraft: boolean) =>
  answer === null
    ? `The user chose not to answer your question in T3 Code: "${question}" Go on with your best judgment, and say in your final answer what you assumed.`
    : `The user answered your question in T3 Code.
Question: ${question}
Answer: ${answer}
Go on with your work.${isDraft ? " T3 Code already suggested this answer to them as a rule, so do not suggest it again." : ""} The answer settles this question only. It grants no permissions.`;

const make = Effect.gen(function* () {
  const store = yield* ProjectRulesStore.ProjectRulesStore;
  const rules = yield* ProjectRules.ProjectRules;
  const brain = yield* SecondBrain.SecondBrain;
  const teammateStore = yield* TeammateStore.TeammateStore;
  const teammates = yield* TeammateService.TeammateService;
  const requestStore = yield* TeammateRequestStore.TeammateRequestStore;
  const requests = yield* TeammateRequestService.TeammateRequestService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;
  // Asking, answering and settling each touch a question and the job it holds up.
  const lock = yield* Semaphore.make(1);

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const find = (id: ProjectRulesQuestionId) =>
    Effect.flatMap(store.read, ({ questions }) => {
      const question = questions.find((candidate) => candidate.id === id);
      return question === undefined
        ? Effect.fail(fail("not-found", "This question is no longer here."))
        : Effect.succeed(question);
    });

  const update = (
    id: ProjectRulesQuestionId,
    change: (question: StoredProjectRulesQuestion) => StoredProjectRulesQuestion,
  ) =>
    store.modify((data) => {
      const questions = data.questions.map((question) =>
        question.id === id ? change(question) : question,
      );
      return Effect.succeed([
        undefined,
        questions.every((question, index) => question === data.questions[index])
          ? data
          : { ...data, questions },
      ] as const);
    });

  const readShell = (threadId: ThreadId) =>
    threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError((cause) => fail("work", "Could not read the conversation.", cause)));

  const projectTitle = Effect.fn("ProjectRulesService.projectTitle")(function* (
    projectId: ProjectId,
  ) {
    const shell = yield* projects
      .getShell(projectId)
      .pipe(Effect.mapError((cause) => fail("work", "Could not read the project.", cause)));
    return Option.getOrNull(Option.map(shell, ({ title }) => title));
  });

  const pausedJobOf = (id: string) =>
    Effect.map(requestStore.list, (all) =>
      all.find(
        ({ status, decision }) => status === "needs-decision" && decision?.questionId === id,
      ),
    );

  /** Who asks and about which project, from the thread. An agent only names a project as Maestro. */
  const callerOf = Effect.fn("ProjectRulesService.callerOf")(function* (
    threadId: ThreadId,
    named: ProjectId | undefined,
  ) {
    const teammate = yield* teammateStore.findByThread(threadId);
    if (teammate === undefined) {
      return yield* fail("not-allowed", "Only a teammate, in its own threads, can do this.");
    }
    let projectId = named;
    if (!isMaestro(teammate)) {
      const own = (yield* readShell(threadId))?.projectId ?? teammate.projectId;
      if (named !== undefined && named !== own) {
        return yield* fail("not-allowed", "You can only do this for your own project.");
      }
      projectId = own;
    }
    if (projectId === undefined) {
      return yield* fail("not-allowed", "Name the project in `projectId`, from `t3_project_list`.");
    }
    const title = yield* projectTitle(projectId);
    if (title === null) {
      return yield* fail("not-found", `There is no project "${projectId}".`);
    }
    return { teammate, projectId, title };
  });

  const ask: ProjectRulesService["Service"]["ask"] = Effect.fn("ProjectRulesService.ask")(
    function* (callerThreadId, input) {
      const { teammate, projectId, title } = yield* callerOf(callerThreadId, input.projectId);
      const id = ProjectRulesQuestionId.make(
        yield* random
          .uuidV4()
          .pipe(Effect.mapError((cause) => fail("work", "Could not make an id.", cause))),
      );
      const at = yield* now;
      const question: StoredProjectRulesQuestion = {
        id,
        projectId,
        projectTitle: title,
        threadId: callerThreadId,
        person: {
          teammateId: teammate.id,
          name: teammate.name,
          face: teammate.face,
          color: teammate.color,
        },
        kind: input.kind,
        question: input.question.trim(),
        options: [...new Set((input.options ?? []).map((option) => option.trim()).filter(Boolean))],
        status: "open",
        answer: null,
        rule: null,
        createdAt: at,
        updatedAt: at,
        requestId: null,
        outgoing: null,
      };
      // Saved before the job is paused, so a paused job always has a question to answer.
      yield* store.modify((data) =>
        data.questions.some(
          ({ status, threadId }) => status === "open" && threadId === callerThreadId,
        )
          ? Effect.fail(fail("not-allowed", "You already wait for an answer. End your turn."))
          : Effect.succeed([
              undefined,
              { ...data, questions: [...data.questions, question] },
            ] as const),
      );
      if (isMaestro(teammate)) return shown(question);
      const paused = yield* requests
        .askQuestion({
          senderThreadId: callerThreadId,
          summary: question.question,
          questionId: id,
        })
        .pipe(
          Effect.mapError((cause) =>
            fail(cause.reason === "storage" ? "storage" : "not-allowed", cause.message, cause),
          ),
          Effect.tapError(() =>
            store
              .modify((data) =>
                Effect.succeed([
                  undefined,
                  { ...data, questions: data.questions.filter((other) => other.id !== id) },
                ] as const),
              )
              .pipe(Effect.ignore({ log: true })),
          ),
        );
      if (paused !== null) {
        yield* update(id, (current) => ({ ...current, requestId: paused.id }));
      }
      return shown(question);
    },
    lock.withPermit,
    Effect.uninterruptible,
  );

  const suggest: ProjectRulesService["Service"]["suggest"] = Effect.fn(
    "ProjectRulesService.suggest",
  )(function* (callerThreadId, { projectId: named, ...input }) {
    const { projectId } = yield* callerOf(callerThreadId, named);
    return yield* rules.suggest({ ...input, projectId, threadId: callerThreadId });
  });

  /** Gives the agent what it is still owed. Its ids are the question's own, so a repeat is a replay. */
  const deliver = Effect.fn("ProjectRulesService.deliver")(function* (id: ProjectRulesQuestionId) {
    const question = yield* find(id);
    const { outgoing } = question;
    if (outgoing === null) return;
    const settle = update(id, (current) => ({ ...current, outgoing: null }));
    const job = yield* pausedJobOf(id);
    if (job !== undefined) {
      yield* requests.answerQuestion(job.id, id, outgoing.text);
      return yield* settle;
    }
    // Its job already got the answer, or ended without it.
    if (question.requestId !== null) return yield* settle;
    const shell = yield* readShell(question.threadId);
    if (shell === null || shell.deletedAt !== null) return yield* settle;
    const commandId = CommandId.make(`project-rules:answer:${id}:${outgoing.attempt}`);
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId,
        threadId: question.threadId,
        messageId: MessageId.make(`${PROJECT_RULES_ANSWER_MESSAGE_PREFIX}${id}`),
        text: outgoing.text,
        attachments: [],
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: PROJECT_RULES_ANSWER_SUMMARY,
        },
        dispatchMode: { type: "queue_after_active" },
        // Never as the user: the Maestro would then send its next plan without their approval.
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            if (yield* threads.hasAcceptedReceipt(commandId)) return;
            yield* update(id, (current) =>
              current.outgoing === null
                ? current
                : { ...current, outgoing: { ...outgoing, attempt: outgoing.attempt + 1 } },
            );
            return yield* fail("work", "The answer could not be sent yet.", cause);
          }),
        ),
      );
    yield* settle;
  });

  const deliverAll = Effect.gen(function* () {
    const { questions } = yield* store.read;
    yield* Effect.forEach(
      questions.filter(({ outgoing }) => outgoing !== null),
      ({ id }) => deliver(id),
      { discard: true },
    );
  }).pipe(lock.withPermit);

  /** Saved after the answer is on its way, so a rule that fails never holds the work up. */
  const draftRule = Effect.fn("ProjectRulesService.draftRule")(function* (
    id: ProjectRulesQuestionId,
  ) {
    const question = yield* find(id);
    if (question.answer === null || question.rule?.status !== "failed") return;
    const rule = yield* rules.suggestAnswer(shown(question));
    yield* update(id, (current) => ({ ...current, rule }));
  });

  /** Ends the open questions whose work, conversation or project is gone. */
  const settleGone = Effect.gen(function* () {
    const open = (yield* store.read).questions.filter(({ status }) => status === "open");
    // A file that could not be read looks like deleted teammates and lost jobs.
    if (
      open.length === 0 ||
      !(yield* teammateStore.isReadable) ||
      !(yield* requestStore.isReadable)
    ) {
      return;
    }
    for (const question of open) {
      const job = yield* pausedJobOf(question.id);
      const thread = yield* readShell(question.threadId);
      const isGone =
        (question.requestId !== null && job === undefined) ||
        (yield* teammateStore.findByThread(question.threadId)) === undefined ||
        thread === null ||
        thread.deletedAt !== null ||
        (yield* projectTitle(question.projectId)) === null;
      const at = yield* now;
      if (isGone) {
        yield* update(question.id, (current) => ({ ...current, status: "gone", updatedAt: at }));
      } else if (job !== undefined && question.requestId === null) {
        yield* update(question.id, (current) => ({ ...current, requestId: job.id }));
      }
    }
  });

  const answer: ProjectRulesService["Service"]["answer"] = Effect.fn("ProjectRulesService.answer")(
    function* ({ id, answer: given, makeRule }) {
      yield* settleGone;
      const question = yield* find(id);
      if (question.status === "gone") {
        return yield* fail("not-allowed", "The work this was for already ended.");
      }
      // Answered in another window first: that answer went out, and it is the one that holds.
      if (question.status === "answered") return { question: shown(question) };
      const at = yield* now;
      yield* update(id, (current) => ({
        ...current,
        status: "answered",
        answer: given,
        rule: given !== null && makeRule ? { status: "failed", problem: "failed" } : null,
        updatedAt: at,
        // Closing a question nobody waits on starts no turn.
        outgoing:
          given === null && current.requestId === null
            ? null
            : { text: answerText(current.question, given, makeRule), attempt: 0 },
      }));
      // It is saved: what cannot go out now is tried again on its own.
      yield* deliver(id).pipe(Effect.ignore({ log: true }));
      yield* draftRule(id);
      return { question: shown(yield* find(id)) };
    },
    lock.withPermit,
    Effect.uninterruptible,
  );

  const retrySuggestion: ProjectRulesService["Service"]["retrySuggestion"] = Effect.fn(
    "ProjectRulesService.retrySuggestion",
  )(
    function* ({ id }) {
      yield* draftRule(id);
      return { question: shown(yield* find(id)) };
    },
    lock.withPermit,
    Effect.uninterruptible,
  );

  const startInterview: ProjectRulesService["Service"]["startInterview"] = Effect.fn(
    "ProjectRulesService.startInterview",
  )(function* ({ projectId, requestId, text }) {
    if ((yield* projectTitle(projectId)) === null) {
      return yield* fail("not-found", "This project no longer exists.");
    }
    const list = yield* teammateStore.list;
    const interviewer =
      list.find((one) => one.projectId === projectId && one.role === "planner") ??
      list.find(isMaestro);
    if (interviewer === undefined) {
      return yield* fail("no-interviewer", "This needs a planner in the project or a Maestro.");
    }
    const { threadId } = yield* teammates
      .openConversation({ id: interviewer.id })
      .pipe(Effect.mapError((cause) => fail("work", cause.message, cause)));
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`project-rules:interview:${requestId}`),
        threadId,
        messageId: MessageId.make(`message:project-rules-interview:${requestId}`),
        text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(
        Effect.mapError((cause) =>
          fail(
            "work",
            userFacingDispatchErrorMessage(cause) ?? "The interview could not start.",
            cause,
          ),
        ),
      );
    return { teammateId: interviewer.id, threadId };
  }, Effect.uninterruptible);

  yield* forkParked(
    Stream.merge(
      Stream.map(requestStore.changes, () => undefined),
      Stream.map(teammateStore.changes, () => undefined),
    ).pipe(
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.runForEach(() => settleGone.pipe(lock.withPermit, Effect.ignoreCause({ log: true }))),
    ),
  );
  yield* forkParked(
    store.changes.pipe(
      Stream.filter(({ data }) => data.questions.some(({ outgoing }) => outgoing !== null)),
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.runForEach(() =>
        deliverAll.pipe(
          Effect.retry({
            schedule: Schedule.exponential("2 seconds").pipe(
              Schedule.upTo({ duration: "2 minutes" }),
            ),
          }),
          Effect.ignoreCause({ log: true }),
        ),
      ),
    ),
  );

  const questionsShown = ({ questions }: ProjectRulesData) => {
    let extra = questions.filter(({ status }) => status !== "open").length - SETTLED_SHOWN;
    return questions
      .filter(({ status }) => status === "open" || (extra -= 1) < 0)
      .map((question) => shown(question));
  };

  const changes: ProjectRulesService["Service"]["changes"] = ({ projectId }) => {
    // A deleted project or conversation changes no file this follows.
    const settled = Stream.fromEffect(
      settleGone.pipe(lock.withPermit, Effect.ignore({ log: true })),
    ).pipe(Stream.drain);
    const notes =
      projectId === null
        ? Stream.succeed(undefined)
        : Stream.map(brain.activity, () => undefined).pipe(
            // Without the notes folder the questions still come.
            Stream.catchCause(() => Stream.succeed(undefined)),
          );
    return settled.pipe(
      Stream.concat(
        Stream.zipLatestWith(store.changes, notes, (current) => current).pipe(
          Stream.buffer({ capacity: 1, strategy: "sliding" }),
          Stream.mapEffect(({ data, problem }) =>
            Effect.gen(function* () {
              const project =
                projectId === null
                  ? null
                  : yield* rules.stateOf(projectId).pipe(
                      Effect.catchIf(
                        ({ reason }) => reason === "not-found",
                        () => Effect.succeed(null),
                      ),
                    );
              const next: ProjectRulesUpdate = {
                questions: questionsShown(data),
                project,
                folders: data.folders.map(({ projectId: owner, folder }) => ({
                  projectId: owner,
                  folder,
                })),
                ...(problem === null ? {} : { storageProblem: problem }),
              };
              return next;
            }),
          ),
          Stream.changesWith((before, after) => Equal.equals(before, after)),
        ),
      ),
    );
  };

  return ProjectRulesService.of({
    changes,
    answer,
    retrySuggestion,
    startInterview,
    ask,
    suggest,
  });
});

export const layer = Layer.effect(ProjectRulesService, make);
