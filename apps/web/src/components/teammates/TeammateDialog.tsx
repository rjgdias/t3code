import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { teammateKey, type TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { CODE_TEAM_ROLES } from "@t3tools/client-runtime/code-team";
import { TEAMMATE_TEMPLATES } from "@t3tools/client-runtime/teammate-templates";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  TEAMMATE_JOB_MAX_BYTES,
  TEAMMATE_NAME_MAX_LENGTH,
  type Teammate,
  TeammateId,
  teammateJobBytes,
} from "@t3tools/contracts/teammate";
import { useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useId, useRef, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { cn, randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useTeammate, useTeammateEvents } from "../../state/teammates";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ReuseMemoryField, useReusableMemory } from "./ReuseMemoryField";
import { RoutineFields } from "./RoutineFields";
import { TeammateFace } from "./TeammateFace";
import { TeammateFacePicker } from "./TeammateFacePicker";
import {
  TeammateModelField,
  TeammateProjectSelect,
  useTeammateProjects,
  useTeammateSetup,
} from "./TeammateSetupFields";
import {
  draftOfTeammate,
  draftProject,
  EMPTY_ROUTINE,
  projectKeyOf,
  type RoutineDraft,
  routineIsComplete,
  type TeammateDraft,
} from "./teammateDraft";
import { openTeammateDialog } from "./teammateDialogStore";
import { routineFailureMessage } from "./teammateEventText";
import { useSaveRoutine } from "./useSaveRoutine";
import { teammateFailureMessage, teammateFailureReason } from "./useTeammateActions";

export function TeammateDialog(props: {
  /** Null creates one. */
  readonly teammateKey: string | null;
  readonly project: ScopedProjectRef | undefined;
  readonly onClose: () => void;
}) {
  const entry = useTeammate(props.teammateKey);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      // A stray click outside would discard the draft; Escape and Cancel still close it.
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !saving) props.onClose();
      }}
    >
      <DialogPopup className="max-w-[560px]">
        {props.teammateKey !== null && entry === null ? (
          <>
            <DialogHeader>
              <DialogTitle>
                <T>This teammate no longer exists.</T>
              </DialogTitle>
            </DialogHeader>
            <DialogFooter>
              <Button onClick={props.onClose}>
                <T context="button, closes the dialog">Close</T>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <TeammateForm
            entry={entry}
            project={props.project}
            saving={saving}
            onSavingChange={setSaving}
            onClose={props.onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function TeammateForm({
  entry,
  project: initialProject,
  saving,
  onSavingChange: setSaving,
  onClose,
}: {
  readonly entry: TeammateEntry | null;
  readonly project: ScopedProjectRef | undefined;
  readonly saving: boolean;
  readonly onSavingChange: (saving: boolean) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const router = useRouter();
  const [draft, setDraft] = useState<TeammateDraft>(() =>
    entry !== null
      ? draftOfTeammate(entry)
      : {
          name: "",
          job: "",
          face: "smile",
          color: "blue",
          projectKey: initialProject
            ? projectKeyOf({
                environmentId: initialProject.environmentId,
                id: initialProject.projectId,
              })
            : "",
          modelSelection: null,
        },
  );
  const { connected, projects } = useTeammateProjects({
    environmentId: entry?.environmentId ?? null,
    projectKey: draft.projectKey,
  });
  const { chosen: project, settingsFrom } = draftProject(
    projects,
    draft.projectKey,
    entry === null,
  );
  const [step, setStep] = useState<"start" | "review">(entry === null ? "start" : "review");
  const [sentence, setSentence] = useState("");
  const [startedFrom, setStartedFrom] = useState<string | null>(null);
  const [base, setBase] = useState<Teammate | null>(entry?.teammate ?? null);
  const [routine, setRoutine] = useState<RoutineDraft | null>(null);
  // Kept over retries, so a create whose answer got lost is found instead of made twice.
  const [newId] = useState(() => TeammateId.make(randomUUID()));
  const submitting = useRef(false);
  const saveTeammate = useAtomCommand(serverEnvironment.saveTeammate, { reportFailure: false });
  const saveRoutine = useSaveRoutine();
  const [routineCommandId] = useState(() => CommandId.make(randomUUID()));

  const [reuseMemory, setReuseMemory] = useState(true);
  const hasMemory = useReusableMemory(
    entry === null ? (settingsFrom?.environmentId ?? null) : null,
  )(draft.name);

  const change = (next: Partial<TeammateDraft>) => setDraft((current) => ({ ...current, ...next }));
  const jobBytes = teammateJobBytes(draft.job.trim());
  const changedElsewhere =
    entry !== null && base !== null && entry.teammate.updatedAt !== base.updatedAt;

  const start = (from: string, next: Partial<TeammateDraft>) => {
    // Going back and forth keeps what was edited; only a different start replaces it.
    if (from !== startedFrom) {
      change(next);
      setStartedFrom(from);
    }
    setStep("review");
  };

  const submit = async (setup: TeammateSetup) => {
    const name = draft.name.trim();
    const job = draft.job.trim();
    if (
      submitting.current ||
      project === undefined ||
      setup.modelSelection === null ||
      name === "" ||
      job === "" ||
      jobBytes > TEAMMATE_JOB_MAX_BYTES ||
      changedElsewhere ||
      (routine !== null && !routineIsComplete(routine))
    ) {
      return;
    }
    const { environmentId } = project;
    submitting.current = true;
    setSaving(true);
    const result = await saveTeammate({
      environmentId,
      input: {
        id: base?.id ?? newId,
        ...(base === null
          ? hasMemory && reuseMemory
            ? { reuseMemory }
            : {}
          : { expectedUpdatedAt: base.updatedAt }),
        name,
        job,
        face: draft.face,
        color: draft.color,
        hidden: base?.hidden ?? false,
        projectId: project.id,
        modelSelection: setup.modelSelection,
        runtimeMode: setup.runtimeMode,
      },
    });
    const release = () => {
      submitting.current = false;
      setSaving(false);
    };
    if (result._tag === "Failure") {
      release();
      // The banner explains a newer version once it arrives; the draft stays.
      if (
        !isAtomCommandInterrupted(result) &&
        (base === null || teammateFailureReason(result) !== "changed-elsewhere")
      )
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not save the teammate`,
            description: teammateFailureMessage(result, m),
          }),
        );
      return;
    }
    const { teammate } = result.value;
    if (routine !== null && routine.kind !== "webhook") {
      const added = await saveRoutine({
        environmentId,
        teammateId: teammate.id,
        draft: routine,
        target: {
          threadId: teammate.mainThreadId,
          projectId: project.id,
          modelSelection: setup.modelSelection,
          runtimeMode: setup.runtimeMode,
        },
        commandId: routineCommandId,
      });
      if (added._tag === "Failure") {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: gt`${{ name }} was created without the routine`,
            description: routineFailureMessage(added, m),
          }),
        );
        release();
        // The teammate stays; only the routine is left to try again.
        openTeammateDialog({
          kind: "routines",
          key: teammateKey(environmentId, teammate.id),
          start: { kind: "new", draft: routine, commandId: routineCommandId },
        });
        return;
      }
    }
    release();
    onClose();
    if (routine?.kind === "webhook") {
      await router.navigate({
        to: "/settings/scheduled-tasks",
        search: { environmentId, webhookThreadId: teammate.mainThreadId },
      });
    } else if (base === null) {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, teammate.mainThreadId)),
      });
    }
  };

  if (settingsFrom === undefined) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{entry === null ? gt`New teammate` : gt`Edit teammate`}</DialogTitle>
          <DialogDescription>
            {connected.size === 0 ? (
              <T>
                Connect to an environment where you can start threads. If it runs an older T3 Code,
                update it first.
              </T>
            ) : (
              <T>A teammate works in a project. Add a project first.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            <T context="button, closes the dialog">Close</T>
          </Button>
          {connected.size > 0 ? (
            <Button
              onClick={() => {
                onClose();
                openCommandPalette({ open: "add-project" });
              }}
            >
              <T>Add project</T>
            </Button>
          ) : null}
        </DialogFooter>
      </>
    );
  }

  if (step === "start") {
    return (
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          const job = sentence.trim();
          if (job !== "") start(`sentence:${job}`, { job });
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <T>New teammate</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              A teammate is an agent with a name, a job and a conversation that stays. No model runs
              at this step.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-sentence`}>
              <T>What should this teammate do?</T>
            </Label>
            <Textarea
              id={`${id}-sentence`}
              rows={2}
              autoFocus
              value={sentence}
              placeholder={gt`e.g. Look after the documentation and tell me when it is out of date`}
              onChange={(event) => setSentence(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">
              <T>Or start from a template</T>
            </p>
            <button
              type="button"
              onClick={() => openTeammateDialog({ kind: "team", project: initialProject })}
              className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border p-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="flex shrink-0 -space-x-2">
                {CODE_TEAM_ROLES.slice(0, 3).map(({ role, face, color }) => (
                  <TeammateFace key={role} face={face} color={color} className="size-8" />
                ))}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">
                  <T>Create a code team</T>
                </span>
                <span className="block text-xs text-muted-foreground">
                  <T>Planner, programmer, reviewer, tester and documentation, ready to edit.</T>
                </span>
              </span>
            </button>
            <div className="grid gap-2 sm:grid-cols-2">
              {TEAMMATE_TEMPLATES.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  onClick={() =>
                    start(`template:${template.id}`, {
                      name: m(template.name),
                      job: m(template.job),
                      face: template.face,
                      color: template.color,
                    })
                  }
                  className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <TeammateFace
                    face={template.face}
                    color={template.color}
                    className="mt-0.5 size-8"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{m(template.name)}</span>
                    <span className="block text-xs text-muted-foreground">
                      {m(template.summary)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" disabled={sentence.trim() === ""}>
            <T>Continue</T>
          </Button>
        </DialogFooter>
      </form>
    );
  }

  return (
    <TeammateSetupFields
      // The model list belongs to one machine.
      key={settingsFrom.environmentId}
      project={settingsFrom}
      entry={entry}
      modelSelection={draft.modelSelection}
      disabled={saving}
      onModelSelectionChange={(modelSelection) => change({ modelSelection })}
    >
      {(setup) => (
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(setup);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <TeammateFace face={draft.face} color={draft.color} />
                {entry === null ? gt`Review the new teammate` : gt`Edit teammate`}
              </span>
            </DialogTitle>
            {entry === null ? (
              <DialogDescription>
                <T>Change anything you like. No model runs at this step.</T>
              </DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogPanel>
            <fieldset disabled={saving} className="min-w-0 space-y-5">
              {changedElsewhere ? (
                <div
                  role="alert"
                  className="space-y-2 rounded-lg border border-warning/40 p-3 text-sm"
                >
                  <p>
                    <T>
                      This teammate changed elsewhere since you opened it. Your edits are still
                      here.
                    </T>
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setDraft(draftOfTeammate(entry));
                        setBase(entry.teammate);
                      }}
                    >
                      <T>Load the current version</T>
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setBase(entry.teammate)}>
                      <T>Keep my edits</T>
                    </Button>
                  </div>
                </div>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-name`}>
                  <T>Name</T>
                </Label>
                <Input
                  id={`${id}-name`}
                  autoFocus
                  value={draft.name}
                  maxLength={TEAMMATE_NAME_MAX_LENGTH}
                  dir={textDirection(draft.name)}
                  placeholder={gt`e.g. Lia`}
                  onChange={(event) => change({ name: event.target.value })}
                />
                {hasMemory ? (
                  <ReuseMemoryField checked={reuseMemory} onChange={setReuseMemory} />
                ) : null}
              </div>
              <TeammateFacePicker face={draft.face} color={draft.color} onChange={change} />
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-job`}>
                  <T>Job</T>
                </Label>
                <Textarea
                  id={`${id}-job`}
                  rows={3}
                  value={draft.job}
                  aria-invalid={jobBytes > TEAMMATE_JOB_MAX_BYTES || undefined}
                  aria-describedby={`${id}-job-hint`}
                  onChange={(event) => change({ job: event.target.value })}
                />
                <p
                  id={`${id}-job-hint`}
                  className={cn(
                    "text-xs text-muted-foreground",
                    jobBytes > TEAMMATE_JOB_MAX_BYTES && "text-destructive-foreground",
                  )}
                >
                  {jobBytes > TEAMMATE_JOB_MAX_BYTES ? (
                    <T>This job is too long. Shorten it to save.</T>
                  ) : (
                    <T>
                      The job guides the agent in every message. It does not limit what the agent
                      can do; the permission mode does.
                    </T>
                  )}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-project`}>
                  <T>Project</T>
                </Label>
                <TeammateProjectSelect
                  id={`${id}-project`}
                  describedBy={project === undefined ? `${id}-project-hint` : undefined}
                  projects={projects}
                  project={project}
                  connected={connected}
                  onChange={(next) =>
                    change({
                      projectKey: projectKeyOf(next),
                      // Another machine has its own providers.
                      ...(next.environmentId === settingsFrom.environmentId
                        ? {}
                        : { modelSelection: null }),
                    })
                  }
                />
                {project === undefined ? (
                  <p
                    id={`${id}-project-hint`}
                    role="alert"
                    className="text-xs text-destructive-foreground"
                  >
                    <T>
                      This teammate's project was removed, with its conversation and routines.
                      Choose another project. Opening the teammate then starts a new conversation
                      there.
                    </T>
                  </p>
                ) : entry?.mainThread && project.id !== entry.mainThread.projectId ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Saving moves the conversation to this project.</T>
                  </p>
                ) : null}
              </div>
              {setup.fields}
              {entry === null ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <Label htmlFor={`${id}-routine`}>
                      <T>Add a routine</T>
                    </Label>
                    <Switch
                      id={`${id}-routine`}
                      checked={routine !== null}
                      onCheckedChange={(on) => setRoutine(on ? EMPTY_ROUTINE : null)}
                    />
                  </div>
                  {routine !== null ? (
                    <RoutineFields
                      draft={routine}
                      timeZone={setup.timeZone}
                      offersEvents={setup.offersEvents}
                      webhookNote={
                        <T>
                          After the teammate is created, Scheduled tasks opens with its conversation
                          already chosen. There you get the address the other service calls.
                        </T>
                      }
                      onChange={(next) => setRoutine({ ...routine, ...next })}
                    />
                  ) : null}
                </div>
              ) : null}
            </fieldset>
          </DialogPanel>
          <DialogFooter>
            {entry === null ? (
              <Button variant="outline" disabled={saving} onClick={() => setStep("start")}>
                <T>Back</T>
              </Button>
            ) : (
              <Button variant="outline" disabled={saving} onClick={onClose}>
                <T>Cancel</T>
              </Button>
            )}
            <Button
              type="submit"
              disabled={
                saving ||
                project === undefined ||
                changedElsewhere ||
                draft.name.trim() === "" ||
                draft.job.trim() === "" ||
                jobBytes > TEAMMATE_JOB_MAX_BYTES ||
                setup.modelSelection === null ||
                (routine !== null && !routineIsComplete(routine))
              }
            >
              {entry === null ? <T>Create teammate</T> : <T>Save</T>}
            </Button>
          </DialogFooter>
        </form>
      )}
    </TeammateSetupFields>
  );
}

interface TeammateSetup {
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly timeZone: string | undefined;
  readonly offersEvents: boolean;
  readonly fields: ReactNode;
}

function TeammateSetupFields(props: {
  readonly project: EnvironmentProject;
  readonly entry: TeammateEntry | null;
  readonly modelSelection: ModelSelection | null;
  readonly disabled: boolean;
  readonly onModelSelectionChange: (selection: ModelSelection) => void;
  readonly children: (setup: TeammateSetup) => ReactNode;
}) {
  const m = useMessages();
  const { project, entry } = props;
  const { environmentId } = project;
  const setup = useTeammateSetup(project);
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
    m,
  );
  const events = useTeammateEvents(environmentId);
  const modelSelection = props.modelSelection ?? setup.defaultModel;
  const runtimeMode =
    entry?.mainThread?.runtimeMode ?? setup.permissionFor(modelSelection, null).mode;
  const mode = runtimeModeConfig[runtimeMode];

  return props.children({
    modelSelection,
    runtimeMode,
    timeZone: tasks.data?.timeZone,
    offersEvents: events.supported,
    fields: (
      <>
        <TeammateModelField
          setup={setup}
          modelSelection={modelSelection}
          disabled={props.disabled}
          onChange={props.onModelSelectionChange}
        />
        <div className="space-y-1">
          <p className="text-sm font-medium">
            <T>Permission mode</T>
          </p>
          <p className="text-sm">
            {entry !== null && entry.mainThread === null ? (
              <T>Open the conversation to see its mode.</T>
            ) : (
              <T>
                <Var>{m(mode.label)}</Var>: <Var>{m(mode.description)}</Var>
              </T>
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            <T>
              The same mode as other threads here. A teammate gets no extra permissions. Change the
              mode in its conversation.
            </T>
          </p>
        </div>
      </>
    ),
  });
}
