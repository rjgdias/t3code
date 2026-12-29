import { useAtomValue } from "@effect/atom-react";
import { hasUnusedMemory } from "@t3tools/client-runtime/second-brain-sync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { TEAMMATE_MEMORY_ROOT } from "@t3tools/contracts/secondBrain";
import { T } from "gt-react";

import { useNoteSyncEnvironmentIds } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useTeammates } from "../../state/teammates";
import { Checkbox } from "../ui/checkbox";

/** Tells whether the notes already hold a memory for a new teammate with this name. */
export function useReusableMemory(environmentId: EnvironmentId | null) {
  const supported = useNoteSyncEnvironmentIds();
  const canRead = useAtomValue(secondBrainEnvironment.create.permissionAtom(environmentId));
  const { data } = useEnvironmentQuery(
    environmentId === null || !canRead || !supported.includes(environmentId)
      ? null
      : secondBrainEnvironment.list({
          environmentId,
          input: { folder: TEAMMATE_MEMORY_ROOT, offset: 0 },
        }),
  );
  const used = useTeammates().flatMap((entry) =>
    entry.environmentId === environmentId ? [entry.teammate.memoryFolder] : [],
  );
  return (name: string) => hasUnusedMemory(name, data?.entries ?? [], used);
}

export function ReuseMemoryField(props: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <Checkbox
        className="mt-0.5"
        checked={props.checked}
        onCheckedChange={(checked) => props.onChange(checked === true)}
      />
      <span>
        <span className="block">
          <T>Use the memory that already exists</T>
        </span>
        <span className="block text-muted-foreground text-xs">
          <T>Your notes have one for this name, such as from another computer.</T>
        </span>
      </span>
    </label>
  );
}
