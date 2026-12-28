import {
  teammateEventDraftInstructions,
  teammateEventSettings,
} from "@t3tools/client-runtime/teammate-event-draft";
import type { CommandId, EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { TeammateId } from "@t3tools/contracts/teammate";
import { useMessages } from "gt-react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { type RoutineDraft, routineTask } from "./teammateDraft";

/** Saves a complete routine of either kind. An event routine takes its thread's mode and model. */
export function useSaveRoutine() {
  const m = useMessages();
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    reportFailure: false,
  });
  const saveEvent = useAtomCommand(serverEnvironment.saveTeammateEvent, { reportFailure: false });
  return (input: {
    readonly environmentId: EnvironmentId;
    readonly teammateId: TeammateId;
    readonly draft: RoutineDraft;
    readonly target: Parameters<typeof routineTask>[1];
    /** Kept over retries, so a create whose answer got lost is not made twice. */
    readonly commandId: CommandId;
    readonly taskId?: ScheduledTaskId | undefined;
  }) => {
    const { environmentId, teammateId, draft, target, commandId, taskId } = input;
    const settings = draft.kind === "event" ? teammateEventSettings(draft.event) : null;
    return settings === null
      ? upsertTask({ environmentId, input: routineTask(draft, target) })
      : saveEvent({
          environmentId,
          input: {
            commandId,
            ...(taskId === undefined ? {} : { taskId }),
            teammateId,
            title: draft.title.trim(),
            instructions: teammateEventDraftInstructions(draft.event, m).trim(),
            ...settings,
          },
        });
  };
}
