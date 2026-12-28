import * as Schema from "effect/Schema";
import type * as Effect from "effect/Effect";

/** What a reader looks for. Each topic keeps its own place, so one can start over alone. */
export type RepositoryEventTopic =
  | "pull-requests"
  | "feedback"
  | "pull-request-checks"
  | "main-branch-checks"
  | "issues"
  | "assigned-issues";

/** What an event is about. */
export const RepositoryEventSubject = Schema.Struct({
  kind: Schema.Literals(["pull-request", "issue", "branch"]),
  /** Null for a branch. */
  number: Schema.NullOr(Schema.Int),
  title: Schema.String,
  url: Schema.String,
  author: Schema.NullOr(Schema.String),
  /** The branch a pull request goes into, or the branch itself. */
  branch: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.String),
});
export type RepositoryEventSubject = typeof RepositoryEventSubject.Type;

/** One thing that happened. All text is outside content, cut short by the reader. */
export const RepositoryEvent = Schema.Struct({
  /** The same for the same event in every read. */
  key: Schema.String,
  topic: Schema.Literals([
    "pull-requests",
    "feedback",
    "pull-request-checks",
    "main-branch-checks",
    "issues",
    "assigned-issues",
  ]),
  kind: Schema.Literals([
    "pull-request-opened",
    "pull-request-commits",
    "pull-request-comment",
    "pull-request-review",
    "checks-failed",
    "issue-opened",
    "issue-assigned",
  ]),
  /** On the host's clock. */
  occurredAt: Schema.String,
  /** The login that did it, when the host says. */
  actor: Schema.NullOr(Schema.String),
  subject: RepositoryEventSubject,
  url: Schema.String,
  excerpt: Schema.NullOr(Schema.String),
  commit: Schema.NullOr(Schema.String),
  /** When the commit was made, to tell whose work broke the checks. */
  committedAt: Schema.optionalKey(Schema.String),
  failedChecks: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String })),
  /** The main branch was already broken before this commit. */
  stillBroken: Schema.optionalKey(Schema.Boolean),
});
export type RepositoryEvent = typeof RepositoryEvent.Type;

export class RepositoryEventsError extends Schema.TaggedError<RepositoryEventsError>()(
  "RepositoryEventsError",
  {
    reason: Schema.Literals(["not-connected", "rate-limited", "no-access", "offline", "failed"]),
    /** Epoch milliseconds when a rate limit ends. */
    retryAt: Schema.optionalKey(Schema.Finite),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not read the repository's events (${this.reason}).`;
  }
}

export interface RepositoryEventsInput {
  readonly host: string;
  /** `owner/name`. */
  readonly repository: string;
  readonly topics: ReadonlySet<RepositoryEventTopic>;
  /** Topics that must learn what exists now, without reporting it. */
  readonly restart: ReadonlySet<RepositoryEventTopic>;
  /** What the last read returned, or null for a first read. Only the reader understands it. */
  readonly cursor: unknown;
}

export interface RepositoryEventsRead {
  /** JSON. Save it with what was done about `events`, or the next read reports them again. */
  readonly cursor: unknown;
  /** The host's clock when the read began. */
  readonly now: string;
  /** The login the host knows the server by. */
  readonly account: string;
  /** Oldest first. */
  readonly events: ReadonlyArray<RepositoryEvent>;
  /** Topics with more new activity than one read goes through. */
  readonly missed: ReadonlyArray<RepositoryEventTopic>;
}

/** Reads what is new in a repository. It only reads: it must never change anything on the host. */
export interface RepositoryEventsReader {
  readonly read: (
    input: RepositoryEventsInput,
  ) => Effect.Effect<RepositoryEventsRead, RepositoryEventsError>;
}
