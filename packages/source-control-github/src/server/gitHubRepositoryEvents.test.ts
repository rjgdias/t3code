import { assert, describe, it } from "@effect/vitest";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type {
  RepositoryEventsError,
  RepositoryEventTopic,
} from "@t3tools/source-control-core/server/repositoryEvents";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubRepositoryEvents from "./gitHubRepositoryEvents.ts";

const START = Date.parse("2026-12-01T12:00:00.000Z");
const iso = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(START + minutes * 60_000));
const PULL = "https://github.com/acme/app/pull";

const pull = (number: number, change: Record<string, unknown> = {}) => ({
  number,
  title: `Pull ${number}`,
  html_url: `${PULL}/${number}`,
  user: { login: "ana" },
  base: { ref: "main" },
  head: { sha: `head-${number}` },
  labels: [{ name: "bug" }],
  created_at: iso(-60),
  updated_at: iso(-60),
  ...change,
});
const issue = (number: number, change: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  html_url: `https://github.com/acme/app/issues/${number}`,
  body: "It breaks",
  user: { login: "ana" },
  labels: [],
  created_at: iso(-60),
  updated_at: iso(-60),
  ...change,
});
const comment = (id: number, at: string, number = 1) => ({
  id,
  html_url: `${PULL}/${number}#issuecomment-${id}`,
  body: `Comment ${id}`,
  user: { login: "ana" },
  created_at: at,
});
const commit = (oid: string, state: string, conclusion: string) => ({
  __typename: "Commit",
  oid,
  committedDate: iso(0),
  url: `https://github.com/acme/app/commit/${oid}`,
  author: { user: { login: "ana" } },
  statusCheckRollup: {
    state,
    contexts: {
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          __typename: "CheckRun",
          name: "test",
          conclusion,
          completedAt: iso(1),
          detailsUrl: "https://ci.example/1",
        },
      ],
    },
  },
});

/** A GitHub that answers from `pages`, and fails the test on anything but a read. */
function harness() {
  const pages = new Map<string, unknown>();
  const host = {
    pages,
    requests: [] as Array<string>,
    checks: { main: null as unknown, pulls: [] as Array<unknown> },
    token: "first",
    ifNoneMatch: [] as Array<string>,
    minute: 0,
    respond: undefined as (() => Response) | undefined,
  };
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) => {
      const path = url.pathname.replace(/^\/repos\/acme\/app\//, "");
      const page = url.searchParams.get("page");
      const assigned = url.searchParams.has("assignee");
      const key = `${assigned ? "assigned" : path}${page === null || page === "1" ? "" : `#${page}`}`;
      const headers = {
        "content-type": "application/json",
        date: DateTime.toDateUtc(DateTime.makeUnsafe(START + host.minute * 60_000)).toUTCString(),
      };
      const answer = () => {
        host.requests.push(key);
        if (host.respond !== undefined) return host.respond();
        if (path === "/graphql") {
          const body =
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
          assert.match(body, /"query":"query /);
          return Response.json(
            {
              data: {
                repository: {
                  defaultBranchRef: { name: "main", target: host.checks.main },
                  pullRequests: { nodes: host.checks.pulls },
                },
              },
            },
            { headers },
          );
        }
        assert.strictEqual(request.method, "GET");
        const found = pages.get(key);
        const text = JSON.stringify(found ?? []);
        const etag = `"${text.length}-${text}"`;
        const held = request.headers["if-none-match"];
        if (held !== undefined) host.ifNoneMatch.push(key);
        if (request.headers["if-none-match"] === etag) {
          return new Response(null, { status: 304, headers });
        }
        if (found === undefined && !["pulls", "issues", "issues/comments"].includes(path)) {
          return Response.json({ message: "Not Found" }, { status: 404, headers });
        }
        return new Response(text, { headers: { ...headers, etag } });
      };
      return Effect.sync(() => HttpClientResponse.fromWeb(request, answer()));
    }),
  );
  const credentials = Layer.succeed(
    GitHubCredentials.GitHubCredentials,
    GitHubCredentials.GitHubCredentials.of({
      get: (name) =>
        Effect.sync(() => ({
          host: name,
          token: Redacted.make(`ghp_${host.token}`),
          source: "gh" as const,
          fingerprint: `${name}:${host.token}`,
        })),
      saved: () => Effect.succeedNone,
      fingerprint: (name, token) => Effect.succeed(`${name}:${token}`),
      invalidate: () => Effect.void,
    }),
  );
  const layer = GitHubRest.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        credentials,
        http,
        Layer.succeed(
          GitHubAppSignIn.GitHubAppSignIn,
          GitHubAppSignIn.GitHubAppSignIn.of({
            enabled: false,
            token: () => Effect.succeedNone,
            invalidate: () => Effect.void,
            start: () => Effect.die("unused"),
            wait: () => Effect.void,
            cancel: () => Effect.void,
          }),
        ),
      ),
    ),
    Layer.provideMerge(GitHubQuota.layer),
    Layer.provideMerge(SourceControlRateLimit.layer),
  );
  pages.set("/user", { login: "gabi" });

  const run = <A, E>(
    test: (
      read: (options?: {
        readonly minute?: number;
        readonly restart?: ReadonlyArray<RepositoryEventTopic>;
      }) => Effect.Effect<ReadonlyArray<string>, RepositoryEventsError>,
    ) => Effect.Effect<A, E>,
    ...topics: ReadonlyArray<RepositoryEventTopic>
  ) =>
    Effect.gen(function* () {
      const reader = yield* GitHubRepositoryEvents.make;
      let cursor: unknown = null;
      return yield* test((options = {}) =>
        Effect.gen(function* () {
          host.minute = options.minute ?? host.minute + 2;
          yield* TestClock.setTime(START + host.minute * 60_000);
          host.requests.length = 0;
          const result = yield* reader.read({
            host: "github.com",
            repository: "acme/app",
            topics: new Set(topics),
            restart: new Set(options.restart ?? []),
            // Through JSON, as the server keeps it.
            cursor: JSON.parse(JSON.stringify(cursor)),
          });
          assert.notInclude(JSON.stringify(result), "ghp_");
          cursor = result.cursor;
          return [
            ...result.events.map(({ key, kind, committedAt }) =>
              kind === "pull-request-commits" && committedAt !== undefined
                ? `${key} made ${committedAt}`
                : key,
            ),
            ...result.missed.map((topic) => `missed:${topic}`),
          ];
        }),
      );
    }).pipe(Effect.provide(layer));
  return { host, run };
}

describe("GitHubRepositoryEvents", () => {
  it.effect("reports new pull requests and pushes, after learning the open ones", () => {
    const { host, run } = harness();
    host.pages.set("pulls", [pull(1), pull(2)]);
    return run(
      (read) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* read(), []);
          assert.deepStrictEqual(yield* read(), []);
          // Only the list, answered with 304.
          assert.deepStrictEqual(host.requests, ["pulls"]);

          host.pages.set("pulls", [
            pull(3, { created_at: iso(5), updated_at: iso(5) }),
            pull(1, { head: { sha: "pushed" }, updated_at: iso(5) }),
            // Reopened: it was opened long before.
            pull(9, { updated_at: iso(5) }),
          ]);
          assert.deepStrictEqual(yield* read(), ["opened:3", "commits:1:pushed"]);
          assert.deepStrictEqual(yield* read(), []);
          // The pull request that left the list keeps its place.
          // A comment came after the push, so only the commit says when it was made.
          host.pages.set("commits/later", { commit: { committer: { date: iso(6) } } });
          host.pages.set("pulls", [pull(2, { head: { sha: "later" }, updated_at: iso(9) })]);
          assert.deepStrictEqual(yield* read(), [`commits:2:later made ${iso(6)}`]);
        }),
      "pull-requests",
    );
  });

  it.effect("reads comments across pages, and reviews of the pull requests that changed", () => {
    const { host, run } = harness();
    host.pages.set("pulls", [pull(1), pull(2)]);
    host.pages.set("issues/comments", [comment(1, iso(-30))]);
    return run(
      (read) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* read(), []);
          const fresh = Array.from({ length: 60 }, (_, index) => comment(100 - index, iso(3)));
          host.pages.set("issues/comments", fresh.slice(0, 50));
          host.pages.set("issues/comments#2", [
            ...fresh.slice(50),
            {
              ...comment(7, iso(3)),
              html_url: "https://github.com/acme/app/issues/5#issuecomment-7",
            },
            comment(1, iso(-30)),
          ]);
          const seen = yield* read();
          assert.lengthOf(seen, 60);
          assert.notInclude(seen, "comment:7");
          assert.isFalse(host.requests.some((key) => key.includes("reviews")));

          host.pages.set("issues/comments", [comment(1, iso(-30))]);
          host.pages.set("pulls", [pull(2, { updated_at: iso(6) }), pull(1)]);
          const review = (id: number, state: string, body: string, at = iso(6)) => ({
            id,
            state,
            body,
            html_url: `${PULL}/2#pullrequestreview-${id}`,
            user: { login: "ana" },
            submitted_at: at,
          });
          host.pages.set("pulls/2/reviews", [
            review(1, "COMMENTED", "Old", iso(-90)),
            review(2, "APPROVED", ""),
            review(3, "CHANGES_REQUESTED", ""),
            review(4, "COMMENTED", ""),
            review(5, "DISMISSED", "Gone"),
          ]);
          for (const id of [2, 3]) host.pages.set(`pulls/2/reviews/${id}/comments`, []);
          host.pages.set("pulls/2/reviews/4/comments", [{ body: "Inline" }]);
          assert.deepStrictEqual(yield* read(), ["review:3", "review:4"]);
          assert.deepStrictEqual(yield* read(), []);
        }),
      "feedback",
    );
  });

  it.effect("says when there was more than it reads", () => {
    const { host, run } = harness();
    host.pages.set("pulls", [pull(1)]);
    return run(
      (read) =>
        Effect.gen(function* () {
          yield* read();
          for (const page of ["", "#2", "#3"]) {
            host.pages.set(
              `issues/comments${page}`,
              Array.from({ length: 50 }, (_, id) => comment(id + 1, iso(3))),
            );
          }
          assert.include(yield* read(), "missed:feedback");
        }),
      "feedback",
    );
  });

  it.effect("reports a failure once per commit, and the main branch only when it breaks", () => {
    const { host, run } = harness();
    const checked = (oid: string, state: string, conclusion = "FAILURE") => ({
      number: 1,
      title: "Pull 1",
      url: `${PULL}/1`,
      baseRefName: "main",
      author: {
        __typename: "User",
        login: "ana",
      },
      labels: { nodes: [] },
      commits: { nodes: [{ commit: commit(oid, state, conclusion) }] },
    });
    const set = (main: unknown, ...pulls: Array<unknown>) => {
      host.checks = { main, pulls };
    };
    return run(
      (read) =>
        Effect.gen(function* () {
          set(commit("m1", "FAILURE", "FAILURE"), checked("p1", "FAILURE"));
          assert.deepStrictEqual(yield* read(), []);
          assert.deepStrictEqual(yield* read(), []);
          set(commit("m2", "FAILURE", "FAILURE"), checked("p2", "FAILURE", "CANCELLED"));
          // Still broken: reported, so the history can say so.
          assert.deepStrictEqual(yield* read(), ["checks:main:m2"]);
          set(commit("m3", "PENDING", "SUCCESS"), checked("p2", "FAILURE"));
          assert.deepStrictEqual(yield* read(), ["checks:1:p2"]);
          set(commit("m3", "SUCCESS", "SUCCESS"), checked("p2", "FAILURE"));
          assert.deepStrictEqual(yield* read(), []);
          set(commit("m4", "FAILURE", "TIMED_OUT"));
          assert.deepStrictEqual(yield* read(), ["checks:main:m4"]);
          assert.deepStrictEqual(yield* read(), []);
        }),
      "pull-request-checks",
      "main-branch-checks",
    );
  });

  it.effect("reports issues opened, and issues assigned to the account", () => {
    const { host, run } = harness();
    host.pages.set("issues", [issue(1)]);
    host.pages.set("assigned", [issue(1)]);
    return run(
      (read) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* read(), []);
          host.pages.set("issues", [
            issue(4, { created_at: iso(3), pull_request: {} }),
            issue(3, { created_at: iso(3) }),
            issue(1),
          ]);
          host.pages.set("assigned", [issue(3, { updated_at: iso(4) }), issue(1)]);
          host.pages.set("issues/3/events", [
            {
              event: "assigned",
              actor: { login: "bo" },
              assignee: { login: "Gabi" },
              created_at: iso(4),
            },
          ]);
          assert.deepStrictEqual(yield* read(), ["issue:3", `assigned:3:${iso(4)}`]);
          assert.deepStrictEqual(yield* read(), []);
        }),
      "issues",
      "assigned-issues",
    );
  });

  it.effect("starts over for a topic asked to, and for another account", () => {
    const { host, run } = harness();
    host.pages.set("pulls", [pull(1)]);
    return run(
      (read) =>
        Effect.gen(function* () {
          yield* read();
          host.pages.set("pulls", [pull(1, { head: { sha: "while-paused" } })]);
          assert.deepStrictEqual(yield* read({ restart: ["pull-requests"] }), []);
          host.pages.set("pulls", [pull(1, { head: { sha: "other-account" } })]);
          host.token = "second";
          host.pages.set("/user", { login: "other" });
          assert.deepStrictEqual(yield* read(), []);
          assert.include(host.requests, "/user");
          host.pages.set("pulls", [pull(1, { head: { sha: "next" } })]);
          assert.deepStrictEqual(yield* read(), ["commits:1:next"]);
        }),
      "pull-requests",
    );
  });

  it.effect("goes on from the same place when the same account gets a new token", () => {
    const { host, run } = harness();
    host.pages.set("pulls", [pull(1)]);
    host.pages.set("issues/comments", [comment(1, iso(-30))]);
    host.pages.set("issues", [issue(1)]);
    host.pages.set("assigned", [issue(2)]);
    return run(
      (read) =>
        Effect.gen(function* () {
          yield* read();
          yield* read();
          assert.sameMembers(host.ifNoneMatch, ["pulls", "issues/comments", "issues", "assigned"]);
          host.ifNoneMatch.length = 0;

          host.token = "renewed";
          host.pages.set("/user", { login: "Gabi" });
          host.pages.set("pulls", [pull(1, { head: { sha: "new" }, updated_at: iso(3) })]);
          host.pages.set("pulls/1/reviews", []);
          host.pages.set("issues/comments", [comment(2, iso(3)), comment(1, iso(-30))]);
          host.pages.set("issues", [issue(3, { created_at: iso(3) }), issue(1)]);
          host.pages.set("assigned", [issue(4, { updated_at: iso(3) }), issue(2)]);
          assert.sameMembers(
            [...(yield* read())],
            ["commits:1:new", "comment:2", "issue:3", `assigned:4:${iso(3)}`],
          );
          assert.deepStrictEqual(host.ifNoneMatch, []);

          host.token = "revoked";
          host.respond = () => Response.json({ message: "Bad credentials" }, { status: 401 });
          assert.include(yield* read().pipe(Effect.flip), { reason: "not-connected" });
          host.respond = undefined;
          host.pages.set("issues", [issue(5, { created_at: iso(7) }), issue(1)]);
          assert.include(yield* read(), "issue:5");
          assert.include(host.requests, "/user");
          yield* read();
          assert.notInclude(host.requests, "/user");
        }),
      "pull-requests",
      "feedback",
      "issues",
      "assigned-issues",
    );
  });

  it.effect("reports a review with only inline comments when it cannot look up its text", () => {
    const { host, run } = harness();
    host.pages.set("pulls", [pull(2)]);
    return run(
      (read) =>
        Effect.gen(function* () {
          yield* read();
          const ids = Array.from({ length: 12 }, (_, index) => index + 1);
          host.pages.set("pulls", [pull(2, { updated_at: iso(3) })]);
          host.pages.set(
            "pulls/2/reviews",
            ids.map((id) => ({
              id,
              state: "COMMENTED",
              body: "",
              html_url: `${PULL}/2#pullrequestreview-${id}`,
              user: { login: "ana" },
              submitted_at: iso(3),
            })),
          );
          for (const id of ids) {
            host.pages.set(`pulls/2/reviews/${id}/comments`, [{ body: "Inline" }]);
          }
          assert.deepStrictEqual(
            yield* read(),
            ids.map((id) => `review:${id}`),
          );
          assert.lengthOf(
            host.requests.filter((key) => key.endsWith("/comments") && key !== "issues/comments"),
            10,
          );
        }),
      "feedback",
    );
  });

  it.effect.each([
    ["no-access", 404, {}],
    ["no-access", 403, {}],
    ["not-connected", 401, {}],
    ["failed", 500, {}],
    [
      "rate-limited",
      403,
      { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(START / 1_000 + 600) },
    ],
  ] as const)("answers %s to a %i", ([reason, status, headers]) => {
    const { host, run } = harness();
    host.respond = () => Response.json({ message: "Refused" }, { status, headers });
    return run(
      (read) =>
        Effect.gen(function* () {
          const error = yield* read().pipe(Effect.flip);
          assert.include(error, { reason });
          if (reason === "rate-limited") assert.include(error, { retryAt: START + 600_000 });
        }),
      "issues",
    );
  });
});
