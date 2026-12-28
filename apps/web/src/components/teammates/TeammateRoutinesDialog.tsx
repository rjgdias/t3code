import {
  teammateEventDraftOf,
  teammateEventNamedFilters,
} from "@t3tools/client-runtime/teammate-event-draft";
import { TEAMMATE_EVENT_TEMPLATES } from "@t3tools/client-runtime/teammate-event-templates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  isTeammateEventTask,
  type TeammateEventPreviewResult,
  type TeammateEventRoutine,
  teammateEventInstructions,
} from "@t3tools/contracts/teammateEvents";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { MoreHorizontalIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useTeammate, useTeammateEvents } from "../../state/teammates";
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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { RoutineEventHistory } from "./RoutineEventHistory";
import { RoutineEventStatus } from "./RoutineEventStatus";
import { RoutineEventTest } from "./RoutineEventTest";
import { RoutineFields } from "./RoutineFields";
import { TeammateFace } from "./TeammateFace";
import { useCanChangeTeammate } from "./TeammateMenu";
import type { RoutinesStart } from "./teammateDialogStore";
import { EMPTY_ROUTINE, type RoutineDraft, routineIsComplete } from "./teammateDraft";
import { EVENT_SCOPE_TEXT, EVENT_WHO_TEXT, routineFailureMessage } from "./teammateEventText";
import { useSaveRoutine } from "./useSaveRoutine";
import { useTeammateActions } from "./useTeammateActions";
import { useTeammateRoutines } from "./useTeammateRoutines";

type Preview = AtomCommandResult<TeammateEventPreviewResult, unknown>;

type View =
  | { readonly kind: "list" }
  | RoutinesStart
  | { readonly kind: "test"; readonly taskId: ScheduledTaskId; readonly preview: Preview | null };

export function TeammateRoutinesDialog(props: {
  readonly teammateKey: string;
  readonly start: RoutinesStart | undefined;
  readonly onClose: () => void;
}) {
  const entry = useTeammate(props.teammateKey);
  const [view, setView] = useState<View>(props.start ?? { kind: "list" });
  // Another client deleted the teammate while this was open.
  if (entry === null) return null;
  return (
    <Dialog
      open
      // A stray click outside would discard the draft; Escape and Cancel still close it.
      disablePointerDismissal={view.kind === "new" || view.kind === "edit"}
      onOpenChange={(open) => !open && props.onClose()}
    >
      <DialogPopup className="max-w-[560px]">
        <RoutinesContent entry={entry} view={view} onViewChange={setView} onClose={props.onClose} />
      </DialogPopup>
    </Dialog>
  );
}

function RoutinesContent({
  entry,
  view,
  onViewChange: setView,
  onClose,
}: {
  readonly entry: TeammateEntry;
  readonly view: View;
  readonly onViewChange: (view: View | ((current: View) => View)) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const root = useRef<HTMLDivElement>(null);
  const { environmentId, teammate } = entry;
  const { openConversation } = useTeammateActions();
  const canChange = useCanChangeTeammate(entry);
  const { routines, timeZone, error } = useTeammateRoutines(entry);
  const events = useTeammateEvents(environmentId);
  const previewEvent = useAtomCommand(serverEnvironment.previewTeammateEvent, {
    reportFailure: false,
  });

  const taskId = "taskId" in view ? view.taskId : null;
  const task = routines?.find((candidate) => candidate.id === taskId) ?? null;
  const routine = events.list?.routines.find((candidate) => candidate.taskId === taskId);

  const focusAction = (action: string) =>
    root.current?.querySelector<HTMLElement>(`[data-routine-action="${action}"]`)?.focus();

  const back = () => {
    const from = taskId === null ? "new" : `${view.kind}:${taskId}`;
    // The list has to be there for the focus to return to the button that was used.
    flushSync(() => setView({ kind: "list" }));
    focusAction(from);
  };

  const openTest = async (tested: ScheduledTask) => {
    const saved = events.list?.routines.find((candidate) => candidate.taskId === tested.id);
    if (saved === undefined) return;
    setView({ kind: "test", taskId: tested.id, preview: null });
    const preview = await previewEvent({
      environmentId,
      input: {
        teammateId: teammate.id,
        instructions: teammateEventInstructions(tested.prompt) ?? tested.prompt,
        trigger: saved.trigger,
        scope: saved.scope,
      },
    });
    setView((current) =>
      current.kind === "test" && current.taskId === tested.id ? { ...current, preview } : current,
    );
  };

  const openTasks = (search: { readonly taskId?: ScheduledTaskId } = {}) => {
    onClose();
    void navigate({ to: "/settings/scheduled-tasks", search: { environmentId, ...search } });
  };

  const title =
    view.kind === "new"
      ? gt`New routine`
      : view.kind === "edit"
        ? gt`Edit routine`
        : view.kind === "history"
          ? gt`Event history`
          : view.kind === "test"
            ? gt`Test the routine`
            : gt`${{ name: teammate.name }}'s routines`;

  return (
    <div ref={root} className="contents">
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2">
            <TeammateFace face={teammate.face} color={teammate.color} />
            <span className="min-w-0 truncate">{title}</span>
          </span>
        </DialogTitle>
        <DialogDescription>
          {view.kind === "history" || view.kind === "test" ? (
            <bdi>{task?.title}</bdi>
          ) : (
            <T>Choose when your teammate should work. It uses no tokens while it waits.</T>
          )}
        </DialogDescription>
      </DialogHeader>
      {view.kind === "new" ? (
        <RoutineForm
          entry={entry}
          initial={view.draft}
          commandId={view.commandId}
          task={null}
          timeZone={timeZone}
          onDone={back}
          onClose={onClose}
        />
      ) : view.kind === "edit" ? (
        task !== null && events.list !== null ? (
          <RoutineForm
            entry={entry}
            initial={null}
            commandId={null}
            task={task}
            timeZone={timeZone}
            onDone={back}
            onClose={onClose}
          />
        ) : (
          <Waiting
            text={error ?? events.error}
            missing={routines !== null && task === null}
            onBack={back}
          />
        )
      ) : view.kind === "history" ? (
        <RoutineEventHistory
          environmentId={environmentId}
          taskId={view.taskId}
          onBack={back}
          onClose={onClose}
        />
      ) : view.kind === "test" ? (
        <RoutineEventTest
          environmentId={environmentId}
          taskId={view.taskId}
          paused={task?.enabled === false}
          canRun={canChange && routine !== undefined}
          preview={view.preview}
          onBack={back}
          onHistory={() => setView({ kind: "history", taskId: view.taskId })}
          onOpenConversation={() => {
            onClose();
            void openConversation(entry);
          }}
        />
      ) : (
        <>
          <DialogPanel>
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
                <T>No routines yet.</T>
              </p>
            ) : (
              <ul className="m-0 divide-y divide-border p-0">
                {routines.map((listed, index) => (
                  <RoutineRow
                    key={listed.id}
                    entry={entry}
                    task={listed}
                    timeZone={timeZone}
                    canChange={canChange}
                    routine={events.list?.routines.find(({ taskId: id }) => id === listed.id)}
                    onEdit={() =>
                      isTeammateEventTask(listed)
                        ? setView({ kind: "edit", taskId: listed.id })
                        : openTasks({ taskId: listed.id })
                    }
                    onTest={() => void openTest(listed)}
                    onHistory={() => setView({ kind: "history", taskId: listed.id })}
                    onRemoved={() => {
                      const near = routines[index + 1] ?? routines[index - 1];
                      focusAction(near === undefined ? "new" : `edit:${near.id}`);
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
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              <T context="button, closes the dialog">Close</T>
            </Button>
            <Button
              data-routine-action="new"
              disabled={!canChange || entry.mainThread === null || routines === null}
              onClick={() =>
                setView({
                  kind: "new",
                  draft: EMPTY_ROUTINE,
                  commandId: CommandId.make(randomUUID()),
                })
              }
            >
              <PlusIcon />
              <T>New routine</T>
            </Button>
          </DialogFooter>
        </>
      )}
    </div>
  );
}

function Waiting(props: {
  readonly text: string | null;
  readonly missing: boolean;
  readonly onBack: () => void;
}) {
  return (
    <>
      <DialogPanel>
        {props.text !== null ? (
          <p role="alert" className="text-sm text-destructive-foreground">
            {props.text}
          </p>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {props.missing ? <T>This routine no longer exists.</T> : <T>Loading routines…</T>}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={props.onBack}>
          <T>Back</T>
        </Button>
      </DialogFooter>
    </>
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
                ) : (
                  <T>Not scheduled</T>
                )}
              </>
            )}
          </p>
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

/** The button that opened the form is gone, and the focus with it. Outside, so it runs once. */
const focusFirstChoice = (form: HTMLFormElement | null) =>
  form
    ?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"], [role="combobox"]')
    ?.focus();

function RoutineForm({
  entry,
  initial,
  commandId,
  task,
  timeZone,
  onDone,
  onClose,
}: {
  readonly entry: TeammateEntry;
  readonly initial: RoutineDraft | null;
  readonly commandId: CommandId | null;
  /** The event routine being edited. Null makes a new one. */
  readonly task: ScheduledTask | null;
  readonly timeZone: string | undefined;
  readonly onDone: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environmentId, teammate, mainThread } = entry;
  const canChange = useCanChangeTeammate(entry);
  const events = useTeammateEvents(environmentId);
  const saveRoutine = useSaveRoutine();
  const [saveId] = useState(() => commandId ?? CommandId.make(randomUUID()));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RoutineDraft>(() => {
    if (task === null) return initial ?? EMPTY_ROUTINE;
    const saved = events.list?.routines.find((routine) => routine.taskId === task.id);
    const instructions = teammateEventInstructions(task.prompt) ?? task.prompt;
    return {
      ...EMPTY_ROUTINE,
      kind: "event",
      title: task.title,
      event:
        saved === undefined
          ? { ...EMPTY_ROUTINE.event, instructions }
          : teammateEventDraftOf(saved, instructions, m),
    };
  });
  const blocked = saving || !canChange || mainThread === null || !routineIsComplete(draft);

  const submit = async () => {
    if (blocked || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (draft.kind === "webhook") {
      onClose();
      await navigate({
        to: "/settings/scheduled-tasks",
        search: { environmentId, webhookThreadId: mainThread.id },
      });
      return;
    }
    setSaving(true);
    setError(null);
    const result = await saveRoutine({
      environmentId,
      teammateId: teammate.id,
      draft,
      target: {
        threadId: mainThread.id,
        projectId: mainThread.projectId,
        modelSelection: mainThread.modelSelection,
        runtimeMode: mainThread.runtimeMode,
      },
      commandId: saveId,
      taskId: task?.id,
    });
    setSaving(false);
    if (result._tag !== "Failure") onDone();
    else if (!isAtomCommandInterrupted(result)) setError(routineFailureMessage(result, m));
  };

  return (
    <form
      ref={focusFirstChoice}
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogPanel>
        <fieldset disabled={saving} className="min-w-0">
          <RoutineFields
            draft={draft}
            timeZone={timeZone}
            offersEvents={events.supported}
            editing={task !== null}
            webhookNote={
              <T>
                The next step opens Scheduled tasks, with this conversation already chosen. There
                you get the address the other service calls.
              </T>
            }
            onChange={(change) => setDraft({ ...draft, ...change })}
          />
        </fieldset>
        {error !== null ? (
          <p role="alert" className="text-sm text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={saving} onClick={onDone}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={blocked}>
          {draft.kind === "webhook"
            ? gt`Set up the webhook`
            : task === null
              ? gt`Add routine`
              : gt`Save`}
        </Button>
      </DialogFooter>
    </form>
  );
}
