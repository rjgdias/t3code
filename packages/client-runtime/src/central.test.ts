// oxlint-disable effecttsgo/global-date -- days are those of the user's own clock.
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MaestroJob, MaestroPlan } from "@t3tools/contracts/maestro";
import type { ProjectRulesQuestion } from "@t3tools/contracts/projectRules";
import type { SecondBrainSuggestion } from "@t3tools/contracts/secondBrain";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";

import {
  CENTRAL_NODE,
  type CentralNode,
  centralBoard,
  centralBoardWaiting,
  centralItems,
  centralJobs,
  centralResults,
  centralSummary,
  centralTeamMap,
} from "./central.ts";
import type { MaestroState } from "./maestro.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import type { TeammateEntry } from "./state/teammates.ts";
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
    ] as unknown as ReadonlyArray<SecondBrainSuggestion>,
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
    done: ["a", "b", "c"],
    "not-done": ["e"],
  });
  expect(centralBoardWaiting(jobs)).toBe(2);
  expect(centralSummary(jobs, now.getTime())).toEqual({ done: 2, failed: 0, working: 1 });
  const results = centralResults(board.done, now);
  expect([results.today, results.yesterday, results.earlier].map((day) => day.length)).toEqual([
    1, 1, 1,
  ]);
  expect(results.earlier[0]!.job.id).toBe("c");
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
    expect(node.x + CENTRAL_NODE.width).toBeLessThanOrEqual(map.width);
    for (const other of map.nodes.slice(index + 1)) {
      expect(node.x !== other.x || Math.abs(node.y - other.y) >= CENTRAL_NODE.height).toBe(true);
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
    `M ${place("g").x + CENTRAL_NODE.width} ${place("g").y + CENTRAL_NODE.height / 2}`,
  );
});
