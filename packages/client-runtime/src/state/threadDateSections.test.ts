import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { localDayTick } from "../clock.ts";
import {
  createOpenThreadHold,
  filterThreadsByKind,
  localDayBounds,
  matchesThreadKind,
  planSettleAll,
  sectionThreadsByDate,
  settleAllInBatches,
  threadNeedsUser,
} from "./threadDateSections.ts";

const environmentId = EnvironmentId.make("env");
const keyOf = (id: string) => `env:${id}`;
type Thread = Parameters<ReturnType<typeof createOpenThreadHold>>[0]["threads"][number];

function thread(id: string, at: string, groupId?: string): Thread {
  return {
    id: ThreadId.make(id),
    environmentId,
    latestRun: null,
    latestUserMessageAt: at,
    latestUserAuthoredMessageAt: at,
    updatedAt: at,
    ...(groupId ? { group: { id: groupId, name: groupId } } : {}),
  } as Thread;
}

const ids = (sections: ReturnType<typeof sectionThreadsByDate<Thread>>) => ({
  today: sections.today.map((entry) => entry.id),
  yesterday: sections.yesterday.map((entry) => entry.id),
  older: sections.older.map((entry) => entry.id),
});

const originalZone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "America/Sao_Paulo";
});
afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
  vi.useRealTimers();
});

describe("sectionThreadsByDate", () => {
  const nowMs = Date.parse("2026-12-28T15:00:00Z");

  it("splits at local midnight, newest first, and never drops an odd date", () => {
    const sections = sectionThreadsByDate({
      nowMs,
      threads: [
        thread("before-midnight", "2026-12-28T02:59:59Z"),
        thread("midnight", "2026-12-28T03:00:00Z"),
        thread("future", "2026-12-30T00:00:00Z"),
        thread("two-days", "2026-12-27T02:59:59Z"),
        thread("undated-b", "nonsense"),
        thread("undated-a", "nonsense"),
      ],
    });
    expect(ids(sections)).toEqual({
      today: ["future", "midnight"],
      yesterday: ["before-midnight"],
      older: ["two-days", "undated-a", "undated-b"],
    });
  });

  it("moves with the time zone", () => {
    process.env.TZ = "Asia/Tokyo";
    const sections = sectionThreadsByDate({
      nowMs,
      threads: [thread("a", "2026-12-28T14:00:00Z"), thread("b", "2026-12-28T15:30:00Z")],
    });
    // 15:00Z is midnight in Tokyo, so an hour earlier is already yesterday.
    expect(ids(sections)).toEqual({ today: ["b"], yesterday: ["a"], older: [] });
  });

  it("keeps a group whole at its newest member", () => {
    const sections = sectionThreadsByDate({
      nowMs,
      threads: [
        thread("old-member", "2026-12-01T12:00:00Z", "g"),
        thread("solo", "2026-12-28T14:00:00Z"),
        thread("new-member", "2026-12-28T14:30:00Z", "g"),
      ],
    });
    expect(ids(sections).today).toEqual(["new-member", "old-member", "solo"]);
    expect(sections.older).toEqual([]);
  });
});

it("bounds yesterday by the calendar when a day has 23 hours", () => {
  process.env.TZ = "America/New_York";
  const { today, yesterday } = localDayBounds(Date.parse("2026-03-09T16:00:00Z"));
  expect(today - yesterday).toBe(23 * 3_600_000);
});

it("holds the open thread through a reply, then releases it on leave, message and new day", () => {
  const hold = createOpenThreadHold();
  const opened = thread("a", "2026-12-27T12:00:00Z");
  const replied = {
    ...opened,
    latestRun: { completedAt: "2026-12-28T12:00:00Z" },
  } as Thread;
  const wrote = { ...replied, latestUserAuthoredMessageAt: "2026-12-28T13:00:00Z" } as Thread;
  const open = (current: Thread, day = "d1", openKey: string | null = keyOf("a")) =>
    hold({ threads: [current], openKey, day })(keyOf("a"));
  const before = Date.parse("2026-12-27T12:00:00Z");
  const after = Date.parse("2026-12-28T12:00:00Z");

  expect(open(opened)).toBe(before);
  expect(open(replied)).toBe(before);
  expect(open(replied, "d2")).toBe(after);
  expect(open(opened, "d1", null)).toBeUndefined();
  expect(open(opened)).toBe(before);
  expect(open(wrote)).toBe(after);
});

it("filters by kind without hiding a thread whose project is unknown", () => {
  expect(matchesThreadKind("code", { isScratch: false })).toBe(true);
  expect(matchesThreadKind("code", { isScratch: true })).toBe(false);
  expect(matchesThreadKind("conversations", { isScratch: true })).toBe(true);
  expect(matchesThreadKind("conversations", {})).toBe(false);
  expect(matchesThreadKind("conversations", undefined)).toBe(true);
});

it("settles only idle threads and counts the ones that stay", () => {
  const base = {
    latestRun: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: null,
  };
  const row = (id: string, extra: object = {}) =>
    ({ ...base, id, ...extra }) as unknown as Parameters<typeof threadNeedsUser>[0] & {
      id: string;
    };
  const approval = row("approval", { hasPendingApprovals: true });
  const plan = planSettleAll(
    [row("idle"), approval, row("read-only")],
    (t) => t.id !== "read-only",
  );
  expect(threadNeedsUser(approval)).toBe(true);
  expect(plan.settle.map((t) => t.id)).toEqual(["idle"]);
  expect(plan.kept).toBe(2);
});

it("stops settling after an undo and skips threads that changed since the confirmation", async () => {
  const at = "2026-12-01T12:00:00Z";
  const row = (id: string, extra: object = {}) =>
    ({
      ...thread(id, at),
      archivedAt: null,
      pinnedAt: null,
      settledOverride: null,
      snoozedUntil: null,
      hasActionableProposedPlan: false,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      interactionMode: "default",
      runtime: null,
      ...extra,
    }) as unknown as Parameters<typeof settleAllInBatches>[0]["threads"][number];
  const names = ["a", "idle", "b", "wrote", "pinned", "gone", "c", "late"];
  const server = new Map(names.map((id) => [id, row(id)]));
  const settled: string[] = [];
  let undone = false;

  await settleAllInBatches({
    threads: [...server.values()],
    batchSize: 2,
    read: ({ id }) => server.get(id) ?? null,
    canSettle: () => true,
    isCancelled: () => undone,
    settle: async ({ id }) => {
      settled.push(id);
      if (id === "a") {
        server.set("wrote", row("wrote", { latestUserMessageAt: "2026-12-28T12:00:00Z" }));
        server.set("pinned", row("pinned", { pinnedAt: "2026-12-28T12:00:00Z" }));
        server.delete("gone");
      }
      if (id === "b") server.set("c", row("c", { hasPendingApprovals: true }));
      if (id === "late") undone = true;
    },
  });
  expect(settled).toEqual(["a", "idle", "b", "late"]);

  settled.length = 0;
  undone = false;
  await settleAllInBatches({
    threads: ["1", "2", "3", "4", "5"].map((id) => row(id)),
    batchSize: 2,
    read: (current) => current,
    canSettle: () => true,
    isCancelled: () => undone,
    settle: async ({ id }) => {
      settled.push(id);
      undone = id === "4";
    },
  });
  expect(settled).toEqual(["1", "2", "3", "4"]);
});

it("announces a new local day at midnight and stays quiet through the day", () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-28T15:00:00Z"));
  const notify = vi.fn();
  const unsubscribe = localDayTick.subscribe(notify);
  const first = localDayTick.getSnapshot();
  vi.advanceTimersByTime(11 * 3_600_000);
  expect(notify).not.toHaveBeenCalled();
  vi.advanceTimersByTime(3_600_000 + 1_000);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(localDayTick.getSnapshot()).not.toBe(first);
  unsubscribe();
  expect(vi.getTimerCount()).toBe(0);
});

describe("filterThreadsByKind", () => {
  const row = (id: string, projectId: string, extra: object = {}) =>
    ({
      ...thread(id, "2026-12-28T12:00:00Z"),
      projectId,
      archivedAt: null,
      settledOverride: null,
      lineage: { relationshipToParent: null },
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      runtime: null,
      ...extra,
    }) as unknown as Parameters<typeof filterThreadsByKind>[0]["threads"][number];
  const waits = { hasPendingApprovals: true };
  const filter = (
    threads: ReturnType<typeof row>[],
    input: Partial<Parameters<typeof filterThreadsByKind>[0]> = {},
  ) => {
    const result = filterThreadsByKind({
      stored: "conversations",
      enabled: true,
      threads,
      projectOf: ({ projectId }) => ({ isScratch: (projectId as string) === "scratch" }),
      openThreadKey: null,
      shownElsewhere: new Set(),
      ...input,
    });
    return { ...result, threads: result.threads.map(({ id }) => id as string) };
  };
  const mixed = [
    row("code", "p"),
    row("asks", "p", waits),
    row("settled-asks", "p", { ...waits, settledOverride: "settled" }),
    row("chat", "scratch"),
  ];

  it("counts what waits outside, and keeps the open thread", () => {
    expect(filter(mixed)).toEqual({
      filter: "conversations",
      threads: ["chat"],
      waitingOutside: 1,
    });
    expect(filter(mixed, { stored: "code", openThreadKey: keyOf("chat") }).threads).toHaveLength(4);
  });

  it("hides nothing while the choice is not on screen", () => {
    const everything = { filter: null, waitingOutside: 0 };
    expect(filter(mixed, { enabled: false })).toMatchObject(everything);
    expect(filter(mixed.slice(0, 3))).toMatchObject({ ...everything, threads: expect.any(Array) });
    expect(filter(mixed.slice(0, 3)).threads).toHaveLength(3);
    // The only conversation shows with the teammates, so the list has one kind.
    expect(filter(mixed, { shownElsewhere: new Set([keyOf("chat")]) })).toMatchObject(everything);
    expect(filter(mixed, { stored: "all" })).toMatchObject({ filter: "all", waitingOutside: 0 });
  });
});
