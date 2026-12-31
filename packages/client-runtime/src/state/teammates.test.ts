import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type Teammate, TeammateId } from "@t3tools/contracts/teammate";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { isShownUnderParent } from "./threadShell.ts";
import {
  awaitsTeammates,
  createTeammateAtoms,
  isTeamExpanded,
  limitTeammateRows,
  moveTeammate,
  nextWaitingThread,
  orderTeammates,
  rememberTeammateThreads,
  resolveTeammateState,
  type TeamChoice,
  teamChoicesAfterRoute,
  teammateEntry,
  type TeammateEntry,
  teammatesForScope,
  teammateThreadKeys,
} from "./teammates.ts";

const environmentId = EnvironmentId.make("env");

describe("resolveTeammateState", () => {
  it.each([
    [["working", "approval", "failed"], "waiting"],
    [["ready", "waiting", "failed"], "working"],
    [["offline", "failed"], "failed"],
    [["ready"], "idle"],
    [[], "idle"],
  ] as const)("%j shows as %s", (statuses, state) => {
    expect(resolveTeammateState(statuses)).toBe(state);
  });
});

const teammate = (id: string, hidden: boolean): Teammate => ({
  id: TeammateId.make(id),
  name: id,
  job: "Review",
  face: "smile",
  color: "blue",
  hidden,
  projectId: ProjectId.make("project"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
  mainThreadId: ThreadId.make(`main-${id}`),
  teamThreadIds: ["open", "settled", "archived", "missing"].map((name) =>
    ThreadId.make(`${name}-${id}`),
  ),
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

it("shows the team of the chosen project on its own machine, and counts who waits elsewhere", () => {
  const entry = (id: string, projectId: string, state = "waiting", over: object = {}) =>
    ({
      environmentId: id.startsWith("vps") ? "vps" : "env",
      state,
      teammate: { ...teammate(id, false), projectId, ...over },
    }) as unknown as TeammateEntry;
  const entries = [
    entry("maestro", "app", "waiting", { role: "maestro" }),
    entry("ana", "app"),
    entry("vps-ana", "app"),
    entry("bia", "site"),
    entry("rui", "site", "working"),
    entry("leo", "app"),
  ];
  const idsOf = (list: ReadonlyArray<TeammateEntry>) => list.map((one) => one.teammate.id);
  const scoped = teammatesForScope(entries, [{ environmentId, projectId: ProjectId.make("app") }]);
  expect(idsOf(scoped.maestros)).toEqual(["maestro"]);
  expect(scoped.groups.map((group) => idsOf(group.entries))).toEqual([["ana", "leo"]]);
  expect(idsOf(scoped.waitingElsewhere)).toEqual(["vps-ana", "bia"]);
  const all = teammatesForScope(entries, []);
  expect(all.groups.map((group) => idsOf(group.entries))).toEqual([
    ["ana", "leo"],
    ["vps-ana"],
    ["bia", "rui"],
  ]);
  expect(all.waitingElsewhere).toEqual([]);
});

describe("limitTeammateRows", () => {
  const rows = Array.from({ length: 200 }, (_, index) => index);
  const shown = (limit: number, open: number | null, isWaiting: (row: number) => boolean) =>
    limitTeammateRows(rows, { limit, isOpen: (row) => row === open, isWaiting });

  it("never shows more than the limit, however many wait for the user", () => {
    expect(shown(3, null, () => true)).toEqual([0, 1, 2]);
    expect(shown(3, 150, () => true)).toEqual([0, 1, 150]);
    expect(shown(23, null, () => true)).toHaveLength(23);
    expect(shown(200, null, () => true)).toEqual(rows);
  });

  it("puts a waiting row before the first others and keeps the list's order", () => {
    expect(shown(3, 90, (row) => row === 120)).toEqual([0, 90, 120]);
    expect(shown(3, null, () => false)).toEqual([0, 1, 2]);
  });
});

describe("an open team", () => {
  it("opens again for another of its threads, or on coming back, but stays closed over this one", () => {
    let teams: Readonly<Record<string, TeamChoice>> = { lia: { closedOver: "a" } };
    expect(isTeamExpanded(undefined, "a")).toBe(true);
    expect(isTeamExpanded(undefined, null)).toBe(false);
    expect(isTeamExpanded(teams.lia, "a")).toBe(false);
    expect(isTeamExpanded(teams.lia, "b")).toBe(true);

    expect(teamChoicesAfterRoute(teams, "a")).toBe(teams);
    teams = teamChoicesAfterRoute(teams, "elsewhere");
    expect(isTeamExpanded(teams.lia, null)).toBe(false);
    expect(isTeamExpanded(teams.lia, "a")).toBe(true);
  });

  it("stays open on every route once the user opened it", () => {
    const teams = teamChoicesAfterRoute({ lia: "open", noa: { closedOver: "a" } }, "b");
    expect(isTeamExpanded(teams.lia, null)).toBe(true);
  });
});

it("goes around the threads waiting for the user, starting after the open one", () => {
  const thread = (id: string, waiting: boolean) =>
    ({
      environmentId,
      id: ThreadId.make(id),
      archivedAt: null,
      settledOverride: null,
      snoozedUntil: null,
      hasPendingApprovals: waiting,
      runtime: null,
      latestRun: null,
    }) as unknown as EnvironmentThreadShell;
  const shells = [
    thread("main-lia", true),
    thread("open-lia", false),
    thread("main-noa", false),
    thread("open-noa", true),
  ];
  const entries = ["lia", "noa"].map((id) =>
    teammateEntry({
      environmentId,
      teammate: teammate(id, false),
      threadShell: (threadId) => shells.find((shell) => shell.id === threadId) ?? null,
      threads: "current",
      now: "2026-02-01T00:00:00.000Z",
    }),
  );
  const after = (open: string) => nextWaitingThread(entries, ({ id }) => id === open)?.id;
  expect(["elsewhere", "main-lia", "open-lia", "open-noa"].map(after)).toEqual([
    "main-lia",
    "open-noa",
    "open-noa",
    "main-lia",
  ]);
  expect(nextWaitingThread([], () => false)).toBeNull();
});

describe("createTeammateAtoms", () => {
  afterEach(() => void vi.useRealTimers());

  it("shows a teammate as waiting while the Maestro's plan or question waits for the user", () => {
    const asked = Atom.make<ReadonlySet<ThreadId>>(new Set([ThreadId.make("main-lia")]));
    const { teammatesAtom } = createTeammateAtoms({
      environmentIdsAtom: Atom.make([environmentId]),
      listAtom: () =>
        Atom.make(
          AsyncResult.success({ teammates: [teammate("lia", false), teammate("noa", false)] }),
        ),
      connectionPhaseAtom: () => Atom.make("connected" as const),
      hasThreadsAtom: () => Atom.make(true),
      quietThreadShellAtom: () => Atom.make(null),
      askedThreadsAtom: () => asked,
      hiddenThreadKeysAtom: Atom.make(new Set<string>()),
      awaitedThreadsAtom: Atom.make([]),
    });
    const registry = AtomRegistry.make();
    const unmount = registry.mount(teammatesAtom);
    const states = () => registry.get(teammatesAtom).map(({ state }) => state);
    expect(states()).toEqual(["waiting", "idle"]);
    registry.set(asked, new Set());
    expect(states()).toEqual(["idle", "idle"]);
    unmount();
    registry.dispose();
  });

  it("takes a snoozed thread back into its team when the snooze ends", () => {
    vi.useFakeTimers({ now: Date.parse("2026-02-01T08:00:00.000Z") });
    const snoozed = {
      environmentId,
      id: ThreadId.make("open-lia"),
      archivedAt: null,
      settledOverride: null,
      snoozedUntil: "2026-02-01T09:00:00.000Z",
      runtime: null,
      latestRun: null,
    } as unknown as EnvironmentThreadShell;
    const { teammatesAtom } = createTeammateAtoms({
      environmentIdsAtom: Atom.make([environmentId]),
      listAtom: () => Atom.make(AsyncResult.success({ teammates: [teammate("lia", false)] })),
      connectionPhaseAtom: () => Atom.make("connected" as const),
      hasThreadsAtom: () => Atom.make(true),
      quietThreadShellAtom: ({ threadId }) => Atom.make(threadId === snoozed.id ? snoozed : null),
      hiddenThreadKeysAtom: Atom.make(new Set<string>()),
      awaitedThreadsAtom: Atom.make([]),
    });
    const registry = AtomRegistry.make();
    const unmount = registry.mount(teammatesAtom);
    const openThreads = () => registry.get(teammatesAtom)[0]!.openThreads.map(({ id }) => id);
    expect(openThreads()).toEqual([]);
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(openThreads()).toEqual(["open-lia"]);
    unmount();
    registry.dispose();
  });
});

it("does not call a teammate idle before its threads load or while disconnected", () => {
  const phase = Atom.make<EnvironmentThreadShell["connectionPhase"]>("connected");
  const hasThreads = Atom.make(false);
  const shell = Atom.make<EnvironmentThreadShell | null>(null);
  const { teammatesAtom } = createTeammateAtoms({
    environmentIdsAtom: Atom.make([environmentId]),
    listAtom: () => Atom.make(AsyncResult.success({ teammates: [teammate("lia", false)] })),
    connectionPhaseAtom: () => phase,
    hasThreadsAtom: () => hasThreads,
    quietThreadShellAtom: ({ threadId }) => (threadId === "main-lia" ? shell : Atom.make(null)),
    hiddenThreadKeysAtom: Atom.make(new Set<string>()),
    awaitedThreadsAtom: Atom.make([]),
  });
  const registry = AtomRegistry.make();
  const unmount = registry.mount(teammatesAtom);
  const state = () => registry.get(teammatesAtom)[0]!.state;
  expect(state()).toBe("loading");
  registry.set(hasThreads, true);
  expect(state()).toBe("idle");
  registry.set(phase, "reconnecting");
  expect(state()).toBe("offline");
  registry.set(shell, {
    environmentId,
    id: ThreadId.make("main-lia"),
    hasPendingApprovals: true,
    runtime: null,
    latestRun: null,
  } as unknown as EnvironmentThreadShell);
  expect(state()).toBe("waiting");
  expect(registry.get(teammatesAtom)[0]!.connected).toBe(false);
  unmount();
  registry.dispose();
});

it("keeps a teammate's threads out of the lists while its environment still loads", () => {
  type List = Parameters<typeof awaitsTeammates>[0]["list"];
  const list = Atom.make<NonNullable<List>>(AsyncResult.initial());
  const phase = Atom.make<EnvironmentThreadShell["connectionPhase"]>("connecting");
  const remembered = { main: [ThreadId.make("main-lia")], team: [ThreadId.make("open-lia")] };
  const { teammateMainThreadKeysAtom, teammateThreadKeysAtom, teammatesAtom } = createTeammateAtoms(
    {
      environmentIdsAtom: Atom.make([environmentId]),
      listAtom: () => list,
      connectionPhaseAtom: () => phase,
      hasThreadsAtom: () => Atom.make(true),
      quietThreadShellAtom: () => Atom.make(null),
      hiddenThreadKeysAtom: Atom.make(new Set<string>()),
      awaitedThreadsAtom: Atom.make((get) =>
        awaitsTeammates({ supported: undefined, phase: get(phase), list: get(list) })
          ? [{ environmentId, ...remembered }]
          : [],
      ),
    },
  );
  const registry = AtomRegistry.make();
  const sizes = () => [
    registry.get(teammateMainThreadKeysAtom).size,
    registry.get(teammateThreadKeysAtom).size,
  ];
  expect(sizes()).toEqual([1, 2]);
  registry.set(phase, "offline");
  expect(sizes()).toEqual([0, 0]);
  registry.set(phase, "connected");
  registry.set(
    list,
    AsyncResult.success({ teammates: [teammate("noa", false), teammate("hidden", true)] }),
  );
  expect(sizes()).toEqual([1, 1]);
  expect(rememberTeammateThreads(registry.get(teammatesAtom), [environmentId])).toEqual({
    [environmentId]: { main: ["main-noa"], team: [] },
  });
  registry.dispose();

  const awaits = (supported: boolean | undefined, result: List) =>
    awaitsTeammates({ supported, phase: "connected", list: result });
  expect(awaits(true, null)).toBe(true);
  expect(awaits(false, null)).toBe(false);
  expect(awaits(true, AsyncResult.fail("no answer"))).toBe(false);
});

it("takes only the threads a visible teammate shows out of the sidebar's lists", () => {
  const threadShell = (threadId: ThreadId) =>
    threadId.startsWith("missing")
      ? null
      : ({
          environmentId,
          id: threadId,
          archivedAt: threadId.startsWith("archived") ? "2026-01-01T00:00:00.000Z" : null,
          settledOverride: threadId.startsWith("settled") ? "settled" : null,
          snoozedUntil: null,
          runtime: null,
          latestRun: null,
        } as unknown as EnvironmentThreadShell);
  const entries = [teammate("lia", false), teammate("noa", true)].map((entry) =>
    teammateEntry({
      environmentId,
      teammate: entry,
      threadShell,
      threads: "current",
      now: "2026-02-01T00:00:00.000Z",
    }),
  );
  // Read the way thread lists read it, so a change of key format shows here.
  const leftOut = (threadId: string) =>
    isShownUnderParent(
      { environmentId, threadId: ThreadId.make(threadId) },
      { rootThreadId: ThreadId.make(threadId), parentThreadId: null, relationshipToParent: null },
      teammateThreadKeys(entries),
    );
  expect(["main-lia", "open-lia"].map(leftOut)).toEqual([true, true]);
  expect(["settled-lia", "main-noa", "open-noa"].map(leftOut)).toEqual([false, false, false]);
});

describe("teammate order", () => {
  const order = (keys: string[], stored: ReadonlyArray<string>) =>
    orderTeammates(
      keys.map((key) => ({
        key,
        teammate: { ...teammate(key, false), ...(key === "chief" ? { role: "maestro" } : {}) },
      })),
      stored,
    ).map(({ key }) => key);

  it("puts the Maestro first, wherever the stored order has it", () => {
    expect(order(["a", "b", "chief"], ["b", "a", "chief"])).toEqual(["chief", "b", "a"]);
  });

  it("follows the stored order and lists new teammates last", () => {
    expect(order(["a", "b", "new", "c"], ["c", "gone", "a", "b"])).toEqual(["c", "a", "b", "new"]);
  });

  it("moves one place among those shown and remembers the ones that are not", () => {
    const next = moveTeammate(["a", "b", "c"], ["a", "off", "b"], "c", -1);
    expect(next).toEqual(["a", "c", "b", "off"]);
    expect(moveTeammate(["a", "b"], [], "a", -1)).toEqual(["a", "b"]);
    expect(order(["a", "b", "c", "off"], next)).toEqual(["a", "c", "b", "off"]);
  });
});
