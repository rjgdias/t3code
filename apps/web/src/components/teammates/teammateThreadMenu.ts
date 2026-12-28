import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { TeammateId } from "@t3tools/contracts/teammate";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { readTeammates } from "../../state/teammates";

/** `teammates` is the submenu itself. */
export type TeammateMenuId = "teammates" | `teammate:${string}` | "teammate-leave";

/**
 * Hands the thread to a teammate, or takes it out of its team. Null where it cannot join one:
 * its machine has no teammates, it is a teammate's own conversation, or it belongs to a parent.
 */
export function teammateThreadMenuItem(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "lineage">,
  resolve: MessageResolver,
): ContextMenuItem<TeammateMenuId> | null {
  const teammates = readTeammates().filter((entry) => entry.environmentId === thread.environmentId);
  if (
    teammates.length === 0 ||
    thread.lineage.sideChat === true ||
    thread.lineage.relationshipToParent === "subagent" ||
    teammates.some((entry) => entry.teammate.mainThreadId === thread.id)
  ) {
    return null;
  }
  const current = teammates.find((entry) => entry.teammate.teamThreadIds.includes(thread.id));
  return {
    id: "teammates",
    label: current ? resolve(msg("Move to another teammate")) : resolve(msg("Hand to a teammate")),
    children: [
      ...teammates.map((entry) => ({
        id: `teammate:${entry.teammate.id}` as const,
        label: entry.teammate.name,
        ...(entry === current ? { checked: true, disabled: true } : {}),
      })),
      ...(current
        ? [
            {
              id: "teammate-leave" as const,
              label: resolve(msg("Take out of the team")),
              separatorBefore: true,
            },
          ]
        : []),
    ],
  };
}

/** Where a chosen item puts the thread; undefined when the item is not one of these. */
export function teammateMenuTarget(action: string): TeammateId | null | undefined {
  if (action === "teammate-leave") return null;
  return action.startsWith("teammate:")
    ? TeammateId.make(action.slice("teammate:".length))
    : undefined;
}
