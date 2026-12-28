import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ThreadActivityListResult } from "@t3tools/contracts/threadActivity";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const THREAD_ACTIVITY_REFRESH_MS = 5_000;

/** One answer covers every working thread of an environment. It stops with its last reader. */
export function createThreadActivityEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      staleTimeMs: THREAD_ACTIVITY_REFRESH_MS,
      idleTtlMs: 30_000,
      refreshIntervalMs: THREAD_ACTIVITY_REFRESH_MS,
      label: "environment-data:thread-activity:list",
      tag: WS_METHODS.threadActivityList,
    }),
  };
}

/** Null when the answer is about an earlier run, which a new one follows before the next answer. */
export function threadActivityText(
  result: ThreadActivityListResult | null,
  threadId: ThreadId,
  activeRunId: RunId | null,
): string | null {
  return (
    result?.threads.find(
      (activity) => activity.threadId === threadId && activity.runId === activeRunId,
    )?.text ?? null
  );
}
