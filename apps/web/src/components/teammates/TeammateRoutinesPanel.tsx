import { teammateEventNamedFilters } from "@t3tools/client-runtime/teammate-event-draft";
import { TEAMMATE_EVENT_TEMPLATES } from "@t3tools/client-runtime/teammate-event-templates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  isTeammateEventTask,
  type TeammateEventRoutine,
  teammateEventInstructions,
} from "@t3tools/contracts/teammateEvents";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { MoreHorizontalIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useTeammateEvents } from "../../state/teammates";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { RUN_STATUS_LABELS, scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { RoutineEventStatus } from "./RoutineEventStatus";
import { useCanChangeTeammate } from "./TeammateMenu";
import type { RoutinesStart } from "./teammateDialogStore";
import { EMPTY_ROUTINE } from "./teammateDraft";
import { EVENT_SCOPE_TEXT, EVENT_WHO_TEXT, routineFailureMessage } from "./teammateEventText";
import { useTeammateRoutines } from "./useTeammateRoutines";

/** Asks for the message a made-up event would send. Null without a saved event routine. */
export function useRoutinePreview(entry: TeammateEntry) {
  const { environmentId, teammate } = entry;
  const { routines } = useTeammateRoutines(entry);
  const events = useTeammateEvents(environmentId);
  const previewEvent = useAtomCommand(serverEnvironment.previewTeammateEvent, {
    reportFailure: false,
  });
  return async (taskId: ScheduledTaskId) => {
    const task = routines?.find((candidate) => candidate.id === taskId);
    const saved = events.list?.routines.find((candidate) => candidate.taskId === taskId);
    if (task === undefined || saved === undefined) return null;
    return await previewEvent({
      environmentId,
      input: {
        teammateId: teammate.id,
        instructions: teammateEventInstructions(task.prompt) ?? task.prompt,
        trigger: saved.trigger,
        scope: saved.scope,
      },
    });
  };
}

/** The teammate's routines, for the dialog and for the teammate's page. */
export function RoutineList({
  entry,
  onOpen,
  onLeave,
}: {
  readonly entry: TeammateEntry;
  readonly onOpen: (start: RoutinesStart) => void;
  /** Before the link to Settings opens it. */
  readonly onLeave?: () => void;
}) {
  const navigate = useNavigate();
  const list = useRef<HTMLUListElement>(null);
  const { environmentId } = entry;
  const canChange = useCanChangeTeammate(entry);
  const { routines, timeZone, error } = useTeammateRoutines(entry);
  const events = useTeammateEvents(environmentId);
  const openTasks = (search: { readonly taskId?: ScheduledTaskId } = {}) => {
    onLeave?.();
    void navigate({ to: "/settings/scheduled-tasks", search: { environmentId, ...search } });
  };
  return (
    <>
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : routines === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          <T>Loading routines…</T>
        </p>
      ) : routines.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>
            No routines yet. A routine starts work at a set time or when an event arrives, without
            you asking.
          </T>
        </p>
      ) : (
        <ul ref={list} className="m-0 divide-y divide-border p-0">
          {routines.map((listed, index) => (
            <RoutineRow
              key={listed.id}
              entry={entry}
              task={listed}
              timeZone={timeZone}
              canChange={canChange}
              routine={events.list?.routines.find(({ taskId }) => taskId === listed.id)}
              onEdit={() =>
                isTeammateEventTask(listed)
                  ? onOpen({ kind: "edit", taskId: listed.id })
                  : openTasks({ taskId: listed.id })
              }
              onTest={() => onOpen({ kind: "test", taskId: listed.id, preview: null })}
              onHistory={() => onOpen({ kind: "history", taskId: listed.id })}
              onRemoved={() => {
                const near = routines[index + 1] ?? routines[index - 1];
                const scope = near === undefined ? document : list.current;
                scope
                  ?.querySelector<HTMLElement>(
                    `[data-routine-action="${near === undefined ? "new" : `edit:${near.id}`}"]`,
                  )
                  ?.focus();
              }}
            />
          ))}
        </ul>
      )}
      {entry.mainThread === null ? (
        <p className="text-sm text-muted-foreground">
          <T>Open the conversation once to add routines.</T>
        </p>
      ) : null}
      <Button size="sm" variant="link" className="-ms-2.5" onClick={() => openTasks()}>
        <T>More options in Scheduled tasks</T>
      </Button>
    </>
  );
}

export function NewRoutineButton({
  entry,
  onOpen,
}: {
  readonly entry: TeammateEntry;
  readonly onOpen: (start: RoutinesStart) => void;
}) {
  const canChange = useCanChangeTeammate(entry);
  const { routines } = useTeammateRoutines(entry);
  return (
    <Button
      data-routine-action="new"
      disabled={!canChange || entry.mainThread === null || routines === null}
      onClick={() =>
        onOpen({ kind: "new", draft: EMPTY_ROUTINE, commandId: CommandId.make(randomUUID()) })
      }
    >
      <PlusIcon />
      <T>New routine</T>
    </Button>
  );
}

function RoutineRow(props: {
  readonly entry: TeammateEntry;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  readonly canChange: boolean;
  /** The event side, for a routine that follows one. */
  readonly routine: TeammateEventRoutine | undefined;
  readonly onEdit: () => void;
  readonly onTest: () => void;
  readonly onHistory: () => void;
  /** The row is about to go, and the focus with it. */
  readonly onRemoved: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { task, timeZone, canChange } = props;
  const { environmentId } = props.entry;
  const isEvent = isTeammateEventTask(task);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, { reportFailure: false });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const disabled = !canChange || busy;

  const run = async (
    failureTitle: string,
    command: () => Promise<Awaited<ReturnType<typeof setEnabled | typeof deleteTask>>>,
  ) => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
    const used = document.activeElement;
    setBusy(true);
    const result = await command();
    // Disabling the control that was used drops its focus, so it is given back once it is enabled.
    flushSync(() => setBusy(false));
    if (used instanceof HTMLElement && !document.activeElement?.closest("button, a")) used.focus();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: routineFailureMessage(result, m),
        }),
      );
    }
    return result._tag !== "Failure";
  };

  const remove = async () => {
    const message = `${gt`Remove "${{ title: task.title }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    const removed = await run(gt`Could not remove the routine`, () =>
      deleteTask({ environmentId, input: { id: task.id } }),
    );
    if (removed) props.onRemoved();
  };

  const filters = props.routine === undefined ? null : teammateEventNamedFilters(props.routine);
  const filterText =
    filters === null
      ? []
      : [
          filters.scope === null ? null : m(EVENT_SCOPE_TEXT[filters.scope]),
          filters.who === null ? null : m(EVENT_WHO_TEXT[filters.who]),
          filters.branch === null ? null : gt`Branch: ${{ branch: filters.branch }}`,
          filters.label === null ? null : gt`Label: ${{ label: filters.label }}`,
        ].filter((part) => part !== null);

  return (
    <li className="list-none space-y-2 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" dir={textDirection(task.title)}>
            {task.title}
          </p>
          <p className="text-xs text-muted-foreground">
            {props.routine !== undefined
              ? [m(TEAMMATE_EVENT_TEMPLATES[props.routine.trigger].label), props.routine.repository]
                  .filter((part) => part !== null)
                  .join(" · ")
              : scheduleLabel(task.schedule, timestampFormat, timeZone, task.nextRunAt, m)}
            {task.blockedByPolicy !== undefined ? (
              ` · ${task.blockedByPolicy}`
            ) : isEvent ? null : (
              <>
                {" · "}
                {!task.enabled ? (
                  <T context="automation state">paused</T>
                ) : task.nextRunAt !== null ? (
                  <T>
                    next <ScheduledRelativeLabel value={task.nextRunAt} />
                  </T>
                ) : task.schedule.type === "webhook" ? (
                  <T context="automation state">waiting for an event</T>
                ) : (
                  <T>Not scheduled</T>
                )}
              </>
            )}
          </p>
          {isEvent || task.lastRunAt === null ? null : (
            <p className="text-xs text-muted-foreground">
              <T>
                Last run: <Var>{m(RUN_STATUS_LABELS[task.lastRunStatus])}</Var>,{" "}
                <ScheduledRelativeLabel value={task.lastRunAt} />
              </T>
            </p>
          )}
          {filterText.length > 0 ? (
            <p className="text-xs break-words text-muted-foreground">{filterText.join(" · ")}</p>
          ) : null}
          {task.lastRunError ? (
            <p className="text-xs text-destructive-foreground">{task.lastRunError}</p>
          ) : null}
        </div>
        {/* An off track is under 3:1 on light themes. On dark ones the thumb stands out by itself. */}
        <span className="inline-flex not-dark:[--contrast-input:color-mix(in_srgb,var(--contrast-foreground)_55%,transparent)]">
          <Switch
            checked={task.enabled}
            disabled={disabled}
            // Named after the routine alone: the switch already says whether it is on.
            aria-label={task.title}
            onCheckedChange={(enabled) =>
              void run(gt`Could not update the routine`, () =>
                setEnabled({ environmentId, input: { id: task.id, enabled } }),
              )
            }
          />
        </span>
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={disabled}
                aria-label={gt`More actions for ${{ title: task.title }}`}
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem variant="destructive" onClick={() => void remove()}>
              <Trash2Icon />
              <T>Remove routine</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      {isEvent ? <RoutineEventStatus environmentId={environmentId} taskId={task.id} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="xs"
          variant="outline"
          data-routine-action={`edit:${task.id}`}
          aria-label={gt`Edit ${{ title: task.title }}`}
          disabled={disabled}
          onClick={props.onEdit}
        >
          <T>Edit</T>
        </Button>
        {isEvent ? (
          <>
            <Button
              size="xs"
              variant="outline"
              data-routine-action={`test:${task.id}`}
              aria-label={gt`Test ${{ title: task.title }}`}
              disabled={disabled || props.routine === undefined}
              onClick={props.onTest}
            >
              <T context="verb, tries the routine with a sample event">Test</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              data-routine-action={`history:${task.id}`}
              aria-label={gt`History of ${{ title: task.title }}`}
              disabled={disabled}
              onClick={props.onHistory}
            >
              <T>History</T>
            </Button>
          </>
        ) : task.schedule.type === "webhook" ? null : (
          <Button
            size="xs"
            variant="outline"
            aria-label={gt`Run ${{ title: task.title }} now`}
            disabled={disabled || task.lastRunStatus === "running"}
            onClick={() =>
              void run(gt`Could not run the routine`, () =>
                runNow({ environmentId, input: { id: task.id } }),
              )
            }
          >
            <T>Run now</T>
          </Button>
        )}
      </div>
    </li>
  );
}
