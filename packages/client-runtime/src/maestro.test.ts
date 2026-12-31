import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAESTRO_PREFERENCES,
  type MaestroAsk,
  type MaestroJob,
  type MaestroPlan,
  type MaestroUpdate,
} from "@t3tools/contracts/maestro";

import {
  foldMaestro,
  maestroCards,
  maestroJobState,
  maestroSummary,
  maestroWaitingThreads,
  projectLead,
} from "./maestro.ts";
import type { TeammateEntry } from "./state/teammates.ts";

const job = (id: string, status: MaestroJob["status"], over: object = {}) =>
  ({
    id,
    status,
    after: [],
    requestId: `request-${id}`,
    threadId: `thread-${id}`,
    ...over,
  }) as unknown as MaestroJob;
const plan = (id: string, status: MaestroPlan["status"], jobs: ReadonlyArray<MaestroJob> = []) =>
  ({ id, status, jobs, threadId: "maestro", createdAt: id }) as unknown as MaestroPlan;
const ask = (id: string, over: object = {}) =>
  ({
    id,
    status: "open",
    threadId: "maestro",
    askerThreadId: `thread-${id}`,
    requestId: `request-${id}`,
    ...over,
  }) as unknown as MaestroAsk;
const update = (over: object): MaestroUpdate =>
  ({
    reset: false,
    preferences: DEFAULT_MAESTRO_PREFERENCES,
    plans: [],
    removedPlanIds: [],
    asks: [],
    decisions: [],
    ...over,
  }) as MaestroUpdate;

it("keeps the plans an update does not name, and starts over on a reset", () => {
  const first = foldMaestro(
    null,
    update({ reset: true, plans: [plan("2", "done"), plan("1", "done")] }),
  );
  const second = foldMaestro(
    first,
    update({ plans: [plan("3", "pending")], removedPlanIds: ["1"] }),
  );
  expect(second.plans.map(({ id }) => id)).toEqual(["2", "3"]);
  expect(second.plans[0]).toBe(first.plans[1]);
  expect(foldMaestro(second, update({ reset: true })).plans).toEqual([]);
});

it("counts what goes on, what waits for the user and what was decided", () => {
  const running = plan("1", "running", [
    job("a", "working"),
    job("b", "needs-you"),
    job("c", "waiting", { after: ["a"] }),
    job("d", "done"),
    job("e", "needs-you"),
    job("f", "working"),
  ]);
  const state = foldMaestro(
    null,
    update({
      reset: true,
      plans: [
        running,
        plan("2", "pending", [job("g", "waiting")]),
        plan("3", "stopped", [job("h", "stopped")]),
      ],
      asks: [ask("b"), ask("d", { status: "allowed" })],
      decisions: [{ id: "old" }, { id: "new" }],
    }),
  );
  // The provider asks something in f's conversation, which the plan cannot know.
  const summary = maestroSummary(state, (threadId) => threadId === "thread-f");
  expect(summary.active.map((one) => one.job.id)).toEqual(["a", "c"]);
  expect(
    summary.waiting.map((one) =>
      one.kind === "plan" ? one.plan.id : one.kind === "ask" ? `ask ${one.ask.id}` : one.job.id,
    ),
  ).toEqual(["2", "ask b", "e", "f"]);
  expect(summary.decisions.map(({ id }) => id)).toEqual(["new", "old"]);
  expect([...maestroWaitingThreads(state)]).toEqual(["maestro", "thread-b", "thread-e"]);

  expect(maestroCards(state, ThreadId.make("maestro")).plans).toHaveLength(3);
  const asker = maestroCards(state, ThreadId.make("thread-b"));
  expect([asker.plans.length, asker.asks.length]).toEqual([0, 1]);
});

it("says what a job that was not sent waits for", () => {
  const jobs = [job("a", "working"), job("b", "waiting", { after: ["a"] }), job("c", "waiting")];
  const states = (status: MaestroPlan["status"]) => {
    const one = plan("1", status, jobs);
    return one.jobs.map((each) => maestroJobState(one, each));
  };
  expect(states("pending")).toEqual(["working", "approval", "approval"]);
  expect(states("running")).toEqual(["working", "dependency", "queued"]);
});

it("finds one lead among the teammates of a project, never the Maestro", () => {
  const environmentId = EnvironmentId.make("here");
  const id = ProjectId.make("app");
  const entry = (name: string, over: object = {}) =>
    ({ environmentId, teammate: { id: name, projectId: id, ...over } }) as unknown as TeammateEntry;
  const entries = [
    entry("chief", { role: "maestro", leads: true }),
    entry("ana"),
    entry("bia", { leads: true }),
    entry("dora", { projectId: "shop", leads: true }),
  ];
  const { team, leadId } = projectLead(entries, { environmentId, id });
  expect(team.map(({ teammate }) => teammate.id)).toEqual(["ana", "bia"]);
  expect(leadId).toBe("bia");
  expect(projectLead([entry("ana")], { environmentId, id }).leadId).toBeNull();
});
