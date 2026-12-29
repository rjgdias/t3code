import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { isMaestro } from "@t3tools/contracts/maestro";
import { useGT } from "gt-react";
import { CrownIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useProject } from "../../state/entities";

/** What the crown says, or null for a teammate without one. */
export function useCrownLabel({ environmentId, teammate }: TeammateEntry): string | null {
  const gt = useGT();
  const project = useProject(scopeProjectRef(environmentId, teammate.projectId));
  if (isMaestro(teammate)) return gt`Maestro of this environment`;
  if (teammate.leads !== true) return null;
  return project === null ? gt`Project lead` : gt`Lead of ${{ project: project.title }}`;
}

export function TeammateCrown(props: {
  readonly entry: TeammateEntry;
  readonly className?: string;
}) {
  const label = useCrownLabel(props.entry);
  if (label === null) return null;
  return (
    <CrownIcon
      role="img"
      aria-label={label}
      className={cn("size-3.75 shrink-0 text-warning-foreground", props.className)}
    />
  );
}
