import { useAtomValue } from "@effect/atom-react";
import { type CentralJob, centralJobs, centralOpenJobs } from "@t3tools/client-runtime/central";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isPairWaiting, jobConversations } from "@t3tools/client-runtime/factory";
import {
  type MaestroCards,
  maestroCards,
  type MaestroState,
  type MaestroSummary,
  maestroSummary,
  maestroWaitingThreads,
} from "@t3tools/client-runtime/maestro";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import { isThreadWaitingForUser } from "@t3tools/client-runtime/state/teammates";
import { groupInOrder } from "@t3tools/client-runtime/teammate-canvas";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isMaestroJobOver } from "@t3tools/contracts/maestro";
import type { TeammateId } from "@t3tools/contracts/teammate";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { factoryStateAtom } from "./factoryAtoms";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

const NO_THREADS: ReadonlySet<ThreadId> = new Set();

const maestroSupportedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities.maestro ===
      true,
  ).pipe(Atom.withLabel("web-maestro-supported")),
);

const maestroStateAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): MaestroState | null =>
    get(maestroSupportedAtom(environmentId))
      ? AsyncResult.getOrElse(
          get(serverEnvironment.maestroLive({ environmentId, input: {} })),
          () => null,
        )
      : null,
  ).pipe(Atom.withLabel("web-maestro-state")),
);

/** Conversations where a plan or a question waits, for the teammates' state icons. */
export const maestroAskedThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const state = get(maestroStateAtom(environmentId));
    if (state === null) return NO_THREADS;
    const factory = get(factoryStateAtom(environmentId));
    if (factory === null) return maestroWaitingThreads(state);
    const threadOf = new Map(state.plans.map(({ id, threadId }) => [id, threadId]));
    return new Set([
      ...maestroWaitingThreads(state),
      ...factory.proposals.flatMap(({ status, threadId }) =>
        status === "pending" ? [threadId] : [],
      ),
      ...factory.pairs.flatMap((pair) =>
        isPairWaiting(pair) ? (threadOf.get(pair.planId) ?? []) : [],
      ),
    ]);
  }).pipe(
    Atom.withEquality(
      (left: ReadonlySet<ThreadId>, right: ReadonlySet<ThreadId>) =>
        left.size === right.size && [...left].every((id) => right.has(id)),
    ),
    Atom.withLabel("web-maestro-asked-threads"),
  ),
);

const sameJobThreads = (
  left: ReadonlyMap<TeammateId, ReadonlyArray<ThreadId>>,
  right: ReadonlyMap<TeammateId, ReadonlyArray<ThreadId>>,
) =>
  left.size === right.size &&
  [...left].every(([id, threads]) => arrayElementsEqual(threads, right.get(id) ?? []));
const NO_JOB_THREADS: ReadonlyMap<TeammateId, ReadonlyArray<ThreadId>> = new Map();

/** Conversations made for one job, by who works there, for the teammates' state icons. */
export const jobThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const conversations = jobConversations(get(factoryStateAtom(environmentId)));
    return conversations.length === 0
      ? NO_JOB_THREADS
      : new Map(
          [...groupInOrder(conversations, ({ teammateId }) => teammateId)].map(
            ([teammateId, own]) => [teammateId, own.map(({ threadId }) => threadId)],
          ),
        );
  }).pipe(Atom.withEquality(sameJobThreads), Atom.withLabel("web-job-threads")),
);

/** Threads of open jobs that a provider's own question or approval holds up. */
const waitingJobThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlySet<ThreadId> => {
    const isWaiting = (threadId: ThreadId) => {
      const shell = get(environmentThreadShells.quietThreadShellAtom({ environmentId, threadId }));
      return shell !== null && isThreadWaitingForUser(shell);
    };
    const held = jobConversations(get(factoryStateAtom(environmentId))).filter(({ threadId }) =>
      isWaiting(threadId),
    );
    const heldJobs = new Set<string>(held.map(({ id }) => id));
    const threads = (get(maestroStateAtom(environmentId))?.plans ?? []).flatMap((plan) =>
      plan.jobs.flatMap((job) =>
        job.threadId !== null &&
        !isMaestroJobOver(job) &&
        // A job for two has several conversations, and names only one of them.
        (heldJobs.has(job.requestId ?? "") || isWaiting(job.threadId))
          ? [job.threadId]
          : [],
      ),
    );
    return new Set([...threads, ...held.map(({ threadId }) => threadId)]);
  }).pipe(Atom.withLabel("web-maestro-waiting-jobs")),
);

const maestroSummaryAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): MaestroSummary | null => {
    const state = get(maestroStateAtom(environmentId));
    const waiting = get(waitingJobThreadsAtom(environmentId));
    return state === null ? null : maestroSummary(state, (threadId) => waiting.has(threadId));
  }).pipe(Atom.withLabel("web-maestro-summary")),
);

const maestroCardsAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = parseScopedThreadKey(key)!;
  return Atom.make((get): MaestroCards | null => {
    const state = get(maestroStateAtom(environmentId));
    if (state === null) return null;
    const cards = maestroCards(state, threadId);
    return cards.plans.length + cards.asks.length === 0 ? null : cards;
  }).pipe(
    Atom.withEquality(
      (left: MaestroCards | null, right: MaestroCards | null) =>
        left === right ||
        (left !== null &&
          right !== null &&
          arrayElementsEqual(left.plans, right.plans) &&
          arrayElementsEqual(left.asks, right.asks)),
    ),
    Atom.withLabel("web-maestro-cards"),
  );
});

const NO_STATE_ATOM = Atom.make((): null => null);

/** The Maestro's plans and questions that a conversation shows. Null without any. */
export function useMaestroCards(thread: ScopedThreadRef | null): MaestroCards | null {
  return useAtomValue(thread === null ? NO_STATE_ATOM : maestroCardsAtom(scopedThreadKey(thread)));
}

/** Null while it loads, and on a server that has no Maestro. */
export function useMaestroState(environmentId: EnvironmentId | null): MaestroState | null {
  return useAtomValue(environmentId === null ? NO_STATE_ATOM : maestroStateAtom(environmentId));
}

export function useMaestroSummary(environmentId: EnvironmentId): MaestroSummary | null {
  return useAtomValue(maestroSummaryAtom(environmentId));
}

export function useWaitingJobThreads(environmentId: EnvironmentId): ReadonlySet<ThreadId> {
  return useAtomValue(waitingJobThreadsAtom(environmentId));
}

/** An older server has no Maestro, and nothing of it shows. */
export function useMaestroSupported(environmentId: EnvironmentId): boolean {
  return useAtomValue(maestroSupportedAtom(environmentId));
}

const maestroEnvironmentsAtom = Atom.make(
  (get): ReadonlySet<EnvironmentId> =>
    new Set(
      [...get(environmentServerConfigsAtom)].flatMap(([id, config]) =>
        config.environment.capabilities.maestro === true ? [id] : [],
      ),
    ),
).pipe(Atom.withLabel("web-maestro-environments"));

const openJobsAtom = Atom.make((get): ReadonlyArray<CentralJob> =>
  [...get(maestroEnvironmentsAtom)].flatMap((environmentId) => {
    const state = get(maestroStateAtom(environmentId));
    if (state === null) return [];
    const waiting = get(waitingJobThreadsAtom(environmentId));
    return centralOpenJobs(
      centralJobs(state, (threadId) => waiting.has(threadId), get(factoryStateAtom(environmentId))),
    );
  }),
).pipe(Atom.withLabel("web-maestro-open-jobs"));

/** The jobs still on a board, of every connected environment. */
export const useOpenJobs = (): ReadonlyArray<CentralJob> => useAtomValue(openJobsAtom);

export const useMaestroEnvironmentIds = (): ReadonlySet<EnvironmentId> =>
  useAtomValue(maestroEnvironmentsAtom);
