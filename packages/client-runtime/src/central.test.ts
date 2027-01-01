// oxlint-disable effecttsgo/global-date -- days are those of the user's own clock.
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MaestroJob, MaestroPlan } from "@t3tools/contracts/maestro";
import type { ProjectRulesQuestion } from "@t3tools/contracts/projectRules";
import type { SecondBrainSuggestion } from "@t3tools/contracts/secondBrain";
import type { Teammate } from "@t3tools/contracts/teammate";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";

import {
  type CentralNode,
  centralBoard,
  centralBoardWaiting,
  centralItems,
  centralJobs,
  centralOutcomes,
  centralResults,
  centralSummary,
  centralTeamMap,
  deliverySummary,
} from "./central.ts";
import { EMPTY_FACTORY, type FactoryState, jobConversations } from "./factory.ts";
import type { MaestroState } from "./maestro.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { teammateEntry, type TeammateEntry, teammatesForScope } from "./state/teammates.ts";
import type { CanvasTeammateCard, TeammateCanvas } from "./teammateCanvas.ts";

const job = (id: string, status: MaestroJob["status"], over: object = {}) =>
  ({ id, status, after: [], threadId: `main-${id}`, ...over }) as unknown as MaestroJob;
const plan = (id: string, status: MaestroPlan["status"], jobs: ReadonlyArray<MaestroJob> = []) =>
  ({ id, status, jobs, createdAt: id }) as unknown as MaestroPlan;
const state = (plans: ReadonlyArray<MaestroPlan>, asks: ReadonlyArray<object> = []) =>
  ({ plans, asks }) as unknown as MaestroState;
const entry = (id: string) =>
  ({
    teammate: { mainThreadId: `main-${id}`, teamThreadIds: [] },
    mainThread: {
      id: `main-${id}`,
      runtime: null,
      latestRun: null,
      hasPendingApprovals: true,
      updatedAt: "4",
    } as unknown as EnvironmentThreadShell,
    openThreads: [],
    waitingJobThreads: [],
  }) as unknown as TeammateEntry;
const request = (id: string, reason: string) =>
  ({
    id,
    status: "needs-decision",
    decision: { reason },
    // The Maestro asked, and its own conversation waits for something else.
    originThreadId: "main-maestro",
    runs: [{ threadId: `main-${id}` }],
    updatedAt: "1",
  }) as unknown as TeammateRequest;

const missed = (coverRequestedAt: string | null) => ({ outcome: "missed", coverRequestedAt });

it("lists each thing that waits for the user once, the oldest first", () => {
  const items = centralItems({
    state: state(
      [plan("5", "pending"), plan("0", "running")],
      [
        { id: "a", status: "open", createdAt: "3" },
        { id: "b", status: "allowed", createdAt: "0" },
      ],
    ),
    questions: [
      { id: "q", status: "open", createdAt: "2" },
      { id: "r", status: "answered", createdAt: "0" },
    ] as unknown as ReadonlyArray<ProjectRulesQuestion>,
    // The ask or question of an approval stands for it, and a stuck request for its conversation.
    requests: [request("ana", "disagreement"), request("bia", "approval")],
    entries: [entry("maestro"), entry("ana"), entry("bia")],
    suggestions: [
      { id: "s", threadId: "main-bia", path: "Colegas/Bia/a.md", createdAt: "6" },
      { id: "t", threadId: "else", path: "Regras/App/metas.md", createdAt: "7" },
      { id: "u", threadId: "else", path: "Diario/a.md", createdAt: "0" },
      // On trial, where it is answered.
      { id: "k", threadId: "else", path: "Regras/App/principios.md", createdAt: "0" },
    ] as unknown as ReadonlyArray<SecondBrainSuggestion>,
    factory: {
      ...EMPTY_FACTORY,
      proposals: [
        { id: "p", status: "pending", createdAt: "8" },
        { id: "o", status: "stale", createdAt: "0" },
      ],
      pairs: [
        { id: "v", kind: "pair", phase: "needs-person", updatedAt: "9" },
        { id: "w", kind: "pair", phase: "reviewing", updatedAt: "0" },
      ],
      batches: [
        { id: "x", status: "blocked", changeIds: ["c"], updatedAt: "91" },
        { id: "y", status: "checking", changeIds: [], updatedAt: "0" },
        { id: "z", status: "delivered", push: "failed", changeIds: [], updatedAt: "93" },
      ],
      changes: [
        { id: "c", status: "in-batch", updatedAt: "0" },
        { id: "d", status: "blocked", updatedAt: "92" },
      ],
      plantedRuns: [
        // The next one answers for it.
        {
          id: "k",
          projectId: "1",
          status: "done",
          defects: [missed(null)],
          dismissedAt: null,
          endedAt: "1",
        },
        {
          id: "m",
          projectId: "1",
          status: "done",
          defects: [missed(null)],
          dismissedAt: null,
          endedAt: "94",
        },
        // Asked for tests, and put aside.
        { id: "n", status: "done", defects: [missed("1")], dismissedAt: null, endedAt: "0" },
        { id: "l", status: "done", defects: [missed(null)], dismissedAt: "1", endedAt: "0" },
      ],
      ruleTrials: [
        { id: "i", status: "ready", suggestionId: null, endedAt: "95" },
        { id: "j", status: "running", suggestionId: "k", endedAt: null },
      ],
    } as unknown as FactoryState,
  });
  expect(items.map(({ key }) => key)).toEqual([
    "decision:ana",
    "question:q",
    "ask:a",
    "thread:main-maestro",
    "thread:main-bia",
    "plan:5",
    "suggestion:s",
    "suggestion:t",
    "proposal:p",
    "pair:v",
    "delivery:x",
    "change:d",
    "delivery:z",
    "planted:m",
    "trial:i",
  ]);
});

it("puts every job in one group, and counts only ends it knows the date of", () => {
  const now = new Date(2026, 11, 31, 12);
  const at = (days: number, hour: number) => new Date(2026, 11, 31 - days, hour).toISOString();
  const jobs = centralJobs(
    state([
      plan("2026-12-01", "running", [
        job("a", "done", { endedAt: at(0, 1) }),
        job("b", "done", { endedAt: at(1, 23) }),
        job("c", "done"),
        job("d", "failed", { endedAt: at(3, 1) }),
        job("e", "stopped", { endedAt: at(0, 2) }),
        job("f", "working"),
        job("g", "working"),
        job("h", "waiting"),
      ]),
      plan("2026-12-02", "pending", [job("i", "waiting")]),
      plan("2026-12-03", "replaced", [job("j", "waiting")]),
    ]),
    (threadId) => threadId === ThreadId.make("main-g"),
  );
  const board = centralBoard(jobs);
  const ids = Object.fromEntries(
    Object.entries(board).map(([group, list]) => [group, list.map((one) => one.job.id)]),
  );
  expect(ids).toEqual({
    decide: ["i"],
    waiting: ["g"],
    problem: ["d"],
    doing: ["f", "h"],
    entering: [],
    done: ["a", "b", "c"],
    "not-done": ["e"],
  });
  expect(centralBoardWaiting(jobs)).toBe(2);
  expect(centralSummary(jobs, now.getTime())).toEqual({ done: 2, failed: 0, working: 1 });
  const results = centralResults(
    centralOutcomes(board.done, {
      ...EMPTY_FACTORY,
      plantedRuns: [
        // Stopped before any error was tried, so it says nothing.
        { id: "x", status: "stopped", defects: [], endedAt: now.toISOString() },
      ],
      ruleTrials: [
        { id: "y", status: "kept", result: "won", tasks: [{}], endedAt: now.toISOString() },
        // A teammate suggested it, and the user turned it down.
        { id: "z", status: "closed", result: null, tasks: [], endedAt: now.toISOString() },
      ],
    } as unknown as FactoryState),
    now,
  );
  expect([results.today, results.yesterday, results.earlier].map((day) => day.length)).toEqual([
    2, 1, 1,
  ]);
  expect(results.today.map(({ kind }) => kind).toSorted()).toEqual(["job", "trial"]);
  expect(results.earlier[0]).toMatchObject({ kind: "job", one: { job: { id: "c" } } });
});

const card = (
  id: string,
  crown: CanvasTeammateCard["crown"],
  group: string | null,
  state: CanvasTeammateCard["state"] = "idle",
) => ({ kind: "teammate", id, entryKey: id, crown, group, state }) as unknown as CanvasTeammateCard;
const canvasOf = (cards: ReadonlyArray<object>, groups: ReadonlyArray<string>, lines: object[]) =>
  ({
    cards,
    lines,
    groups: groups.map((id) => ({ id, title: id.toUpperCase() })),
  }) as unknown as TeammateCanvas;
const idOf = (node: CentralNode) => (node.kind === "teammate" ? node.card.id : node.project.id);

it("draws the most urgent teammates of a big team without overlap, and counts the others", () => {
  const map = centralTeamMap(
    canvasOf(
      [
        card("maestro", "maestro", null),
        card("lead", "lead", "app"),
        card("t0", null, "app"),
        card("t1", null, "app"),
        card("t2", null, "app", "failed"),
        card("t3", null, "app"),
        card("t4", null, "app"),
        card("t5", null, "app"),
        card("t6", null, "app", "working"),
        card("t7", null, "app", "waiting"),
        { kind: "conversation", id: "c" },
      ],
      ["app"],
      [
        { kind: "request", id: "1", from: "maestro", to: "lead", openCount: 1 },
        { kind: "request", id: "2", from: "maestro", to: "lead", openCount: 0 },
        { kind: "request", id: "3", from: "c", to: "lead", openCount: 1 },
        { kind: "request", id: "4", from: "t6", to: "t7", openCount: 1 },
      ],
    ),
  );
  expect(map.nodes.map(idOf)).toEqual(["maestro", "lead", "t0", "t1", "t2", "t3", "t6", "t7"]);
  expect(map.hidden).toBe(2);
  expect(map.height).toBe(402);
  expect(map.requests.map(({ line }) => line.id)).toEqual(["1", "4"]);
  for (const [index, node] of map.nodes.entries()) {
    expect(node.x + map.sizes.node.width).toBeLessThanOrEqual(map.width);
    for (const other of map.nodes.slice(index + 1)) {
      expect(node.x !== other.x || Math.abs(node.y - other.y) >= map.sizes.node.height).toBe(true);
    }
  }
});

it("keeps each teammate with its project, which stands in for a missing lead", () => {
  const map = centralTeamMap(
    canvasOf(
      [
        card("maestro", "maestro", null),
        ...["a", "b", "c", "d", "e", "f"].map((id) => card(`lead-${id}`, "lead", id)),
        card("ana", null, "a"),
        card("gil", null, "g", "waiting"),
      ],
      ["a", "b", "c", "d", "e", "f", "g"],
      [],
    ),
  );
  expect(map.nodes.map(idOf)).toEqual([
    "maestro",
    "lead-a",
    "lead-b",
    "lead-c",
    "lead-d",
    "lead-e",
    "g",
    "ana",
    "gil",
  ]);
  expect(map.hidden).toBe(1);
  expect(
    map.projects.map(({ project, cards }) => [project?.title, cards.map(({ id }) => id)]),
  ).toEqual([
    [undefined, ["maestro"]],
    ["A", ["lead-a", "ana"]],
    ["B", ["lead-b"]],
    ["C", ["lead-c"]],
    ["D", ["lead-d"]],
    ["E", ["lead-e"]],
    ["G", ["gil"]],
  ]);
  // Gil's line starts at the project, and not at another project's lead.
  const place = (id: string) => map.nodes.find((node) => idOf(node) === id)!;
  const line = map.teamPaths[map.nodes.indexOf(place("gil"))]!;
  expect(line).toContain(
    `M ${place("g").x + map.sizes.node.width} ${place("g").y + map.sizes.node.height / 2}`,
  );
});

const PAIR_TEAM = [
  ["planner", "lead"],
  ["programmer", null],
  ["reviewer", null],
  ["tester", null],
  ["docs", null],
  ["programmer-2", null],
  ["reviewer-2", null],
  ["gatekeeper", null],
] as const;
const ROLES = new Map(PAIR_TEAM.map(([role]) => [role, role]));

it.each([
  ["full", false, 860],
  ["compact", true, 730],
])("draws the pair, who reviews it and the gatekeeper in the %s map", (_name, compact, limit) => {
  const cards = PAIR_TEAM.map(([role, crown]) => card(role, crown, "app"));
  const map = centralTeamMap(
    canvasOf([card("maestro", "maestro", null), ...cards], ["app"], []),
    ROLES,
    compact,
  );
  const { width, height } = map.sizes.node;
  expect(map.hidden).toBe(0);
  expect(map.width).toBeLessThanOrEqual(limit);
  const place = (id: string) => map.nodes.find((node) => idOf(node) === id)!;
  expect(place("programmer").y).toBe(place("reviewer").y);
  expect(place("programmer-2").y).toBe(place("reviewer-2").y);
  expect(place("gatekeeper").x).toBe(place("reviewer").x);
  expect(place("gatekeeper").y + height).toBeLessThan(place("reviewer").y);
  expect(map.rails[0]!.y).toBeLessThan(place("gatekeeper").y);
  expect(map.crossings[0]!.paths).toHaveLength(4);
  for (const [index, node] of map.nodes.entries()) {
    expect(node.y).toBeGreaterThanOrEqual(0);
    expect(node.y + height).toBeLessThanOrEqual(map.height);
    for (const other of map.nodes.slice(index + 1)) {
      expect(Math.abs(node.x - other.x) >= width || Math.abs(node.y - other.y) >= height).toBe(
        true,
      );
    }
  }
  expect(map.projects[1]).toMatchObject({
    blind: [{ id: "reviewer" }, { id: "reviewer-2" }],
    gatekeeper: { id: "gatekeeper" },
  });
});

it("draws the four of a pair together or not at all", () => {
  const busy = ["a", "b", "c", "d", "e"].map((id) => card(id, null, "app", "working"));
  const pair = PAIR_TEAM.slice(1, 7).map(([role]) => card(role, null, "app"));
  const map = centralTeamMap(canvasOf([...busy, ...pair], ["app"], []), ROLES);
  expect(map.nodes.map(idOf)).toEqual(["app", "a", "b", "c", "d", "e", "tester"]);
  expect(map.crossings).toEqual([]);
  expect(map.hidden).toBe(5);
});

it("says a job entered only from the record of it, and never that it is ready before", () => {
  const nowMs = Date.UTC(2026, 11, 31, 12);
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 31, hour)).toISOString();
  const factory = {
    ...EMPTY_FACTORY,
    pairs: ["a", "b", "c"].map((id) => ({
      id: `pair-${id}`,
      kind: "solo",
      phase: "chosen",
      planId: "p",
      jobId: id,
    })),
    changes: [
      { id: "pair-a", status: "delivered", updatedAt: at(9) },
      {
        id: "pair-b",
        status: "returned",
        updatedAt: at(9),
        person: { teammateId: "b" },
        threadId: "work-b",
      },
    ],
    deliveries: [
      { id: "1", branch: "main", changes: [{ id: "pair-a" }], deliveredAt: at(9) },
      { id: "0", branch: "old", changes: [{}, {}], deliveredAt: "2026-12-01T00:00:00.000Z" },
    ],
  } as unknown as FactoryState;
  const done = ["a", "b", "c"].map((id) => job(id, "done", { endedAt: at(8) }));
  const board = centralBoard(
    centralJobs(state([plan("p", "running", done)]), () => false, factory),
  );
  expect(board.done.map((one) => [one.job.id, one.delivery?.branch])).toEqual([
    ["a", "main"],
    ["c", undefined],
  ]);
  expect(board.entering.map((one) => one.job.id)).toEqual(["b"]);
  expect(deliverySummary(factory, nowMs)).toEqual({ entered: 1, branch: "main", returned: 1 });
  expect(deliverySummary({ ...factory, deliveries: [] }, nowMs)).toBeNull();
});

it("shows a question asked inside a job for two, by one alone or by who corrects it", () => {
  const who = (id: string, status = "working") => ({
    person: { teammateId: id },
    threadId: `work-${id}`,
    state: status,
  });
  const factory = {
    ...EMPTY_FACTORY,
    pairs: [
      {
        id: "pair-a",
        kind: "pair",
        phase: "reviewing",
        planId: "p",
        jobId: "a",
        writers: [who("ana", "done"), who("bia", "done")],
        reviewers: [who("caio"), who("davi")],
      },
      {
        id: "pair-b",
        kind: "solo",
        phase: "writing",
        planId: "p",
        jobId: "b",
        writers: [who("eva")],
        reviewers: [],
      },
      {
        id: "pair-c",
        kind: "solo",
        phase: "chosen",
        planId: "p",
        jobId: "c",
        writers: [who("fabio", "done")],
        reviewers: [],
      },
    ],
    changes: [
      { id: "pair-c", status: "returned", person: { teammateId: "fabio" }, threadId: "work-fabio" },
    ],
  } as unknown as FactoryState;
  const environmentId = EnvironmentId.make("machine");
  const waits = new Set(["work-ana", "work-davi", "work-eva", "work-fabio"]);
  const entries = ["ana", "bia", "caio", "davi", "eva", "fabio"].map((id) =>
    teammateEntry({
      environmentId,
      teammate: {
        id,
        projectId: ProjectId.make("app"),
        mainThreadId: `main-${id}`,
        teamThreadIds: [],
      } as unknown as Teammate,
      jobThreadIds: jobConversations(factory).flatMap(({ teammateId, threadId }) =>
        teammateId === id ? [threadId] : [],
      ),
      threadShell: (threadId) =>
        ({
          id: threadId,
          archivedAt: null,
          settledOverride: null,
          snoozedUntil: null,
          runtime: null,
          latestRun: null,
          hasPendingApprovals: waits.has(threadId),
          updatedAt: threadId,
        }) as unknown as EnvironmentThreadShell,
      threads: "current",
      now: "2026-12-31T00:00:00.000Z",
    }),
  );
  // Ana's turn is over, so nothing of hers waits any more.
  const waiting = ["work-davi", "work-eva", "work-fabio"];
  const items = centralItems({
    state: null,
    questions: [],
    requests: [],
    suggestions: [],
    entries,
    factory,
  });
  expect(items.map(({ key }) => key)).toEqual(waiting.map((id) => `thread:${id}`));
  const jobs = [job("a", "working"), job("b", "working"), job("c", "done")];
  const board = centralBoard(
    centralJobs(state([plan("p", "running", jobs)]), (id) => waits.has(id), factory),
  );
  expect(board.waiting.map((one) => one.job.id)).toEqual(["a", "b", "c"]);
  const elsewhere = teammatesForScope(entries, [
    { environmentId, projectId: ProjectId.make("other") },
  ]).waitingElsewhere;
  expect(elsewhere.map(({ teammate }) => teammate.id)).toEqual(["davi", "eva", "fabio"]);
});
