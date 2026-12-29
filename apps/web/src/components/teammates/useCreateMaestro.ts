import { maestroOf } from "@t3tools/client-runtime/maestro";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useMaestroEnvironmentIds } from "../../state/maestro";
import { useEnvironmentsWithScope } from "../../state/session";
import { useTeammateEnvironments, useTeammates } from "../../state/teammates";
import { openTeammateDialog } from "./teammateDialogStore";

const NONE: ReadonlySet<string> = new Set();

/** Where a Maestro can be made: each environment has at most one. */
export function useMaestroPlaces(
  excludedEnvironmentIds: ReadonlySet<string> = NONE,
): ReadonlyArray<EnvironmentId> {
  const supported = useMaestroEnvironmentIds();
  const entries = useTeammates();
  const open = useTeammateEnvironments().filter(
    ({ environmentId, loaded, storageProblem }) =>
      loaded &&
      storageProblem !== "unreadable" &&
      supported.has(environmentId) &&
      !excludedEnvironmentIds.has(environmentId) &&
      maestroOf(entries, environmentId) === null,
  );
  const operable = useEnvironmentsWithScope(open, AuthOrchestrationOperateScope);
  return open.flatMap(({ environmentId }) => (operable.has(environmentId) ? [environmentId] : []));
}

/** Null where there is nothing to create. */
export function useCreateMaestro(
  excludedEnvironmentIds?: ReadonlySet<string>,
): (() => void) | null {
  return useMaestroPlaces(excludedEnvironmentIds).length === 0
    ? null
    : () => openTeammateDialog({ kind: "maestro" });
}
