import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type TeammateRequest, TeammateRequestId } from "@t3tools/contracts/teammateRequest";
import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell } from "./state/models.ts";
import type { TeammateEntry } from "./state/teammates.ts";
import {
  activeTeammateCanvas,
  buildTeammateCanvas,
  CANVAS_SUBAGENT_LIMIT,
  type CanvasCard,
  type CanvasLine,
  keepCanvasIdentity,
  type TeammateCanvas,
} from "./teammateCanvas.ts";
import {
  canvasCardSize,
  canvasCurve,
  canvasGroupRects,
  type CanvasPositions,
  fitCanvas,
  placeCanvasLabels,
  placeTeammateCards,
  revealInCanvas,
  zoomCanvasAt,
} from "./teammateCanvasLayout.ts";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const ago = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW - minutes * 60_000));

const person = (id: string) => ({ teammateId: id, name: id, face: "cat", color: "blue" });
const entry = (id: string, projectId = "app") =>
  ({
    key: `here:${id}`,
    environmentId: "here",
    teammate: {
      ...person(id),
      id,
      projectId,
      mainThreadId: `main-${id}`,
      teamThreadIds: [`team-${id}`],
    },
    mainThread: null,
    openThreads: [],
    waitingJobThreads: [],
    state: "idle",
    connected: true,
  }) as unknown as TeammateEntry;

const run = (to: string, from: string | null | undefined, over: object = {}) => ({
  person: person(to),
  ...(from === undefined ? {} : { from: from === null ? null : person(from) }),
  threadId: `main-${to}`,
  projectId: "app",
  messageId: `${from}-${to}`,
  runId: `run-${to}`,
  started: true,
  ended: false,
  ...over,
});
const request = (id: string, runs: ReadonlyArray<ReturnType<typeof run>>, over: object = {}) =>
  ({
    id,
    groupId: id,
    originThreadId: "origin",
    person: runs[0]?.person ?? person("ana"),
    excerpt: "Fix it",
    runs,
    status: "working",
    decision: null,
    answer: null,
    updatedAt: ago(1),
    ...over,
  }) as unknown as TeammateRequest;

const thread = (id: string, over: object = {}) =>
  ({
    id,
    title: id,
    projectId: "app",
    lineage: { parentThreadId: "main-ana" },
    runtime: null,
    latestRun: null,
    createdAt: ago(5),
    updatedAt: ago(5),
    ...over,
  }) as unknown as EnvironmentThreadShell;
const working = { runtime: { status: "running" } };
const waiting = { hasPendingApprovals: true };

const build = (
  requests: ReadonlyArray<TeammateRequest>,
  over: Partial<Parameters<typeof buildTeammateCanvas>[0]> & {
    readonly threads?: ReadonlyArray<EnvironmentThreadShell>;
  } = {},
) =>
  buildTeammateCanvas({
    projectId: ProjectId.make("app"),
    entries: ["ana", "bia", "caio"].map((id) => entry(id)),
    requests,
    connected: true,
    projectTitle: (id) => `Project ${id}`,
    threadShell: (id) =>
      [thread("origin", { title: "Fix the login" }), ...(over.threads ?? [])].find(
        (shell) => shell.id === id,
      ) ?? null,
    subagentsOf: () => [],
    nowMs: NOW,
    ...over,
  });
const drawn = (lines: ReadonlyArray<CanvasLine>) =>
  lines.map(({ from, to, state }) => `${from} > ${to}: ${state}`);

it("draws who asked whom, with the teammates that have nothing to do", () => {
  const canvas = build([
    request("1", [run("ana", null, { ended: true }), run("bia", "ana"), run("ana", "bia")]),
  ]);
  expect(canvas.cards.map(({ id }) => id)).toEqual([
    "thread:origin",
    "teammate:ana",
    "teammate:bia",
    "teammate:caio",
  ]);
  expect(drawn(canvas.lines)).toEqual([
    "thread:origin > teammate:ana: done",
    "teammate:ana > teammate:bia: working",
    "teammate:bia > teammate:ana: working",
  ]);
  expect(activeTeammateCanvas(canvas).cards.map(({ id }) => id)).toEqual([
    "teammate:ana",
    "teammate:bia",
  ]);
});

it("finds the ends of requests that miss a part", () => {
  const state = (one: TeammateRequest, over: Parameters<typeof build>[1] = {}) =>
    drawn(build([one], over).lines);
  // Saved before the sender was kept.
  expect(state(request("1", [run("ana", undefined), run("bia", undefined)]))).toEqual([
    "thread:origin > teammate:ana: working",
    "teammate:ana > teammate:bia: working",
  ]);
  // Begun by a routine: nobody to draw the first line from.
  expect(
    state(request("1", [run("ana", null), run("bia", "ana")], { originThreadId: null })),
  ).toEqual(["teammate:ana > teammate:bia: working"]);
  // Asked from another teammate's conversation, or from the called one's own team.
  expect(state(request("1", [run("ana", null)], { originThreadId: "main-bia" }))).toEqual([
    "teammate:bia > teammate:ana: working",
  ]);
  expect(state(request("1", [run("ana", null)], { originThreadId: "team-ana" }))).toEqual([
    "thread:team-ana > teammate:ana: working",
  ]);
  expect(state(request("1", [], { status: "sending" }))).toEqual([
    "thread:origin > teammate:ana: sending",
  ]);

  const gone = build([request("1", [run("dora", null)], { originThreadId: "deleted" })]);
  expect(gone.cards.filter(({ id }) => id !== "teammate:ana").slice(0, 1)).toMatchObject([
    { kind: "conversation", title: null },
  ]);
  expect(gone.cards).toContainEqual(expect.objectContaining({ name: "dora", entryKey: null }));

  const foreign = build([request("1", [run("rui", null)])], {
    entries: [entry("ana"), entry("rui", "site"), entry("zeca", "site")],
  });
  expect(foreign.cards.map((card) => ("projectTitle" in card ? card.projectTitle : null))).toEqual([
    null,
    null,
    "Project site",
  ]);
});

it("joins the requests of a pair, and shows the one that matters most", () => {
  const ended = run("ana", null, { ended: true });
  const { lines } = build([
    request("done", [ended], { status: "done" }),
    request("failed", [ended], { status: "failed" }),
    request("queued", [run("ana", null, { started: false })], { status: "queued" }),
    request("working", [run("ana", null)]),
  ]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    state: "working",
    openCount: 2,
    requestIds: ["working", "queued", "failed", "done"],
  });
});

it("marks only the handover that waits for the person", () => {
  const runs = [run("ana", null, { ended: true }), run("bia", "ana"), run("caio", "bia")];
  const paused = request("1", runs, {
    status: "needs-decision",
    decision: { reason: "disagreement", person: person("bia"), summary: "" },
  });
  expect(drawn(build([paused]).lines)).toEqual([
    "thread:origin > teammate:ana: done",
    "teammate:ana > teammate:bia: waiting",
    "teammate:bia > teammate:caio: working",
  ]);
  expect(
    drawn(build([request("1", runs)], { threads: [thread("main-caio", waiting)] }).lines).at(-1),
  ).toBe("teammate:bia > teammate:caio: waiting");
  expect(drawn(build([request("1", runs)], { connected: false }).lines).at(-1)).toBe(
    "teammate:bia > teammate:caio: reconnecting",
  );
  expect(drawn(build([request("1", runs, { status: "stopped" })]).lines).at(-1)).toBe(
    "teammate:bia > teammate:caio: stopping",
  );
  const over = runs.map((one) => ({ ...one, ended: true }));
  expect(drawn(build([request("1", over, { status: "stopped" })]).lines)).toEqual([
    "thread:origin > teammate:ana: done",
    "teammate:ana > teammate:bia: done",
    "teammate:bia > teammate:caio: stopped",
  ]);
  expect(build([paused, { ...paused, id: TeammateRequestId.make("2") }])).toMatchObject({
    waitingRequests: 2,
    lines: [{}, { state: "waiting", openCount: 2 }, {}],
  });
});

it("lets a request go an hour after it ended, and never one that is still going", () => {
  const ended = [run("ana", null, { ended: true })];
  const canvas = build([
    request("recent", ended, { status: "done", updatedAt: ago(50) }),
    request("old", ended, { status: "done", updatedAt: ago(61), originThreadId: "older" }),
    request("open", [run("bia", null)], { updatedAt: ago(600) }),
    request("stopping", [run("caio", null)], { status: "stopped", updatedAt: ago(600) }),
  ]);
  expect(canvas.lines.flatMap(({ requestIds }) => requestIds)).toEqual([
    "recent",
    "open",
    "stopping",
  ]);
  expect(canvas.cards.map(({ id }) => id)).not.toContain("thread:older");
  expect(canvas.nextExpiryAt).toBe(NOW + 10 * 60_000);
});

it("ties subagents to who called them, up to a limit", () => {
  const child = (id: string, over: object = {}) => thread(id, { ...working, ...over });
  const subagents = [
    child("nested", { lineage: { parentThreadId: "asks" } }),
    child("asks", waiting),
    thread("over", { latestRun: { status: "completed", completedAt: ago(90) } }),
    ...Array.from({ length: CANVAS_SUBAGENT_LIMIT }, (_, index) =>
      thread(`done-${index}`, { latestRun: { status: "completed", completedAt: ago(10) } }),
    ),
  ];
  const canvas = build([], {
    subagentsOf: (threadId) => (threadId === ThreadId.make("main-ana") ? subagents : []),
  });
  const cards = canvas.cards.filter(({ kind }) => kind === "subagent");
  expect(cards).toHaveLength(CANVAS_SUBAGENT_LIMIT);
  expect(canvas.cards[0]).toMatchObject({ name: "ana", moreSubagents: 2 });
  expect(drawn(canvas.lines)).toContain("subagent:asks > subagent:nested: working");
  expect(drawn(canvas.lines)).toContain("teammate:ana > subagent:asks: waiting");
  const callers = (over: TeammateCanvas) =>
    over.cards.flatMap((card) =>
      card.kind === "subagent" ? [`${card.callerName} > ${card.title}`] : [],
    );
  expect(callers(canvas)).toContain("ana > asks");
  expect(callers(canvas)).toContain("asks > nested");
  // A subagent waits, but no request does.
  expect(canvas.waitingRequests).toBe(0);
  // The one that called it left the canvas, and is still named.
  const alone = build([], {
    subagentsOf: (threadId) =>
      threadId === ThreadId.make("main-ana")
        ? [child("late", { lineage: { parentThreadId: "over" } }), subagents[2]!]
        : [],
  });
  expect(callers(alone)).toEqual(["over > late"]);
  expect(activeTeammateCanvas(canvas).cards).toHaveLength(3);
});

it("draws nothing again for new text, and only what changed for a new state", () => {
  const one = request("1", [run("ana", null)]);
  const main = (over: object) => [thread("main-ana", over)];
  const before = build([one], { threads: main({}) });
  const text = build([{ ...one }], { threads: main({ updatedAt: ago(0), itemCount: 9 }) });
  expect(keepCanvasIdentity(before, text)).toBe(before);
  const after = keepCanvasIdentity(before, build([one], { threads: main(waiting) }));
  expect(after.cards).toBe(before.cards);
  expect(after.lines[0]?.state).toBe("waiting");
});

const expectApart = (cards: ReadonlyArray<CanvasCard>, positions: CanvasPositions) => {
  const rects = cards.map((card) => ({ ...positions[card.id]!, ...canvasCardSize(card) }));
  rects.forEach((left, index) => {
    for (const right of rects.slice(index + 1)) {
      const apart =
        left.x + left.width <= right.x ||
        right.x + right.width <= left.x ||
        left.y + left.height <= right.y ||
        right.y + right.height <= left.y;
      expect(apart).toBe(true);
    }
  });
};

it("lays out thirty teammates and sixty lines without overlap, the same way every time", () => {
  const names = Array.from({ length: 30 }, (_, index) => `t${index}`);
  const requests = names.flatMap((name, index) => [
    request(`a${index}`, [run(name, null)], { originThreadId: `origin-${index % 4}` }),
    request(`b${index}`, [run(names[(index * 7 + 3) % 30]!, name)], { originThreadId: null }),
  ]);
  const canvas = build(requests, {
    entries: names.map((name) => entry(name)),
    subagentsOf: (threadId) =>
      threadId === ThreadId.make("main-t3")
        ? [1, 2, 3, 4].map((id) =>
            thread(`s${id}`, { ...working, lineage: { parentThreadId: "main-t3" } }),
          )
        : [],
  });
  expect(canvas.lines.length).toBeGreaterThanOrEqual(60);
  const place = () => placeTeammateCards({ ...canvas, known: {}, keeps: () => true });
  expectApart(canvas.cards, place());
  expect(place()).toEqual(place());
});

it("keeps every place it knows while cards come, go and change state", () => {
  const before = build([]);
  const start = placeTeammateCards({ ...before, known: {}, keeps: () => true });
  const known = {
    ...start,
    "teammate:ana": { x: 900, y: -300 },
    "teammate:away": { x: 0, y: 900 },
  };
  const after = build([request("1", [run("ana", null), run("bia", "ana")])]);
  const keeps = (id: string) => id !== "teammate:away";
  const next = placeTeammateCards({ ...after, known, keeps });
  expect(next).toMatchObject({
    "teammate:ana": { x: 900, y: -300 },
    "teammate:bia": start["teammate:bia"],
    "teammate:caio": start["teammate:caio"],
  });
  expect(Object.keys(next)).not.toContain("teammate:away");
  expectApart(after.cards, next);
  const waitingNow = build([request("1", [run("ana", null), run("bia", "ana")])], {
    threads: [thread("main-bia", waiting)],
  });
  expect(placeTeammateCards({ ...waitingNow, known: next, keeps })).toBe(next);
});

it("moves labels along their line, and the drawing under the pointer", () => {
  const top = { x: 0, y: 0, width: 100, height: 50 };
  const bottom = { x: 0, y: 300, width: 100, height: 50 };
  const down = canvasCurve(top, bottom, true);
  const up = canvasCurve(bottom, top, true);
  expect(down.at(0.5).x).not.toBe(up.at(0.5).x);
  const size = { width: 80, height: 24 };
  const curve = canvasCurve(top, bottom, false);
  const labels = placeCanvasLabels(
    [
      { id: "first", curve, size },
      { id: "second", curve, size },
    ],
    [top, bottom],
  );
  expect(labels.get("first")).toEqual({ x: 50, y: 175 });
  expect(Math.abs(labels.get("second")!.y - 175)).toBeGreaterThan(24);

  const view = zoomCanvasAt({ x: 10, y: 20, zoom: 1 }, { x: 110, y: 120 }, 1.2);
  expect(view.x + 100 * view.zoom).toBeCloseTo(110);
  expect(zoomCanvasAt(view, { x: 0, y: 0 }, 100).zoom).toBe(2);
  const room = { width: 800, height: 600 };
  const fitted = fitCanvas([top, bottom], room);
  expect(fitted.zoom).toBeLessThanOrEqual(1.25);
  expect(revealInCanvas(fitted, top, room)).toBe(fitted);
  const shown = revealInCanvas(fitted, { ...top, x: 2_000 }, room);
  expect(2_100 * shown.zoom + shown.x).toBeLessThanOrEqual(800);
});

it("draws all projects with the Maestro on top and each lead above the others", () => {
  const crowned = (id: string, projectId: string, over: object) => {
    const one = entry(id, projectId);
    return { ...one, teammate: { ...one.teammate, ...over } } as TeammateEntry;
  };
  const canvas = build([request("1", [run("bia", null)], { originThreadId: "main-chief" })], {
    projectId: null,
    entries: [
      entry("ana"),
      entry("dora", "shop"),
      crowned("bia", "app", { leads: true }),
      crowned("chief", "home", { role: "maestro" }),
    ],
  });
  expect(canvas.groups.map(({ title }) => title)).toEqual(["Project app", "Project shop"]);
  expect(
    canvas.cards.map((card) =>
      card.kind === "teammate" ? [card.name, card.crown, card.group] : [],
    ),
  ).toEqual([
    ["chief", "maestro", null],
    ["bia", "lead", "app"],
    ["ana", null, "app"],
    ["dora", null, "shop"],
  ]);
  expect(drawn(canvas.lines)).toEqual(["teammate:chief > teammate:bia: working"]);

  const place = (known: CanvasPositions, cards = canvas.cards) =>
    placeTeammateCards({ cards, lines: canvas.lines, known, keeps: () => true });
  const places = place({});
  const y = (id: string) => places[`teammate:${id}`]!.y;
  expect(y("chief")).toBeLessThan(y("bia"));
  expect(y("bia")).toBeLessThan(y("ana"));
  const boxes = (positions: CanvasPositions, cards = canvas.cards) =>
    canvasGroupRects(canvas.groups, cards, (id) => {
      const card = cards.find((one) => one.id === id);
      return card && { ...positions[id]!, ...canvasCardSize(card) };
    });
  const [app, shop] = boxes(places);
  expect(app!.rect.x + app!.rect.width).toBeLessThanOrEqual(shop!.rect.x);
  expect(y("chief") + 86).toBeLessThan(app!.rect.y);

  // A new teammate joins its own project, and nothing else moves.
  const joined = [
    ...canvas.cards,
    { ...canvas.cards.at(-1)!, id: "teammate:eva", name: "eva" } as CanvasCard,
  ];
  const after = place(places, joined);
  expect(after).toMatchObject(places);
  expect(boxes(after, joined)[1]!.rect.x).toBe(shop!.rect.x);
  expect(boxes(after, joined)[0]!.rect).toEqual(app!.rect);
});

it("crowns the lead in its own project's canvas, and leaves the rest of it as it was", () => {
  const lead = entry("ana");
  const canvas = build([], {
    entries: [{ ...lead, teammate: { ...lead.teammate, leads: true } }, entry("dora", "shop")],
  });
  expect(canvas.groups).toEqual([]);
  expect(canvas.cards).toMatchObject([{ id: "teammate:ana", crown: "lead", group: null }]);
});
