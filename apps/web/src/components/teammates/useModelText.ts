import { useAtomValue } from "@effect/atom-react";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { providersIgnoringCheckedAtAtom } from "../../state/server";

export function useModelText({ environmentId, teammate, mainThread }: TeammateEntry): string {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const { instanceId, model } = mainThread?.modelSelection ?? teammate.modelSelection;
  const provider = providerInstanceEntriesFor(
    providers,
    settings,
    mainThread?.projectId ?? teammate.projectId,
  ).find((entry) => entry.instanceId === instanceId);
  const name = getCustomModelOptionsByInstance(settings, providers, instanceId, model, {
    keepHiddenSelection: true,
  })
    .get(instanceId)
    ?.find(({ slug }) => slug === model)?.name;
  return `${provider?.displayName ?? instanceId} · ${name ?? model}`;
}
