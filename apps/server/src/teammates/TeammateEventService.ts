import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { Teammate } from "@t3tools/contracts/teammate";
import {
  hasEventPlaceholder,
  isTeammateEventTask,
  TEAMMATE_EVENT_HEADER,
  TeammateEventError,
  type TeammateEventHistoryInput,
  type TeammateEventHistoryResult,
  teammateEventInstructions,
  type TeammateEventListResult,
  type TeammateEventPreviewInput,
  type TeammateEventPreviewResult,
  teammateEventPrompt,
  type TeammateEventRoutine,
  type TeammateEventSaveInput,
  type TeammateEventSaveResult,
  type TeammateEventTestInput,
  type TeammateEventTestResult,
} from "@t3tools/contracts/teammateEvents";
import type {
  RepositoryEvent,
  RepositoryEventsReader,
  RepositoryEventsError,
  RepositoryEventTopic,
} from "@t3tools/source-control-core/server/repositoryEvents";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { renderWebhookPrompt } from "../scheduledTasks/webhookTemplate.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as TeammateEventStore from "./TeammateEventStore.ts";
import * as TeammateStore from "./TeammateStore.ts";
import {
  acceptEvents,
  epochOf,
  type EventBatch,
  eventDeliveryId,
  type EventOrigin,
  eventRequest,
  eventTopics,
  eventUsage,
  freshEvents,
  newEventRoutine,
  restRoutine,
  sampleEvent,
  settleBatch,
  type StoredEventRepository,
  type StoredEventRoutine,
  takeDueBatch,
  webhookCoverage,
  webhookEventsCover,
  withHistory,
} from "./teammateEvents.logic.ts";

const MINUTE = 60_000;
const POLL_MS = 2 * MINUTE;
/** Also shares one failed answer between a project's routines, so git is not asked for each. */
const RETRY_PROJECT_MS = MINUTE;
const MAX_BACKOFF_MS = 30 * MINUTE;
/** Reads of different repositories do not all go out on the same tick. */
const JITTER_MS = 15_000;
/** How far from a run an action still counts as the run's own. */
const OWN_ACTION_TOLERANCE_MS = MINUTE;
const WEBHOOK_EVIDENCE_MS = 7 * 24 * 60 * MINUTE;

interface Target {
  /** `host/owner/name`, the key of its place in the store. */
  readonly key: string;
  readonly host: string;
  readonly repository: string;
  readonly reader: RepositoryEventsReader;
}
type Resolution =
  | { readonly _tag: "target"; readonly target: Target }
  | { readonly _tag: "no-remote" }
  | { readonly _tag: "unsupported-host" }
  /** Git or the project could not be read, which says nothing about the remote. */
  | { readonly _tag: "repository-unavailable" };

type Status = TeammateEventRoutine["status"];

/** What clients see that is not worth a write to disk. */
interface Observed {
  readonly status: Status;
  readonly possibleWebhookTitle?: string | undefined;
}

/** An active routine with everything a tick needs to know about it. */
interface Active {
  readonly routine: StoredEventRoutine;
  readonly task: ScheduledTask;
  readonly target: Target;
}

/**
 * Starts routines when something happens in the project's repository. It polls with the account
 * the server is signed in with, so it needs no public address. No agent tool reaches this, for the
 * reason `TeammateService` gives.
 */
export class TeammateEventService extends Context.Service<
  TeammateEventService,
  {
    /** The routines now, then again after each change. Carries nothing copied from the host. */
    readonly changes: Stream.Stream<TeammateEventListResult, TeammateEventError>;
    readonly save: (
      input: TeammateEventSaveInput,
    ) => Effect.Effect<TeammateEventSaveResult, TeammateEventError>;
    /** The message a made-up event would send. Starts nothing. */
    readonly preview: (
      input: TeammateEventPreviewInput,
    ) => Effect.Effect<TeammateEventPreviewResult, TeammateEventError>;
    /** Sends a made-up event. It moves no place and takes no run from the limits. */
    readonly test: (
      input: TeammateEventTestInput,
    ) => Effect.Effect<TeammateEventTestResult, TeammateEventError>;
    readonly history: (
      input: TeammateEventHistoryInput,
    ) => Effect.Effect<TeammateEventHistoryResult, TeammateEventError>;
  }
>()("t3/teammates/TeammateEventService") {}

const statusOfError = (error: RepositoryEventsError): Status => {
  switch (error.reason) {
    case "not-connected":
      return { state: "not-connected" };
    case "no-access":
      return { state: "no-access" };
    case "rate-limited":
      return {
        state: "rate-limited",
        ...(error.retryAt === undefined
          ? {}
          : { until: DateTime.formatIso(DateTime.makeUnsafe(error.retryAt)) }),
      };
    case "offline":
    case "failed":
      return { state: "offline" };
  }
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const store = yield* TeammateEventStore.TeammateEventStore;
  const teammates = yield* TeammateStore.TeammateStore;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const scheduler = yield* Scheduler.Scheduler;
  // Runtimes without source control, such as the CLI's, build this too.
  const identities = yield* Effect.serviceOption(
    RepositoryIdentityResolver.RepositoryIdentityResolver,
  );
  const drivers = yield* Effect.serviceOption(SourceControlDrivers);

  /** Null until the first listing. */
  const tasksRef = yield* Ref.make<ReadonlyMap<string, ScheduledTask> | null>(null);
  const observed = yield* Ref.make<ReadonlyMap<string, Observed>>(new Map());
  const checks = yield* Ref.make<
    ReadonlyMap<string, { readonly lastAt: string | null; readonly nextAtMs: number }>
  >(new Map());
  const resolutions = yield* Ref.make<
    ReadonlyMap<ProjectId, { readonly resolution: Resolution; readonly atMs: number }>
  >(new Map());
  const writeFailed = yield* Ref.make(false);
  const changed = yield* PubSub.sliding<void>(1);
  const due = DueHint.make();
  // A tick that lists the tasks must not meet a routine whose task is still being saved.
  const lock = yield* Semaphore.make(1);

  const notify = PubSub.publish(changed, undefined).pipe(Effect.asVoid);
  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);
  const set = <K, V>(ref: Ref.Ref<ReadonlyMap<K, V>>, key: K, value: V) =>
    Ref.update(ref, (current) =>
      Equal.equals(current.get(key), value) ? current : new Map(current).set(key, value),
    );

  const taskError = (cause: { readonly message: string }) =>
    new TeammateEventError({ reason: "task", message: cause.message, cause });

  const resolveIdentity = Effect.fn("TeammateEventService.resolveIdentity")(function* (
    identity: RepositoryIdentity | null,
  ): Effect.fn.Return<Resolution> {
    if (identity === null) return { _tag: "no-remote" };
    if (identity.provider === undefined || Option.isNone(drivers)) {
      return { _tag: "unsupported-host" };
    }
    const driver = yield* drivers.value.get(identity.provider);
    const repository = sourceControlDefinitions.repositorySelector(identity);
    const reader = driver?.repositoryEvents;
    if (reader === undefined || repository === null) return { _tag: "unsupported-host" };
    const host = sourceControlDefinitions
      .changeRequestHost(identity, identity.provider)
      .toLowerCase();
    return {
      _tag: "target",
      target: { key: `${host}/${repository.toLowerCase()}`, host, repository, reader },
    };
  });

  const resolveProject = Effect.fn("TeammateEventService.resolveProject")(function* (
    projectId: ProjectId,
  ) {
    const resolution = yield* projects.getShell(projectId).pipe(
      Effect.flatMap((project) =>
        Option.isNone(identities) || Option.isNone(project)
          ? Effect.succeed(null)
          : identities.value.resolve(project.value.workspaceRoot),
      ),
      Effect.flatMap(resolveIdentity),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("Could not read the repository of teammate routines.", {
            projectId,
            cause,
          });
          // The last answer stands until there is another one.
          const last = (yield* Ref.get(resolutions)).get(projectId)?.resolution;
          return last ?? ({ _tag: "repository-unavailable" } satisfies Resolution);
        }),
      ),
    );
    yield* set(resolutions, projectId, { resolution, atMs: yield* nowMs });
    return resolution;
  });

  const modifyRoutine = (
    taskId: string,
    change: (routine: StoredEventRoutine) => StoredEventRoutine,
  ) =>
    store.modify((data) => {
      const routine = data.routines.get(taskId);
      const next = routine === undefined ? undefined : change(routine);
      return Effect.succeed([
        undefined,
        next === undefined || next === routine
          ? data
          : { ...data, routines: new Map(data.routines).set(taskId, next) },
      ] as const);
    });

  /** The GitHub events an unfiltered webhook recently received for this repository. */
  const receivedWebhookEvents = (taskId: string, repository: string, now: number) =>
    sql<{ name: string | null }>`
      SELECT DISTINCT json_extract(headers_json, '$."x-github-event"') AS name
      FROM scheduled_task_webhook_deliveries
      WHERE task_id = ${taskId}
        AND received_at >= ${DateTime.formatIso(DateTime.makeUnsafe(now - WEBHOOK_EVIDENCE_MS))}
        AND outcome NOT IN ('rejected_signature', 'filtered')
        AND json_valid(body)
        AND lower(json_extract(body, '$.repository.full_name')) = ${repository.toLowerCase()}
    `.pipe(
      Effect.map((rows) => new Set(rows.flatMap(({ name }) => (name === null ? [] : [name])))),
      Effect.orElseSucceed((): ReadonlySet<string> => new Set()),
    );

  /** The other webhook on this conversation that brings the same events, or may. */
  const findWebhook = Effect.fn("TeammateEventService.findWebhook")(function* (
    routine: Pick<StoredEventRoutine, "taskId" | "trigger" | "scope">,
    threadId: ThreadId | null,
    repository: string,
    tasks: Iterable<ScheduledTask>,
  ) {
    let possible: string | undefined;
    for (const other of tasks) {
      if (other.id === routine.taskId || threadId === null || other.threadId !== threadId) continue;
      if (other.blockedByPolicy !== undefined) continue;
      let coverage = webhookCoverage(other, routine, repository);
      if (coverage === "unknown") {
        const names = yield* receivedWebhookEvents(other.id, repository, yield* nowMs);
        coverage = webhookEventsCover(routine, names) === "all" ? "covered" : "possible";
      }
      if (coverage === "covered") return { covered: other.title };
      if (coverage === "possible") possible ??= other.title;
    }
    return { possible };
  });

  const teammateOf = (teammateId: string) =>
    Effect.map(teammates.list, (list) => list.find(({ id }) => id === teammateId));

  /** Which of these events the teammate itself caused, or already hears about. */
  const originsOf = Effect.fn("TeammateEventService.originsOf")(function* (
    active: Active,
    events: ReadonlyArray<RepositoryEvent>,
    account: string,
    /** How far the host's clock is ahead of this one. */
    skewMs: number,
  ) {
    const { routine, task, target } = active;
    const teammate = yield* teammateOf(routine.teammateId);
    const threadIds = [
      ...new Set([
        ...(task.threadId === null ? [] : [task.threadId]),
        ...(teammate?.teamThreadIds ?? []),
      ]),
    ];
    const shell =
      task.threadId === null
        ? null
        : yield* threads.getThreadShell(task.threadId).pipe(Effect.orElseSucceed(() => null));
    const isPullRequest = (
      link: { readonly host: string; readonly repository: string; readonly number: number },
      event: RepositoryEvent,
    ) =>
      event.subject.kind === "pull-request" &&
      link.number === event.subject.number &&
      link.host.toLowerCase() === target.host &&
      link.repository.toLowerCase() === target.repository.toLowerCase();

    // A missing login may be an account GitHub could not match to the commit or the change.
    const maybeOwn = events.filter(
      ({ actor }) => actor === null || actor.toLowerCase() === account.toLowerCase(),
    );
    const own = new Set<string>();
    if (maybeOwn.length > 0 && threadIds.length > 0) {
      const madeAt = (event: RepositoryEvent) =>
        epochOf(event.committedAt ?? event.occurredAt) - skewMs;
      const times = maybeOwn.map(madeAt);
      const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
      const runs = yield* sql<{ started_at: string; completed_at: string | null }>`
        SELECT
          COALESCE(json_extract(r.payload_json, '$.startedAt'), r.requested_at) AS started_at,
          r.completed_at
        FROM orchestration_v2_projection_runs r
        WHERE r.thread_id IN (
            SELECT thread_id FROM orchestration_v2_projection_threads
            WHERE thread_id IN ${sql.in(threadIds)}
            UNION
            SELECT thread_id FROM orchestration_v2_projection_threads
            WHERE CASE WHEN json_valid(payload_json)
              THEN json_extract(payload_json, '$.lineage.rootThreadId') END
              IN ${sql.in(threadIds)}
          )
          AND r.requested_at <= ${iso(Math.max(...times) + OWN_ACTION_TOLERANCE_MS)}
          AND (r.completed_at IS NULL
            OR r.completed_at >= ${iso(Math.min(...times) - OWN_ACTION_TOLERANCE_MS)})
      `;
      const created = new Set<string>();
      for (const threadId of threadIds) {
        const links =
          threadId === task.threadId
            ? shell?.pullRequests
            : (yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null)))
                ?.pullRequests;
        for (const link of links ?? []) {
          if (link.source !== "created") continue;
          for (const event of maybeOwn) {
            if (event.topic === "pull-requests" && isPullRequest(link, event)) {
              created.add(event.key);
            }
          }
        }
      }
      for (const event of maybeOwn) {
        const at = madeAt(event);
        const duringRun = runs.some(
          (run) =>
            at >= epochOf(run.started_at) - OWN_ACTION_TOLERANCE_MS &&
            (run.completed_at === null ||
              at <= epochOf(run.completed_at) + OWN_ACTION_TOLERANCE_MS),
        );
        if (duringRun || created.has(event.key)) own.add(event.key);
      }
    }
    const watchedLinks = (shell?.pullRequests ?? []).filter(({ watch }) => watch != null);
    return new Map(
      events.map((event): readonly [string, EventOrigin] => [
        event.key,
        {
          own: own.has(event.key),
          watched: watchedLinks.some((link) => isPullRequest(link, event)),
        },
      ]),
    );
  });

  const poll = Effect.fn("TeammateEventService.poll")(function* (group: ReadonlyArray<Active>) {
    const { target } = group[0]!;
    const topics = new Set<RepositoryEventTopic>();
    const continued = new Set<RepositoryEventTopic>();
    for (const { routine } of group) {
      for (const topic of eventTopics(routine)) {
        topics.add(topic);
        if (routine.activeSince !== null) continued.add(topic);
      }
    }
    const saved = (yield* store.read).repositories.get(target.key);
    const read = yield* target.reader
      .read({
        host: target.host,
        repository: target.repository,
        topics,
        restart: new Set([...topics].filter((topic) => !continued.has(topic))),
        cursor: saved?.cursor ?? null,
      })
      .pipe(Effect.result);
    const at = yield* nowMs;
    const jitter =
      (yield* random.randomBytes(2).pipe(
        Effect.map((bytes) => (bytes[0]! * 256 + bytes[1]!) / 65_536),
        Effect.orElseSucceed(() => 0),
      )) * JITTER_MS;
    const previousCheck = (yield* Ref.get(checks)).get(target.key);

    if (read._tag === "Failure") {
      const error = read.failure;
      const failures = (saved?.failures ?? 0) + 1;
      const backoff = Math.min(POLL_MS * 2 ** Math.min(failures - 1, 5), MAX_BACKOFF_MS);
      const retryAt =
        error.reason === "rate-limited" && error.retryAt !== undefined
          ? Math.max(error.retryAt, at + POLL_MS)
          : at + backoff;
      const status = statusOfError(error);
      if (saved?.problem?.state !== status.state) {
        yield* Effect.logWarning("Could not read a repository's events for teammate routines.", {
          reason: error.reason,
          retryAt: DateTime.formatIso(DateTime.makeUnsafe(retryAt)),
        });
      }
      yield* set(checks, target.key, {
        lastAt: previousCheck?.lastAt ?? null,
        nextAtMs: retryAt + jitter,
      });
      yield* store.modify((data) =>
        Effect.succeed([
          undefined,
          {
            ...data,
            repositories: new Map(data.repositories).set(target.key, {
              cursor: saved?.cursor ?? null,
              failures,
              retryAt,
              problem: status,
            }),
          },
        ] as const),
      );
      return;
    }

    const { success } = read;
    const skewMs = epochOf(success.now) - at;
    const origins = new Map<string, ReadonlyMap<string, EventOrigin>>();
    for (const active of group) {
      const { routine } = active;
      const relevant = freshEvents(routine, success.events);
      const others = success.events.filter(
        ({ topic }) => topic === "feedback" || topic === "pull-requests",
      );
      origins.set(
        routine.taskId,
        relevant.length === 0 && Object.keys(routine.ownFailures).length === 0
          ? new Map()
          : yield* originsOf(
              active,
              [...new Set([...relevant, ...others])],
              success.account,
              skewMs,
            ),
      );
    }
    // Before the write, so a full disk does not turn into a request on every tick.
    yield* set(checks, target.key, {
      lastAt: DateTime.formatIso(DateTime.makeUnsafe(at)),
      nextAtMs: at + POLL_MS + jitter,
    });
    // The place read to, what it found and what will be sent are one write. If it fails, nothing
    // was taken, and the next read finds the same events again.
    yield* store.modify((data) => {
      const routines = new Map(data.routines);
      let dirty = false;
      for (const { routine } of group) {
        const current = routines.get(routine.taskId);
        // Paused, or pointed at something else, while the read was out.
        if (
          current === undefined ||
          current.activeSince !== routine.activeSince ||
          current.trigger !== routine.trigger ||
          current.scope !== routine.scope
        ) {
          continue;
        }
        const own = origins.get(routine.taskId);
        const next = acceptEvents(
          { ...current, repository: target.key },
          {
            events: success.events,
            originOf: ({ key }) => own?.get(key) ?? { own: false, watched: false },
            account: success.account,
            host: target.host,
            hostNow: success.now,
            missed: success.missed,
            nowMs: at,
          },
        );
        if (Equal.equals(next, current)) continue;
        routines.set(routine.taskId, next);
        dirty = true;
      }
      const repository: StoredEventRepository = {
        cursor: success.cursor,
        failures: 0,
        retryAt: null,
        problem: null,
      };
      const moved = !Equal.equals(data.repositories.get(target.key), repository);
      return Effect.succeed([
        undefined,
        dirty || moved
          ? {
              routines,
              repositories: moved
                ? new Map(data.repositories).set(target.key, repository)
                : data.repositories,
            }
          : data,
      ] as const);
    });
  });

  const send = Effect.fn("TeammateEventService.send")(function* (
    routine: StoredEventRoutine,
    batch: EventBatch,
  ) {
    const result = yield* scheduledTasks
      .deliverEvent({
        taskId: routine.taskId,
        deliveryId: eventDeliveryId(routine, batch),
        request: eventRequest(batch.events),
      })
      .pipe(Effect.result);
    // Whether it went out is unknown, so the same delivery is asked about again on the next tick.
    if (result._tag === "Failure") {
      yield* Effect.logWarning("Could not send an event to its routine.", {
        taskId: routine.taskId,
        cause: result.failure,
      });
      return;
    }
    const at = yield* nowMs;
    yield* modifyRoutine(routine.taskId, (current) =>
      settleBatch(
        current,
        batch.id,
        result.success._tag === "started"
          ? { started: result.success.threadId }
          : { failed: result.success.reason },
        at,
      ),
    );
  });

  /** Sends what is due for one routine, and says when to look again. */
  const dispatchDue = Effect.fn("TeammateEventService.dispatchDue")(function* (
    taskId: string,
    task: ScheduledTask,
  ) {
    const routine = (yield* store.read).routines.get(taskId);
    if (routine === undefined || routine.batches.length === 0) return null;
    const busy = task.lastRunQueued === true || task.lastRunInProgress === true;
    const at = yield* nowMs;
    // Reserved on disk before anything goes out: a failed write sends nothing.
    const next = yield* store.modify((data) => {
      const current = data.routines.get(taskId);
      if (current === undefined) return Effect.succeed([null, data] as const);
      const taken = takeDueBatch(current, at, busy);
      return Effect.succeed([
        taken,
        taken.routine === current
          ? data
          : { ...data, routines: new Map(data.routines).set(taskId, taken.routine) },
      ] as const);
    });
    if (next === null) return null;
    if (next.routine !== routine) yield* notify;
    if (next.batch === null) return next.nextAt;
    yield* send(next.routine, next.batch);
    yield* notify;
    return at;
  });

  const observe = Effect.fn("TeammateEventService.observe")(function* (
    taskId: string,
    next: Observed,
  ) {
    if (Equal.equals((yield* Ref.get(observed)).get(taskId), next)) return;
    yield* set(observed, taskId, next);
    yield* notify;
  });

  /** Matches one routine to its task, and says whether it is active and where it looks. */
  const reconcile = Effect.fn("TeammateEventService.reconcile")(function* (
    routine: StoredEventRoutine,
    tasks: ReadonlyMap<string, ScheduledTask>,
  ): Effect.fn.Return<Active | "retry" | null, TeammateEventError> {
    const { taskId } = routine;
    const task = tasks.get(taskId);
    if (task === undefined) {
      yield* store.modify((data) => {
        const routines = new Map(data.routines);
        routines.delete(taskId);
        return Effect.succeed([undefined, { ...data, routines }] as const);
      });
      yield* notify;
      return null;
    }
    const rest = (status: Status, possibleWebhookTitle?: string) =>
      modifyRoutine(taskId, restRoutine).pipe(
        Effect.andThen(observe(taskId, { status, possibleWebhookTitle })),
        Effect.as(null),
      );
    if (!isTeammateEventTask(task) || teammateEventInstructions(task.prompt) === null) {
      return yield* rest({ state: "trigger-changed" });
    }
    if (!task.enabled || task.blockedByPolicy !== undefined)
      return yield* rest({ state: "paused" });
    const cached = (yield* Ref.get(resolutions)).get(task.projectId);
    const resolution =
      cached !== undefined &&
      (yield* nowMs) - cached.atMs <
        (cached.resolution._tag === "repository-unavailable" ? RETRY_PROJECT_MS : POLL_MS)
        ? cached.resolution
        : yield* resolveProject(task.projectId);
    if (resolution._tag === "repository-unavailable") {
      // Its place and what waits are kept: nothing says the remote is gone.
      yield* observe(taskId, { status: { state: resolution._tag } });
      return "retry";
    }
    if (resolution._tag !== "target") return yield* rest({ state: resolution._tag });
    const { target } = resolution;
    if (
      routine.projectId !== task.projectId ||
      (routine.repository !== null && routine.repository !== target.key)
    ) {
      yield* modifyRoutine(taskId, (current) => ({
        ...restRoutine(current),
        projectId: task.projectId,
        repository: null,
      }));
    }
    const webhook = yield* findWebhook(routine, task.threadId, target.repository, tasks.values());
    if (webhook.covered !== undefined) {
      return yield* rest({ state: "covered-by-webhook", webhookTitle: webhook.covered });
    }
    const current = (yield* store.read).routines.get(taskId);
    if (current === undefined) return null;
    yield* observe(taskId, {
      status: { state: current.activeSince === null ? "checking-first-time" : "active" },
      possibleWebhookTitle: webhook.possible,
    });
    return { routine: current, task, target };
  });

  const activeRoutines = Effect.gen(function* () {
    const { tasks } = yield* scheduledTasks.list().pipe(Effect.mapError(taskError));
    const byId = new Map<string, ScheduledTask>(tasks.map((task) => [task.id, task]));
    yield* Ref.set(tasksRef, byId);
    const active: Array<Active> = [];
    let retries = false;
    for (const routine of (yield* store.read).routines.values()) {
      const found = yield* reconcile(routine, byId);
      if (found === "retry") retries = true;
      else if (found !== null) active.push(found);
    }
    return { active, retries };
  }).pipe(lock.withPermit);

  const tick = Effect.gen(function* () {
    const started = yield* nowMs;
    if (yield* due.isIdle(started)) return;
    const version = yield* due.version;
    if (yield* store.hasProblem) yield* store.reload;
    // Nothing is read, not even a git remote, without a routine that waits for events.
    if ((yield* store.read).routines.size === 0) {
      yield* due.record(version, Number.POSITIVE_INFINITY, started);
      return;
    }
    const { active, retries } = yield* activeRoutines;
    const wakeAt: Array<number> = retries ? [started + RETRY_PROJECT_MS] : [];
    yield* Effect.forEach(
      Map.groupBy(active, ({ target }) => target.key),
      ([key, group]) =>
        Effect.gen(function* () {
          const retryAt = (yield* store.read).repositories.get(key)?.retryAt ?? null;
          const nextAtMs = Math.max((yield* Ref.get(checks)).get(key)?.nextAtMs ?? 0, retryAt ?? 0);
          // A new or resumed routine learns what exists at once, unless the host asked to wait.
          const learns =
            retryAt === null && group.some(({ routine }) => routine.activeSince === null);
          if (nextAtMs <= started || (learns && !(yield* Ref.get(writeFailed)))) {
            yield* poll(group);
            yield* notify;
          }
          wakeAt.push((yield* Ref.get(checks)).get(key)?.nextAtMs ?? nextAtMs);
        }),
      { concurrency: 4, discard: true },
    );
    const tasks = (yield* Ref.get(tasksRef)) ?? new Map<string, ScheduledTask>();
    const running = new Set<string>(active.map(({ routine }) => routine.taskId));
    for (const routine of (yield* store.read).routines.values()) {
      const task = tasks.get(routine.taskId);
      // One at rest may still hold a send that a restart interrupted.
      const unfinished = routine.batches.some(({ phase }) => phase === "dispatching");
      if (task === undefined || !(running.has(routine.taskId) || unfinished)) continue;
      const nextAt = yield* dispatchDue(routine.taskId, task);
      if (nextAt !== null) wakeAt.push(nextAt);
    }
    yield* due.record(version, Math.min(...wakeAt, Number.POSITIVE_INFINITY), started);
    if (yield* Ref.getAndSet(writeFailed, false)) yield* notify;
  }).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        // The hint keeps a broken disk or database from being tried on every tick.
        const at = yield* nowMs;
        yield* due.record(yield* due.version, at + MINUTE, at);
        yield* Effect.logWarning("Teammate routines could not check for events.", { cause: error });
        if (error.reason === "storage" && !(yield* Ref.getAndSet(writeFailed, true))) yield* notify;
      }),
    ),
    Effect.withSpan("TeammateEventService.tick"),
  );

  yield* scheduledTasks.subscribeList().pipe(
    Stream.runForEach(({ tasks }) =>
      Ref.set(tasksRef, new Map(tasks.map((task) => [task.id, task]))).pipe(
        Effect.andThen(due.invalidate),
        Effect.andThen(notify),
      ),
    ),
    Effect.tapError((cause) =>
      Effect.logWarning("Could not follow the scheduled tasks of teammate routines.", { cause }),
    ),
    // Ticks list the tasks themselves, so past this a change only waits for the next one.
    Effect.retry({ schedule: Schedule.spaced("30 seconds"), times: 20 }),
    Effect.ignore,
    Effect.forkScoped,
  );
  yield* scheduler.register("teammate-events", tick);

  const view = Effect.gen(function* () {
    const data = yield* store.read;
    const statuses = yield* Ref.get(observed);
    const checked = yield* Ref.get(checks);
    const tasks = yield* Ref.get(tasksRef);
    const at = yield* nowMs;
    const problem = yield* store.hasProblem;
    const failed = yield* Ref.get(writeFailed);
    const routines = [...data.routines.values()].map((routine): TeammateEventRoutine => {
      const check = routine.repository === null ? undefined : checked.get(routine.repository);
      const seen = statuses.get(routine.taskId);
      const paused = tasks?.get(routine.taskId)?.enabled === false;
      // Read from the routine: a poll moves it on after the tick matched it to its task.
      const looks: Status = {
        state: routine.activeSince === null ? "checking-first-time" : "active",
      };
      const found: Status =
        seen === undefined ||
        ["paused", "active", "checking-first-time"].includes(seen.status.state)
          ? looks
          : seen.status;
      const trouble =
        routine.repository === null
          ? undefined
          : data.repositories.get(routine.repository)?.problem;
      const status: Status = paused
        ? { state: "paused" }
        : failed
          ? { state: "storage-problem" }
          : found === looks && trouble != null
            ? trouble
            : found;
      const polled = status.state !== "paused" && check !== undefined;
      return {
        taskId: routine.taskId,
        teammateId: routine.teammateId,
        trigger: routine.trigger,
        scope: routine.scope,
        filters: routine.filters,
        limits: routine.limits,
        usage: eventUsage(routine, at),
        repository: routine.repository?.split("/").slice(1).join("/") ?? null,
        lastCheckedAt: check?.lastAt ?? null,
        nextCheckAt: polled ? DateTime.formatIso(DateTime.makeUnsafe(check.nextAtMs)) : null,
        status,
        ...(seen?.possibleWebhookTitle === undefined
          ? {}
          : { possibleWebhookTitle: seen.possibleWebhookTitle }),
      };
    });
    return { routines, ...(problem ? { storageProblem: true } : {}) };
  });

  const requireTeammate = Effect.fn("TeammateEventService.requireTeammate")(function* (
    teammateId: Teammate["id"],
  ) {
    const teammate = yield* teammateOf(teammateId);
    if (teammate !== undefined) return teammate;
    return yield* new TeammateEventError({
      reason: "not-found",
      message: "This teammate no longer exists.",
    });
  });

  const requirePlainInstructions = (instructions: string) =>
    hasEventPlaceholder(instructions)
      ? Effect.fail(
          new TeammateEventError({
            reason: "invalid-instructions",
            message:
              "These instructions cannot contain {{ or }}. Use an advanced webhook to place values yourself.",
          }),
        )
      : Effect.void;

  const save = Effect.fn("TeammateEventService.save")(
    function* (input: TeammateEventSaveInput) {
      yield* requirePlainInstructions(input.instructions);
      const teammate = yield* requireTeammate(input.teammateId);
      const thread = yield* threads
        .getThreadShell(teammate.mainThreadId)
        .pipe(Effect.mapError(taskError));
      if (thread === null || thread.deletedAt !== null) {
        return yield* new TeammateEventError({
          reason: "not-found",
          message: "This teammate's conversation no longer exists. Open the teammate to make one.",
        });
      }
      const resolution = yield* resolveProject(thread.projectId);
      if (resolution._tag !== "target") {
        return yield* new TeammateEventError({
          reason: resolution._tag,
          message:
            resolution._tag === "no-remote"
              ? "This project has no remote repository. Connect one, or use a time instead."
              : resolution._tag === "repository-unavailable"
                ? "Could not read this project's repository. Try again in a moment."
                : "Events only work with projects on GitHub for now. For this project, use a time or a webhook.",
        });
      }
      const taskId =
        input.taskId ?? ScheduledTaskService.scheduledTaskIdForCommand(input.commandId);
      const existing = yield* scheduledTasks.find(taskId).pipe(Effect.mapError(taskError));
      if (
        (input.taskId !== undefined && existing === null) ||
        (existing !== null && existing.threadId !== teammate.mainThreadId)
      ) {
        return yield* new TeammateEventError({
          reason: "not-found",
          message: "This routine no longer exists.",
        });
      }
      const settings = {
        taskId,
        teammateId: teammate.id,
        trigger: input.trigger,
        scope: input.scope,
        filters: input.filters,
        limits: input.limits,
        projectId: thread.projectId,
      };
      const before = yield* store.modify((data) => {
        const current = data.routines.get(taskId);
        const next =
          current === undefined
            ? newEventRoutine(settings)
            : {
                ...(current.trigger === input.trigger &&
                current.scope === input.scope &&
                current.projectId === thread.projectId
                  ? current
                  : restRoutine(current)),
                ...settings,
              };
        return Effect.succeed([
          current,
          { ...data, routines: new Map(data.routines).set(taskId, next) },
        ] as const);
      });
      const undo = store
        .modify((data) => {
          const routines = new Map(data.routines);
          if (before === undefined) routines.delete(taskId);
          else routines.set(taskId, before);
          return Effect.succeed([undefined, { ...data, routines }] as const);
        })
        .pipe(Effect.ignore);
      const secret =
        existing !== null && isTeammateEventTask(existing)
          ? {}
          : {
              secret: Buffer.from(
                yield* random.randomBytes(32).pipe(
                  Effect.mapError(() => taskError({ message: "Could not prepare the routine." })),
                  Effect.onError(() => undo),
                ),
              ).toString("hex"),
            };
      const { task } = yield* scheduledTasks
        .upsert({
          id: taskId,
          ...(input.taskId === undefined ? {} : { requireExisting: true }),
          title: input.title,
          prompt: teammateEventPrompt(input.instructions),
          enabled: existing?.enabled ?? true,
          schedule: {
            type: "webhook",
            signature: { header: TEAMMATE_EVENT_HEADER, encoding: "hex", prefix: "", ...secret },
            maxDeliveryAgeMinutes: null,
            dedupe: {},
            filters: [],
          },
          projectId: thread.projectId,
          threadId: teammate.mainThreadId,
          threadMode: "continue",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: "default",
          gateScript: null,
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(
          Effect.mapError(taskError),
          Effect.onError(() => undo),
        );
      yield* Ref.update(tasksRef, (tasks) =>
        tasks === null ? tasks : new Map(tasks).set(taskId, task),
      );
      yield* due.invalidate;
      yield* notify;
      const webhook = yield* findWebhook(
        settings,
        teammate.mainThreadId,
        resolution.target.repository,
        (yield* Ref.get(tasksRef))?.values() ?? [],
      );
      const possible = webhook.covered ?? webhook.possible;
      return { taskId, ...(possible === undefined ? {} : { possibleWebhookTitle: possible }) };
    },
    Effect.uninterruptible,
    lock.withPermit,
  );

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  return TeammateEventService.of({
    changes: Stream.unwrap(
      Effect.map(PubSub.subscribe(changed), (subscription) =>
        Stream.concat(Stream.make(undefined), Stream.fromSubscription(subscription)).pipe(
          Stream.mapEffect(() => view),
          Stream.changes,
        ),
      ),
    ),
    save,
    preview: Effect.fn("TeammateEventService.preview")(function* (input) {
      yield* requirePlainInstructions(input.instructions);
      yield* requireTeammate(input.teammateId);
      const request = eventRequest([sampleEvent(input, yield* nowIso)]);
      return {
        prompt: renderWebhookPrompt(teammateEventPrompt(input.instructions), request, "example")
          .prompt,
      };
    }),
    test: Effect.fn("TeammateEventService.test")(function* (input) {
      const routine = (yield* store.read).routines.get(input.taskId);
      if (routine === undefined) {
        return yield* new TeammateEventError({
          reason: "not-found",
          message: "This routine no longer exists.",
        });
      }
      const event = sampleEvent(routine, yield* nowIso);
      const result = yield* scheduledTasks
        .deliverEvent({
          taskId: input.taskId,
          deliveryId: `event-test:${input.commandId}`,
          request: eventRequest([event]),
        })
        .pipe(Effect.mapError(taskError));
      const id = `test:${input.commandId}`;
      const at = yield* nowIso;
      yield* modifyRoutine(input.taskId, (current) =>
        current.history.some((entry) => entry.id === id)
          ? current
          : withHistory(current, [
              {
                id,
                at,
                kind: event.kind,
                title: event.subject.title,
                url: null,
                result: result._tag,
                reason: result._tag === "started" ? null : result.reason,
                threadId: result._tag === "started" ? result.threadId : null,
                test: true,
              },
            ]),
      ).pipe(Effect.ignore({ log: true }));
      yield* notify;
      if (result._tag === "started") return { threadId: result.threadId };
      return yield* new TeammateEventError({
        reason: result.reason === "paused" ? "paused" : "run",
        message: result.message,
      });
    }),
    history: Effect.fn("TeammateEventService.history")(function* (input) {
      const routine = (yield* store.read).routines.get(input.taskId);
      return { entries: yield* Effect.succeed(routine?.history ?? []) };
    }),
  });
});

export const layer = Layer.effect(TeammateEventService, make);
