import { part, plural, useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { useThreadActivityText } from "../../state/threadActivity";
import { textDirection } from "../../textDirection";
import type { SidebarThreadSummary } from "../../types";

/** What a working thread does now: the agent's own words, or what its shell says without them. */
export function SidebarThreadActivityLine(props: {
  readonly id: string;
  readonly thread: Pick<
    SidebarThreadSummary,
    "environmentId" | "id" | "runtime" | "pendingBackgroundTasks" | "runningSubagentCount"
  >;
  readonly preparing: boolean;
  /** Starts below the title, past the project icon that rows of a group do not have. */
  readonly afterIcon: boolean;
}) {
  const gt = useGT();
  const { thread } = props;
  const said = useThreadActivityText(thread);
  const count = thread.runningSubagentCount ?? 0;
  // A command's description can hold the command itself, so only delegated work is quoted.
  const task = thread.pendingBackgroundTasks.find(
    ({ kind, description }) => kind === "subagent" && description?.trim(),
  )?.description;
  const text = props.preparing
    ? gt`Setting up`
    : (said ??
      (count > 1
        ? gt`${plural({ count }, { one: part`${{ count }} agent working`, other: part`${{ count }} agents working` })}`
        : (task ?? gt({ context: "thread status" })`Working`)));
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
