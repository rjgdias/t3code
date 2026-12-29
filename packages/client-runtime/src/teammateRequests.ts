import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  TeammateRequest,
  TeammateRequestListResult,
} from "@t3tools/contracts/teammateRequest";

const NO_REQUESTS: ReadonlyArray<TeammateRequest> = [];

/** The server sends every request once, then only what changed. */
export function foldTeammateRequests(
  current: ReadonlyArray<TeammateRequest>,
  change: TeammateRequestListResult,
): ReadonlyArray<TeammateRequest> {
  const byId = new Map((change.reset ? NO_REQUESTS : current).map((entry) => [entry.id, entry]));
  for (const id of change.removedIds) byId.delete(id);
  for (const request of change.requests) byId.set(request.id, request);
  return [...byId.values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export type TeammateRequestState =
  | "sending"
  | "queued"
  | "working"
  | "approval"
  | "decision"
  | "done"
  | "no-answer"
  | "failed"
  | "stopping"
  | "stopped"
  | "reconnecting";

/** What a request shows. Everything but the connection and the approval comes from the server. */
export function teammateRequestState(
  request: TeammateRequest,
  input: {
    readonly connected: boolean;
    readonly isWaitingForUser: (threadId: ThreadId) => boolean;
  },
): TeammateRequestState {
  const running = request.runs.filter((run) => run.runId !== null && !run.ended);
  switch (request.status) {
    case "done":
      return request.answer === null || request.answer.text.trim() === "" ? "no-answer" : "done";
    case "failed":
      return "failed";
    case "stopped":
      if (running.length === 0) return "stopped";
      return input.connected ? "stopping" : "reconnecting";
    case "needs-decision":
      return "decision";
    default:
      if (!input.connected) return "reconnecting";
      return running.some(({ started, threadId }) => started && input.isWaitingForUser(threadId))
        ? "approval"
        : request.status;
  }
}

/** The requests a thread made, those of one message together, oldest first. A plan shows its own. */
export function teammateRequestGroups(
  requests: ReadonlyArray<TeammateRequest>,
  originThreadId: ThreadId | null,
): ReadonlyArray<ReadonlyArray<TeammateRequest>> {
  const groups = new Map<string, TeammateRequest[]>();
  for (const request of requests) {
    if (originThreadId === null || request.originThreadId !== originThreadId) continue;
    if (request.planId !== undefined) continue;
    const group = groups.get(request.groupId);
    if (group) group.push(request);
    else groups.set(request.groupId, [request]);
  }
  return [...groups.values()];
}
