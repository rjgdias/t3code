import {
  CODE_TEAM_ROLES,
  type CodeTeamMix,
  type CodeTeamRole,
  suggestCodeTeam,
  suggestedModelOf,
} from "@t3tools/client-runtime/code-team";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  MAX_TEAMMATES,
  type Teammate,
  TEAMMATE_JOB_MAX_BYTES,
  TEAMMATE_NAME_MAX_LENGTH,
  TeammateId,
  teammateJobBytes,
  type TeammateRole,
} from "@t3tools/contracts/teammate";
import { TEAMMATE_PASS_LIMIT } from "@t3tools/contracts/teammateRequest";
import { useRouter } from "@tanstack/react-router";
import { startingRuntimeMode } from "@t3tools/shared/teammateRole";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { BookOpenIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { cn, randomUUID } from "../../lib/utils";
import { useFactorySupported } from "../../state/factory";
import { serverEnvironment } from "../../state/server";
import { useTeammates } from "../../state/teammates";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { runtimeModeConfig, runtimeModeDenial } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { Textarea } from "../ui/textarea";
import { draftProject, projectKeyOf } from "./teammateDraft";
import { ReuseMemoryField, useReusableMemory } from "./ReuseMemoryField";
import { openTeammateDialog } from "./teammateDialogStore";
import { TeamGuideDialog } from "./TeamGuideDialog";
import { TeammateFace } from "./TeammateFace";
import { TeammateFacePicker } from "./TeammateFacePicker";
import {
  TeammateModelField,
  TeammatePermissionField,
  TeammateProjectSelect,
  useTeammateProjects,
  useTeammateSetup,
} from "./TeammateSetupFields";
import { teammateFailureMessage, teammateFailureReason } from "./useTeammateActions";

interface MemberDraft {
  readonly included: boolean;
  readonly name: string;
  readonly job: string;
  readonly face: string;
  readonly color: string;
  /** Null follows the suggestion. */
  readonly modelSelection: ModelSelection | null;
  /** Null follows the role: those who check ask first, the others use the project's mode. */
  readonly runtimeMode: RuntimeMode | null;
  readonly reuseMemory: boolean;
}
type Drafts = Readonly<Record<TeammateRole, MemberDraft>>;

/** Where the dialog is: choosing, saving one by one, or showing what was made. */
type Progress =
  | { readonly step: "edit"; readonly failure: string | null }
  | { readonly step: "creating"; readonly index: number; readonly total: number }
  | { readonly step: "created" }
  | { readonly step: "undoing" }
  | { readonly step: "undone"; readonly kept: ReadonlyArray<string> };

export function CodeTeamDialog(props: {
  readonly project: ScopedProjectRef | undefined;
  readonly include: ReadonlyArray<TeammateRole> | undefined;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [projectKey, setProjectKey] = useState(() =>
    props.project
      ? projectKeyOf({ environmentId: props.project.environmentId, id: props.project.projectId })
      : "",
  );
  const { connected, projects } = useTeammateProjects({ environmentId: null, projectKey });
  const project = draftProject(projects, projectKey, true).chosen;
  return (
    <Dialog
      open
      // A stray click outside would discard the draft; Escape and Cancel still close it.
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup className="max-h-[85dvh] max-w-[640px]">
        {project === undefined ? (
          <>
            <DialogHeader>
              <DialogTitle>
                <T>Create a code team</T>
              </DialogTitle>
              <DialogDescription>
                {connected.size === 0 ? (
                  <T>
                    Connect to an environment where you can start threads. If it runs an older T3
                    Code, update it first.
                  </T>
                ) : (
                  <T>A team works in a project. Add a project first.</T>
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={props.onClose}>
                <T context="button, closes the dialog">Close</T>
              </Button>
              {connected.size > 0 ? (
                <Button
                  onClick={() => {
                    props.onClose();
                    openCommandPalette({ open: "add-project" });
                  }}
                >
                  <T>Add project</T>
                </Button>
              ) : null}
            </DialogFooter>
          </>
        ) : (
          <CodeTeamForm
            // Providers, models and who is already there belong to one machine.
            key={project.environmentId}
            project={project}
            projects={projects}
            connected={connected}
            include={props.include ?? []}
            onProjectChange={(next) => setProjectKey(projectKeyOf(next))}
            onBusyChange={setBusy}
            onClose={props.onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function CodeTeamForm(props: {
  readonly project: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly connected: ReturnType<typeof useTeammateProjects>["connected"];
  readonly include: ReadonlyArray<TeammateRole>;
  readonly onProjectChange: (project: EnvironmentProject) => void;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const id = useId();
  const router = useRouter();
  const { project, onClose } = props;
  const { environmentId } = project;
  const setup = useTeammateSetup(project);
  const suggestion = suggestCodeTeam(setup.source, project);
  const entries = useTeammates().filter((entry) => entry.environmentId === environmentId);
  const [drafts, setDrafts] = useState<Drafts>(
    () =>
      Object.fromEntries(
        CODE_TEAM_ROLES.map(({ role, name, job, face, color, isOptional }) => [
          role,
          {
            included: isOptional !== true || props.include.includes(role),
            name: m(name),
            job: m(job),
            face,
            color,
            modelSelection: null,
            runtimeMode: null,
            reuseMemory: true,
          },
        ]),
      ) as unknown as Drafts,
  );
  // Kept over retries, so a create whose answer got lost is found instead of made twice.
  const [ids] = useState(
    () => new Map(CODE_TEAM_ROLES.map(({ role }) => [role, TeammateId.make(randomUUID())])),
  );
  const [created, setCreated] = useState<ReadonlyMap<TeammateRole, Teammate>>(() => new Map());
  const [expanded, setExpanded] = useState<TeammateRole | null>(null);
  const [showsGuide, setShowsGuide] = useState(false);
  const [progress, setProgress] = useState<Progress>({ step: "edit", failure: null });
  const working = useRef(false);
  const saveTeammate = useAtomCommand(serverEnvironment.saveTeammate, { reportFailure: false });
  const deleteTeammate = useAtomCommand(serverEnvironment.deleteTeammate, { reportFailure: false });

  const hasMemory = useReusableMemory(environmentId);

  const takenBy = (role: TeammateRole) =>
    entries.find(
      ({ teammate }) =>
        teammate.role === role &&
        teammate.projectId === project.id &&
        teammate.id !== created.get(role)?.id,
    )?.teammate;
  // An older server knows none of these roles.
  const hasFactory = useFactorySupported(environmentId);
  const members = CODE_TEAM_ROLES.filter(({ isOptional }) => hasFactory || isOptional !== true).map(
    (definition) => {
      const { role, twin } = definition;
      const draft = drafts[role];
      const other =
        twin === undefined
          ? null
          : (takenBy(twin) ?? created.get(twin) ?? drafts[twin]).modelSelection;
      const modelSelection =
        draft.modelSelection ?? suggestedModelOf(definition, suggestion, other);
      const wantedMode = draft.runtimeMode ?? startingRuntimeMode(role);
      const runtimeMode = setup.permissionFor(modelSelection, wantedMode).mode;
      const denial = runtimeModeDenial(setup.source.managedPolicy, runtimeMode, m);
      const mine = created.get(role);
      const taken = takenBy(role);
      return {
        definition,
        draft,
        modelSelection,
        wantedMode,
        runtimeMode,
        denial,
        mine,
        taken,
        hasMemory: hasMemory(draft.name),
        complete:
          draft.name.trim() !== "" &&
          draft.job.trim() !== "" &&
          teammateJobBytes(draft.job.trim()) <= TEAMMATE_JOB_MAX_BYTES &&
          modelSelection !== null &&
          denial === undefined,
      };
    },
  );
  const pending = members.filter(
    ({ draft, taken, mine }) => draft.included && taken === undefined && mine === undefined,
  );
  const room = MAX_TEAMMATES - entries.length;
  const overLimit = pending.length > room;
  const allTaken = created.size === 0 && members.every(({ taken }) => taken !== undefined);
  const busy = progress.step === "creating" || progress.step === "undoing";
  const existing = members.filter(({ taken }) => taken !== undefined);
  const isCompleting = existing.length > 0;
  const has = (role: TeammateRole) =>
    members.some(
      (member) =>
        member.definition.role === role &&
        (member.draft.included || member.taken !== undefined || member.mine !== undefined),
    );
  const isHalfPair = has("programmer-2") !== has("reviewer-2");

  const work = async (task: () => Promise<Progress>) => {
    if (working.current) return;
    working.current = true;
    props.onBusyChange(true);
    setExpanded(null);
    setProgress(await task());
    working.current = false;
    props.onBusyChange(false);
  };

  const create = () =>
    work(async () => {
      let failure: string | null = null;
      for (const [index, member] of pending.entries()) {
        const { definition, draft, modelSelection, runtimeMode } = member;
        if (modelSelection === null) continue;
        setProgress({ step: "creating", index: index + 1, total: pending.length });
        const result = await saveTeammate({
          environmentId,
          input: {
            id: ids.get(definition.role)!,
            name: draft.name.trim(),
            job: draft.job.trim(),
            face: draft.face,
            color: draft.color,
            hidden: false,
            projectId: project.id,
            modelSelection,
            runtimeMode,
            role: definition.role,
            ...(member.hasMemory && draft.reuseMemory ? { reuseMemory: true } : {}),
          },
        });
        if (result._tag === "Success") {
          setCreated((current) => new Map(current).set(definition.role, result.value.teammate));
        } else if (teammateFailureReason(result) !== "role-taken") {
          failure ??= teammateFailureMessage(result, m);
        }
      }
      return failure === null ? { step: "created" } : { step: "edit", failure };
    });

  const undo = () =>
    work(async () => {
      setProgress({ step: "undoing" });
      const kept: string[] = [];
      for (const teammate of created.values()) {
        const result = await deleteTeammate({
          environmentId,
          input: { id: teammate.id, onlyIfUntouched: { updatedAt: teammate.updatedAt } },
        });
        if (result._tag === "Failure" && teammateFailureReason(result) !== "not-found") {
          kept.push(teammate.name);
        }
      }
      return { step: "undone", kept };
    });

  if (progress.step === "created" || progress.step === "undoing" || progress.step === "undone") {
    const names = [...created.values()];
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            {progress.step === "undone" ? <T>Team creation undone</T> : <T>Your team is ready</T>}
          </DialogTitle>
          <DialogDescription>
            {progress.step !== "undone" ? (
              <T>Type @ in any conversation to call someone. Nothing is running yet.</T>
            ) : progress.kept.length === 0 ? (
              <T>Everyone created here was removed.</T>
            ) : (
              gt`Kept, because they were edited or used, or could not be removed: ${{ names: progress.kept.join(", ") }}`
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="space-y-2" aria-live="polite">
            {(progress.step === "undone"
              ? names.filter(({ name }) => progress.kept.includes(name))
              : names
            ).map((teammate) => (
              <li key={teammate.id} className="flex items-center gap-3 text-sm">
                <TeammateFace face={teammate.face} color={teammate.color} className="size-8" />
                <span className="min-w-0 truncate" dir={textDirection(teammate.name)}>
                  {teammate.name}
                </span>
              </li>
            ))}
          </ul>
        </DialogPanel>
        <DialogFooter>
          {progress.step === "created" && created.has("gatekeeper") ? (
            <Button
              variant="outline"
              onClick={() =>
                openTeammateDialog({
                  kind: "gatekeeper",
                  project: { environmentId, projectId: project.id },
                })
              }
            >
              <T>Set up the Gatekeeper</T>
            </Button>
          ) : null}
          {progress.step !== "undone" && names.length > 0 ? (
            <Button variant="outline" disabled={busy} onClick={() => void undo()}>
              {busy ? <T>Undoing…</T> : <T>Undo creation</T>}
            </Button>
          ) : null}
          <Button disabled={busy} onClick={onClose}>
            <T context="button, closes a finished dialog">Done</T>
          </Button>
        </DialogFooter>
      </>
    );
  }

  const change = (role: TeammateRole, next: Partial<MemberDraft>) =>
    setDrafts((current) => ({ ...current, [role]: { ...current[role], ...next } }));

  const rowsOf = (isOptional: boolean) => {
    const rows = members.filter(
      ({ definition, taken }) =>
        taken === undefined && (definition.isOptional === true) === isOptional,
    );
    return rows.length === 0 ? null : (
      <ul className="divide-y divide-border rounded-lg border border-border">
        {rows.map((member) => (
          <CodeTeamMemberRow
            key={member.definition.role}
            {...member}
            setup={setup}
            disabled={busy}
            expanded={expanded === member.definition.role}
            onExpandedChange={(open) => setExpanded(open ? member.definition.role : null)}
            onChange={(next) => change(member.definition.role, next)}
          />
        ))}
      </ul>
    );
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {isCompleting ? <T>Complete the team</T> : <T>Create a code team</T>}
        </DialogTitle>
        <DialogDescription>
          <T>Change anything you like. Creating the team starts no run.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-project`}>
              <T>Project</T>
            </Label>
            <TeammateProjectSelect
              id={`${id}-project`}
              disabled={busy || created.size > 0}
              projects={props.projects}
              project={project}
              connected={props.connected}
              onChange={props.onProjectChange}
            />
          </div>
          <TeamMixNote
            mix={suggestion.mix}
            writer={setup.instanceOf(suggestion.writer)?.displayName ?? ""}
            checker={setup.instanceOf(suggestion.checker)?.displayName ?? ""}
          />
          {isCompleting ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {gt`Already on the team: ${{
                names: formatConjunctionList(
                  existing.map(({ taken }) => taken!.name),
                  locale,
                  m,
                ),
              }}`}
            </p>
          ) : null}
          {rowsOf(false)}
          {members.some(({ definition, taken }) => definition.isOptional && !taken) ? (
            <section aria-labelledby={`${id}-important`} className="space-y-2">
              <div>
                <h3 id={`${id}-important`} className="text-sm font-semibold">
                  <T>For important work</T>
                </h3>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Two do it and two review. It costs almost twice as much, and only when you say
                    yes.
                  </T>
                </p>
              </div>
              {rowsOf(true)}
              {isHalfPair ? (
                <p role="status" className="text-xs text-warning-foreground">
                  <T>Two that write need two that review. Add both.</T>
                </p>
              ) : null}
            </section>
          ) : null}
          <div>
            <Button size="xs" variant="ghost-muted" onClick={() => setShowsGuide(true)}>
              <BookOpenIcon />
              <T>How to build a good team</T>
            </Button>
          </div>
          {showsGuide ? <TeamGuideDialog onClose={() => setShowsGuide(false)} /> : null}
          <p className="text-muted-foreground text-xs">
            {gt`Up to ${{ count: TEAMMATE_PASS_LIMIT }} handoffs between teammates per request. After that, or when they disagree, you decide.`}
          </p>
        </fieldset>
      </DialogPanel>
      <DialogFooter className="sm:items-center">
        <p
          role="status"
          className={cn(
            "me-auto text-sm text-muted-foreground",
            (overLimit || (progress.step === "edit" && progress.failure !== null)) &&
              "text-destructive-foreground",
          )}
        >
          {progress.step === "creating"
            ? gt`Creating ${{ index: progress.index }} of ${{ total: progress.total }}…`
            : progress.failure !== null
              ? gt`${{ count: created.size }} created. ${{ reason: progress.failure }}`
              : allTaken
                ? gt`Your team is already complete.`
                : overLimit
                  ? gt`This environment has room for ${{ count: Math.max(0, room) }} more. Leave someone out.`
                  : pending.length === 0
                    ? gt`Choose at least one person.`
                    : null}
        </p>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          {created.size > 0 || allTaken ? (
            <T context="button, closes the dialog">Close</T>
          ) : (
            <T>Cancel</T>
          )}
        </Button>
        {created.size > 0 && !busy ? (
          <Button variant="outline" onClick={() => void undo()}>
            <T>Undo creation</T>
          </Button>
        ) : null}
        {suggestion.mix === "none" ? (
          <Button
            onClick={() => {
              onClose();
              void router.navigate({ to: "/settings/providers" });
            }}
          >
            <T>Set up providers</T>
          </Button>
        ) : allTaken ? null : (
          <Button
            type="submit"
            disabled={
              busy || overLimit || pending.length === 0 || pending.some(({ complete }) => !complete)
            }
          >
            {progress.step === "edit" && progress.failure !== null
              ? gt`Try the remaining ${{ count: pending.length }}`
              : gt`Create team`}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}

function TeamMixNote(props: {
  readonly mix: CodeTeamMix;
  readonly writer: string;
  readonly checker: string;
}) {
  const gt = useGT();
  const { writer, checker } = props;
  return (
    <p
      className={cn(
        "text-sm",
        props.mix === "none" ? "text-destructive-foreground" : "text-muted-foreground",
      )}
    >
      {props.mix === "two-providers"
        ? gt`Suggested: ${{ writer }} writes and ${{ checker }} plans and reviews, so the work gets a second view.`
        : props.mix === "two-models"
          ? gt`Only ${{ writer }} is ready, so the plan and the review use another of its models.`
          : props.mix === "one-model"
            ? gt`Only one model is ready, so everyone uses it.`
            : gt`No provider is ready here. Set one up in Settings, under Providers.`}
    </p>
  );
}

function CodeTeamMemberRow(props: {
  readonly definition: CodeTeamRole;
  readonly draft: MemberDraft;
  readonly modelSelection: ModelSelection | null;
  readonly wantedMode: RuntimeMode | null;
  readonly runtimeMode: RuntimeMode;
  /** The policy allows none of the provider's modes. */
  readonly denial: string | undefined;
  readonly mine: Teammate | undefined;
  readonly taken: Teammate | undefined;
  readonly hasMemory: boolean;
  readonly setup: ReturnType<typeof useTeammateSetup>;
  readonly disabled: boolean;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly onChange: (next: Partial<MemberDraft>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { draft, modelSelection, setup, taken, mine } = props;
  const existing = taken ?? mine;
  const mode = runtimeModeConfig[props.runtimeMode];
  const instance = setup.instanceOf(modelSelection);
  const model =
    instance?.models.find(({ slug }) => slug === modelSelection?.model)?.name ??
    modelSelection?.model;
  const tooLong = teammateJobBytes(draft.job.trim()) > TEAMMATE_JOB_MAX_BYTES;
  const name = existing?.name ?? draft.name;
  const included = draft.included && existing === undefined;
  const usesModel = props.definition.role !== "gatekeeper";
  return (
    <li>
      <div className="flex items-center gap-3 p-3">
        <Checkbox
          checked={existing !== undefined || draft.included}
          disabled={props.disabled || existing !== undefined}
          aria-label={gt`Include ${{ name }}`}
          onCheckedChange={(checked) => {
            props.onChange({ included: checked === true });
            if (checked !== true) props.onExpandedChange(false);
          }}
        />
        <TeammateFace
          face={existing?.face ?? draft.face}
          color={existing?.color ?? draft.color}
          className={cn("size-8", !included && existing === undefined && "opacity-50")}
        />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm" dir={textDirection(name)}>
            {name}
          </p>
          <p className="text-muted-foreground text-xs wrap-anywhere">
            {taken !== undefined
              ? gt`Already on the team`
              : mine !== undefined
                ? gt`Created`
                : usesModel
                  ? [instance?.displayName, model, m(mode.label)].filter(Boolean).join(" · ")
                  : gt`Uses no model`}
          </p>
          {included && props.hasMemory && draft.reuseMemory ? (
            <p className="text-muted-foreground text-xs">
              <T>Uses the memory your notes already have</T>
            </p>
          ) : null}
          {included && props.denial !== undefined ? (
            <p className="text-destructive-foreground text-xs wrap-anywhere">{props.denial}</p>
          ) : null}
        </div>
        {existing === undefined ? (
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={props.disabled || !draft.included}
            aria-expanded={props.expanded}
            aria-controls={`${id}-fields`}
            aria-label={gt`Edit ${{ name }}`}
            onClick={() => props.onExpandedChange(!props.expanded)}
          >
            {props.expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </Button>
        ) : null}
      </div>
      {props.expanded && included ? (
        <div id={`${id}-fields`} className="space-y-4 px-3 pb-4 sm:ps-10">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`}>
              <T>Name</T>
            </Label>
            <Input
              id={`${id}-name`}
              value={draft.name}
              maxLength={TEAMMATE_NAME_MAX_LENGTH}
              dir={textDirection(draft.name)}
              onChange={(event) => props.onChange({ name: event.target.value })}
            />
            {props.hasMemory ? (
              <ReuseMemoryField
                checked={draft.reuseMemory}
                onChange={(reuseMemory) => props.onChange({ reuseMemory })}
              />
            ) : null}
          </div>
          <TeammateFacePicker face={draft.face} color={draft.color} onChange={props.onChange} />
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-job`}>
              <T>Job</T>
            </Label>
            <Textarea
              id={`${id}-job`}
              rows={6}
              value={draft.job}
              aria-invalid={tooLong || undefined}
              aria-describedby={tooLong ? `${id}-job-hint` : undefined}
              onChange={(event) => props.onChange({ job: event.target.value })}
            />
            {tooLong ? (
              <p id={`${id}-job-hint`} className="text-destructive-foreground text-xs">
                <T>This job is too long. Shorten it to save.</T>
              </p>
            ) : null}
          </div>
          {usesModel ? (
            <>
              <TeammateModelField
                setup={setup}
                modelSelection={modelSelection}
                disabled={props.disabled}
                onChange={(next) => props.onChange({ modelSelection: next })}
              />
              <TeammatePermissionField
                setup={setup}
                modelSelection={modelSelection}
                wanted={props.wantedMode}
                runtimeMode={props.runtimeMode}
                disabled={props.disabled}
                onChange={(next) => props.onChange({ runtimeMode: next })}
              />
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
