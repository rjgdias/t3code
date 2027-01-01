import {
  CommandId,
  MessageId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  isMaestro,
  isMaestroPlanOpen,
  MAESTRO_MAX_DECISIONS,
  MAESTRO_NEWS_SUMMARY,
  type MaestroAction,
  type MaestroAnswerAskInput,
  type MaestroAsk,
  MaestroAskId,
  type MaestroDecidePlanInput,
  MaestroDecisionId,
  type MaestroDeleteDecisionInput,
  MaestroError,
  type MaestroJob,
  type MaestroPlan,
  MaestroPlanId,
  type MaestroSaveInput,
  type MaestroSaveResult,
  type MaestroSetJobModeInput,
  type MaestroUpdate,
} from "@t3tools/contracts/maestro";
import { GATEKEEPER_ROLE, GatekeeperChangeId } from "@t3tools/contracts/gatekeeper";
import type { Teammate, TeammateError, TeammateId } from "@t3tools/contracts/teammate";
import type { TeammateRequestPerson } from "@t3tools/contracts/teammateRequest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as GatekeeperService from "../gatekeeper/GatekeeperService.ts";
import * as GatekeeperStore from "../gatekeeper/GatekeeperStore.ts";
import { activeGate } from "../gatekeeper/gatekeeper.logic.ts";
import * as WorkGit from "../gatekeeper/WorkGit.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  advancePlans,
  dependencyCycle,
  hasOpenWork,
  jobMessage,
  noticeMessage,
  one,
  pairIdOf,
  pairTeam,
  planNeedsApproval,
  waitsForApproval,
} from "./maestro.logic.ts";
import * as MaestroStore from "./MaestroStore.ts";
import type { MaestroData } from "./MaestroStore.ts";
import * as PairService from "./PairService.ts";
import * as PairStore from "./PairStore.ts";
import type { StoredPair } from "./PairStore.ts";
import * as TeammateRequestService from "./TeammateRequestService.ts";
import * as TeammateRequestStore from "./TeammateRequestStore.ts";
import * as TeammateService from "./TeammateService.ts";
import * as TeammateStore from "./TeammateStore.ts";

/** How long news waits for more, so jobs that end together are one turn of the Maestro. */
export class MaestroNoticeWindow extends Context.Reference<Duration.Duration>(
  "t3/teammates/MaestroNoticeWindow",
  { defaultValue: () => Duration.seconds(3) },
) {}

export interface MaestroPlanDraft {
  readonly jobs: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly projectId: ProjectId;
    readonly teammateId?: TeammateId | undefined;
    readonly instruction: string;
    readonly after?: ReadonlyArray<string> | undefined;
    /** Two do it apart and two others review both. Only a wish: the team may miss someone. */
    readonly pair?: { readonly reason: string } | undefined;
  }>;
}

/**
 * Turns the Maestro's plans into requests to teammates. It decides when a plan needs the user,
 * sends each job once, and tells the Maestro what came of it. Following and stopping the work
 * stays with `TeammateRequestService`.
 */
export class MaestroService extends Context.Service<
  MaestroService,
  {
    readonly changes: Stream.Stream<MaestroUpdate>;
    /** The first six are for people only: no agent tool reaches them. */
    readonly save: (
      input: MaestroSaveInput,
    ) => Effect.Effect<MaestroSaveResult, MaestroError | TeammateError>;
    readonly decidePlan: (input: MaestroDecidePlanInput) => Effect.Effect<void, MaestroError>;
    readonly setJobMode: (input: MaestroSetJobModeInput) => Effect.Effect<void, MaestroError>;
    readonly answerAsk: (input: MaestroAnswerAskInput) => Effect.Effect<void, MaestroError>;
    readonly deleteDecision: (
      input: MaestroDeleteDecisionInput,
    ) => Effect.Effect<void, MaestroError>;
    /** For the Maestro's own agent. A plan that waits is replaced by a newer one. */
    readonly propose: (
      callerThreadId: ThreadId,
      draft: MaestroPlanDraft,
    ) => Effect.Effect<MaestroPlan, MaestroError>;
    readonly recordDecision: (
      callerThreadId: ThreadId,
      text: string,
    ) => Effect.Effect<void, MaestroError>;
    readonly status: (callerThreadId: ThreadId) => Effect.Effect<MaestroData, MaestroError>;
    /** For the Maestro and whoever works on one of its jobs. */
    readonly ask: (
      callerThreadId: ThreadId,
      input: { readonly action: MaestroAction; readonly description: string },
    ) => Effect.Effect<MaestroAsk, MaestroError>;
  }
>()("t3/teammates/MaestroService") {}

const personOf = (teammate: Teammate): TeammateRequestPerson => ({
  teammateId: teammate.id,
  name: teammate.name,
  face: teammate.face,
  color: teammate.color,
});

const refuse = (reason: MaestroError["reason"], message: string) =>
  new MaestroError({ reason, message });

const answerText = (ask: MaestroAsk, allow: boolean) =>
  allow
    ? `The user pressed "yes" on your question in T3 Code. They allow exactly this, once: "${ask.description}". Anything else on their list still needs its own yes. Go on with your work.`
    : `The user pressed "no" on your question in T3 Code. Do not do this: "${ask.description}". Go on without it where you can, and say in your final answer what was left out.`;

const make = Effect.gen(function* () {
  const store = yield* MaestroStore.MaestroStore;
  const teammateStore = yield* TeammateStore.TeammateStore;
  const teammates = yield* TeammateService.TeammateService;
  const requestStore = yield* TeammateRequestStore.TeammateRequestStore;
  const requests = yield* TeammateRequestService.TeammateRequestService;
  const pairStore = yield* PairStore.PairStore;
  const pairs = yield* PairService.PairService;
  const gatekeeperStore = yield* GatekeeperStore.GatekeeperStore;
  const gatekeeper = yield* GatekeeperService.GatekeeperService;
  const work = yield* WorkGit.WorkGit;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  const noticeWindow = yield* MaestroNoticeWindow;
  const lock = yield* Semaphore.make(1);
  /**
   * Whatever reads the plans and then sends or stops work does so alone, and never on files that
   * could not be read: their empty lists would look like a deleted Maestro and lost jobs, and what
   * it was owed would be dropped for good.
   */
  const exclusively = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    lock.withPermit(
      Effect.gen(function* () {
        if (
          (yield* teammateStore.isReadable) &&
          (yield* requestStore.isReadable) &&
          (yield* pairStore.isReadable)
        ) {
          return yield* effect;
        }
        return yield* refuse(
          "storage",
          "T3 Code could not read the file of the teammates, of their requests or of their pairs, so the Maestro's plans wait. Restart T3 Code to try again.",
        );
      }),
    );

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const uuid = random
    .uuidV4()
    .pipe(
      Effect.mapError(
        (cause) => new MaestroError({ reason: "work", message: "Could not make an id.", cause }),
      ),
    );

  const goneProjects = Effect.fnUntraced(function* (data: MaestroData) {
    const ids = new Set(
      data.plans.flatMap((plan) =>
        plan.status === "running" ? plan.jobs.map(({ projectId }) => projectId) : [],
      ),
    );
    const gone = yield* Effect.forEach(ids, (projectId) =>
      projects.getShell(projectId).pipe(
        Effect.map((shell) => (Option.isNone(shell) ? [projectId] : [])),
        // Not being able to look says nothing about the project.
        Effect.orElseSucceed((): ReadonlyArray<ProjectId> => []),
      ),
    );
    return new Set(gone.flat());
  });

  /** Settles every question whose answer or card a stopped server still owed. */
  const settleAsks = Effect.gen(function* () {
    const { asks, plans } = yield* store.read;
    for (const request of yield* requestStore.list) {
      if (request.status !== "needs-decision" || !waitsForApproval(request)) continue;
      const askId = MaestroAskId.make(request.askId ?? request.id);
      const ask = asks.find(({ id }) => id === askId);
      if (ask?.status === "open") continue;
      if (ask !== undefined && ask.status !== "gone") {
        yield* requests.answerApproval(request.id, answerText(ask, ask.status === "allowed"));
        continue;
      }
      const plan = plans.find(({ id }) => id === request.planId);
      if (plan === undefined) continue;
      const at = yield* now;
      const made: MaestroAsk = {
        id: askId,
        threadId: plan.threadId,
        requestId: request.id,
        planId: plan.id,
        person: request.decision!.person,
        projectTitle:
          plan.jobs.find(({ requestId }) => requestId === request.id)?.projectTitle ?? null,
        askerThreadId: request.runs.at(-1)?.threadId ?? plan.threadId,
        action: "other",
        description: request.decision!.summary,
        listed: false,
        status: "open",
        createdAt: at,
        updatedAt: at,
      };
      yield* store.modify((data) =>
        Effect.succeed([
          undefined,
          { ...data, asks: [...data.asks.filter(({ id }) => id !== askId), made] },
        ] as const),
      );
    }
  });

  /** Call it under the lock. Safe to repeat: what was sent once is found, not sent again. */
  const advance = Effect.gen(function* () {
    const known = yield* store.read;
    if (!hasOpenWork(known) && (yield* teammateStore.list).some(isMaestro)) return;
    yield* settleAsks;
    // Each round sends or settles something, and a plan has at most so many jobs.
    for (let round = 0; round < 100; round += 1) {
      const gone = yield* goneProjects(yield* store.read);
      const list = yield* teammateStore.list;
      const { configs, changes } = yield* gatekeeperStore.read;
      const delivered = new Set<string>(
        changes.flatMap(({ id, status }) => (status === "delivered" ? [id] : [])),
      );
      const world = {
        teammates: list,
        pairs: new Map<string, StoredPair>(
          (yield* pairStore.read).pairs.map((pair) => [pair.id, pair]),
        ),
        guardedProjects: new Set(
          configs.flatMap(({ projectId }) =>
            activeGate(configs, list, projectId) === null ? [] : [projectId],
          ),
        ),
        requests: new Map((yield* requestStore.list).map((request) => [request.id, request])),
        goneProjects: gone,
        now: yield* now,
      };
      const step = yield* store.modify((data) => {
        const next = advancePlans(data, world);
        return Effect.succeed([next, next.data] as const);
      });
      yield* Effect.forEach(step.stop, (id) => requests.stop(id).pipe(Effect.ignore), {
        discard: true,
      });
      yield* Effect.forEach(step.stopPairs, (id) => pairs.stop(id).pipe(Effect.ignore), {
        discard: true,
      });
      yield* Effect.forEach(
        step.startPairs,
        ({ plan, job, writers, reviewers }) =>
          pairs.start({
            id: pairIdOf(plan, job),
            kind: job.mode === "pair" ? "pair" : "solo",
            planId: plan.id,
            jobId: job.id,
            title: job.title,
            projectId: job.projectId,
            projectTitle: job.projectTitle,
            text: jobMessage(plan, job, world.pairs, delivered),
            instruction: job.instruction,
            writers: writers.length === 0 ? [job.person] : writers.map(personOf),
            reviewers: reviewers.map(personOf),
          }),
        { discard: true },
      );
      if (step.send.length === 0 && step.startPairs.length === 0) return;
      yield* Effect.forEach(
        step.send,
        ({ plan, job }) =>
          requests.sendJob({
            id: job.requestId!,
            planId: plan.id,
            teammateId: job.person.teammateId,
            originThreadId: plan.threadId,
            title: job.title,
            text: jobMessage(plan, job, world.pairs, delivered),
          }),
        { discard: true },
      );
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause._tag === "MaestroError"
        ? cause
        : new MaestroError({ reason: "work", message: cause.message, cause }),
    ),
    Effect.withSpan("MaestroService.advance"),
  );

  const advanceQuietly = exclusively(advance).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.uninterruptible,
  );

  /** The turn a thread's agent is calling from, and whether a person's own message started it. */
  const callingTurn = Effect.fn("MaestroService.callingTurn")(
    function* (threadId: ThreadId) {
      const run = ThreadManagementService.latestActiveRun(
        yield* threads.getThreadRecords(threadId, ["runs"], {
          runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
        }),
      );
      if (run === undefined) return { messageId: null, byUser: false };
      const message = (yield* threads.getMessagesById(threadId, [run.userMessageId])).get(
        run.userMessageId,
      );
      if (message === undefined || message.createdBy !== "user") {
        return { messageId: message?.id ?? null, byUser: false };
      }
      // A routine at a time the user chose is their request. One started from outside is not.
      const task =
        message.scheduledTaskId === undefined
          ? undefined
          : yield* scheduledTasks.find(message.scheduledTaskId);
      return {
        messageId: message.id,
        byUser: task === undefined || (task !== null && task.schedule.type !== "webhook"),
      };
    },
    Effect.mapError(
      (cause) =>
        new MaestroError({ reason: "work", message: "Could not read the Maestro's turn.", cause }),
    ),
  );

  const requireMaestro = Effect.fn("MaestroService.requireMaestro")(function* (
    callerThreadId: ThreadId,
  ) {
    const list = yield* teammateStore.list;
    const maestro = list.find(isMaestro);
    if (maestro === undefined || maestro.mainThreadId !== callerThreadId) {
      return yield* refuse(
        "not-allowed",
        "Only the Maestro, in its own conversation, can do this.",
      );
    }
    return { maestro, list };
  });

  /** Why a project's job cannot be done by two right now. */
  const pairProblem = Effect.fn("MaestroService.pairProblem")(function* (
    list: ReadonlyArray<Teammate>,
    projectId: ProjectId,
  ) {
    if (pairTeam(list, projectId) === null) {
      return "This project needs two programmers and two reviewers for that.";
    }
    const project = yield* projects
      .getById(projectId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new MaestroError({ reason: "work", message: "Could not read the project.", cause }),
        ),
      );
    if (Option.isNone(project)) return "The project no longer exists.";
    const ready = yield* work.readiness(project.value.workspaceRoot);
    return ready.ok ? null : PairService.notReadyText(ready.reason);
  });

  const propose: MaestroService["Service"]["propose"] = Effect.fn("MaestroService.propose")(
    function* (callerThreadId, draft) {
      const { list } = yield* requireMaestro(callerThreadId);
      const invalid = (message: string) => refuse("invalid-plan", message);
      if (draft.jobs.length === 0) return yield* invalid("A plan needs at least one job.");
      const ids = new Set(draft.jobs.map(({ id }) => id));
      if (ids.size !== draft.jobs.length) return yield* invalid("Give each job its own `id`.");
      for (const job of draft.jobs) {
        const missing = job.after?.find((id) => !ids.has(id));
        if (missing !== undefined) {
          return yield* invalid(`"${job.id}" waits for "${missing}", which is not in the plan.`);
        }
      }
      const cycle = dependencyCycle(
        draft.jobs.map(({ id, after }) => ({ id, after: after ?? [] })),
      );
      if (cycle !== undefined) {
        return yield* invalid(`"${cycle}" waits for itself through \`after\`.`);
      }
      const jobs = yield* Effect.forEach(
        draft.jobs,
        Effect.fnUntraced(function* (job): Effect.fn.Return<MaestroJob, MaestroError> {
          const project = yield* projects.getShell(job.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new MaestroError({
                  reason: "work",
                  message: "Could not read the project.",
                  cause,
                }),
            ),
          );
          if (Option.isNone(project)) {
            return yield* invalid(
              `There is no project "${job.projectId}". Use an id from \`t3_project_list\`.`,
            );
          }
          const team = list.filter(
            (teammate) =>
              teammate.projectId === job.projectId &&
              !isMaestro(teammate) &&
              teammate.role !== GATEKEEPER_ROLE,
          );
          const { title } = project.value;
          if (team.length === 0) {
            return yield* invalid(
              `"${title}" has no teammates. Propose one with \`t3_maestro_team_propose\`. Do not give the job to someone else.`,
            );
          }
          const problem = job.pair === undefined ? null : yield* pairProblem(list, job.projectId);
          const two = job.pair !== undefined && problem === null;
          const chosen = two
            ? pairTeam(list, job.projectId)!.writers[0]
            : job.teammateId === undefined
              ? team.find(({ leads }) => leads === true)
              : team.find(({ id }) => id === job.teammateId);
          if (chosen === undefined) {
            const names = team.map(({ id, name }) => `${name} (${id})`).join(", ");
            return yield* invalid(
              job.teammateId === undefined
                ? `"${title}" has no lead. Choose a \`teammateId\`: ${names}.`
                : `That teammate does not work in "${title}". Its teammates: ${names}.`,
            );
          }
          return {
            id: job.id,
            title: job.title.trim(),
            projectId: job.projectId,
            projectTitle: title,
            person: personOf(chosen),
            lead: chosen.leads === true,
            instruction: job.instruction,
            after: [...new Set(job.after ?? [])],
            status: "waiting",
            requestId: null,
            threadId: null,
            result: null,
            reason: null,
            error: null,
            ...(two ? { mode: "pair" as const } : {}),
            ...(job.pair === undefined ? {} : { modeReason: job.pair.reason.trim() }),
          };
        }),
      );
      const turn = yield* callingTurn(callerThreadId);
      const at = yield* now;
      const id = MaestroPlanId.make(yield* uuid);
      return yield* exclusively(
        Effect.gen(function* () {
          yield* store.modify((data) => {
            const plan: MaestroPlan = {
              id,
              threadId: callerThreadId,
              messageId: turn.messageId,
              status: planNeedsApproval(data.preferences.planPolicy, jobs, turn.byUser)
                ? "pending"
                : "running",
              jobs,
              createdAt: at,
              updatedAt: at,
            };
            return Effect.succeed([
              undefined,
              {
                ...data,
                plans: [
                  ...data.plans.map((other) =>
                    other.status === "pending"
                      ? { ...other, status: "replaced" as const, updatedAt: at }
                      : other,
                  ),
                  plan,
                ],
              },
            ] as const);
          });
          // The plan is saved: what could not go out yet is tried again, not proposed again.
          yield* advance.pipe(Effect.ignore({ log: true }));
          return (yield* store.read).plans.find((plan) => plan.id === id)!;
        }),
      );
    },
    Effect.uninterruptible,
  );

  const decidePlan: MaestroService["Service"]["decidePlan"] = Effect.fn(
    "MaestroService.decidePlan",
  )(
    function* ({ id, action }) {
      const at = yield* now;
      yield* store.modify(
        Effect.fnUntraced(function* (data: MaestroData) {
          const plan = data.plans.find((candidate) => candidate.id === id);
          if (plan === undefined) {
            return yield* refuse("not-found", "This plan is no longer here.");
          }
          const set = (status: MaestroPlan["status"]) =>
            [
              undefined,
              {
                ...data,
                plans: data.plans.map((other) =>
                  other === plan ? { ...plan, status, updatedAt: at } : other,
                ),
              },
            ] as const;
          if (action === "stop") {
            return isMaestroPlanOpen(plan) ? set("stopped") : ([undefined, data] as const);
          }
          if (plan.status === "pending") return set("running");
          // Pressed twice, or on two devices: it already started, and nothing goes out again.
          if (plan.status === "running" || plan.status === "done") {
            return [undefined, data] as const;
          }
          return yield* refuse(
            "not-allowed",
            plan.status === "replaced"
              ? "A newer plan took the place of this one."
              : "This plan was stopped. Ask the Maestro for a new one.",
          );
        }),
      );
      yield* advance;
    },
    exclusively,
    Effect.uninterruptible,
  );

  const setJobMode: MaestroService["Service"]["setJobMode"] = Effect.fn(
    "MaestroService.setJobMode",
  )(
    function* ({ planId, jobId, mode }) {
      const list = yield* teammateStore.list;
      const find = Effect.fnUntraced(function* (data: MaestroData) {
        const plan = data.plans.find(({ id }) => id === planId);
        const job = plan?.jobs.find(({ id }) => id === jobId);
        if (plan === undefined || job === undefined) {
          return yield* refuse("not-found", "This job is no longer here.");
        }
        if (!isMaestroPlanOpen(plan) || job.status !== "waiting") {
          return yield* refuse("not-allowed", "This job already started.");
        }
        return { plan, job };
      });
      const { job: asked } = yield* find(yield* store.read);
      if (mode === "pair") {
        const problem = yield* pairProblem(list, asked.projectId);
        if (problem !== null) return yield* refuse("not-allowed", problem);
      }
      const at = yield* now;
      yield* store.modify(
        Effect.fnUntraced(function* (data: MaestroData) {
          const { plan, job } = yield* find(data);
          const next: MaestroJob =
            mode === "single"
              ? one(job)
              : {
                  ...job,
                  mode,
                  person: personOf(pairTeam(list, job.projectId)!.writers[0]!),
                };
          return [
            undefined,
            {
              ...data,
              plans: data.plans.map((other) =>
                other === plan
                  ? {
                      ...plan,
                      jobs: plan.jobs.map((entry) => (entry === job ? next : entry)),
                      updatedAt: at,
                    }
                  : other,
              ),
            },
          ] as const;
        }),
      );
      yield* advance;
    },
    exclusively,
    Effect.uninterruptible,
  );

  const ask: MaestroService["Service"]["ask"] = Effect.fn("MaestroService.ask")(
    function* (callerThreadId, { action, description }) {
      const maestro = (yield* teammateStore.list).find(isMaestro);
      if (maestro === undefined) {
        return yield* refuse("not-allowed", "There is no Maestro here. Ask the user directly.");
      }
      const own = maestro.mainThreadId === callerThreadId;
      if (
        own &&
        (yield* store.read).asks.some(
          ({ status, requestId }) => status === "open" && requestId === null,
        )
      ) {
        return yield* refuse("not-allowed", "You already wait for an answer. End your turn.");
      }
      const id = MaestroAskId.make(yield* uuid);
      const request = own
        ? null
        : yield* requests
            .askApproval({ senderThreadId: callerThreadId, summary: description, askId: id })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new MaestroError({
                    reason: cause.reason === "storage" ? "storage" : "not-allowed",
                    message: cause.message,
                    cause,
                  }),
              ),
            );
      const at = yield* now;
      return yield* store.modify((data) => {
        const plan = data.plans.find((candidate) => candidate.id === request?.planId);
        const made: MaestroAsk = {
          id,
          threadId: plan?.threadId ?? maestro.mainThreadId,
          requestId: request?.id ?? null,
          planId: plan?.id ?? null,
          person: request?.decision?.person ?? personOf(maestro),
          projectTitle:
            plan?.jobs.find(({ requestId }) => requestId === request?.id)?.projectTitle ?? null,
          askerThreadId: callerThreadId,
          action,
          description: description.trim(),
          listed: data.preferences.askFor.includes(action),
          status: "open",
          createdAt: at,
          updatedAt: at,
        };
        return Effect.succeed([made, { ...data, asks: [...data.asks, made] }] as const);
      });
    },
    exclusively,
    Effect.uninterruptible,
  );

  const answerAsk: MaestroService["Service"]["answerAsk"] = Effect.fn("MaestroService.answerAsk")(
    function* ({ id, allow }) {
      const at = yield* now;
      const status = allow ? "allowed" : "refused";
      yield* store.modify(
        Effect.fnUntraced(function* (data: MaestroData) {
          const found = data.asks.find((candidate) => candidate.id === id);
          if (found === undefined) {
            return yield* refuse("not-found", "This question is no longer here.");
          }
          if (found.status === status) return [undefined, data] as const;
          if (found.status !== "open") {
            return yield* refuse("not-allowed", "This question was already settled.");
          }
          return [
            undefined,
            {
              ...data,
              asks: data.asks.map((other) =>
                other === found ? { ...found, status, updatedAt: at } : other,
              ),
              // The Maestro's own answer reaches it as its other news does.
              ...(found.requestId === null
                ? {
                    notices: [
                      ...data.notices,
                      { id, text: answerText(found, allow), fromUser: true },
                    ],
                  }
                : {}),
            },
          ] as const;
        }),
      );
      // The answer is saved: `advance` sends it, now or after a restart.
      yield* advance;
    },
    exclusively,
    Effect.uninterruptible,
  );

  const recordDecision: MaestroService["Service"]["recordDecision"] = Effect.fn(
    "MaestroService.recordDecision",
  )(function* (callerThreadId, text) {
    yield* requireMaestro(callerThreadId);
    const id = MaestroDecisionId.make(yield* uuid);
    const createdAt = yield* now;
    const saved = text.replaceAll(/\s+/g, " ").trim();
    yield* store.modify(
      Effect.fnUntraced(function* (data: MaestroData) {
        if (data.decisions.some((decision) => decision.text === saved)) {
          return [undefined, data] as const;
        }
        if (data.decisions.length >= MAESTRO_MAX_DECISIONS) {
          return yield* refuse(
            "not-allowed",
            `There are already ${MAESTRO_MAX_DECISIONS} decisions. The user can delete old ones at the top of this conversation.`,
          );
        }
        return [
          undefined,
          { ...data, decisions: [...data.decisions, { id, text: saved, createdAt }] },
        ] as const;
      }),
    );
  });

  const deleteDecision: MaestroService["Service"]["deleteDecision"] = ({ id }) =>
    store.modify((data) => {
      const decisions = data.decisions.filter((decision) => decision.id !== id);
      return Effect.succeed([
        undefined,
        decisions.length === data.decisions.length ? data : { ...data, decisions },
      ] as const);
    });

  const save: MaestroService["Service"]["save"] = Effect.fn("MaestroService.save")(function* ({
    preferences,
    leads,
    ...input
  }) {
    const { teammate } = yield* teammates.saveMaestro(input);
    yield* store.modify((data) => Effect.succeed([undefined, { ...data, preferences }] as const));
    yield* Effect.forEach(leads, (lead) => teammates.setLead(lead), { discard: true });
    return { teammate };
  }, Effect.uninterruptible);

  /** Waits until the Maestro is between turns, so news never cuts into one. */
  const untilIdle = Effect.fnUntraced(function* (threadId: ThreadId) {
    while (true) {
      const shell = yield* threads.getThreadShell(threadId);
      if (shell === null || shell.activeRunId === null) return;
      yield* threads.waitForThread({
        projectId: shell.projectId,
        threadId,
        runId: shell.activeRunId,
        timeoutMs: Duration.toMillis(Duration.minutes(30)),
      });
      yield* Effect.sleep("500 millis");
    }
  });

  const deliverNotices = Effect.gen(function* () {
    const maestro = (yield* teammateStore.list).find(isMaestro);
    const before = yield* store.read;
    if (maestro === undefined || (before.notices.length === 0 && before.outgoing === null)) return;
    yield* Effect.sleep(noticeWindow);
    const { threadId } = yield* teammates.openConversation({ id: maestro.id });
    yield* untilIdle(threadId);
    const id = yield* uuid;
    // Written first, under fixed ids: after a restart the same message is asked for again.
    const outgoing = yield* store.modify((data) => {
      if (data.outgoing !== null || data.notices.length === 0) {
        return Effect.succeed([data.outgoing, data] as const);
      }
      const next = {
        commandId: CommandId.make(`maestro:notice:${id}`),
        messageId: MessageId.make(`message:maestro-notice:${id}`),
        text: noticeMessage(data.notices),
      };
      return Effect.succeed([next, { ...data, notices: [], outgoing: next }] as const);
    });
    if (outgoing === null) return;
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: outgoing.commandId,
        threadId,
        messageId: outgoing.messageId,
        text: outgoing.text,
        attachments: [],
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: MAESTRO_NEWS_SUMMARY,
        },
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        // A refused command answers the same way for ever, so the next try needs a new one.
        Effect.tapError(() =>
          threads.hasAcceptedReceipt(outgoing.commandId).pipe(
            Effect.flatMap((accepted) =>
              accepted
                ? Effect.void
                : store.modify((data) =>
                    Effect.succeed([
                      undefined,
                      data.outgoing === null
                        ? data
                        : {
                            ...data,
                            outgoing: {
                              ...data.outgoing,
                              commandId: CommandId.make(`maestro:notice:${id}:again`),
                            },
                          },
                    ] as const),
                  ),
            ),
          ),
        ),
      );
    yield* store.modify((data) =>
      Effect.succeed([
        undefined,
        data.outgoing?.messageId === outgoing.messageId ? { ...data, outgoing: null } : data,
      ] as const),
    );
  }).pipe(
    Effect.retry({
      schedule: Schedule.exponential("2 seconds").pipe(Schedule.upTo({ duration: "2 minutes" })),
    }),
    Effect.ignoreCause({ log: true }),
    Effect.withSpan("MaestroService.deliverNotices"),
  );

  /** Work that was chosen goes to the project's gatekeeper. Its queue takes each only once. */
  const handOver = Effect.gen(function* () {
    const { configs, changes: queued } = yield* gatekeeperStore.read;
    const known = new Set<string>(queued.map(({ id }) => id));
    yield* Effect.forEach(
      (yield* pairStore.read).pairs,
      Effect.fnUntraced(function* (pair) {
        const config = configs.find(({ projectId }) => projectId === pair.projectId);
        const writer = pair.writers.find(({ version }) => version === pair.chosen);
        const folder = pair.folders.find(({ version }) => version === pair.chosen);
        if (
          // Work of a rule's trial is only compared. It never enters a branch.
          pair.kind === "trial" ||
          pair.phase !== "chosen" ||
          config?.enabled !== true ||
          writer?.threadId == null ||
          writer.commit === null ||
          writer.files === 0 ||
          folder === undefined ||
          known.has(pair.id) ||
          // Chosen before the gatekeeper was turned on: the person already dealt with it.
          (pair.kind === "pair" &&
            (pair.updatedAt < config.updatedAt || pair.writers.some(({ discarded }) => discarded)))
        ) {
          return;
        }
        yield* gatekeeper
          .enqueue({
            id: GatekeeperChangeId.make(pair.id),
            projectId: pair.projectId,
            title: pair.title,
            person: writer.person,
            threadId: writer.threadId,
            folder: folder.path,
            commit: writer.commit,
            files: writer.files,
            additions: writer.additions,
            deletions: writer.deletions,
          })
          .pipe(Effect.ignore({ log: true }));
      }),
      { discard: true },
    );
  }).pipe(Effect.ignoreCause({ log: true }));

  yield* forkParked(
    Stream.mergeAll(
      [
        Stream.map(pairStore.changes, () => undefined),
        Stream.map(teammateStore.changes, () => undefined),
        Stream.map(gatekeeperStore.changes, () => undefined),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.runForEach(() => handOver),
    ),
  );
  yield* forkParked(
    Stream.mergeAll(
      [
        Stream.map(requestStore.changes, () => undefined),
        Stream.map(teammateStore.changes, () => undefined),
        Stream.map(pairStore.changes, () => undefined),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      // One look at the newest state answers for all the changes before it.
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.runForEach(() => advanceQuietly),
    ),
  );
  yield* forkParked(
    store.changes.pipe(
      Stream.filter(({ data }) => data.notices.length > 0 || data.outgoing !== null),
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.runForEach(() => deliverNotices),
    ),
  );

  const changes = store.changes.pipe(
    Stream.mapAccum(
      (): MaestroData | null => null,
      (previous, { data, problem }) => {
        const before = new Map(previous?.plans.map((plan) => [plan.id, plan]));
        const plans = data.plans.filter((plan) => before.get(plan.id) !== plan);
        for (const { id } of data.plans) before.delete(id);
        const quiet =
          previous !== null &&
          plans.length === 0 &&
          before.size === 0 &&
          previous.asks === data.asks &&
          previous.decisions === data.decisions &&
          previous.preferences === data.preferences;
        const update: MaestroUpdate = {
          reset: previous === null,
          preferences: data.preferences,
          plans,
          removedPlanIds: [...before.keys()],
          asks: data.asks,
          decisions: data.decisions,
          ...(problem === null ? {} : { storageProblem: problem }),
        };
        return [data as typeof previous, quiet ? [] : [update]] as const;
      },
    ),
  );

  const status: MaestroService["Service"]["status"] = Effect.fn("MaestroService.status")(
    function* (callerThreadId) {
      yield* requireMaestro(callerThreadId);
      return yield* store.read;
    },
  );

  return MaestroService.of({
    changes,
    save,
    decidePlan,
    setJobMode,
    answerAsk,
    deleteDecision,
    propose,
    recordDecision,
    status,
    ask,
  });
});

export const layer = Layer.effect(MaestroService, make);
