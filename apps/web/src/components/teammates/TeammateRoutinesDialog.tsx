import { teammateEventDraftOf } from "@t3tools/client-runtime/teammate-event-draft";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { teammateEventInstructions } from "@t3tools/contracts/teammateEvents";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { randomUUID } from "../../lib/utils";
import { readEnvironmentScope } from "../../state/session";
import { useTeammate, useTeammateEvents } from "../../state/teammates";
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
import { RoutineEventHistory } from "./RoutineEventHistory";
import { RoutineEventTest } from "./RoutineEventTest";
import { RoutineFields } from "./RoutineFields";
import { TeammateFace } from "./TeammateFace";
import { useCanChangeTeammate } from "./TeammateMenu";
import type { RoutinesStart } from "./teammateDialogStore";
import { EMPTY_ROUTINE, type RoutineDraft, routineIsComplete } from "./teammateDraft";
import { routineFailureMessage } from "./teammateEventText";
import { useSaveRoutine } from "./useSaveRoutine";
import { NewRoutineButton, RoutineList, useRoutinePreview } from "./TeammateRoutinesPanel";
import { useTeammateActions } from "./useTeammateActions";
import { useTeammateRoutines } from "./useTeammateRoutines";

type View = { readonly kind: "list" } | RoutinesStart;

export function TeammateRoutinesDialog(props: {
  readonly teammateKey: string;
  readonly start: RoutinesStart | undefined;
  /** Opened from a list of routines, which is where leaving this one goes back to. */
  readonly closesWhenDone: boolean;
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
        <RoutinesContent
          entry={entry}
          view={view}
          closesWhenDone={props.closesWhenDone}
          onViewChange={setView}
          onClose={props.onClose}
        />
      </DialogPopup>
    </Dialog>
  );
}

function RoutinesContent({
  entry,
  view,
  closesWhenDone,
  onViewChange: setView,
  onClose,
}: {
  readonly entry: TeammateEntry;
  readonly view: View;
  readonly closesWhenDone: boolean;
  readonly onViewChange: (view: View | ((current: View) => View)) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const root = useRef<HTMLDivElement>(null);
  const { environmentId, teammate } = entry;
  const { openConversation } = useTeammateActions();
  const canChange = useCanChangeTeammate(entry);
  const { routines, timeZone, error } = useTeammateRoutines(entry);
  const events = useTeammateEvents(environmentId);
  const previewRoutine = useRoutinePreview(entry);

  const taskId = "taskId" in view ? view.taskId : null;
  const task = routines?.find((candidate) => candidate.id === taskId) ?? null;
  const routine = events.list?.routines.find((candidate) => candidate.taskId === taskId);

  const focusAction = (action: string) =>
    root.current?.querySelector<HTMLElement>(`[data-routine-action="${action}"]`)?.focus();

  const back = () => {
    if (closesWhenDone) {
      onClose();
      return;
    }
    const from = taskId === null ? "new" : `${view.kind}:${taskId}`;
    // The list has to be there for the focus to return to the button that was used.
    flushSync(() => setView({ kind: "list" }));
    focusAction(from);
  };

  const openTest = async (tested: ScheduledTaskId) => {
    setView({ kind: "test", taskId: tested, preview: null });
    const preview = await previewRoutine(tested);
    setView((current) =>
      current.kind === "test" && current.taskId === tested ? { ...current, preview } : current,
    );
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
            <RoutineList
              entry={entry}
              onOpen={(start) => {
                if (start.kind === "test") void openTest(start.taskId);
                else setView(start);
              }}
              onLeave={onClose}
            />
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              <T context="button, closes the dialog">Close</T>
            </Button>
            <NewRoutineButton entry={entry} onOpen={setView} />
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
