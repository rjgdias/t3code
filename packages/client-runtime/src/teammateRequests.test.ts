import { expect, it } from "@effect/vitest";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";

import {
  foldTeammateRequests,
  teammateRequestGroups,
  teammateRequestState,
} from "./teammateRequests.ts";

const request = (id: string, over: object = {}) =>
  ({
    id,
    groupId: "group",
    originThreadId: "origin",
    status: "working",
    runs: [{ threadId: "main", runId: "run", started: true, ended: false }],
    answer: null,
    createdAt: `2026-12-01T00:00:0${id}.000Z`,
    ...over,
  }) as unknown as TeammateRequest;

it("folds changes over what it has, and starts over after a reconnect", () => {
  const ids = (requests: ReadonlyArray<TeammateRequest>) =>
    requests.map(({ id, status }) => `${id}:${status}`);
  const first = foldTeammateRequests([], {
    reset: true,
    requests: [request("2"), request("1")],
    removedIds: [],
  });
  expect(ids(first)).toEqual(["1:working", "2:working"]);
  const next = foldTeammateRequests(first, {
    reset: false,
    requests: [request("2", { status: "done" })],
    removedIds: [request("1").id],
  });
  expect(ids(next)).toEqual(["2:done"]);
  expect(
    ids(foldTeammateRequests(next, { reset: true, requests: [request("3")], removedIds: [] })),
  ).toEqual(["3:working"]);
});

it("tells waiting, stopping and an empty answer apart from the stored status", () => {
  const state = (over: object, connected = true, waiting = false) =>
    teammateRequestState(request("1", over), { connected, isWaitingForUser: () => waiting });
  expect(state({}, true, true)).toBe("approval");
  expect(state({ status: "queued" }, false)).toBe("reconnecting");
  expect(state({ status: "stopped" })).toBe("stopping");
  expect(state({ status: "stopped", runs: [] })).toBe("stopped");
  expect(state({ status: "done", answer: { text: " " } })).toBe("no-answer");
});

it("groups only the requests the open thread made", () => {
  const groups = teammateRequestGroups(
    [request("1"), request("2"), request("3", { originThreadId: null, groupId: "other" })],
    ThreadId.make("origin"),
  );
  expect(groups.map((group) => group.length)).toEqual([2]);
});
