import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { createTeammateAtoms, type TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeammateStorageProblem } from "@t3tools/contracts/teammate";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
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

const teammateListAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.teammatesLive({ environmentId, input: {} });

const { teammatesAtom, teammateThreadKeysAtom } = createTeammateAtoms({
  environmentIdsAtom: teammateEnvironmentIdsAtom,
  listAtom: teammateListAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  hasThreadsAtom: environmentShell.hasSnapshotAtom,
  quietThreadShellAtom: environmentThreadShells.quietThreadShellAtom,
  hiddenThreadKeysAtom: environmentThreadShells.hiddenThreadKeysAtom,
});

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

export function useTeammates(): ReadonlyArray<TeammateEntry> {
  return useAtomValue(teammatesAtom);
}

export function useTeammate(key: string | null): TeammateEntry | null {
  return useAtomValue(
    teammatesAtom,
    (entries) => entries.find((entry) => entry.key === key) ?? null,
  );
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
