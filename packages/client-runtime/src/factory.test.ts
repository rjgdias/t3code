import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { FactoryUpdate } from "@t3tools/contracts/factory";
import type { TeamProposal } from "@t3tools/contracts/teamProposal";
import type { Teammate } from "@t3tools/contracts/teammate";
import * as DateTime from "effect/DateTime";

import { foldFactory, missingPairRoles, projectQueues } from "./factory.ts";
import { changedExcerpts, changedSince } from "./teamProposal.ts";

const NOW = Date.UTC(2026, 11, 31, 12);
const hoursAgo = (hours: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(NOW - hours * 3_600_000));
const update = (parts: object): FactoryUpdate =>
  ({
    reset: false,
    proposals: [],
    pairs: [],
    configs: [],
    changes: [],
    batches: [],
    deliveries: [],
    removedIds: [],
    ...parts,
  }) as unknown as FactoryUpdate;
const change = (id: string, status: string, projectId = "app") => ({
  id,
  projectId,
  status,
  createdAt: `2026-12-31T0${id.length}:00:00.000Z-${id}`,
});

it("keeps what did not change, and shows the batch in its own order before the queue", () => {
  const first = foldFactory(
    null,
    update({
      reset: true,
      configs: [
        { projectId: "app", enabled: true },
        { projectId: "old", enabled: false },
      ],
      changes: [
        change("a", "queued"),
        change("b", "in-batch"),
        change("c", "in-batch"),
        change("d", "delivered"),
        change("e", "queued", "other"),
      ],
      batches: [
        { id: "over", projectId: "app", status: "closed", changeIds: ["a"], createdAt: "1" },
        { id: "now", projectId: "app", status: "checking", changeIds: ["c", "b"], createdAt: "0" },
      ],
      deliveries: [
        { id: "1", projectId: "app", deliveredAt: hoursAgo(30) },
        { id: "2", projectId: "app", deliveredAt: hoursAgo(20) },
        { id: "3", projectId: "app", deliveredAt: hoursAgo(1) },
      ],
    }),
  );
  const next = foldFactory(
    first,
    update({ removedIds: ["config:old", "e"], changes: [change("a", "returned")] }),
  );
  expect(next.deliveries).toBe(first.deliveries);
  expect(projectQueues(first, NOW).map(({ projectId }) => projectId)).toEqual([
    "app",
    "old",
    "other",
  ]);
  const [queue, ...others] = projectQueues(next, NOW);
  expect(others).toEqual([]);
  expect(queue!.batch?.id).toBe("now");
  expect(queue!.changes.map(({ id, status }) => [id, status])).toEqual([
    ["c", "in-batch"],
    ["b", "in-batch"],
    ["a", "returned"],
  ]);
  expect(queue!.delivered.map(({ id }) => id)).toEqual(["3", "2"]);
});

const teammate = (id: string, over: object = {}) =>
  ({ id, name: id, projectId: "app", updatedAt: "1", ...over }) as unknown as Teammate;

it("counts only the project's own people for a job for two", () => {
  const entries = [
    teammate("p", { role: "programmer" }),
    teammate("r", { role: "reviewer" }),
    teammate("q", { role: "programmer-2", projectId: "other" }),
  ].map((one) => ({ teammate: one }));
  expect(missingPairRoles(entries, ProjectId.make("app"))).toEqual(["programmer-2", "reviewer-2"]);
});

it("names whoever changed after a proposal was made, and nobody else", () => {
  const person = (teammateId: string) => ({ teammateId, name: teammateId });
  const proposal = {
    projectId: "app",
    items: [
      { kind: "edit", person: person("ana"), seenUpdatedAt: "1" },
      { kind: "edit", person: person("bia"), seenUpdatedAt: "1" },
      { kind: "remove", person: person("gone"), seenUpdatedAt: "1" },
      { kind: "create", teammateId: "new", role: "docs" },
      { kind: "set_lead", before: person("ana"), after: person("bia") },
    ],
  } as unknown as TeamProposal;
  const team = [teammate("ana", { leads: true }), teammate("bia")];
  expect(changedSince(proposal, [...team, teammate("gone")])).toEqual([]);
  expect(
    changedSince(proposal, [
      teammate("ana", { leads: false }),
      teammate("bia", { leads: true, updatedAt: "2" }),
      teammate("rui", { role: "docs" }),
      teammate("else", { role: "docs", projectId: "other" }),
    ]),
  ).toEqual(["bia", "gone", "rui"]);
});

it("starts long texts where they part, and leaves short ones whole", () => {
  const same = "word ".repeat(40);
  const [before, after] = changedExcerpts(`${same}old end`, `${same}new end`);
  expect(before).toMatch(/^…(word )+old end$/);
  expect(after).toBe(before.replace("old", "new"));
  expect(before.length).toBeLessThan(60);
  expect(changedExcerpts("a", "a b")).toEqual(["a", "a b"]);
});
