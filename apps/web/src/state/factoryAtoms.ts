import type { FactoryState } from "@t3tools/client-runtime/factory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentServerConfigsAtom, serverEnvironment } from "./server";

/** Null while it loads, and on an older server. */
export const factoryStateAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): FactoryState | null =>
    get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities.teamFactory ===
    true
      ? AsyncResult.getOrElse(
          get(serverEnvironment.factoryLive({ environmentId, input: {} })),
          () => null,
        )
      : null,
  ).pipe(Atom.withLabel("web-factory-state")),
);
