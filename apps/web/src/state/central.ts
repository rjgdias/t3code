import { useAtomValue } from "@effect/atom-react";
import { type CentralInput, centralItems } from "@t3tools/client-runtime/central";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useSecondBrainEnvironmentIds } from "./environments";
import { useFactoryState } from "./factory";
import { useMaestroState } from "./maestro";
import { useProjectRules } from "./projectRules";
import { useEnvironmentQuery } from "./query";
import { secondBrainEnvironment } from "./secondBrain";
import { useCanvasRequests } from "./teammateCanvas";
import { useTeammates } from "./teammates";

/** What can wait for the user in an environment. The Central and the sidebar count from the same. */
export function useCentralInput(environmentId: EnvironmentId): CentralInput {
  const hasNotes = useSecondBrainEnvironmentIds().includes(environmentId);
  const canRead = useAtomValue(secondBrainEnvironment.approve.permissionAtom(environmentId));
  const suggestions = useEnvironmentQuery(
    hasNotes && canRead ? secondBrainEnvironment.suggestions({ environmentId, input: {} }) : null,
  );
  return {
    state: useMaestroState(environmentId),
    questions: useProjectRules(environmentId, null).questions,
    requests: useCanvasRequests(environmentId, null).requests,
    entries: useTeammates().filter((entry) => entry.environmentId === environmentId),
    factory: useFactoryState(environmentId),
    suggestions: suggestions.data?.suggestions ?? [],
  };
}

export const useCentralCount = (environmentId: EnvironmentId): number =>
  centralItems(useCentralInput(environmentId)).length;
