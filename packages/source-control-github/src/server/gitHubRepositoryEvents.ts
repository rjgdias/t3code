import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import {
  RepositoryEventsError,
  type RepositoryEvent,
  type RepositoryEventsReader,
  type RepositoryEventSubject,
  type RepositoryEventTopic,
} from "@t3tools/source-control-core/server/repositoryEvents";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as GraphQLClient from "effect/graphql/GraphQLClient";
import type * as GraphQLClientError from "effect/graphql/GraphQLClientError";

import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";
import {
  RepositoryEventsGraphQLGroup,
  type EventCommit,
  type RepositoryEventChecks,
} from "./repositoryEvents.graphql.ts";

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const MAX_PAGES = 3;
/** Extra requests one read may make to describe what it found. */
const MAX_LOOKUPS = 10;
const MAX_REVIEWED_PULL_REQUESTS = 20;
const MAX_REMEMBERED = 300;
const MAX_TITLE = 200;
const MAX_EXCERPT = 1_000;
/** GitHub can list an item a moment after its own timestamp. The caller drops repeats by key. */
const OVERLAP_MS = 120_000;

const Person = Schema.NullOr(Schema.Struct({ login: Schema.String }));
const Labels = Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String) }));

const PullRequestJson = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  html_url: Schema.String,
  user: Person,
  base: Schema.Struct({ ref: Schema.String }),
  head: Schema.Struct({ sha: Schema.String }),
  labels: Labels,
  created_at: Schema.String,
  updated_at: Schema.String,
});
const CommentJson = Schema.Struct({
  id: Schema.Int,
  html_url: Schema.String,
  body: Schema.NullOr(Schema.String),
  user: Person,
  created_at: Schema.String,
});
const ReviewJson = Schema.Struct({
  id: Schema.Int,
  html_url: Schema.String,
  body: Schema.NullOr(Schema.String),
  user: Person,
  state: Schema.String,
  submitted_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const ReviewCommentJson = Schema.Struct({ body: Schema.NullOr(Schema.String) });
const IssueJson = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  html_url: Schema.String,
  body: Schema.NullOr(Schema.String),
  user: Person,
  labels: Labels,
  created_at: Schema.String,
  updated_at: Schema.String,
  pull_request: Schema.optionalKey(Schema.Unknown),
});
const IssueEventJson = Schema.Struct({
  event: Schema.String,
  actor: Person,
  assignee: Schema.optionalKey(Person),
  created_at: Schema.String,
});
const CommitJson = Schema.Struct({
  author: Schema.optionalKey(Person),
  commit: Schema.Struct({
    committer: Schema.NullOr(Schema.Struct({ date: Schema.optionalKey(Schema.String) })),
  }),
});

const SavedPullRequest = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  author: Schema.NullOr(Schema.String),
  base: Schema.String,
  head: Schema.String,
  labels: Schema.Array(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
type SavedPullRequest = typeof SavedPullRequest.Type;

const ByNumber = Schema.Record(Schema.String, Schema.String);
const Etag = Schema.NullOr(Schema.String);

/** `since` moves only with what was found, so a quiet read leaves the cursor as it was. */
const Cursor = Schema.Struct({
  fingerprint: Schema.String,
  repository: Schema.String,
  account: Schema.String,
  pulls: Schema.optionalKey(Schema.Struct({ etag: Etag, open: Schema.Array(SavedPullRequest) })),
  pullRequests: Schema.optionalKey(Schema.Struct({ since: Schema.String, heads: ByNumber })),
  feedback: Schema.optionalKey(
    Schema.Struct({
      etag: Etag,
      since: Schema.String,
      startedAt: Schema.String,
      /** The `updated_at` each pull request had when its reviews were last read. */
      reviewed: ByNumber,
    }),
  ),
  /** The commit whose failure was last reported, per pull request. */
  pullRequestChecks: Schema.optionalKey(ByNumber),
  mainBranchChecks: Schema.optionalKey(
    Schema.Struct({ broken: Schema.Boolean, commit: Schema.NullOr(Schema.String) }),
  ),
  issues: Schema.optionalKey(Schema.Struct({ etag: Etag, since: Schema.String })),
  assigned: Schema.optionalKey(Schema.Struct({ etag: Etag, numbers: Schema.Array(Schema.Int) })),
});
type Cursor = typeof Cursor.Type;
type Draft = { -readonly [K in keyof Cursor]: Cursor[K] };

/** The same place, for a token that may be shown more or less than the one that saved it. */
const withoutEtags = ({ pulls: _pulls, feedback, issues, assigned, ...rest }: Cursor): Cursor => ({
  ...rest,
  ...(feedback === undefined ? {} : { feedback: { ...feedback, etag: null } }),
  ...(issues === undefined ? {} : { issues: { ...issues, etag: null } }),
  ...(assigned === undefined ? {} : { assigned: { ...assigned, etag: null } }),
});

const isResponseError = Schema.is(GitHubRequestPolicy.GitHubApiResponseError);
const decodeCursor = Schema.decodeUnknownOption(Cursor);
const decodeUser = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ login: Schema.String })),
);

const time = (value: string) =>
  Option.match(DateTime.make(value), { onNone: () => 0, onSome: DateTime.toEpochMillis });
const laterOf = (left: string, right: string) => (time(right) > time(left) ? right : left);
const isNewSince = (at: string, since: string) => time(at) >= time(since) - OVERLAP_MS;

// Cut by code point, so an emoji at the edge is dropped whole.
const cut = (text: string, length: number) => {
  if (text.length <= length) return text;
  return `${Array.from(text.slice(0, length + 1))
    .slice(0, -1)
    .join("")
    .slice(0, length)}…`;
};
const excerptOf = (body: string | null) => {
  const text = body?.trim() ?? "";
  return text === "" ? null : cut(text, MAX_EXCERPT);
};
const labelNames = (labels: ReadonlyArray<{ readonly name: string | null }>) =>
  labels.flatMap(({ name }) => (name === null ? [] : [cut(name, 100)])).slice(0, 20);

const savedPullRequest = (json: typeof PullRequestJson.Type): SavedPullRequest => ({
  number: json.number,
  title: cut(json.title, MAX_TITLE),
  url: json.html_url,
  author: json.user?.login ?? null,
  base: json.base.ref,
  head: json.head.sha,
  labels: labelNames(json.labels),
  createdAt: json.created_at,
  updatedAt: json.updated_at,
});

const pullRequestSubject = (
  pull: Pick<SavedPullRequest, "number" | "title" | "url" | "author" | "base" | "labels">,
): RepositoryEventSubject => ({
  kind: "pull-request",
  number: pull.number,
  title: pull.title,
  url: pull.url,
  author: pull.author,
  branch: pull.base,
  labels: pull.labels,
});

const issueSubject = (issue: typeof IssueJson.Type): RepositoryEventSubject => ({
  kind: "issue",
  number: issue.number,
  title: cut(issue.title, MAX_TITLE),
  url: issue.html_url,
  author: issue.user?.login ?? null,
  branch: null,
  labels: labelNames(issue.labels),
});

/** Adds entries and forgets the pull requests with the lowest numbers once there are too many. */
const remember = (
  previous: Readonly<Record<string, string>>,
  next: Readonly<Record<string, string>>,
) =>
  Object.fromEntries(
    Object.entries({ ...previous, ...next })
      .toSorted(([left], [right]) => Number(right) - Number(left))
      .slice(0, MAX_REMEMBERED),
  );

const FAILED_RUNS: ReadonlySet<string> = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE"]);

/** The checks that broke a commit, or null when none did. A cancelled check alone is no failure. */
function failureOf(commit: EventCommit) {
  const rollup = commit.statusCheckRollup;
  if (rollup === null || (rollup.state !== "FAILURE" && rollup.state !== "ERROR")) return null;
  const failed = (rollup.contexts.nodes ?? []).flatMap((check) => {
    if (check?.__typename === "CheckRun") {
      return check.conclusion !== null && FAILED_RUNS.has(check.conclusion)
        ? [{ name: check.name, url: check.detailsUrl ?? "", at: check.completedAt }]
        : [];
    }
    if (check?.__typename === "StatusContext") {
      return check.state === "FAILURE" || check.state === "ERROR"
        ? [{ name: check.context, url: check.targetUrl ?? "", at: check.createdAt }]
        : [];
    }
    return [];
  });
  if (failed.length === 0 && !rollup.contexts.pageInfo.hasNextPage) return null;
  return {
    at: failed.reduce<string | null>(
      (latest, { at }) => (at === null ? latest : latest === null ? at : laterOf(latest, at)),
      null,
    ),
    checks: failed
      .slice(0, 10)
      .map(({ name, url }) => ({ name: cut(name, 200), url: cut(url, 500) })),
  };
}

type ReadError = GitHubRequestPolicy.GitHubApiError | GraphQLClientError.GraphQLClientError;

function readError(error: ReadError): RepositoryEventsError {
  switch (error._tag) {
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "GitHubApiAuthenticationError":
      return new RepositoryEventsError({ reason: "not-connected", cause: error });
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return new RepositoryEventsError({
        reason: "rate-limited",
        ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
        cause: error,
      });
    case "GitHubApiNotFoundError":
      return new RepositoryEventsError({ reason: "no-access", cause: error });
    case "GitHubApiRequestError":
      return new RepositoryEventsError({ reason: "offline", cause: error });
    case "GitHubApiResponseError":
      return new RepositoryEventsError({
        reason: error.status === 403 ? "no-access" : "failed",
        cause: error,
      });
    default:
      return new RepositoryEventsError({ reason: "failed", cause: error });
  }
}

const client = GraphQLClient.make(
  RepositoryEventsGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
).pipe(Effect.provide(GitHubGraphQlClient.layer));

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const graphql = yield* client;

  const read = Effect.fn("GitHubRepositoryEvents.read")(
    function* (input: Parameters<RepositoryEventsReader["read"]>[0]) {
      const { repository, topics } = input;
      const host = normalizeHost(input.host);
      const base = `repos/${repository}`;
      let now: string | null = null;

      const get = Effect.fnUntraced(function* (path: string, etag: string | null = null) {
        const response = yield* api
          .rest({
            host,
            operation: "repositoryEvents",
            path,
            allowReserve: false,
            ...(etag === null ? {} : { ifNoneMatch: etag }),
          })
          .pipe(Effect.mapError(readError));
        const date = response.headers["date"];
        now ??= DateTime.formatIso(
          Option.getOrElse(
            date === undefined ? Option.none() : DateTime.make(date),
            () => fallbackNow,
          ),
        );
        return response;
      });
      const fallbackNow = yield* DateTime.now;

      const list = <S extends Schema.Codec<unknown, unknown>>(item: S) => {
        const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(item)));
        return Effect.fnUntraced(function* (path: string, etag: string | null = null) {
          const response = yield* get(path, etag);
          if (response.status === 304) return null;
          const items = yield* decode(response.body).pipe(
            Effect.mapError((cause) => new RepositoryEventsError({ reason: "failed", cause })),
          );
          return { items, etag: response.headers["etag"] ?? null };
        });
      };

      /** A lookup that only adds detail: without an answer, the event goes out with less. */
      const detail = <S extends Schema.Codec<unknown, unknown>>(item: S, path: string) =>
        get(path).pipe(
          Effect.flatMap((response) =>
            Schema.decodeEffect(Schema.fromJsonString(item))(response.body),
          ),
          Effect.catchTags({ SchemaError: () => Effect.succeed(null) }),
          Effect.catchIf(
            (error) => error.reason === "no-access" || error.reason === "failed",
            () => Effect.succeed(null),
          ),
        );

      const listPullRequests = list(PullRequestJson);
      const listComments = list(CommentJson);
      const listReviews = list(ReviewJson);
      const listReviewComments = list(ReviewCommentJson);
      const readIssues = list(IssueJson);
      const listIssues = (path: string, etag: string | null = null) =>
        readIssues(path, etag).pipe(
          // GitHub answers 410 for a repository with issues turned off.
          Effect.catchIf(
            ({ cause }) => isResponseError(cause) && cause.status === 410,
            () => Effect.succeed({ items: [], etag: null }),
          ),
        );

      const credential = yield* api
        .credential(host, { repository })
        .pipe(Effect.mapError(readError));
      const saved = Option.getOrNull(decodeCursor(input.cursor));
      const held = saved?.repository === `${host}/${repository}` ? saved : null;
      const sameToken = held?.fingerprint === credential.fingerprint;
      const account =
        (sameToken ? held?.account : undefined) ??
        credential.account ??
        (yield* get("user").pipe(
          Effect.flatMap((response) => decodeUser(response.body)),
          Effect.catchTags({
            SchemaError: (cause) =>
              Effect.fail(new RepositoryEventsError({ reason: "failed", cause })),
          }),
        )).login;
      // Another account sees different things, so everything starts over. An app sign-in gets a new
      // token every few hours, and that alone must not lose what happened in between.
      const previous: Partial<Cursor> =
        held === null || held.account.toLowerCase() !== account.toLowerCase()
          ? {}
          : sameToken
            ? held
            : withoutEtags(held);

      const events: Array<RepositoryEvent> = [];
      const missed = new Set<RepositoryEventTopic>();
      const cursor: Draft = {
        fingerprint: credential.fingerprint,
        repository: `${host}/${repository}`,
        account,
      };
      const place = <K extends keyof Cursor>(topic: RepositoryEventTopic, key: K) =>
        input.restart.has(topic) ? undefined : previous[key];

      let lookups = 0;
      const canLookUp = () => ++lookups <= MAX_LOOKUPS;

      let open: ReadonlyArray<SavedPullRequest> = [];
      if (topics.has("pull-requests") || topics.has("feedback")) {
        const page = yield* listPullRequests(
          `${base}/pulls?state=open&sort=updated&direction=desc&per_page=100`,
          previous.pulls?.etag ?? null,
        );
        cursor.pulls =
          page === null && previous.pulls !== undefined
            ? previous.pulls
            : { etag: page?.etag ?? null, open: (page?.items ?? []).map(savedPullRequest) };
        open = cursor.pulls.open;
      }

      if (topics.has("pull-requests")) {
        const before = place("pull-requests", "pullRequests");
        const heads = Object.fromEntries(open.map((pull) => [String(pull.number), pull.head]));
        if (before !== undefined) {
          for (const pull of open) {
            const head = before.heads[String(pull.number)];
            if (head === pull.head) continue;
            const opened = head === undefined;
            // A pull request that comes back into the list was opened long ago; its place is new.
            if (opened && !isNewSince(pull.createdAt, before.since)) continue;
            const commit =
              !opened && canLookUp()
                ? yield* detail(CommitJson, `${base}/commits/${pull.head}`)
                : null;
            const committedAt = commit?.commit.committer?.date;
            events.push({
              key: opened ? `opened:${pull.number}` : `commits:${pull.number}:${pull.head}`,
              topic: "pull-requests",
              kind: opened ? "pull-request-opened" : "pull-request-commits",
              occurredAt: opened ? pull.createdAt : pull.updatedAt,
              actor: commit?.author?.login ?? pull.author,
              subject: pullRequestSubject(pull),
              url: pull.url,
              excerpt: null,
              commit: pull.head,
              // Any later activity moves `updatedAt`, which would hide whose run made this commit.
              ...(committedAt === undefined ? {} : { committedAt }),
              failedChecks: [],
            });
          }
        }
        cursor.pullRequests = {
          since: open.reduce(
            (latest, pull) => laterOf(latest, pull.createdAt),
            before?.since ?? now ?? DateTime.formatIso(fallbackNow),
          ),
          heads: remember(before?.heads ?? {}, heads),
        };
      }

      if (topics.has("feedback")) {
        const before = place("feedback", "feedback");
        const started = now ?? DateTime.formatIso(fallbackNow);
        const subjects = new Map(open.map((pull) => [pull.number, pullRequestSubject(pull)]));
        const subjectOf = Effect.fnUntraced(function* (number: number) {
          const known = subjects.get(number);
          if (known !== undefined) return known;
          if (!canLookUp()) return null;
          const pull = yield* detail(PullRequestJson, `${base}/pulls/${number}`);
          if (pull === null) return null;
          const subject = pullRequestSubject(savedPullRequest(pull));
          subjects.set(number, subject);
          return subject;
        });

        const commentsPath = `${base}/issues/comments?sort=created&direction=desc&per_page=50`;
        const first = yield* listComments(commentsPath, before?.etag ?? null);
        let since = before?.since ?? started;
        let page = first?.items ?? [];
        for (let number = 1; before !== undefined && page.length > 0; number++) {
          const fresh = page.filter(({ created_at }) => isNewSince(created_at, before.since));
          for (const comment of fresh) {
            since = laterOf(since, comment.created_at);
            const match = /\/pull\/(\d+)#/.exec(comment.html_url);
            if (match === null) continue;
            const subject = yield* subjectOf(Number(match[1]));
            if (subject === null) {
              missed.add("feedback");
              continue;
            }
            events.push({
              key: `comment:${comment.id}`,
              topic: "feedback",
              kind: "pull-request-comment",
              occurredAt: comment.created_at,
              actor: comment.user?.login ?? null,
              subject,
              url: comment.html_url,
              excerpt: excerptOf(comment.body),
              commit: null,
              failedChecks: [],
            });
          }
          if (fresh.length < page.length || page.length < 50) break;
          if (number === MAX_PAGES) {
            missed.add("feedback");
            break;
          }
          page = (yield* listComments(`${commentsPath}&page=${number + 1}`))?.items ?? [];
        }

        const reviewed: Record<string, string> = {};
        if (before === undefined) {
          for (const pull of open) reviewed[String(pull.number)] = pull.updatedAt;
        } else {
          const changed = open.filter(
            (pull) => before.reviewed[String(pull.number)] !== pull.updatedAt,
          );
          // The rest keep their old place, so the next read goes on with them.
          for (const pull of changed.slice(0, MAX_REVIEWED_PULL_REQUESTS)) {
            const from = before.reviewed[String(pull.number)] ?? before.startedAt;
            if (time(pull.updatedAt) >= time(from) - OVERLAP_MS) {
              const reviews: Array<typeof ReviewJson.Type> = [];
              // GitHub lists reviews oldest first and takes no order.
              for (let number = 1; number <= MAX_PAGES; number++) {
                const items =
                  (yield* listReviews(
                    `${base}/pulls/${pull.number}/reviews?per_page=100&page=${number}`,
                  ))?.items ?? [];
                reviews.push(...items);
                if (items.length < 100) break;
                if (number === MAX_PAGES) missed.add("feedback");
              }
              for (const review of reviews) {
                const at = review.submitted_at;
                if (at == null || !isNewSince(at, from)) continue;
                if (review.state === "PENDING" || review.state === "DISMISSED") continue;
                let excerpt = excerptOf(review.body);
                const looksUp = excerpt === null && canLookUp();
                if (looksUp) {
                  const comments = yield* listReviewComments(
                    `${base}/pulls/${pull.number}/reviews/${review.id}/comments?per_page=20`,
                  );
                  excerpt = excerptOf(
                    (comments?.items ?? [])
                      .flatMap(({ body }) => (body === null ? [] : [body]))
                      .join("\n\n"),
                  );
                }
                // Past the lookup limit the text is unknown, not empty, so the event still goes out.
                if (excerpt === null && looksUp && review.state !== "CHANGES_REQUESTED") continue;
                events.push({
                  key: `review:${review.id}`,
                  topic: "feedback",
                  kind: "pull-request-review",
                  occurredAt: at,
                  actor: review.user?.login ?? null,
                  subject: pullRequestSubject(pull),
                  url: review.html_url,
                  excerpt,
                  commit: null,
                  failedChecks: [],
                });
              }
            }
            reviewed[String(pull.number)] = pull.updatedAt;
          }
        }
        cursor.feedback = {
          etag: first === null ? (before?.etag ?? null) : first.etag,
          since,
          startedAt: before?.startedAt ?? started,
          reviewed: remember(before?.reviewed ?? {}, reviewed),
        };
      }

      const pullRequests = topics.has("pull-request-checks");
      const mainBranch = topics.has("main-branch-checks");
      if (pullRequests || mainBranch) {
        const [owner = "", name = ""] = repository.split("/");
        const result: RepositoryEventChecks.Result = yield* graphql
          .RepositoryEventChecks({ owner, name, mainBranch, pullRequests })
          .pipe(
            GitHubGraphQlClient.call({
              host,
              operation: "repositoryEvents",
              allowReserve: false,
              onResponseDate: (at) => {
                now ??= DateTime.formatIso(DateTime.makeUnsafe(at));
              },
            }),
            Effect.mapError(readError),
          );
        if (result.repository === null) {
          return yield* new RepositoryEventsError({ reason: "no-access" });
        }
        const failureEvent = (
          commit: EventCommit,
          failure: NonNullable<ReturnType<typeof failureOf>>,
          rest: Pick<RepositoryEvent, "key" | "topic" | "subject" | "url">,
        ): RepositoryEvent => ({
          ...rest,
          kind: "checks-failed",
          occurredAt: failure.at ?? now ?? commit.committedDate,
          actor: commit.author?.user?.login ?? null,
          excerpt: null,
          commit: commit.oid,
          committedAt: commit.committedDate,
          failedChecks: failure.checks,
        });

        if (pullRequests) {
          const before = place("pull-request-checks", "pullRequestChecks");
          const reported: Record<string, string> = {};
          for (const pull of result.repository.pullRequests?.nodes ?? []) {
            const commit = pull?.commits.nodes?.[0]?.commit;
            if (pull == null || commit === undefined) continue;
            const failure = failureOf(commit);
            if (failure === null) continue;
            const number = String(pull.number);
            reported[number] = commit.oid;
            if (before === undefined || before[number] === commit.oid) continue;
            events.push(
              failureEvent(commit, failure, {
                key: `checks:${pull.number}:${commit.oid}`,
                topic: "pull-request-checks",
                url: pull.url,
                subject: pullRequestSubject({
                  number: pull.number,
                  title: cut(pull.title, MAX_TITLE),
                  url: pull.url,
                  author: pull.author?.login ?? null,
                  base: pull.baseRefName,
                  labels: labelNames(
                    (pull.labels?.nodes ?? []).flatMap((label) => (label === null ? [] : [label])),
                  ),
                }),
              }),
            );
          }
          cursor.pullRequestChecks = remember(before ?? {}, reported);
        }

        if (mainBranch) {
          const before = place("main-branch-checks", "mainBranchChecks");
          const branch = result.repository.defaultBranchRef;
          const commit = branch?.target?.__typename === "Commit" ? branch.target : null;
          const failure = commit === null ? null : failureOf(commit);
          cursor.mainBranchChecks = before ?? { broken: false, commit: null };
          if (commit !== null && failure !== null) {
            if (before !== undefined && before.commit !== commit.oid) {
              events.push({
                ...failureEvent(commit, failure, {
                  key: `checks:main:${commit.oid}`,
                  topic: "main-branch-checks",
                  url: commit.url,
                  subject: {
                    kind: "branch",
                    number: null,
                    title: cut(branch?.name ?? "", MAX_TITLE),
                    url: commit.url,
                    author: null,
                    branch: branch?.name ?? null,
                    labels: [],
                  },
                }),
                ...(before.broken ? { stillBroken: true } : {}),
              });
            }
            cursor.mainBranchChecks = { broken: true, commit: commit.oid };
          } else if (commit?.statusCheckRollup?.state === "SUCCESS") {
            // Checks still running say nothing yet, so only success ends a broken spell.
            cursor.mainBranchChecks = {
              broken: false,
              commit: cursor.mainBranchChecks.commit,
            };
          }
        }
      }

      if (topics.has("issues")) {
        const before = place("issues", "issues");
        const path = `${base}/issues?state=all&sort=created&direction=desc&per_page=50`;
        const first = yield* listIssues(path, before?.etag ?? null);
        let since = before?.since ?? now ?? DateTime.formatIso(fallbackNow);
        let page = first?.items ?? [];
        for (let number = 1; before !== undefined && page.length > 0; number++) {
          const fresh = page.filter(({ created_at }) => isNewSince(created_at, before.since));
          for (const issue of fresh) {
            since = laterOf(since, issue.created_at);
            if (issue.pull_request !== undefined) continue;
            events.push({
              key: `issue:${issue.number}`,
              topic: "issues",
              kind: "issue-opened",
              occurredAt: issue.created_at,
              actor: issue.user?.login ?? null,
              subject: issueSubject(issue),
              url: issue.html_url,
              excerpt: excerptOf(issue.body),
              commit: null,
              failedChecks: [],
            });
          }
          if (fresh.length < page.length || page.length < 50) break;
          if (number === MAX_PAGES) {
            missed.add("issues");
            break;
          }
          page = (yield* listIssues(`${path}&page=${number + 1}`))?.items ?? [];
        }
        cursor.issues = { etag: first === null ? (before?.etag ?? null) : first.etag, since };
      }

      if (topics.has("assigned-issues")) {
        const before = place("assigned-issues", "assigned");
        const page = yield* listIssues(
          `${base}/issues?state=open&assignee=${encodeURIComponent(account)}&sort=updated&direction=desc&per_page=100`,
          before?.etag ?? null,
        );
        if (page === null && before !== undefined) {
          cursor.assigned = before;
        } else {
          const items = page?.items ?? [];
          const assigned = items.filter((issue) => issue.pull_request === undefined);
          const known = new Set(before?.numbers ?? []);
          for (const issue of assigned) {
            if (before === undefined || known.has(issue.number)) continue;
            const history = canLookUp()
              ? yield* detail(
                  Schema.Array(IssueEventJson),
                  `${base}/issues/${issue.number}/events?per_page=100`,
                )
              : null;
            const assignment = history?.findLast(
              (event) =>
                event.event === "assigned" &&
                event.assignee?.login.toLowerCase() === account.toLowerCase(),
            );
            const occurredAt = assignment?.created_at ?? issue.updated_at;
            events.push({
              key: `assigned:${issue.number}:${occurredAt}`,
              topic: "assigned-issues",
              kind: "issue-assigned",
              occurredAt,
              actor: assignment?.actor?.login ?? null,
              subject: issueSubject(issue),
              url: issue.html_url,
              excerpt: excerptOf(issue.body),
              commit: null,
              failedChecks: [],
            });
          }
          const numbers = assigned.map(({ number }) => number);
          cursor.assigned = {
            etag: page?.etag ?? null,
            // A full page may have pushed older ones out; they are still assigned.
            numbers:
              items.length < 100 ? numbers : [...new Set([...numbers, ...known])].slice(0, 1_000),
          };
        }
      }

      return {
        cursor: cursor satisfies Cursor as unknown,
        now: now ?? DateTime.formatIso(fallbackNow),
        account,
        events: events.toSorted((left, right) => time(left.occurredAt) - time(right.occurredAt)),
        missed: [...missed],
      };
    },
    (effect, input) =>
      api.withRepositoryAccount({ host: input.host, repository: input.repository }, effect),
  );

  return {
    read: (input) =>
      REPOSITORY.test(input.repository) && !/\/\.{1,2}$/.test(input.repository)
        ? read(input)
        : Effect.fail(new RepositoryEventsError({ reason: "no-access" })),
  } satisfies RepositoryEventsReader;
});
