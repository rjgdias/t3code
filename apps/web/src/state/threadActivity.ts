import { useAtomValue } from "@effect/atom-react";
import {
  createThreadActivityEnvironmentAtoms,
  threadActivityText,
} from "@t3tools/client-runtime/state/thread-activity";
import type { ThreadActivityListResult } from "@t3tools/contracts/threadActivity";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import type { SidebarThreadSummary } from "../types";
import { environmentPresentations } from "./presentation";

const threadActivityEnvironment = createThreadActivityEnvironmentAtoms(connectionAtomRuntime);

const activityAtom = Atom.family((environmentId: SidebarThreadSummary["environmentId"]) =>
  Atom.make((get): ThreadActivityListResult | null => {
    // An older server has no such method.
    const presentation = get(environmentPresentations.presentationAtom(environmentId));
    if (presentation?.serverConfig?.environment.capabilities.threadActivity !== true) return null;
    return AsyncResult.getOrElse(
      get(threadActivityEnvironment.list({ environmentId, input: {} })),
      () => null,
    );
  }).pipe(Atom.withLabel(`web-thread-activity:${environmentId}`)),
);

/** What the agent last said in the running turn. Asking goes on only while a row shows it. */
export function useThreadActivityText(
  thread: Pick<SidebarThreadSummary, "environmentId" | "id" | "runtime">,
): string | null {
  return useAtomValue(activityAtom(thread.environmentId), (result) =>
    threadActivityText(result, thread.id, thread.runtime?.activeRunId ?? null),
  );
}
