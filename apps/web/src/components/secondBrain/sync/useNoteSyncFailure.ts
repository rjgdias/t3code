import { noteSyncErrorMessage } from "@t3tools/client-runtime/second-brain-sync";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useMessages } from "gt-react";

/** What to show for a failed sync command, or null when it was only interrupted. */
export function useNoteSyncFailureText() {
  const m = useMessages();
  return (
    failure: { readonly _tag: "Failure" } & Parameters<typeof squashAtomCommandFailure>[0] &
      Parameters<typeof isAtomCommandInterrupted>[0],
  ): string | null =>
    isAtomCommandInterrupted(failure)
      ? null
      : noteSyncErrorMessage(squashAtomCommandFailure(failure), m);
}
