import { part, plural, useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { useThreadActivityText } from "../../state/threadActivity";
import { textDirection } from "../../textDirection";
import type { SidebarThreadSummary } from "../../types";

type ActiveThread = Pick<
  SidebarThreadSummary,
  "environmentId" | "id" | "runtime" | "pendingBackgroundTasks" | "runningSubagentCount"
>;

/** What a working thread does now: the agent's own words, or what its shell says without them. */
export function useThreadActivityLine(thread: ActiveThread, preparing: boolean): string {
  const gt = useGT();
  const said = useThreadActivityText(thread);
  const count = thread.runningSubagentCount ?? 0;
  // A command's description can hold the command itself, so only delegated work is quoted.
  const task = thread.pendingBackgroundTasks.find(
    ({ kind, description }) => kind === "subagent" && description?.trim(),
  )?.description;
  return preparing
    ? gt`Setting up`
    : (said ??
        (count > 1
          ? gt`${plural({ count }, { one: part`${{ count }} agent working`, other: part`${{ count }} agents working` })}`
          : (task ?? gt({ context: "thread status" })`Working`)));
}

export function SidebarThreadActivityLine(props: {
  readonly id: string;
  readonly thread: ActiveThread;
  readonly preparing: boolean;
  /** Starts below the title, past the project icon that rows of a group do not have. */
  readonly afterIcon: boolean;
}) {
  const text = useThreadActivityLine(props.thread, props.preparing);
  return (
    <div
      id={props.id}
      data-testid="sidebar-row-activity"
      className={cn("truncate text-xs text-sidebar-muted-foreground", props.afterIcon && "ps-6.5")}
      dir={textDirection(text)}
    >
      {text}
    </div>
  );
}
