import { secondBrainErrorMessage } from "@t3tools/client-runtime/second-brain";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useMessages } from "gt-react";

import type { EnvironmentQueryView } from "../../state/query";

/** What to show for a failed command, or null when it was only interrupted. */
export function useCommandFailureText() {
  const m = useMessages();
  return (
    failure: { readonly _tag: "Failure" } & Parameters<typeof squashAtomCommandFailure>[0] &
      Parameters<typeof isAtomCommandInterrupted>[0],
  ): string | null =>
    isAtomCommandInterrupted(failure)
      ? null
      : secondBrainErrorMessage(squashAtomCommandFailure(failure), m);
}

export function useQueryFailureText() {
  const m = useMessages();
  return ({ failure, error }: Pick<EnvironmentQueryView<unknown>, "failure" | "error">) =>
    failure === null ? error : secondBrainErrorMessage(failure, m);
}
