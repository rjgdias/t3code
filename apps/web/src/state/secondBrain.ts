import { createSecondBrainEnvironmentAtoms } from "@t3tools/client-runtime/state/second-brain";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";

export const secondBrainEnvironment = createSecondBrainEnvironmentAtoms(connectionAtomRuntime);

/** Suggestions that wait for an answer on any environment. */
export const pendingNoteSuggestionsAtom = Atom.make((get) =>
  get(environmentSummaries.secondBrainEnvironmentIdsAtom).reduce(
    (total, environmentId) =>
      total + (get(secondBrainEnvironment.activityAtom(environmentId))?.pendingSuggestions ?? 0),
    0,
  ),
);
