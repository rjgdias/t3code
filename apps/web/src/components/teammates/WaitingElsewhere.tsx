import { part, plural, useGT } from "gt-react";

/** Teammates of the projects the sidebar leaves out. */
export function WaitingElsewhere({ count }: { readonly count: number }) {
  const gt = useGT();
  return (
    <span className="text-warning-foreground tabular-nums">
      {gt`${plural({ count }, { one: part`${{ count }} waits in another project`, other: part`${{ count }} wait in other projects` })}`}
    </span>
  );
}
