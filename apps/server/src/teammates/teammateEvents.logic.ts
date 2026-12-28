import {
  IsoDateTime,
  ProjectId,
  ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { TeammateId } from "@t3tools/contracts/teammate";
import {
  isTeammateEventTask,
  teammateEventFilterFields,
  TeammateEventCheckScope,
  TeammateEventFilters,
  TeammateEventHistoryEntry,
  TeammateEventLimits,
  type TeammateEventReason,
  TeammateEventRoutine,
  TeammateEventTrigger,
} from "@t3tools/contracts/teammateEvents";
import {
  RepositoryEvent,
  type RepositoryEventTopic,
} from "@t3tools/source-control-core/server/repositoryEvents";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { WebhookRequest } from "../scheduledTasks/webhookTemplate.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const QUIET_MS = MINUTE;
const LONGEST_WAIT_MS = 5 * MINUTE;
const MAX_BATCH_EVENTS = 20;
const MAX_WAITING_SUBJECTS = 20;
const MAX_SEEN = 500;
const SEEN_MS = 30 * DAY;
const MAX_HISTORY = 50;
const MAX_RETRIES = 3;
/** After this many broken builds in a row from its own commits, a teammate would be going in circles. */
const MAX_OWN_FAILURES = 3;

/** Events about one pull request, issue or branch that go out as one message. */
const EventBatch = Schema.Struct({
  id: Schema.String,
  subject: Schema.String,
  /** Local epoch milliseconds. */
  firstAt: Schema.Finite,
  lastAt: Schema.Finite,
  events: Schema.Array(RepositoryEvent),
  /** `dispatching` is on disk before the message goes out, so a restart finishes that same send. */
  phase: Schema.Literals(["waiting", "dispatching"]),
  attempt: Schema.Int,
  retryAt: Schema.NullOr(Schema.Finite),
});
export type EventBatch = typeof EventBatch.Type;

export const StoredEventRoutine = Schema.Struct({
  taskId: ScheduledTaskId,
  teammateId: TeammateId,
  trigger: TeammateEventTrigger,
  scope: TeammateEventCheckScope,
  filters: TeammateEventFilters,
  limits: TeammateEventLimits,
  projectId: ProjectId,
  /** The key of the repository its place belongs to. */
  repository: Schema.NullOr(Schema.String),
  /** On the host's clock. Null until a first read has learned what already exists. */
  activeSince: Schema.NullOr(IsoDateTime),
  batches: Schema.Array(EventBatch),
  /** Runs of the last 24 hours, reserved before each message goes out. */
  runs: Schema.Array(Schema.Struct({ batchId: Schema.String, at: Schema.Finite })),
  seen: Schema.Array(Schema.Struct({ key: Schema.String, at: Schema.Finite })),
  /** Newest first. */
  history: Schema.Array(TeammateEventHistoryEntry),
  ownFailures: Schema.Record(
    Schema.String,
    Schema.Struct({ count: Schema.Int, at: Schema.Finite }),
  ),
});
export type StoredEventRoutine = typeof StoredEventRoutine.Type;

export const StoredEventRepository = Schema.Struct({
  cursor: Schema.Unknown,
  failures: Schema.Int,
  /** When a failed read may be repeated, and what clients see until then. */
  retryAt: Schema.NullOr(Schema.Finite),
  problem: Schema.NullOr(TeammateEventRoutine.fields.status),
});
export type StoredEventRepository = typeof StoredEventRepository.Type;

export const newEventRoutine = (
  settings: Pick<
    StoredEventRoutine,
    "taskId" | "teammateId" | "trigger" | "scope" | "filters" | "limits" | "projectId"
  >,
): StoredEventRoutine => ({
  ...settings,
  repository: null,
  activeSince: null,
  batches: [],
  runs: [],
  seen: [],
  history: [],
  ownFailures: {},
});

export function eventTopics(
  routine: Pick<StoredEventRoutine, "trigger" | "scope">,
): ReadonlyArray<RepositoryEventTopic> {
  switch (routine.trigger) {
    case "pull-request-updated":
      return ["pull-requests"];
    case "pull-request-feedback":
      return ["feedback"];
    case "checks-failed":
      return routine.scope === "both"
        ? ["pull-request-checks", "main-branch-checks"]
        : [routine.scope === "main-branch" ? "main-branch-checks" : "pull-request-checks"];
    case "issue-opened":
      return ["issues"];
    case "issue-assigned":
      return ["assigned-issues"];
  }
}

const isoOf = (epochMs: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMs));
export const epochOf = (iso: string) =>
  Option.match(DateTime.make(iso), { onNone: () => 0, onSome: DateTime.toEpochMillis });
const sameText = (left: string | null, right: string) =>
  left !== null && left.toLowerCase() === right.toLowerCase();

const subjectKey = ({ subject }: RepositoryEvent) =>
  subject.number === null ? `branch:${subject.branch}` : `${subject.kind}:${subject.number}`;

/** Names shown outside a frame lose the characters that could reorder or hide text around them. */
const plainText = (text: string) =>
  text
    .replaceAll(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, " ")
    .trim()
    .slice(0, 200);

/** The link when it stays on the repository's own host. */
function hostUrl(url: string, host: string): string | null {
  const parsed = URL.parse(url);
  return parsed !== null &&
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.host.toLowerCase() === host.toLowerCase()
    ? parsed.href
    : null;
}

const historyEntry = (
  event: RepositoryEvent,
  host: string,
  nowMs: number,
  result: TeammateEventHistoryEntry["result"],
  reason: TeammateEventReason | null,
): TeammateEventHistoryEntry => ({
  id: event.key,
  at: isoOf(nowMs),
  kind: event.kind,
  title: plainText(
    event.subject.number === null
      ? event.subject.title
      : `#${event.subject.number} ${event.subject.title}`,
  ),
  url: hostUrl(event.url, host),
  result,
  reason,
  threadId: null,
  test: false,
});

export const withHistory = (
  routine: StoredEventRoutine,
  entries: ReadonlyArray<TeammateEventHistoryEntry>,
): StoredEventRoutine => ({
  ...routine,
  history: [...entries, ...routine.history].slice(0, MAX_HISTORY),
});

const changeHistory = (
  routine: StoredEventRoutine,
  batch: EventBatch,
  change: (entry: TeammateEventHistoryEntry) => TeammateEventHistoryEntry,
) => {
  const keys = new Set(batch.events.map(({ key }) => key));
  return routine.history.map((entry) =>
    !entry.test && keys.has(entry.id) && (entry.result === "waiting" || entry.result === "joined")
      ? change(entry)
      : entry,
  );
};

/** Takes a batch out and says in the history why nothing came of it. */
const dropBatch = (
  routine: StoredEventRoutine,
  batch: EventBatch,
  result: "ignored" | "failed",
  reason: TeammateEventReason,
): StoredEventRoutine => ({
  ...routine,
  batches: routine.batches.filter(({ id }) => id !== batch.id),
  history: changeHistory(routine, batch, (entry) => ({ ...entry, result, reason })),
});

function filterReason(
  routine: StoredEventRoutine,
  event: RepositoryEvent,
  account: string,
): TeammateEventReason | null {
  const { filters } = routine;
  const fields = teammateEventFilterFields(routine.trigger, routine.scope);
  if (fields.who && filters.who !== "anyone") {
    const person = event.topic === "feedback" ? event.actor : event.subject.author;
    if (sameText(person, account) !== (filters.who === "me")) return "who-filter";
  }
  // Branch names are case-sensitive in git; labels are not on GitHub.
  if (fields.branch && filters.branch !== undefined && event.subject.branch !== filters.branch) {
    return "branch-filter";
  }
  const label = filters.label;
  if (
    fields.label &&
    label !== undefined &&
    !event.subject.labels.some((name) => sameText(name, label))
  ) {
    return "label-filter";
  }
  return null;
}

/** What the service found out about an event that the event itself does not say. */
export interface EventOrigin {
  /** The teammate, or an agent it started, did this or made the commit that broke. */
  readonly own: boolean;
  /** The conversation already follows this pull request and hears about it there. */
  readonly watched: boolean;
}

/** The events of a read that this routine has not dealt with. */
export function freshEvents(
  routine: StoredEventRoutine,
  events: ReadonlyArray<RepositoryEvent>,
): ReadonlyArray<RepositoryEvent> {
  const { activeSince } = routine;
  if (activeSince === null) return [];
  const topics = new Set(eventTopics(routine));
  const seen = new Set(routine.seen.map(({ key }) => key));
  return events.filter(
    (event) =>
      topics.has(event.topic) &&
      !seen.has(event.key) &&
      epochOf(event.occurredAt) >= epochOf(activeSince),
  );
}

const OWN_ACTION_KINDS: ReadonlySet<RepositoryEvent["kind"]> = new Set([
  "pull-request-opened",
  "pull-request-commits",
  "pull-request-comment",
  "pull-request-review",
  "issue-opened",
  "issue-assigned",
]);

/** Records a read: each fresh event starts to wait, joins one that waits, or is ignored. */
export function acceptEvents(
  routine: StoredEventRoutine,
  read: {
    readonly events: ReadonlyArray<RepositoryEvent>;
    readonly originOf: (event: RepositoryEvent) => EventOrigin;
    readonly account: string;
    readonly host: string;
    /** The host's clock when the read began. */
    readonly hostNow: string;
    readonly missed: ReadonlyArray<RepositoryEventTopic>;
    readonly nowMs: number;
  },
): StoredEventRoutine {
  if (routine.activeSince === null) return { ...routine, activeSince: read.hostNow };
  const { nowMs } = read;
  const fresh = freshEvents(routine, read.events);
  const topics = eventTopics(routine);
  let batches = routine.batches;
  let ownFailures = routine.ownFailures;
  const entries: Array<TeammateEventHistoryEntry> = [];

  for (const event of read.events) {
    // Someone else working on it means the teammate is not just answering itself.
    if (
      (event.topic === "feedback" || event.topic === "pull-requests") &&
      !read.originOf(event).own &&
      Object.hasOwn(ownFailures, subjectKey(event))
    ) {
      const { [subjectKey(event)]: _reset, ...others } = ownFailures;
      ownFailures = others;
    }
  }

  for (const event of fresh) {
    const subject = subjectKey(event);
    const origin = read.originOf(event);
    const add = (result: TeammateEventHistoryEntry["result"], reason: TeammateEventReason | null) =>
      entries.unshift(historyEntry(event, read.host, nowMs, result, reason));
    const earlier = ownFailures[subject];
    const failures = earlier !== undefined && nowMs - earlier.at < DAY ? earlier.count : 0;
    const reason: TeammateEventReason | null =
      epochOf(read.hostNow) - epochOf(event.occurredAt) > DAY
        ? "too-old"
        : event.stillBroken === true
          ? "still-broken"
          : (filterReason(routine, event, read.account) ??
            (origin.watched && (event.topic === "feedback" || event.kind === "checks-failed")
              ? "watched-pull-request"
              : origin.own && OWN_ACTION_KINDS.has(event.kind)
                ? "own-action"
                : event.kind === "checks-failed" && origin.own && failures >= MAX_OWN_FAILURES
                  ? "own-checks-limit"
                  : null));
    if (reason !== null) {
      add("ignored", reason);
      continue;
    }
    if (event.kind === "checks-failed") {
      const { [subject]: _previous, ...others } = ownFailures;
      ownFailures = origin.own
        ? { ...others, [subject]: { count: failures + 1, at: nowMs } }
        : others;
    }
    const open = batches.find((batch) => batch.subject === subject && batch.phase === "waiting");
    if (open !== undefined) {
      batches = batches.map((batch) =>
        batch === open
          ? { ...batch, lastAt: nowMs, events: [...batch.events, event].slice(-MAX_BATCH_EVENTS) }
          : batch,
      );
      add("joined", null);
    } else if (batches.length >= MAX_WAITING_SUBJECTS) {
      add("ignored", "too-many-waiting");
    } else {
      batches = [
        ...batches,
        {
          id: `${event.key}:${nowMs}`,
          subject,
          firstAt: nowMs,
          lastAt: nowMs,
          events: [event],
          phase: "waiting",
          attempt: 0,
          retryAt: null,
        },
      ];
      add("waiting", null);
    }
  }

  if (read.missed.some((topic) => topics.includes(topic))) {
    entries.unshift({
      id: `missed:${nowMs}`,
      at: isoOf(nowMs),
      kind: "events-missed",
      title: "",
      url: null,
      result: "ignored",
      reason: "events-missed",
      threadId: null,
      test: false,
    });
  }
  if (entries.length === 0 && ownFailures === routine.ownFailures) return routine;
  return withHistory(
    {
      ...routine,
      batches,
      ownFailures,
      seen: [
        ...fresh.map(({ key }) => ({ key, at: nowMs })),
        ...routine.seen.filter(({ at }) => nowMs - at < SEEN_MS),
      ].slice(0, MAX_SEEN),
    },
    entries,
  );
}

const runsSince = (routine: StoredEventRoutine, nowMs: number, windowMs: number) =>
  routine.runs.filter(({ at }) => nowMs - at < windowMs);

export const eventUsage = (routine: StoredEventRoutine, nowMs: number) => ({
  hour: runsSince(routine, nowMs, HOUR).length,
  day: runsSince(routine, nowMs, DAY).length,
});

/** When a run may start again under the limits; now when one may already. */
function limitOpensAt(routine: StoredEventRoutine, nowMs: number): number {
  const opensAt = (windowMs: number, limit: number) => {
    const times = runsSince(routine, nowMs, windowMs)
      .map(({ at }) => at)
      .toSorted((left, right) => right - left);
    const blocking = times[limit - 1];
    return blocking === undefined ? nowMs : blocking + windowMs;
  };
  return Math.max(opensAt(HOUR, routine.limits.perHour), opensAt(DAY, routine.limits.perDay));
}

/** The run of the batch, whose id a restart and a repeat find again. */
export const eventDeliveryId = (routine: StoredEventRoutine, batch: EventBatch) =>
  `event:${routine.taskId}:${batch.id}:${batch.attempt}`;

export interface DueBatch {
  readonly routine: StoredEventRoutine;
  /** Reserved in `routine`: save it before sending. */
  readonly batch: EventBatch | null;
  /** When to look again if nothing arrives. Null when nothing waits. */
  readonly nextAt: number | null;
}

/** Gives up what waited too long, then reserves the next message to send. */
export function takeDueBatch(
  before: StoredEventRoutine,
  nowMs: number,
  /** An earlier run of this routine is still queued or working, so new events keep joining. */
  busy: boolean,
): DueBatch {
  let routine = before;
  for (const batch of before.batches) {
    if (batch.phase === "waiting" && nowMs - batch.firstAt > DAY) {
      routine = dropBatch(routine, batch, "ignored", "waited-too-long");
    }
  }
  const unfinished = routine.batches.find(({ phase }) => phase === "dispatching");
  if (unfinished !== undefined) return { routine, batch: unfinished, nextAt: null };
  const readyAt = (batch: EventBatch) =>
    Math.max(
      Math.min(batch.lastAt + QUIET_MS, batch.firstAt + LONGEST_WAIT_MS),
      batch.retryAt ?? 0,
    );
  const [next] = routine.batches.toSorted((left, right) => readyAt(left) - readyAt(right));
  if (next === undefined) return { routine, batch: null, nextAt: null };
  if (readyAt(next) > nowMs) return { routine, batch: null, nextAt: readyAt(next) };
  if (busy) return { routine, batch: null, nextAt: nowMs + QUIET_MS / 4 };
  const opensAt = limitOpensAt(routine, nowMs);
  if (opensAt > nowMs) {
    const history = changeHistory(routine, next, (entry) =>
      entry.result === "waiting" ? { ...entry, reason: "limit-reached" } : entry,
    );
    const changed = history.some((entry, index) => entry.reason !== routine.history[index]?.reason);
    return { routine: changed ? { ...routine, history } : routine, batch: null, nextAt: opensAt };
  }
  const batch: EventBatch = { ...next, phase: "dispatching" };
  return {
    routine: {
      ...routine,
      batches: routine.batches.map((candidate) => (candidate === next ? batch : candidate)),
      runs: [...runsSince(routine, nowMs, DAY), { batchId: batch.id, at: nowMs }],
    },
    batch,
    nextAt: null,
  };
}

/** Records how a send ended. A send that started nothing gives its place under the limits back. */
export function settleBatch(
  routine: StoredEventRoutine,
  batchId: string,
  outcome:
    | { readonly started: ThreadId }
    | { readonly failed: "paused" | "message-too-long" | "run-failed" },
  nowMs: number,
): StoredEventRoutine {
  const batch = routine.batches.find(({ id }) => id === batchId);
  if (batch === undefined) return routine;
  if ("started" in outcome) {
    return {
      ...routine,
      batches: routine.batches.filter((candidate) => candidate !== batch),
      history: changeHistory(routine, batch, (entry) => ({
        ...entry,
        result: entry.result === "waiting" ? "started" : entry.result,
        reason: null,
        threadId: outcome.started,
      })),
    };
  }
  const released = {
    ...routine,
    runs: routine.runs.filter((run) => run.batchId !== batchId),
  };
  if (outcome.failed === "paused") return dropBatch(released, batch, "ignored", "paused");
  if (outcome.failed === "message-too-long" || batch.attempt >= MAX_RETRIES) {
    return dropBatch(released, batch, "failed", outcome.failed);
  }
  return {
    ...released,
    batches: released.batches.map((candidate) =>
      candidate === batch
        ? {
            ...batch,
            phase: "waiting",
            attempt: batch.attempt + 1,
            retryAt: nowMs + 2 ** batch.attempt * MINUTE,
          }
        : candidate,
    ),
    history: changeHistory(released, batch, (entry) =>
      entry.result === "waiting" ? { ...entry, reason: "retrying" } : entry,
    ),
  };
}

/** Forgets its place, so what happens until it is active again starts nothing. */
export function restRoutine(routine: StoredEventRoutine): StoredEventRoutine {
  const waiting = routine.batches.filter(({ phase }) => phase === "waiting");
  if (
    routine.activeSince === null &&
    waiting.length === 0 &&
    Object.keys(routine.ownFailures).length === 0
  ) {
    return routine;
  }
  return {
    ...waiting.reduce<StoredEventRoutine>(
      (current, batch) => dropBatch(current, batch, "ignored", "paused"),
      routine,
    ),
    activeSince: null,
    ownFailures: {},
  };
}

/** The request a webhook task's prompt is filled from. Every outside value is inside its body. */
export const eventRequest = (events: ReadonlyArray<RepositoryEvent>): WebhookRequest => ({
  method: "POST",
  path: "/github-events",
  query: "",
  headers: { "content-type": "application/json" },
  bodyText: JSON.stringify({
    events: events.map((event) => ({
      type: event.kind,
      occurredAt: event.occurredAt,
      by: event.actor,
      [event.subject.kind]: {
        ...(event.subject.number === null ? {} : { number: event.subject.number }),
        title: event.subject.title,
        url: event.subject.url,
        ...(event.subject.author === null ? {} : { author: event.subject.author }),
        ...(event.subject.branch === null ? {} : { branch: event.subject.branch }),
        labels: event.subject.labels,
      },
      url: event.url,
      ...(event.commit === null ? {} : { commit: event.commit }),
      ...(event.failedChecks.length === 0 ? {} : { failedChecks: event.failedChecks }),
      ...(event.excerpt === null ? {} : { text: event.excerpt }),
    })),
  }),
});

/** An event that never happened, for the test. It says so wherever it is read. */
export function sampleEvent(
  { trigger, scope }: Pick<StoredEventRoutine, "trigger" | "scope">,
  nowIso: string,
): RepositoryEvent {
  const root = "https://github.com/example/example";
  const pullRequest = {
    kind: "pull-request" as const,
    number: 1,
    title: "Example pull request (made up for this test)",
    url: `${root}/pull/1`,
    author: "example-person",
    branch: "main",
    labels: ["example"],
  };
  const issue = {
    ...pullRequest,
    kind: "issue" as const,
    title: "Example issue (made up for this test)",
    url: `${root}/issues/1`,
    branch: null,
  };
  const common = {
    key: "test",
    occurredAt: nowIso,
    actor: "example-person",
    excerpt: "This is a made-up event to test the routine. Nothing happened on GitHub.",
    commit: null,
    failedChecks: [],
  };
  switch (trigger) {
    case "pull-request-updated":
      return {
        ...common,
        topic: "pull-requests",
        kind: "pull-request-opened",
        subject: pullRequest,
        url: pullRequest.url,
      };
    case "pull-request-feedback":
      return {
        ...common,
        topic: "feedback",
        kind: "pull-request-comment",
        subject: pullRequest,
        url: pullRequest.url,
      };
    case "checks-failed":
      return {
        ...common,
        topic: scope === "main-branch" ? "main-branch-checks" : "pull-request-checks",
        kind: "checks-failed",
        subject:
          scope === "main-branch"
            ? {
                kind: "branch",
                number: null,
                title: "main",
                url: root,
                author: null,
                branch: "main",
                labels: [],
              }
            : pullRequest,
        url: scope === "main-branch" ? root : pullRequest.url,
        failedChecks: [{ name: "example-check", url: `${root}/actions` }],
      };
    case "issue-opened":
      return {
        ...common,
        topic: "issues",
        kind: "issue-opened",
        subject: issue,
        url: issue.url,
      };
    case "issue-assigned":
      return {
        ...common,
        topic: "assigned-issues",
        kind: "issue-assigned",
        subject: issue,
        url: issue.url,
      };
  }
}

const TOPIC_WEBHOOK_EVENTS: Record<RepositoryEventTopic, ReadonlyArray<string>> = {
  "pull-requests": ["pull_request"],
  feedback: ["issue_comment", "pull_request_review", "pull_request_review_comment"],
  "pull-request-checks": ["check_run", "check_suite", "status", "workflow_run"],
  "main-branch-checks": ["check_run", "check_suite", "status", "workflow_run"],
  issues: ["issues"],
  "assigned-issues": ["issues"],
};

/** Whether the GitHub events named here are the ones a routine waits for. */
export function webhookEventsCover(
  routine: Pick<StoredEventRoutine, "trigger" | "scope">,
  names: ReadonlySet<string>,
): "all" | "some" | "none" {
  // Any check event tells of a failure; the other topics need each of their events.
  const covered = eventTopics(routine).map((topic) => {
    const needed = TOPIC_WEBHOOK_EVENTS[topic];
    const found = needed.filter((name) => names.has(name)).length;
    if (found === 0) return "none";
    return topic.endsWith("-checks") || found === needed.length ? "all" : "some";
  });
  if (covered.every((result) => result === "none")) return "none";
  return covered.every((result) => result === "all") ? "all" : "some";
}

/**
 * Whether another webhook of the same conversation already brings a routine's events. `unknown`:
 * it filters by no GitHub event, so only what it received can tell.
 */
export function webhookCoverage(
  task: ScheduledTask,
  routine: Pick<StoredEventRoutine, "trigger" | "scope">,
  /** `owner/name`. */
  repository: string,
): "covered" | "possible" | "unknown" | "none" {
  if (task.schedule.type !== "webhook" || !task.enabled || isTeammateEventTask(task)) return "none";
  let names: ReadonlySet<string> | null = null;
  let narrowed = false;
  for (const filter of task.schedule.filters ?? []) {
    const values =
      filter.op === "equals" ? [filter.value] : filter.op === "in" ? filter.value : null;
    const path = filter.path.replaceAll(/\s+/g, "").toLowerCase();
    if (path === "headers.x-github-event" && values !== null) names = new Set(values);
    else if (path === "body.repository.full_name" && values !== null) {
      if (!values.some((value) => sameText(value, repository))) return "none";
    } else narrowed = true;
  }
  if (names === null) return narrowed ? "possible" : "unknown";
  const cover = webhookEventsCover(routine, names);
  if (cover === "none") return "none";
  return cover === "all" && !narrowed ? "covered" : "possible";
}
