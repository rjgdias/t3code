import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectLead } from "@t3tools/client-runtime/maestro";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MAESTRO_MAX_OWN_RULES,
  MAESTRO_OWN_RULE_MAX_LENGTH,
  MAESTRO_OWN_RULES_MAX_BYTES,
  MAESTRO_RULE_ACTIONS,
  type MaestroPlanPolicy,
  type MaestroPreferences,
  maestroOwnRulesBytes,
} from "@t3tools/contracts/maestro";
import { TEAMMATE_NAME_MAX_LENGTH, TeammateId } from "@t3tools/contracts/teammate";
import { useRouter } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useEnvironmentConnected, useEnvironments } from "../../state/environments";
import { useMaestroState } from "../../state/maestro";
import { serverEnvironment } from "../../state/server";
import { useTeammateEnvironments, useTeammates } from "../../state/teammates";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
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
import { Radio, RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  draftLeads,
  draftPreferences,
  type MaestroDraft,
  maestroDraft,
  newOwnRule,
} from "./maestroDraft";
import { MAESTRO_RULE_LABELS } from "./maestroText";
import { NotConnected } from "./NotConnected";
import { openTeammateDialog, type TeammateDialogRequest } from "./teammateDialogStore";
import { TeammateFace } from "./TeammateFace";
import { TeammateFacePicker } from "./TeammateFacePicker";
import {
  TeammateModelField,
  TeammatePermissionField,
  useTeammateProjects,
  useTeammateSetup,
} from "./TeammateSetupFields";
import { useMaestroPlaces } from "./useCreateMaestro";
import { teammateFailureMessage, teammateFailureReason } from "./useTeammateActions";

const JOB = msg(
  "Splits work between the teammates, follows it and brings the results back to one conversation.",
);

const POLICIES: ReadonlyArray<readonly [MaestroPlanPolicy, string]> = [
  ["several", msg("When it involves more than one teammate")],
  ["always", msg("Always")],
  ["never", msg("Never, it can start right away")],
];

const NO_LEAD = "none";

export function MaestroDialog(props: {
  /** The Maestro to change. Null for a new one, and while its environment does not answer. */
  readonly entry: TeammateEntry | null;
  readonly isNew: boolean;
  /** What was filled in before leaving for another dialog. */
  readonly draft: MaestroDraft | undefined;
  readonly onClose: () => void;
}) {
  const { isNew, onClose } = props;
  const [saving, setSaving] = useState(false);
  const [chosen, setChosen] = useState<EnvironmentId | null>(props.draft?.environmentId ?? null);
  const places = useMaestroPlaces();
  // It leaves the list of places the moment it is created, while this dialog still closes.
  const [first] = useState(() => places[0] ?? null);
  const [kept, setKept] = useState<MaestroFormData | null>(null);
  const environmentId = isNew
    ? (chosen ?? first ?? places[0] ?? null)
    : (props.entry?.environmentId ?? kept?.environmentId ?? null);
  const connected = useEnvironmentConnected(environmentId);
  const entries = useTeammates();
  const isListed = useTeammateEnvironments().some(
    (one) => one.environmentId === environmentId && one.loaded,
  );
  const { projects } = useTeammateProjects({ environmentId, projectKey: "" });
  const state = useMaestroState(environmentId);
  // It works in no project. This one only supplies the providers and defaults on offer.
  const settingsFrom = projects.find(({ isScratch }) => isScratch === true) ?? projects[0];
  const live: MaestroFormData | null =
    connected &&
    environmentId !== null &&
    settingsFrom !== undefined &&
    state !== null &&
    (isNew || props.entry !== null)
      ? {
          environmentId,
          entry: props.entry,
          entries,
          settingsFrom,
          projects: projects.filter(({ isScratch }) => isScratch !== true),
          preferences: state.preferences,
        }
      : null;
  // The form holds what was typed. It stays up on the last data while the environment is away.
  if (live !== null && (kept === null || !sameFormData(kept, live))) setKept(live);
  const form = live ?? (kept?.environmentId === environmentId ? kept : null);
  const title = isNew ? (
    <T context="title and button, makes the environment's Maestro">Create the Maestro</T>
  ) : (
    <T>Edit the Maestro</T>
  );
  return (
    <Dialog
      open
      // A stray click outside would discard the draft; Escape and Cancel still close it.
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-[560px]">
        {form === null ? (
          <>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {!isNew ? (
                  <T>Loading…</T>
                ) : environmentId === null ? (
                  <T>No connected environment can have a new Maestro. Each one has at most one.</T>
                ) : !connected ? (
                  <NotConnected />
                ) : settingsFrom === undefined ? (
                  <T>The Maestro splits work between projects. Add a project first.</T>
                ) : (
                  <T>Loading…</T>
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                <T context="button, closes the dialog">Close</T>
              </Button>
              {isNew && connected && settingsFrom === undefined ? (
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
        ) : (
          <MaestroForm
            // Providers, models and projects belong to one machine.
            key={form.environmentId}
            {...form}
            places={isNew ? places : []}
            connection={
              live !== null
                ? "ready"
                : !connected
                  ? "offline"
                  : !isNew && props.entry === null && isListed
                    ? "gone"
                    : "loading"
            }
            initialDraft={
              props.draft?.environmentId === form.environmentId
                ? props.draft
                : maestroDraft(form.entry, isNew ? undefined : form.preferences)
            }
            saving={saving}
            onSavingChange={setSaving}
            onEnvironmentChange={setChosen}
            onClose={onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

/** What the form shows of its environment. */
interface MaestroFormData {
  readonly environmentId: EnvironmentId;
  readonly entry: TeammateEntry | null;
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly settingsFrom: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly preferences: MaestroPreferences;
}

const sameFormData = (left: MaestroFormData, right: MaestroFormData) =>
  left.environmentId === right.environmentId &&
  left.entry === right.entry &&
  left.entries === right.entries &&
  left.settingsFrom === right.settingsFrom &&
  left.preferences === right.preferences &&
  arrayElementsEqual(left.projects, right.projects);

function MaestroForm(
  props: MaestroFormData & {
    readonly places: ReadonlyArray<EnvironmentId>;
    /** Only `ready` lets anything reach the server. What was typed stays in every case. */
    readonly connection: "ready" | "loading" | "offline" | "gone";
    readonly initialDraft: MaestroDraft;
    readonly saving: boolean;
    readonly onSavingChange: (saving: boolean) => void;
    readonly onEnvironmentChange: (environmentId: EnvironmentId) => void;
    readonly onClose: () => void;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const router = useRouter();
  const { entry, entries, environmentId, projects, connection, saving, onClose } = props;
  const { environments } = useEnvironments();
  const setup = useTeammateSetup(props.settingsFrom);
  const [draft, setDraft] = useState(props.initialDraft);
  const [base, setBase] = useState(entry?.teammate ?? null);
  const submitting = useRef(false);
  const saveMaestro = useAtomCommand(serverEnvironment.saveMaestro, { reportFailure: false });

  const change = (next: Partial<MaestroDraft>) => setDraft((current) => ({ ...current, ...next }));
  const modelSelection = draft.modelSelection ?? setup.defaultModel;
  const runtimeMode = setup.permissionFor(modelSelection, draft.runtimeMode).mode;
  const preferences = draftPreferences(draft);
  const rulesTooLong = maestroOwnRulesBytes(preferences.ownRules) > MAESTRO_OWN_RULES_MAX_BYTES;
  const name = draft.name.trim();
  const changedElsewhere =
    entry !== null && base !== null && entry.teammate.updatedAt !== base.updatedAt;
  const incomplete =
    connection !== "ready" ||
    name === "" ||
    modelSelection === null ||
    rulesTooLong ||
    changedElsewhere;
  const labelOf = (one: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === one)?.label ?? one;

  const submit = async () => {
    if (submitting.current || incomplete || modelSelection === null) return;
    submitting.current = true;
    props.onSavingChange(true);
    const result = await saveMaestro({
      environmentId,
      input: {
        id: base?.id ?? TeammateId.make(draft.newId),
        ...(base === null ? {} : { expectedUpdatedAt: base.updatedAt }),
        name,
        job: base?.job ?? m(JOB),
        face: draft.face,
        color: draft.color,
        modelSelection,
        runtimeMode,
        preferences,
        leads: draftLeads(draft, entries, projects),
      },
    });
    submitting.current = false;
    props.onSavingChange(false);
    if (result._tag === "Failure") {
      const reason = teammateFailureReason(result);
      // The notice in the form explains a newer version once it arrives; the draft stays.
      if (isAtomCommandInterrupted(result) || (base !== null && reason === "changed-elsewhere"))
        return;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not save the Maestro`,
          description:
            reason === "role-taken"
              ? gt`This environment already has a Maestro.`
              : teammateFailureMessage(result, m),
        }),
      );
      return;
    }
    onClose();
    if (base === null) {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(
          scopeThreadRef(environmentId, result.value.teammate.mainThreadId),
        ),
      });
    }
  };

  const createTeam = (project: EnvironmentProject) => {
    const returnTo: TeammateDialogRequest = {
      kind: "maestro",
      ...(entry === null ? {} : { key: entry.key }),
      draft: { ...draft, environmentId },
    };
    openTeammateDialog({
      kind: "team",
      project: scopeProjectRef(project.environmentId, project.id),
      returnTo,
    });
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2">
            <TeammateFace face={draft.face} color={draft.color} />
            {entry === null ? (
              <T context="title and button, makes the environment's Maestro">Create the Maestro</T>
            ) : (
              <T>Edit the Maestro</T>
            )}
          </span>
        </DialogTitle>
        <DialogDescription>
          <T>
            You ask, it splits the work between the teammates and brings back the result. No model
            runs at this step.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <fieldset disabled={saving} className="min-w-0 space-y-5">
          {changedElsewhere ? (
            <div role="alert" className="space-y-2 rounded-lg border border-warning/40 p-3 text-sm">
              <p>
                <T>The Maestro changed elsewhere since you opened it. Your edits are still here.</T>
              </p>
              <Button size="sm" variant="outline" onClick={() => setBase(entry.teammate)}>
                <T>Keep my edits</T>
              </Button>
            </div>
          ) : null}
          {props.places.length > 1 ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-environment`}>
                {gt({ context: "a T3 Code server to pick" })`Environment`}
              </Label>
              <Select
                value={environmentId}
                onValueChange={(next) => {
                  if (next !== null) props.onEnvironmentChange(next);
                }}
              >
                <SelectTrigger size="sm" id={`${id}-environment`}>
                  <SelectValue>{labelOf(environmentId)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {props.places.map((one) => (
                    <SelectItem key={one} value={one}>
                      {labelOf(one)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`}>
              <T>Name</T>
            </Label>
            <Input
              id={`${id}-name`}
              value={draft.name}
              maxLength={TEAMMATE_NAME_MAX_LENGTH}
              dir={textDirection(draft.name)}
              onChange={(event) => change({ name: event.target.value })}
            />
          </div>
          <TeammateFacePicker face={draft.face} color={draft.color} onChange={change} />
          <TeammateModelField
            setup={setup}
            modelSelection={modelSelection}
            disabled={saving}
            onChange={(next) => change({ modelSelection: next })}
          />
          <TeammatePermissionField
            setup={setup}
            modelSelection={modelSelection}
            wanted={draft.runtimeMode}
            runtimeMode={runtimeMode}
            disabled={saving}
            onChange={(next) => change({ runtimeMode: next })}
          />

          <div className="space-y-2">
            <h3 id={`${id}-policy`} className="text-sm font-semibold">
              <T>Show the plan before starting</T>
            </h3>
            <RadioGroup
              aria-labelledby={`${id}-policy`}
              value={draft.planPolicy}
              disabled={saving}
              onValueChange={(next) => change({ planPolicy: next as MaestroPlanPolicy })}
            >
              {POLICIES.map(([policy, label]) => (
                <label key={policy} className="flex cursor-pointer items-start gap-2.5 text-sm">
                  <Radio value={policy} className="mt-0.5" />
                  {m(label)}
                </label>
              ))}
            </RadioGroup>
          </div>

          <RulesField
            id={`${id}-rules`}
            draft={draft}
            tooLong={rulesTooLong}
            disabled={saving}
            onChange={change}
          />

          <div className="space-y-1">
            <h3 className="text-sm font-semibold">
              <T>Who leads each project</T>
            </h3>
            <ul className="divide-y">
              {projects.map((project) => (
                <LeadRow
                  key={project.id}
                  project={project}
                  entries={entries}
                  chosen={draft.leads[project.id]}
                  disabled={saving}
                  canCreateTeam={!saving && connection === "ready"}
                  onChange={(teammateId) =>
                    change({ leads: { ...draft.leads, [project.id]: teammateId } })
                  }
                  onCreateTeam={() => createTeam(project)}
                />
              ))}
            </ul>
            <p className="pt-1 text-xs text-muted-foreground">
              <T>Without a lead, the Maestro talks directly to the project's teammates.</T>
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Asking the Maestro uses more of your plan than talking directly to one teammate: it
              thinks about the split, and each teammate does its part.
            </T>
          </p>
        </fieldset>
      </DialogPanel>
      <DialogFooter>
        <span role="status" className="me-auto self-center">
          {connection === "offline" ? (
            <NotConnected />
          ) : connection === "ready" ? null : (
            <span className="text-muted-foreground text-xs">
              {connection === "gone" ? <T>This teammate no longer exists.</T> : <T>Loading…</T>}
            </span>
          )}
        </span>
        <Button variant="outline" disabled={saving} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={saving || incomplete}>
          {entry === null ? (
            <T context="button, saves the new Maestro">Create Maestro</T>
          ) : (
            <T>Save changes</T>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

function RulesField(props: {
  readonly id: string;
  readonly draft: MaestroDraft;
  readonly tooLong: boolean;
  readonly disabled: boolean;
  readonly onChange: (next: Partial<MaestroDraft>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { id, draft, tooLong, disabled, onChange } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const isFull = draft.ownRules.length >= MAESTRO_MAX_OWN_RULES;
  return (
    <div role="group" aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-sm font-semibold">
        <T>What always needs my yes</T>
      </h3>
      <div className="space-y-2.5">
        {MAESTRO_RULE_ACTIONS.map((action) => (
          <label key={action} className="flex cursor-pointer items-start gap-2.5 text-sm">
            <Checkbox
              className="mt-0.5"
              disabled={disabled}
              checked={draft.askFor.includes(action)}
              onCheckedChange={(checked) =>
                onChange({
                  askFor: MAESTRO_RULE_ACTIONS.filter((one) =>
                    one === action ? checked : draft.askFor.includes(one),
                  ),
                })
              }
            />
            {m(MAESTRO_RULE_LABELS[action])}
          </label>
        ))}
      </div>
      <div ref={listRef} className="space-y-2">
        {draft.ownRules.map((rule, index) => (
          <div key={rule.id} className="flex items-center gap-1.5">
            <Input
              size="sm"
              autoFocus={rule.text === ""}
              value={rule.text}
              maxLength={MAESTRO_OWN_RULE_MAX_LENGTH}
              dir={textDirection(rule.text)}
              aria-label={gt`Your own item ${{ number: index + 1 }}`}
              aria-invalid={tooLong || undefined}
              aria-describedby={tooLong ? `${id}-limit` : undefined}
              placeholder={gt`e.g. Change the price of a product`}
              onChange={(event) =>
                onChange({
                  ownRules: draft.ownRules.map((one) =>
                    one.id === rule.id ? { ...one, text: event.target.value } : one,
                  ),
                })
              }
            />
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Remove item ${{ number: index + 1 }}`}
              onClick={() => {
                onChange({ ownRules: draft.ownRules.filter((one) => one.id !== rule.id) });
                listRef.current?.nextElementSibling?.querySelector("button")?.focus();
              }}
            >
              <XIcon />
            </Button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || isFull}
          onClick={() => onChange({ ownRules: [...draft.ownRules, newOwnRule()] })}
        >
          <PlusIcon />
          <T>Add an item</T>
        </Button>
        {isFull ? (
          <span className="text-xs text-muted-foreground">
            <T>
              You can add up to <Var>{MAESTRO_MAX_OWN_RULES}</Var> items.
            </T>
          </span>
        ) : null}
      </div>
      {tooLong ? (
        <p id={`${id}-limit`} role="alert" className="text-xs text-destructive-foreground">
          <T>Your items are too long together. Shorten or remove one to save.</T>
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        <T>
          The teammates get this list as a rule. To really block something, use the permission mode
          too.
        </T>
      </p>
    </div>
  );
}

function LeadRow(props: {
  readonly project: EnvironmentProject;
  readonly entries: ReadonlyArray<TeammateEntry>;
  /** Undefined until the person changes it. */
  readonly chosen: TeammateId | null | undefined;
  readonly disabled: boolean;
  readonly canCreateTeam: boolean;
  readonly onChange: (teammateId: TeammateId | null) => void;
  readonly onCreateTeam: () => void;
}) {
  const gt = useGT();
  const { project, chosen } = props;
  const { team, leadId } = projectLead(props.entries, project);
  const wanted = chosen === undefined ? leadId : chosen;
  const lead = team.find(({ teammate }) => teammate.id === wanted)?.teammate ?? null;
  return (
    <li className="flex list-none flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-sm">
      <span dir={textDirection(project.title)} className="min-w-24 flex-1 truncate">
        {project.title}
      </span>
      {team.length === 0 ? (
        <>
          <span className="text-xs text-muted-foreground">
            <T>No teammates</T>
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={!props.canCreateTeam}
            aria-label={gt`Create a team in ${{ project: project.title }}`}
            onClick={props.onCreateTeam}
          >
            <T context="button, opens the form of a new code team">Create team</T>
          </Button>
        </>
      ) : (
        <div className="w-48 max-w-full">
          <Select
            disabled={props.disabled}
            value={lead?.id ?? NO_LEAD}
            onValueChange={(next) => {
              if (next !== null) props.onChange(next === NO_LEAD ? null : TeammateId.make(next));
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Lead of ${{ project: project.title }}`}>
              <SelectValue>{lead?.name ?? gt`No lead`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {team.map(({ teammate }) => (
                <SelectItem key={teammate.id} value={teammate.id} label={teammate.name}>
                  <span className="flex items-center gap-2">
                    <TeammateFace face={teammate.face} color={teammate.color} className="size-5" />
                    <span dir={textDirection(teammate.name)} className="truncate">
                      {teammate.name}
                    </span>
                  </span>
                </SelectItem>
              ))}
              <SelectItem value={NO_LEAD}>
                <T>No lead</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </div>
      )}
    </li>
  );
}
