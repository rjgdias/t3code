import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  awaitsTeammates,
  createTeammateAtoms,
  rememberTeammateThreads,
  type RememberedTeammateThreads,
  type TeammateEntry,
} from "@t3tools/client-runtime/state/teammates";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isMaestro } from "@t3tools/contracts/maestro";
import type { TeammateStorageProblem } from "@t3tools/contracts/teammate";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";
import { useMessages } from "gt-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";

import { environmentCatalog } from "../connection/catalog";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { jobThreadsAtom, maestroAskedThreadsAtom } from "./maestro";
import { environmentPresentations } from "./presentation";
import { useEnvironmentQuery } from "./query";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import { environmentShell } from "./shell";
import { environmentThreadShells } from "./threads";

// An older server has no such method, and would answer the subscription with an error.
const teammateEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const configs = get(environmentServerConfigsAtom);
  return [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].filter(
    (id) => configs.get(id)?.environment.capabilities.teammates === true,
  );
}).pipe(
  Atom.withEquality(
    (left: ReadonlyArray<EnvironmentId>, right: ReadonlyArray<EnvironmentId>) =>
      left.join("\n") === right.join("\n"),
  ),
  Atom.withLabel("web-teammate-environment-ids"),
);

export const teammateListAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.teammatesLive({ environmentId, input: {} });

const REMEMBERED_THREADS_KEY = "t3code:teammate-threads:v1";
const RememberedThreads = Schema.Record(
  Schema.String,
  Schema.Struct({ main: Schema.Array(ThreadId), team: Schema.Array(ThreadId) }),
);
const NOTHING_REMEMBERED: typeof RememberedThreads.Type = {};

// Threads come from a cache before the teammates do, and would show in the lists until then.
const rememberedThreadsAtom = Atom.make(() =>
  readLocalStorageValue(REMEMBERED_THREADS_KEY, NOTHING_REMEMBERED, RememberedThreads),
).pipe(Atom.keepAlive, Atom.withLabel("web-remembered-teammate-threads"));

const awaitedThreadsAtom = Atom.make((get) => {
  const remembered = get(rememberedThreadsAtom);
  const configs = get(environmentServerConfigsAtom);
  const listed = new Set(get(teammateEnvironmentIdsAtom));
  return [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].flatMap(
    (environmentId) => {
      const threads = remembered[environmentId];
      const config = configs.get(environmentId);
      return threads !== undefined &&
        awaitsTeammates({
          supported: config && config.environment.capabilities.teammates === true,
          phase: get(environmentPresentations.connectionPhaseAtom(environmentId)),
          list: listed.has(environmentId) ? get(teammateListAtom(environmentId)) : null,
        })
        ? [{ environmentId, ...threads }]
        : [];
    },
  );
}).pipe(Atom.withLabel("web-awaited-teammate-threads"));

const { teammatesAtom, teammateThreadKeysAtom, teammateMainThreadKeysAtom } = createTeammateAtoms({
  environmentIdsAtom: teammateEnvironmentIdsAtom,
  listAtom: teammateListAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  hasThreadsAtom: environmentShell.hasSnapshotAtom,
  quietThreadShellAtom: environmentThreadShells.quietThreadShellAtom,
  askedThreadsAtom: maestroAskedThreadsAtom,
  jobThreadsAtom,
  hiddenThreadKeysAtom: environmentThreadShells.hiddenThreadKeysAtom,
  awaitedThreadsAtom,
});
export { teammatesAtom };

export interface TeammateEnvironment {
  readonly environmentId: EnvironmentId;
  readonly storageProblem: TeammateStorageProblem | null;
  readonly loaded: boolean;
  readonly failed: boolean;
}

const teammateEnvironmentsAtom = Atom.make((get): ReadonlyArray<TeammateEnvironment> =>
  get(teammateEnvironmentIdsAtom).map((environmentId) => {
    const result = get(teammateListAtom(environmentId));
    const list = AsyncResult.getOrElse(result, () => null);
    return {
      environmentId,
      storageProblem: list?.storageProblem ?? null,
      loaded: list !== null,
      failed: list === null && result._tag === "Failure",
    };
  }),
).pipe(Atom.withLabel("web-teammate-environments"));

const threadsToRememberAtom = Atom.make((get) =>
  rememberTeammateThreads(
    get(teammatesAtom),
    get(teammateEnvironmentsAtom).flatMap(({ environmentId, loaded }) =>
      loaded ? [environmentId] : [],
    ),
  ),
).pipe(
  Atom.withEquality(
    (
      left: Readonly<Record<string, RememberedTeammateThreads>>,
      right: Readonly<Record<string, RememberedTeammateThreads>>,
    ) => JSON.stringify(left) === JSON.stringify(right),
  ),
  Atom.withLabel("web-teammate-threads-to-remember"),
);

/**
 * Keeps which threads the teammates show, for the next start. Returns the environments whose
 * teammates have loaded, as one key.
 */
export function useRememberTeammateThreads(): string {
  const threads = useAtomValue(threadsToRememberAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes server state to local storage
  useEffect(() => {
    if (Object.keys(threads).length === 0) return;
    writeLocalStorageValue(
      REMEMBERED_THREADS_KEY,
      (saved) => ({ ...saved, ...threads }),
      NOTHING_REMEMBERED,
      RememberedThreads,
    );
  }, [threads]);
  return Object.keys(threads).join("\n");
}

export function useTeammates(): ReadonlyArray<TeammateEntry> {
  return useAtomValue(teammatesAtom);
}

export function useHasTeammates(): boolean {
  return useAtomValue(teammatesAtom, (entries) => entries.length > 0);
}

/** Whether some machine has a Maestro, and so a Central. */
export function useHasMaestro(): boolean {
  return useAtomValue(teammatesAtom, (entries) =>
    entries.some(({ teammate }) => isMaestro(teammate)),
  );
}

export function useTeammate(key: string | null): TeammateEntry | null {
  return useAtomValue(
    teammatesAtom,
    (entries) => entries.find((entry) => entry.key === key) ?? null,
  );
}

// The entry leaves these out, and only the teammate's page asks for them.
const closedTeamThreadsAtom = Atom.family((key: string) =>
  Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
    const entry = get(teammatesAtom).find((candidate) => candidate.key === key);
    if (entry === undefined) return [];
    const open = new Set(entry.openThreads.map(({ id }) => id));
    return entry.teammate.teamThreadIds.flatMap((threadId) => {
      if (open.has(threadId)) return [];
      const ref = { environmentId: entry.environmentId, threadId };
      const thread = get(environmentThreadShells.quietThreadShellAtom(ref));
      return thread === null ? [] : [thread];
    });
  }).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
    Atom.withLabel("web-teammate-closed-threads"),
  ),
);

/** The team's threads that are archived, settled or snoozed, newest first. */
export function useClosedTeamThreads(key: string): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(closedTeamThreadsAtom(key));
}

export function readTeammates(): ReadonlyArray<TeammateEntry> {
  return appAtomRegistry.get(teammatesAtom);
}

/** Environments whose server keeps teammates. */
export function useTeammateEnvironments(): ReadonlyArray<TeammateEnvironment> {
  return useAtomValue(teammateEnvironmentsAtom);
}

/** Threads that visible teammates show, for the sidebar's thread lists to leave out. */
export function useTeammateThreadKeys(): ReadonlySet<string> {
  return useAtomValue(teammateThreadKeysAtom);
}

/** The conversations of visible teammates, which their faces open. */
export function useTeammateMainThreadKeys(): ReadonlySet<string> {
  return useAtomValue(teammateMainThreadKeysAtom);
}

const NO_REQUESTS: ReadonlyArray<TeammateRequest> = [];

/** Whether the environment takes messages for its teammates. An older server does not. */
export function useTeammateMentionsSupported(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      environmentId !== null &&
      configs.get(environmentId)?.environment.capabilities.teammateMentions === true,
  );
}

/** The requests a thread made to teammates, or takes part in as a teammate's conversation. */
export function useTeammateRequests(
  thread: ScopedThreadRef | null,
): ReadonlyArray<TeammateRequest> {
  const supported = useTeammateMentionsSupported(thread?.environmentId ?? null);
  const query = useEnvironmentQuery(
    thread !== null && supported
      ? serverEnvironment.teammateRequestsLive({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId },
        })
      : null,
    useMessages(),
  );
  return query.data ?? NO_REQUESTS;
}

/** The event side of the environment's routines. An older server has none and cannot make one. */
export function useTeammateEvents(environmentId: EnvironmentId) {
  const supported = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.teammateEvents === true,
  );
  const query = useEnvironmentQuery(
    supported ? serverEnvironment.teammateEventsLive({ environmentId, input: {} }) : null,
    useMessages(),
  );
  return { supported, list: query.data, error: query.error };
}
