import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { adjacentGroupMembers } from "./threadGroups.ts";
import { resolveThreadActivityTimestamp } from "./threadSort.ts";
import {
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";

export type ThreadDateSection = "today" | "yesterday" | "older";
export const THREAD_DATE_SECTIONS = ["today", "yesterday", "older"] as const;

type DatedThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "group" | "latestUserMessageAt" | "latestRun" | "updatedAt"
>;

const NEEDS_USER: ReadonlySet<ThreadListStatus> = new Set([
  "approval",
  "input",
  "action",
  "request",
  "failed",
  "limited",
]);

/** The thread waits on a person, so no closed section, group or filter may hide it silently. */
export function threadNeedsUser(thread: ThreadListRowStatusInput): boolean {
  return NEEDS_USER.has(resolveThreadListRowStatus(thread));
}

/** The local midnights that bound Today and Yesterday, which are not 24 hours apart when clocks change. */
export function localDayBounds(nowMs: number): { today: number; yesterday: number } {
  // oxlint-disable-next-line effecttsgo/global-date -- The sections follow the device's calendar and time zone.
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  // oxlint-disable-next-line effecttsgo/global-date -- The sections follow the device's calendar and time zone.
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  // A zone can start its day at 01:00, and setDate would carry that hour back.
  yesterday.setHours(0, 0, 0, 0);
  return { today: today.getTime(), yesterday: yesterday.getTime() };
}

const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * Active threads by the calendar day of the activity time their rows show, newest first. A group
 * lists whole, at its newest member's place. `placeAt` overrides a thread's time.
 */
export function sectionThreadsByDate<T extends DatedThread>(input: {
  readonly threads: readonly T[];
  readonly nowMs: number;
  readonly placeAt?: ((threadKey: string) => number | undefined) | undefined;
}): Record<ThreadDateSection, readonly T[]> {
  const bounds = localDayBounds(input.nowMs);
  const timed = input.threads.map((thread) => {
    const at =
      input.placeAt?.(keyOf(thread)) ?? Date.parse(resolveThreadActivityTimestamp(thread) ?? "");
    return { thread, at: Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at };
  });
  timed.sort(
    (left, right) =>
      // Infinity minus itself is NaN, which would leave undated threads unsorted.
      (left.at === right.at ? 0 : right.at - left.at) ||
      left.thread.id.localeCompare(right.thread.id) ||
      left.thread.environmentId.localeCompare(right.thread.environmentId),
  );
  const timeOf = new Map(timed.map(({ thread, at }) => [thread, at]));
  const sections: Record<ThreadDateSection, T[]> = { today: [], yesterday: [], older: [] };
  let groupId: string | undefined;
  let section: ThreadDateSection = "older";
  for (const thread of adjacentGroupMembers(timed.map((entry) => entry.thread))) {
    // The first member of a group is its newest, and the rest follow it.
    if (!thread.group || thread.group.id !== groupId) {
      const at = timeOf.get(thread)!;
      // A server clock ahead of this one can date a thread tomorrow; it still belongs to today.
      section = at >= bounds.today ? "today" : at >= bounds.yesterday ? "yesterday" : "older";
    }
    groupId = thread.group?.id;
    sections[section].push(thread);
  }
  return sections;
}

type HeldThread = DatedThread & Pick<EnvironmentThreadShell, "latestUserAuthoredMessageAt">;

/**
 * Keeps the open thread where it was when it opened, so an agent's reply does not move the row
 * under the pointer. It moves when the user leaves it or writes in it, when it leaves the dated
 * sections (work, pin, snooze, settle), and when the day changes.
 */
export function createOpenThreadHold() {
  let held: { key: string; day: string; userMessageAt: string | null; at: number } | null = null;
  return (input: {
    readonly threads: readonly HeldThread[];
    readonly openKey: string | null;
    readonly day: string;
  }): ((threadKey: string) => number | undefined) => {
    const open =
      input.openKey === null
        ? undefined
        : input.threads.find((thread) => keyOf(thread) === input.openKey);
    if (open === undefined || input.openKey === null) {
      held = null;
      return () => undefined;
    }
    const userMessageAt = open.latestUserAuthoredMessageAt ?? open.latestUserMessageAt ?? null;
    if (
      held?.key !== input.openKey ||
      held.day !== input.day ||
      held.userMessageAt !== userMessageAt
    ) {
      const at = Date.parse(resolveThreadActivityTimestamp(open) ?? "");
      held = { key: input.openKey, day: input.day, userMessageAt, at };
    }
    const { key, at } = held;
    return (threadKey) => (threadKey === key && !Number.isNaN(at) ? at : undefined);
  };
}

export type ThreadKindFilter = "all" | "code" | "conversations";

/** Code lists threads in a project; Conversations lists the rest. An unknown project is never hidden. */
export function matchesThreadKind(
  filter: ThreadKindFilter,
  project: { readonly isScratch?: boolean | undefined } | null | undefined,
): boolean {
  if (filter === "all" || project == null) return true;
  return (project.isScratch === true) === (filter === "conversations");
}

type KindThread = ThreadListRowStatusInput &
  Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "projectId" | "archivedAt" | "settledOverride" | "lineage"
  >;

/**
 * What the kind filter leaves in the list, and what waits for the user outside it. The filter is
 * offered only while the list has both kinds. Otherwise a stored choice waits: it would hide threads
 * with nothing on screen to say so.
 */
export function filterThreadsByKind<T extends KindThread>(input: {
  readonly stored: ThreadKindFilter;
  /** False where the list keeps every thread, such as in a search or a chosen project. */
  readonly enabled: boolean;
  readonly threads: readonly T[];
  readonly projectOf: (
    thread: T,
  ) => { readonly isScratch?: boolean | undefined } | null | undefined;
  readonly openThreadKey: string | null;
  /** Threads that show elsewhere, so they are not missing from the list. */
  readonly shownElsewhere: ReadonlySet<string>;
}): {
  /** Null while there is nothing to choose between. */
  readonly filter: ThreadKindFilter | null;
  readonly threads: readonly T[];
  readonly waitingOutside: number;
} {
  const everything = { filter: null, threads: input.threads, waitingOutside: 0 };
  if (!input.enabled) return everything;
  const isListed = (thread: T) =>
    thread.archivedAt === null &&
    thread.lineage.relationshipToParent === null &&
    !input.shownElsewhere.has(keyOf(thread));
  const kinds = new Set<boolean>();
  for (const thread of input.threads) {
    const project = input.projectOf(thread);
    if (project != null && isListed(thread)) kinds.add(project.isScratch === true);
    if (kinds.size === 2) break;
  }
  if (kinds.size < 2) return everything;
  if (input.stored === "all") return { ...everything, filter: "all" };
  const threads: T[] = [];
  let waitingOutside = 0;
  for (const thread of input.threads) {
    // The open thread stays listed, so a filter never takes the user's place away.
    if (
      matchesThreadKind(input.stored, input.projectOf(thread)) ||
      keyOf(thread) === input.openThreadKey
    ) {
      threads.push(thread);
    } else if (
      isListed(thread) &&
      thread.settledOverride !== "settled" &&
      threadNeedsUser(thread)
    ) {
      waitingOutside += 1;
    }
  }
  return { filter: input.stored, threads, waitingOutside };
}

/** Which threads Settle all settles: those that neither work nor wait on a person. */
export function planSettleAll<T extends ThreadListRowStatusInput>(
  threads: readonly T[],
  canSettle: (thread: T) => boolean,
): { readonly settle: readonly T[]; readonly kept: number } {
  const settle = threads.filter((thread) => {
    const status = resolveThreadListRowStatus(thread);
    return status === "ready" && canSettle(thread);
  });
  return { settle, kept: threads.length - settle.length };
}

type SettleAllThread = ThreadListRowStatusInput &
  DatedThread &
  Pick<EnvironmentThreadShell, "archivedAt" | "pinnedAt" | "settledOverride" | "snoozedUntil">;

/** The user or the agent touched the thread after the user confirmed, so it is no longer old. */
const isUnchanged = (confirmed: SettleAllThread, current: SettleAllThread) =>
  current.archivedAt === confirmed.archivedAt &&
  current.pinnedAt === confirmed.pinnedAt &&
  current.settledOverride === confirmed.settledOverride &&
  current.snoozedUntil === confirmed.snoozedUntil &&
  resolveThreadActivityTimestamp(current) === resolveThreadActivityTimestamp(confirmed);

/**
 * Settles in batches, so one confirmation never floods a server. A batch reads its threads again
 * just before it starts, and none starts once `isCancelled`.
 */
export async function settleAllInBatches<T extends SettleAllThread>(input: {
  readonly threads: readonly T[];
  readonly batchSize: number;
  readonly read: (thread: T) => T | null;
  readonly canSettle: (thread: T) => boolean;
  readonly settle: (thread: T) => Promise<void>;
  readonly isCancelled: () => boolean;
}): Promise<void> {
  for (let index = 0; index < input.threads.length; index += input.batchSize) {
    if (input.isCancelled()) return;
    const current = input.threads.slice(index, index + input.batchSize).flatMap((confirmed) => {
      const thread = input.read(confirmed);
      return thread !== null && isUnchanged(confirmed, thread) ? [thread] : [];
    });
    await Promise.all(planSettleAll(current, input.canSettle).settle.map(input.settle));
  }
}
