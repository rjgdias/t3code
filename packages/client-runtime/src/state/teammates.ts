import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Teammate, TeammateListResult } from "@t3tools/contracts/teammate";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { arrayElementsEqual, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { sameData } from "./sameData.ts";
import { nextSnoozeWakeAfter } from "./threadListLayout.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { resolveThreadListRowStatus, type ThreadListStatus } from "./threadStatus.ts";

/** `waiting` means a person has to act. A thread waiting on other work counts as `working`. */
export type TeammateState =
  | "waiting"
  | "working"
  | "failed"
  | "limited"
  | "offline"
  | "loading"
  | "idle";

const STATE_OF_STATUS: Record<ThreadListStatus, TeammateState> = {
  approval: "waiting",
  input: "waiting",
  action: "waiting",
  request: "waiting",
  preparing: "working",
  working: "working",
  waiting: "working",
  failed: "failed",
  limited: "limited",
  connecting: "offline",
  reconnecting: "offline",
  offline: "offline",
  ready: "idle",
};

const STATE_PRIORITY: ReadonlyArray<TeammateState> = [
  "waiting",
  "working",
  "failed",
  "limited",
  "offline",
];

/** What one teammate shows for its main thread and the open threads of its team together. */
export function resolveTeammateState(statuses: ReadonlyArray<ThreadListStatus>): TeammateState {
  const states = new Set(statuses.map((status) => STATE_OF_STATUS[status]));
  return STATE_PRIORITY.find((state) => states.has(state)) ?? "idle";
}

export interface TeammateEntry {
  /** Unique across environments. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly teammate: Teammate;
  /** Null until the environment's threads load, and after the user deleted the thread. */
  readonly mainThread: EnvironmentThreadShell | null;
  /** The team's threads that are neither archived, settled nor snoozed, newest first. */
  readonly openThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly state: TeammateState;
  /** False when `state` is only the last one known. */
  readonly connected: boolean;
}

export const teammateKey = (environmentId: EnvironmentId, id: Teammate["id"]) =>
  `${environmentId}:${id}`;

const isOpenThread = (thread: EnvironmentThreadShell, now: string) =>
  thread.archivedAt === null &&
  thread.settledOverride !== "settled" &&
  !effectiveSnoozed(thread, { now });

function sameEntry(left: TeammateEntry, right: TeammateEntry) {
  return (
    left.key === right.key &&
    left.state === right.state &&
    left.connected === right.connected &&
    left.mainThread === right.mainThread &&
    arrayElementsEqual(left.openThreads, right.openThreads) &&
    sameData(left.teammate, right.teammate)
  );
}

export function teammateEntry(input: {
  readonly environmentId: EnvironmentId;
  readonly teammate: Teammate;
  readonly threadShell: (threadId: ThreadId) => EnvironmentThreadShell | null;
  /** Whether "nothing running" can be told from threads that are out of date or not there yet. */
  readonly threads: "current" | "loading" | "offline";
  readonly now: string;
}): TeammateEntry {
  const { environmentId, teammate, threadShell, now } = input;
  const mainThread = threadShell(teammate.mainThreadId);
  const openThreads = teammate.teamThreadIds.flatMap((threadId) => {
    const thread = threadShell(threadId);
    return thread !== null && isOpenThread(thread, now) ? [thread] : [];
  });
  const state = resolveTeammateState(
    [...(mainThread === null ? [] : [mainThread]), ...openThreads].map(resolveThreadListRowStatus),
  );
  return {
    key: teammateKey(environmentId, teammate.id),
    environmentId,
    teammate,
    mainThread,
    openThreads,
    state: state === "idle" && input.threads !== "current" ? input.threads : state,
    connected: input.threads !== "offline",
  };
}

/** The threads the sidebar shows under a teammate, so its thread lists leave them out. */
export function teammateThreadKeys(entries: ReadonlyArray<TeammateEntry>): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const { environmentId, teammate, openThreads } of entries) {
    if (teammate.hidden) continue;
    keys.add(threadKey({ environmentId, threadId: teammate.mainThreadId }));
    for (const thread of openThreads) keys.add(threadKey({ environmentId, threadId: thread.id }));
  }
  return keys;
}

/**
 * Which rows a list shows before the rest: the open one, then those waiting for the user, then the
 * first others. It keeps the list's order and never returns more than `limit` rows.
 */
export function limitTeammateRows<T>(
  rows: ReadonlyArray<T>,
  options: {
    readonly limit: number;
    readonly isOpen: (row: T) => boolean;
    readonly isWaiting: (row: T) => boolean;
  },
): ReadonlyArray<T> {
  if (rows.length <= options.limit) return rows;
  const open = rows.filter(options.isOpen);
  const waiting = rows.filter((row) => !options.isOpen(row) && options.isWaiting(row));
  const shown = new Set([...open, ...waiting].slice(0, options.limit));
  for (const row of rows) {
    if (shown.size >= options.limit) break;
    shown.add(row);
  }
  return rows.filter((row) => shown.has(row));
}

/** The thread to open next among those waiting for the user, going around from the open one. */
export function nextWaitingThread(
  entries: ReadonlyArray<TeammateEntry>,
  isOpen: (thread: EnvironmentThreadShell) => boolean,
): EnvironmentThreadShell | null {
  const threads = entries.flatMap(({ mainThread, openThreads }) => [
    ...(mainThread === null ? [] : [mainThread]),
    ...openThreads,
  ]);
  const openIndex = threads.findIndex(isOpen);
  return (
    [...threads.slice(openIndex + 1), ...threads.slice(0, openIndex + 1)].find(
      (thread) => resolveTeammateState([resolveThreadListRowStatus(thread)]) === "waiting",
    ) ?? null
  );
}

/** A team the user opened, or one they closed and the thread of it that was open at that time. */
export type TeamChoice = "open" | { readonly closedOver: string | null };

/** A closed team opens again when another of its threads opens, which no other list shows. */
export function isTeamExpanded(
  choice: TeamChoice | undefined,
  /** Key of the open thread, when it is one of this team. */
  openThreadKey: string | null,
): boolean {
  if (choice === "open") return true;
  return openThreadKey !== null && openThreadKey !== choice?.closedOver;
}

/** Forgets which thread a team was closed over once the user leaves it, so coming back opens it. */
export function teamChoicesAfterRoute(
  choices: Readonly<Record<string, TeamChoice>>,
  routeThreadKey: string | null,
): Readonly<Record<string, TeamChoice>> {
  const isLeft = (choice: TeamChoice) =>
    choice !== "open" && choice.closedOver !== null && choice.closedOver !== routeThreadKey;
  if (!Object.values(choices).some(isLeft)) return choices;
  return Object.fromEntries(
    Object.entries(choices).map(([key, choice]) => [
      key,
      isLeft(choice) ? { closedOver: null } : choice,
    ]),
  );
}

const MAX_TIMER_MS = 2_147_483_647;

export function createTeammateAtoms(input: {
  /** Enabled environments whose server keeps teammates. */
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly listAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<TeammateListResult, unknown>>;
  readonly connectionPhaseAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentThreadShell["connectionPhase"]>;
  readonly hasThreadsAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  readonly quietThreadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  /** Threads a tag filter hides, which must not come back under a teammate. */
  readonly hiddenThreadKeysAtom: Atom.Atom<ReadonlySet<string>>;
}) {
  /** Oldest first, environment by environment, so a row never moves when its state changes. */
  const teammatesAtom = Atom.make((get): ReadonlyArray<TeammateEntry> => {
    // oxlint-disable-next-line effecttsgo/global-date -- A pure atom has no `Clock`.
    const nowMs = Date.now();
    const now = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const hidden = get(input.hiddenThreadKeysAtom);
    const threads: EnvironmentThreadShell[] = [];
    const entries = get(input.environmentIdsAtom).flatMap((environmentId) =>
      [
        ...AsyncResult.getOrElse(get(input.listAtom(environmentId)), (): TeammateListResult => ({
          teammates: [],
        })).teammates,
      ]
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
        .map((teammate) =>
          teammateEntry({
            environmentId,
            teammate,
            threads:
              get(input.connectionPhaseAtom(environmentId)) !== "connected"
                ? "offline"
                : get(input.hasThreadsAtom(environmentId))
                  ? "current"
                  : "loading",
            now,
            threadShell: (threadId) => {
              const ref = { environmentId, threadId };
              const thread = hidden.has(threadKey(ref))
                ? null
                : get(input.quietThreadShellAtom(ref));
              if (thread !== null) threads.push(thread);
              return thread;
            },
          }),
        ),
    );
    // No thread changes when a snooze ends, so the team would not take its thread back.
    const wakeAt = nextSnoozeWakeAfter(threads, nowMs);
    if (wakeAt !== null) {
      // oxlint-disable-next-line effecttsgo/global-timers -- An atom refreshes itself outside any fiber.
      const timer = setTimeout(() => get.refreshSelf(), Math.min(wakeAt - nowMs, MAX_TIMER_MS));
      get.addFinalizer(() => clearTimeout(timer));
    }
    return entries;
  }).pipe(
    Atom.withEquality(
      (left: ReadonlyArray<TeammateEntry>, right: ReadonlyArray<TeammateEntry>) =>
        left.length === right.length &&
        left.every((entry, index) => sameEntry(entry, right[index]!)),
    ),
    Atom.withLabel("environment-teammates"),
  );

  const teammateThreadKeysAtom = Atom.make((get) => teammateThreadKeys(get(teammatesAtom))).pipe(
    Atom.withEquality(
      (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
        left.size === right.size && [...left].every((key) => right.has(key)),
    ),
    Atom.withLabel("environment-teammate-thread-keys"),
  );

  return { teammatesAtom, teammateThreadKeysAtom };
}
