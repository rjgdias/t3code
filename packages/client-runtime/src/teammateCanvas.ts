import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isMaestro } from "@t3tools/contracts/maestro";
import type { TeammateId } from "@t3tools/contracts/teammate";
import {
  isTeammateRequestOpen,
  TEAMMATE_REQUEST_LINGER_MS,
  type TeammateRequest,
  type TeammateRequestId,
  type TeammateRequestPerson,
} from "@t3tools/contracts/teammateRequest";

import { arrayElementsEqual } from "./state/entities.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { sameData } from "./state/sameData.ts";
import { formatSubagentDisplayTitle } from "./state/subagentDisplay.ts";
import {
  isThreadWaitingForUser,
  resolveTeammateState,
  type TeammateEntry,
  type TeammateState,
} from "./state/teammates.ts";
import { resolveThreadListRowStatus } from "./state/threadStatus.ts";

/** More would hide the teammate they work for. Its detail says how many are left out. */
export const CANVAS_SUBAGENT_LIMIT = 6;

export interface CanvasTeammateCard {
  readonly kind: "teammate";
  readonly id: string;
  readonly teammateId: TeammateId;
  /** Null for a teammate that was deleted since the request. */
  readonly entryKey: string | null;
  readonly name: string;
  readonly face: string;
  readonly color: string;
  readonly state: TeammateState;
  /** Set when it belongs to another project than the canvas. */
  readonly projectTitle: string | null;
  /** Whether it is the environment's Maestro, or leads its project. */
  readonly crown: "maestro" | "lead" | null;
  /** The group it is drawn in, on the canvas of all projects. */
  readonly group: ProjectId | null;
  readonly moreSubagents: number;
}

export interface CanvasConversationCard {
  readonly kind: "conversation";
  readonly id: string;
  readonly threadId: ThreadId;
  /** Null when the conversation was deleted or is hidden here. */
  readonly title: string | null;
  readonly projectTitle: string | null;
}

export interface CanvasSubagentCard {
  readonly kind: "subagent";
  readonly id: string;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly state: TeammateState | "done";
  /** Who called it: the teammate, or another subagent, even one that is not drawn. */
  readonly callerName: string;
  readonly group: ProjectId | null;
}

export type CanvasCard = CanvasTeammateCard | CanvasConversationCard | CanvasSubagentCard;

export type CanvasLineState =
  | "waiting"
  | "failed"
  | "stopped"
  | "working"
  | "stopping"
  | "sending"
  | "queued"
  | "reconnecting"
  | "done";

/** The first one found among a line's requests is what the line shows: open ones before over ones. */
const LINE_PRIORITY: ReadonlyArray<CanvasLineState> = [
  "waiting",
  "working",
  "stopping",
  "sending",
  "queued",
  "reconnecting",
  "failed",
  "stopped",
  "done",
];

export interface CanvasLine {
  readonly kind: "request" | "subagent";
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly state: CanvasLineState;
  /** Those that need the person first, then the newest. Empty for a subagent. */
  readonly requestIds: ReadonlyArray<TeammateRequestId>;
  /** How many of them are not over between these two. */
  readonly openCount: number;
}

export interface CanvasGroup {
  readonly id: ProjectId;
  readonly title: string;
}

export interface TeammateCanvas {
  /** The projects of the canvas of all projects. Empty on the canvas of one. */
  readonly groups: ReadonlyArray<CanvasGroup>;
  /** In the order the keyboard goes through them. */
  readonly cards: ReadonlyArray<CanvasCard>;
  readonly lines: ReadonlyArray<CanvasLine>;
  /** Requests that wait for the person. One can wait on several lines, and a line can have several. */
  readonly waitingRequests: number;
  /** When the next thing that is over leaves the canvas. */
  readonly nextExpiryAt: number | null;
}

export const isCanvasLineOpen = ({ state }: Pick<CanvasLine, "state">) =>
  state !== "done" && state !== "stopped" && state !== "failed";

/** `Map.groupBy`, which Hermes does not have. */
export function groupInOrder<T, K>(
  values: ReadonlyArray<T>,
  keyOf: (value: T) => K,
): ReadonlyMap<K, ReadonlyArray<T>> {
  const groups = new Map<K, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group) group.push(value);
    else groups.set(key, [value]);
  }
  return groups;
}

const teammateCardId = (id: TeammateId) => `teammate:${id}`;

/** The id of a teammate's card, or null for the other cards, whose place is not kept. */
export const teammateIdOfCard = (cardId: string): string | null =>
  cardId.startsWith("teammate:") ? cardId.slice("teammate:".length) : null;

export const canvasProjectOf = ({ mainThread, teammate }: TeammateEntry): ProjectId =>
  mainThread?.projectId ?? teammate.projectId;

interface Leg {
  readonly from: TeammateRequestPerson | null;
  readonly to: TeammateRequestPerson;
  readonly state: CanvasLineState;
}

/** Who handed the request to whom, and where each handover stands. */
function requestLegs(
  request: TeammateRequest,
  input: {
    readonly connected: boolean;
    readonly isWaitingForUser: (threadId: ThreadId) => boolean;
  },
): ReadonlyArray<Leg> {
  const { runs, status, decision } = request;
  const legs = runs.map((run, index): Leg => {
    // Requests from before the sender was kept: the last other teammate that had the work.
    const from =
      run.from === undefined
        ? (runs.slice(0, index).findLast((one) => one.person.teammateId !== run.person.teammateId)
            ?.person ?? null)
        : run.from;
    const state: CanvasLineState = run.ended
      ? "done"
      : !input.connected
        ? "reconnecting"
        : status === "stopped"
          ? "stopping"
          : run.started
            ? input.isWaitingForUser(run.threadId)
              ? "waiting"
              : "working"
            : status === "sending" && run.runId === null
              ? "sending"
              : "queued";
    return { from, to: run.person, state };
  });
  if (legs.length === 0) {
    legs.push({
      from: null,
      to: request.person,
      state: status === "sending" ? (input.connected ? "sending" : "reconnecting") : "done",
    });
  }
  // A handover from no thread, such as a routine's, has no line that could show the state.
  const drawn = legs.filter(({ from }) => from !== null || request.originThreadId !== null);
  const marked =
    status === "needs-decision"
      ? (drawn.findLast(({ to }) => to.teammateId === decision?.person.teammateId) ?? drawn.at(-1))
      : status === "failed" || (status === "stopped" && isOver(request))
        ? drawn.at(-1)
        : undefined;
  const outcome =
    status === "needs-decision" ? "waiting" : status === "failed" ? "failed" : "stopped";
  return drawn.map((leg) => (leg === marked ? { ...leg, state: outcome } : leg));
}

const isOver = (request: TeammateRequest) =>
  !isTeammateRequestOpen(request) && request.runs.every((run) => run.ended);

export function buildTeammateCanvas(input: {
  /** Null draws the teammates of all projects, grouped by project. */
  readonly projectId: ProjectId | null;
  /** Every teammate of the environment: some of other projects take part in the requests. */
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly requests: ReadonlyArray<TeammateRequest>;
  readonly connected: boolean;
  readonly projectTitle: (projectId: ProjectId) => string | null;
  readonly threadShell: (threadId: ThreadId) => EnvironmentThreadShell | null;
  readonly subagentsOf: (threadId: ThreadId) => ReadonlyArray<EnvironmentThreadShell>;
  readonly nowMs: number;
}): TeammateCanvas {
  const { projectId, entries, connected, nowMs } = input;
  let nextExpiryAt: number | null = null;
  const lingers = (endedAt: string) => {
    const expiry = Date.parse(endedAt) + TEAMMATE_REQUEST_LINGER_MS;
    if (!(expiry > nowMs)) return false;
    nextExpiryAt = Math.min(nextExpiryAt ?? expiry, expiry);
    return true;
  };
  const foreignTitle = (id: ProjectId) => (id === projectId ? null : input.projectTitle(id));
  const groups = new Map<ProjectId, CanvasGroup>();
  // The Maestro works for all projects, whatever folder its own conversation has.
  const groupOf = (entry: TeammateEntry) => {
    if (projectId !== null || isMaestro(entry.teammate)) return null;
    const id = canvasProjectOf(entry);
    if (!groups.has(id)) groups.set(id, { id, title: input.projectTitle(id) ?? "" });
    return id;
  };

  const entryById = new Map(entries.map((entry) => [entry.teammate.id, entry]));
  const entryByThread = new Map(
    entries.flatMap((entry) =>
      [entry.teammate.mainThreadId, ...entry.teammate.teamThreadIds].map(
        (threadId) => [threadId, entry] as const,
      ),
    ),
  );
  const teammates = new Map<string, CanvasTeammateCard>();
  const conversations = new Map<string, CanvasConversationCard>();

  const addEntry = (entry: TeammateEntry) => {
    const id = teammateCardId(entry.teammate.id);
    if (!teammates.has(id)) {
      const { name, face, color } = entry.teammate;
      teammates.set(id, {
        kind: "teammate",
        id,
        teammateId: entry.teammate.id,
        entryKey: entry.key,
        name,
        face,
        color,
        state: entry.state,
        projectTitle:
          projectId === null || isMaestro(entry.teammate)
            ? null
            : foreignTitle(canvasProjectOf(entry)),
        crown: isMaestro(entry.teammate)
          ? "maestro"
          : entry.teammate.leads === true
            ? "lead"
            : null,
        group: groupOf(entry),
        moreSubagents: 0,
      });
    }
    return id;
  };
  const addPerson = (person: TeammateRequestPerson) => {
    const entry = entryById.get(person.teammateId);
    if (entry !== undefined) return addEntry(entry);
    const id = teammateCardId(person.teammateId);
    if (!teammates.has(id)) {
      const { teammateId, name, face, color } = person;
      teammates.set(id, {
        kind: "teammate",
        id,
        teammateId,
        entryKey: null,
        name,
        face,
        color,
        state: "idle",
        projectTitle: null,
        crown: null,
        group: null,
        moreSubagents: 0,
      });
    }
    return id;
  };
  const addOrigin = (threadId: ThreadId, target: string) => {
    const owner = entryByThread.get(threadId);
    // A teammate called from its own team keeps the conversation: a line needs two ends.
    if (owner !== undefined && teammateCardId(owner.teammate.id) !== target) return addEntry(owner);
    const id = `thread:${threadId}`;
    if (!conversations.has(id)) {
      const shell = input.threadShell(threadId);
      conversations.set(id, {
        kind: "conversation",
        id,
        threadId,
        title: shell?.title ?? null,
        projectTitle: shell === null ? null : foreignTitle(shell.projectId),
      });
    }
    return id;
  };

  if (projectId === null) {
    const rank = ({ teammate }: TeammateEntry) =>
      isMaestro(teammate) ? 0 : teammate.leads ? 1 : 2;
    const ranked = [...entries].sort((left, right) => rank(left) - rank(right));
    // Teammates of a project stay together, for the keyboard goes through them in this order.
    for (const team of groupInOrder(ranked, (entry) =>
      isMaestro(entry.teammate) ? null : canvasProjectOf(entry),
    ).values()) {
      for (const entry of team) addEntry(entry);
    }
  } else {
    for (const entry of entries) if (canvasProjectOf(entry) === projectId) addEntry(entry);
  }

  const isWaitingForUser = (threadId: ThreadId) => {
    const shell = input.threadShell(threadId);
    return shell !== null && isThreadWaitingForUser(shell);
  };
  const strongest = (states: ReadonlyArray<CanvasLineState>) =>
    LINE_PRIORITY.find((state) => states.includes(state)) ?? "done";
  const waitingRequests = new Set<TeammateRequestId>();
  const pairs = new Map<
    string,
    {
      readonly from: string;
      readonly to: string;
      readonly byRequest: Map<TeammateRequestId, CanvasLineState>;
    }
  >();
  for (const request of input.requests) {
    if (isOver(request) && !lingers(request.updatedAt)) continue;
    for (const leg of requestLegs(request, { connected, isWaitingForUser })) {
      const to = addPerson(leg.to);
      const from = leg.from === null ? addOrigin(request.originThreadId!, to) : addPerson(leg.from);
      if (from === to) continue;
      const id = `${from}>${to}`;
      const pair = pairs.get(id) ?? { from, to, byRequest: new Map() };
      pairs.set(id, pair);
      if (leg.state === "waiting") waitingRequests.add(request.id);
      pair.byRequest.set(
        request.id,
        strongest([leg.state, pair.byRequest.get(request.id) ?? "done"]),
      );
    }
  }
  const lines: CanvasLine[] = [...pairs].map(([id, { from, to, byRequest }]) => {
    const states = [...byRequest.values()];
    return {
      kind: "request",
      id,
      from,
      to,
      state: strongest(states),
      requestIds: [...byRequest]
        .reverse()
        .sort(([, left], [, right]) => LINE_PRIORITY.indexOf(left) - LINE_PRIORITY.indexOf(right))
        .map(([requestId]) => requestId),
      openCount: states.filter((state) => isCanvasLineOpen({ state })).length,
    };
  });

  const subagentsByOwner = new Map<string, CanvasSubagentCard[]>();
  for (const [ownerId, owner] of teammates) {
    const entry = entryById.get(owner.teammateId);
    if (entry === undefined) continue;
    const threads = [entry.teammate.mainThreadId, ...entry.openThreads.map(({ id }) => id)];
    const found = new Map<ThreadId, EnvironmentThreadShell>();
    for (const threadId of threads) {
      for (const shell of input.subagentsOf(threadId)) {
        if (!entryByThread.has(shell.id)) found.set(shell.id, shell);
      }
    }
    const shown = [...found.values()]
      .flatMap((shell) => {
        const state = resolveTeammateState([resolveThreadListRowStatus(shell)]);
        const active = state === "waiting" || state === "working" || state === "offline";
        const endedAt = shell.latestRun?.completedAt ?? shell.updatedAt;
        if (!active && !lingers(endedAt)) return [];
        const rank = state === "waiting" ? 0 : active ? 1 : 2;
        return [{ shell, state: state === "idle" ? ("done" as const) : state, rank }];
      })
      .sort(
        (left, right) =>
          left.rank - right.rank || right.shell.createdAt.localeCompare(left.shell.createdAt),
      );
    // The cut goes by urgency. What is left stays in the order it started, so no card trades places.
    const kept = shown
      .slice(0, CANVAS_SUBAGENT_LIMIT)
      .sort((left, right) => left.shell.createdAt.localeCompare(right.shell.createdAt));
    const keptIds = new Set(kept.map(({ shell }) => shell.id));
    for (const { shell, state } of kept) {
      const id = `subagent:${shell.id}`;
      const parentId = shell.lineage.parentThreadId;
      const from = parentId !== null && keptIds.has(parentId) ? `subagent:${parentId}` : ownerId;
      const caller = parentId === null ? undefined : found.get(parentId);
      const card: CanvasSubagentCard = {
        kind: "subagent",
        id,
        threadId: shell.id,
        title: formatSubagentDisplayTitle(shell.title),
        state,
        group: owner.group,
        callerName: caller === undefined ? owner.name : formatSubagentDisplayTitle(caller.title),
      };
      subagentsByOwner.set(ownerId, [...(subagentsByOwner.get(ownerId) ?? []), card]);
      lines.push({
        kind: "subagent",
        id: `${from}>${id}`,
        from,
        to: id,
        state:
          state === "limited"
            ? "failed"
            : state === "offline"
              ? "reconnecting"
              : state === "loading"
                ? "done"
                : state,
        requestIds: [],
        openCount: 0,
      });
    }
    if (shown.length > kept.length) {
      teammates.set(ownerId, { ...owner, moreSubagents: shown.length - kept.length });
    }
  }

  const cards: ReadonlyArray<CanvasCard> = [
    ...conversations.values(),
    ...[...teammates.values()].flatMap((card) => [card, ...(subagentsByOwner.get(card.id) ?? [])]),
  ];
  const order = new Map(cards.map(({ id }, index) => [id, index]));
  lines.sort(
    (left, right) =>
      order.get(left.from)! - order.get(right.from)! || order.get(left.to)! - order.get(right.to)!,
  );
  return {
    groups: [...groups.values()],
    cards,
    lines,
    waitingRequests: waitingRequests.size,
    nextExpiryAt,
  };
}

/** Only what is going on: open lines and the cards at their ends. */
export function activeTeammateCanvas(canvas: TeammateCanvas): TeammateCanvas {
  const lines = canvas.lines.filter(isCanvasLineOpen);
  const kept = new Set(lines.flatMap(({ from, to }) => [from, to]));
  return { ...canvas, lines, cards: canvas.cards.filter(({ id }) => kept.has(id)) };
}

const reuseEqual = <T extends { readonly id: string }>(
  previous: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
): ReadonlyArray<T> => {
  const byId = new Map(previous.map((one) => [one.id, one]));
  const kept = next.map((one) => {
    const before = byId.get(one.id);
    return before !== undefined && sameData(before, one) ? before : one;
  });
  return arrayElementsEqual(previous, kept) ? previous : kept;
};

/** Gives back every card and line that did not change, so only the others are drawn again. */
export function keepCanvasIdentity(
  previous: TeammateCanvas | null,
  next: TeammateCanvas,
): TeammateCanvas {
  if (previous === null) return next;
  const cards = reuseEqual(previous.cards, next.cards);
  const lines = reuseEqual(previous.lines, next.lines);
  const groups = reuseEqual(previous.groups, next.groups);
  return cards === previous.cards &&
    lines === previous.lines &&
    groups === previous.groups &&
    next.waitingRequests === previous.waitingRequests &&
    next.nextExpiryAt === previous.nextExpiryAt
    ? previous
    : { ...next, cards, lines, groups };
}
