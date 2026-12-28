import { useAtomSet } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { secondBrainEnvironment } from "../../state/secondBrain";

/** Reads the open notes again when the user comes back to the window. */
export function useRevisitNotes(environmentId: EnvironmentId) {
  const revisit = useAtomSet(secondBrainEnvironment.revisitAtom(environmentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another program can have changed the files while the window was in the background
  useEffect(() => {
    const onFocus = () => revisit((count) => count + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [revisit]);
}
