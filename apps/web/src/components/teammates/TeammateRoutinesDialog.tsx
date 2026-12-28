import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useTeammate } from "../../state/teammates";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { RoutineFields } from "./RoutineFields";
import { TeammateFace } from "./TeammateFace";
import { useCanChangeTeammate } from "./TeammateMenu";
import { EMPTY_ROUTINE, routineIsComplete, routineTask } from "./teammateDraft";
import { useTeammateRoutines } from "./useTeammateRoutines";

export function TeammateRoutinesDialog(props: {
  readonly teammateKey: string;
  readonly onClose: () => void;
}) {
  const entry = useTeammate(props.teammateKey);
  // Another client deleted the teammate while this was open.
  if (entry === null) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup className="max-w-[560px]">
        <RoutinesContent entry={entry} onClose={props.onClose} />
      </DialogPopup>
    </Dialog>
  );
}

function RoutinesContent({
  entry,
  onClose,
}: {
  readonly entry: NonNullable<ReturnType<typeof useTeammate>>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environmentId, teammate, mainThread } = entry;
  const canChange = useCanChangeTeammate(entry);
  const { routines, timeZone, error } = useTeammateRoutines(entry);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, { reportFailure: false });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, { reportFailure: false });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    reportFailure: false,
  });
  const [draft, setDraft] = useState<typeof EMPTY_ROUTINE | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (
    title: string,
    command: () => Promise<Awaited<ReturnType<typeof upsert | typeof deleteTask>>>,
  ) => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
    setBusy(true);
    const result = await command();
    setBusy(false);
    if (result._tag !== "Failure") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: atomCommandFailureMessage(result, m),
        }),
      );
    }
    return false;
  };

  const add = async () => {
    if (draft === null || mainThread === null || !routineIsComplete(draft)) return;
    const saved = await run(gt`Could not add the routine`, () =>
      upsert({
        environmentId,
        input: routineTask(draft, {
          threadId: mainThread.id,
          projectId: mainThread.projectId,
          modelSelection: mainThread.modelSelection,
          runtimeMode: mainThread.runtimeMode,
        }),
      }),
    );
    if (saved) setDraft(null);
  };

  const remove = async (task: ScheduledTask) => {
    const message = `${gt`Remove "${{ title: task.title }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await run(gt`Could not remove the routine`, () =>
      deleteTask({ environmentId, input: { id: task.id } }),
    );
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2">
            <TeammateFace face={teammate.face} color={teammate.color} />
            <span className="min-w-0 truncate">{gt`${{ name: teammate.name }}'s routines`}</span>
          </span>
        </DialogTitle>
        <DialogDescription>
          <T>A routine sends a message to the teammate's conversation at a set time.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {error !== null ? (
          <p role="alert" className="text-sm text-destructive-foreground">
            {error}
          </p>
        ) : routines === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading routines…</T>
          </p>
        ) : routines.length === 0 && draft === null ? (
          <p className="text-sm text-muted-foreground">
            <T>No routines yet.</T>
          </p>
        ) : (
          <ul className="m-0 divide-y divide-border p-0">
            {routines.map((task) => (
              <li key={task.id} className="flex list-none items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" dir={textDirection(task.title)}>
                    {task.title}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {scheduleLabel(task.schedule, timestampFormat, timeZone, task.nextRunAt, m)}
                    {" · "}
                    {task.blockedByPolicy !== undefined ? (
                      task.blockedByPolicy
                    ) : !task.enabled ? (
                      <T context="automation state">paused</T>
                    ) : task.nextRunAt !== null ? (
                      <T>
                        next <ScheduledRelativeLabel value={task.nextRunAt} />
                      </T>
                    ) : (
                      <T>Not scheduled</T>
                    )}
                  </p>
                  {task.lastRunError ? (
                    <p className="text-xs text-destructive-foreground">{task.lastRunError}</p>
                  ) : null}
                </div>
                {task.schedule.type === "webhook" ? null : (
                  <SharedTooltipTrigger
                    label={gt`Run now`}
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt`Run ${{ title: task.title }} now`}
                        disabled={!canChange || busy || task.lastRunStatus === "running"}
                        onClick={() =>
                          void run(gt`Could not run the routine`, () =>
                            runNow({ environmentId, input: { id: task.id } }),
                          )
                        }
                      />
                    }
                  >
                    <PlayIcon />
                  </SharedTooltipTrigger>
                )}
                <SharedTooltipTrigger
                  label={gt`Remove routine`}
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={gt`Remove ${{ title: task.title }}`}
                      disabled={!canChange || busy}
                      onClick={() => void remove(task)}
                    />
                  }
                >
                  <Trash2Icon />
                </SharedTooltipTrigger>
                <Switch
                  checked={task.enabled}
                  disabled={!canChange || busy}
                  aria-label={
                    task.enabled
                      ? gt`Pause ${{ title: task.title }}`
                      : gt`Resume ${{ title: task.title }}`
                  }
                  onCheckedChange={(enabled) =>
                    void run(gt`Could not update the routine`, () =>
                      setEnabled({ environmentId, input: { id: task.id, enabled } }),
                    )
                  }
                />
              </li>
            ))}
          </ul>
        )}
        {draft !== null ? (
          <form
            id="teammate-routine"
            className="space-y-4 rounded-lg border border-border p-4"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <RoutineFields
              draft={draft}
              timeZone={timeZone}
              onChange={(change) => setDraft({ ...draft, ...change })}
            />
          </form>
        ) : mainThread === null ? (
          <p className="text-sm text-muted-foreground">
            <T>Open the conversation once to add routines.</T>
          </p>
        ) : null}
        <Button
          size="sm"
          variant="link"
          className="-ms-2.5"
          onClick={() => {
            onClose();
            void navigate({ to: "/settings/scheduled-tasks", search: { environmentId } });
          }}
        >
          <T>More options in Scheduled tasks</T>
        </Button>
      </DialogPanel>
      <DialogFooter>
        {draft === null ? (
          <>
            <Button variant="outline" onClick={onClose}>
              <T context="button, closes the dialog">Close</T>
            </Button>
            <Button
              disabled={!canChange || mainThread === null || routines === null}
              onClick={() => setDraft(EMPTY_ROUTINE)}
            >
              <PlusIcon />
              <T>New routine</T>
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" disabled={busy} onClick={() => setDraft(null)}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              form="teammate-routine"
              disabled={busy || !canChange || !routineIsComplete(draft)}
            >
              <T>Add routine</T>
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}
