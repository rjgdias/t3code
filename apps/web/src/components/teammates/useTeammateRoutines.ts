import { useMessages } from "gt-react";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

/** The scheduled tasks that run in the teammate's main thread. Null until they load. */
export function useTeammateRoutines(entry: TeammateEntry | null) {
  const query = useEnvironmentQuery(
    entry === null
      ? null
      : serverEnvironment.scheduledTasksLive({ environmentId: entry.environmentId, input: {} }),
    useMessages(),
  );
  return {
    routines:
      entry === null || query.data === null
        ? null
        : query.data.tasks.filter((task) => task.threadId === entry.teammate.mainThreadId),
    timeZone: query.data?.timeZone,
    error: query.error,
  };
}
