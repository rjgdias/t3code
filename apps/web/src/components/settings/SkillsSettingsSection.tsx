import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { skillReach, skillSwitch } from "@t3tools/client-runtime/skill-settings";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  REMOVED_SKILL_DAYS,
  type ListedSkill,
  type ManagedSkillOrigin,
  type RemovedSkill,
} from "@t3tools/contracts/agentSkills";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { T, plural, part, useGT, useLocale, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  EllipsisIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn, normalizeSearchText } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { EditControl } from "./EditControl";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { SkillEditorDialog, type SkillEditorMode } from "./SkillEditorDialog";
import { SkillInstallDialog } from "./SkillInstallDialog";
import { formatSkillsError, SKILL_SOURCE_LABELS } from "./skillsCopy";
import { TechnicalDetails } from "./TechnicalDetails";

const ALL_AGENTS = "";
const FIRST_SHOWN = 12;
const DAY_MS = 86_400_000;

export function SkillsSettingsSection({
  environmentId,
  settings,
  projectIds,
  canWriteSettings,
  lockedReason,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings | null;
  /** The selected project's checkouts on this environment; none for the environment itself. */
  readonly projectIds: ReadonlyArray<ProjectId>;
  readonly canWriteSettings: boolean;
  /** Why an administrator's policy keeps the switches as they are, if it does. */
  readonly lockedReason: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.skillManagement === true,
  );
  const canManage = useAtomValue(serverEnvironment.createSkill.permissionAtom(environmentId));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const [projectId] = projectIds;
  const query = useEnvironmentQuery(
    supported
      ? serverEnvironment.skillsList({
          environmentId,
          input: projectId === undefined ? {} : { projectId },
        })
      : null,
    m,
  );
  const readSkill = useAtomCommand(serverEnvironment.readSkill, { reportFailure: false });
  const [search, setSearch] = useState("");
  const [agent, setAgent] = useState(ALL_AGENTS);
  const [showAll, setShowAll] = useState(false);
  const [editor, setEditor] = useState<SkillEditorMode | null>(null);
  const [installOpen, setInstallOpen] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  // A row's dialogs open from a menu item, which is gone by the time they close.
  const opener = useRef<HTMLElement | null>(null);
  const finalFocus = () =>
    opener.current?.isConnected ? opener.current : document.getElementById("skills");

  const agentName = (id: ProviderInstanceId) => {
    const provider = providers?.find((candidate) => candidate.instanceId === id);
    return provider === undefined ? id : resolveProviderInstanceDisplayName(provider);
  };
  // The ones that can be edited here come first; an agent can bring dozens of its own.
  const skills = (query.data?.skills ?? []).toSorted(
    (left, right) => Number(right.managed !== undefined) - Number(left.managed !== undefined),
  );
  const agents = [
    ...new Set(skills.flatMap((skill) => skill.agents.map(({ instanceId }) => instanceId))),
  ];
  const shownAgent = agents.some((id) => id === agent) ? agent : ALL_AGENTS;
  const words = normalizeSearchText(search).split(/\s+/).filter(Boolean);
  const matches = skills.filter((skill) => {
    if (shownAgent !== ALL_AGENTS && !skill.agents.some((item) => item.instanceId === shownAgent)) {
      return false;
    }
    const text = normalizeSearchText(`${skill.name} ${skill.description ?? ""}`);
    return words.every((word) => text.includes(word));
  });
  const shown = showAll || words.length > 0 ? matches : matches.slice(0, FIRST_SHOWN);

  const edit = async (name: string) => {
    const result = await readSkill({ environmentId, input: { name } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't open ${{ skill: name }}`,
        description: formatSkillsError(result.cause, m),
      });
      return;
    }
    setEditor({ kind: "edit", skill: result.value });
  };

  const manageReason = canManage
    ? undefined
    : gt`This connection lacks permission to change skills on the selected environment.`;
  const actions = supported ? (
    <EditControl lockedReason={undefined} disabledReason={manageReason}>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!canManage}
          onClick={() => setInstallOpen(true)}
        >
          <T>Install from GitHub</T>
        </Button>
        <Button
          size="sm"
          disabled={!canManage}
          onClick={({ currentTarget }) => {
            opener.current = currentTarget;
            setEditor({ kind: "create" });
          }}
        >
          <PlusIcon aria-hidden />
          <T>Create skill</T>
        </Button>
      </div>
    </EditControl>
  ) : null;

  let rows: ReactNode;
  if (!supported) {
    rows = (
      <SettingsRow
        title={<T>Skills can't be managed here yet</T>}
        description={<T>Update T3 Code on this environment to see and manage its skills.</T>}
      />
    );
  } else if (query.data === null) {
    rows =
      query.error === null ? (
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <Spinner size="sm" tone="muted" />
              <T>Looking for skills…</T>
            </span>
          }
          role="status"
          aria-live="polite"
          aria-busy="true"
        />
      ) : (
        <SettingsRow
          title={<T>Couldn't list the skills</T>}
          description={<span role="alert">{query.error}</span>}
          control={
            <Button variant="outline" size="sm" onClick={() => query.refresh()}>
              <T>Try again</T>
            </Button>
          }
        />
      );
  } else {
    rows = (
      <>
        {skills.length === 0 ? (
          <SettingsRow
            title={<T>No skills yet</T>}
            description={<T>Create the first one or install it from GitHub.</T>}
          />
        ) : (
          <div className="flex flex-wrap gap-2 px-3 py-3 sm:px-4">
            <div className="min-w-48 flex-1">
              <Input
                type="search"
                value={search}
                aria-label={gt`Search skills`}
                placeholder={gt`Search skills`}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            {agents.length < 2 ? null : (
              <Select
                value={shownAgent}
                onValueChange={(value) => {
                  if (value !== null) setAgent(value);
                }}
              >
                <SelectTrigger aria-label={gt`Show skills from`} className="w-auto min-w-40">
                  <SelectValue>
                    {shownAgent === ALL_AGENTS ? (
                      <T>All agents</T>
                    ) : (
                      agentName(shownAgent as ProviderInstanceId)
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={ALL_AGENTS}>
                    <T>All agents</T>
                  </SelectItem>
                  {agents.map((id) => (
                    <SelectItem key={id} value={id}>
                      {agentName(id)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
          </div>
        )}
        {query.data.unreadable.length === 0 ? null : (
          <UnreadableAgents names={query.data.unreadable.map(agentName)} />
        )}
        {shown.map((skill) => (
          <SkillRow
            // Two agents can each have their own skill under one name; only one is T3's, and the
            // path it is listed with changes as agents find its copies.
            key={
              skill.managed === undefined
                ? `${skill.source}:${skill.name}:${skill.agents[0]?.path ?? ""}`
                : skill.name
            }
            environmentId={environmentId}
            skill={skill}
            settings={settings}
            projectIds={projectIds}
            canWriteSettings={canWriteSettings}
            canManage={canManage}
            lockedReason={lockedReason}
            agentName={agentName}
            onEdit={(trigger) => {
              opener.current = trigger;
              void edit(skill.name);
            }}
            onRemove={(trigger) => {
              opener.current = trigger;
              setRemoving(skill.name);
            }}
          />
        ))}
        {skills.length > 0 && shown.length === 0 ? (
          <SettingsRow title={<T>No skill found</T>} />
        ) : null}
        {shown.length < matches.length ? (
          <div className="px-3 py-2 sm:px-4">
            <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>
              {gt`Show all ${{ count: matches.length }} skills`}
            </Button>
          </div>
        ) : null}
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          <T>Changes apply from the agent's next session.</T>
        </p>
      </>
    );
  }

  const removed = query.data?.removed ?? [];
  return (
    <>
      <SettingsSection
        id="skills"
        title={gt`Skills`}
        description={
          <T>Skills are instructions that teach your agents to carry out specific tasks.</T>
        }
        headerAction={actions}
      >
        {rows}
      </SettingsSection>
      {removed.length === 0 ? null : (
        <FoldedSettingsSection
          id="removed-skills"
          title={gt`Recently removed`}
          summary={gt`${plural({ count: removed.length }, { one: part`${{ count: removed.length }} skill`, other: part`${{ count: removed.length }} skills` })}`}
        >
          {removed.map((skill) => (
            <RemovedSkillRow
              key={skill.id}
              environmentId={environmentId}
              skill={skill}
              disabledReason={manageReason}
            />
          ))}
        </FoldedSettingsSection>
      )}
      <SkillEditorDialog
        environmentId={environmentId}
        mode={editor}
        takenNames={skills.map((skill) => skill.name)}
        finalFocus={finalFocus}
        onClose={() => setEditor(null)}
      />
      <SkillInstallDialog
        environmentId={environmentId}
        open={installOpen}
        onClose={() => setInstallOpen(false)}
      />
      <RemoveSkillDialog
        environmentId={environmentId}
        name={removing}
        finalFocus={finalFocus}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}

function UnreadableAgents({ names }: { readonly names: ReadonlyArray<string> }) {
  const gt = useGT();
  const agents = formatConjunctionList(names, useLocale(), useMessages());
  return (
    <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
      {gt`Couldn't read the skills of ${{ agents }}.`}
    </p>
  );
}

function SkillRow({
  environmentId,
  skill,
  settings,
  projectIds,
  canWriteSettings,
  canManage,
  lockedReason,
  agentName,
  onEdit,
  onRemove,
}: {
  readonly environmentId: EnvironmentId;
  readonly skill: ListedSkill;
  readonly settings: ServerSettings | null;
  readonly projectIds: ReadonlyArray<ProjectId>;
  readonly canWriteSettings: boolean;
  readonly canManage: boolean;
  readonly lockedReason: string | undefined;
  readonly agentName: (id: ProviderInstanceId) => string;
  readonly onEdit: (trigger: HTMLElement | null) => void;
  readonly onRemove: (trigger: HTMLElement | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const detailsId = useId();
  const projectStateId = useId();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const [saving, setSaving] = useState(false);
  const [details, setDetails] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  /** The choice waiting for a yes, since it replaces different ones in the project's checkouts. */
  const [confirming, setConfirming] = useState<{ readonly disabled: boolean } | null>(null);

  const inProject = projectIds.length > 0;
  const state =
    settings === null
      ? { off: false, from: "environment" as const }
      : skillSwitch(settings, skill.name, projectIds);
  const { obeying, ignoring } = skillReach(skill);
  const names = (ids: ReadonlyArray<ProviderInstanceId>) =>
    formatConjunctionList([...new Set(ids.map(agentName))], locale, m);

  const apply = async (disabled: boolean | null) => {
    setSaving(true);
    for (const target of inProject ? projectIds : [undefined]) {
      const result = await updateSettings({
        environmentId,
        input: {
          patch: {
            setSkillDisabled: {
              name: skill.name,
              disabled,
              ...(target === undefined ? {} : { projectId: target }),
            },
          },
        },
      });
      if (result._tag === "Failure") break;
    }
    setSaving(false);
  };

  const reach =
    obeying.length === 0
      ? gt`${{ agents: names(ignoring) }} can't have skills turned off here.`
      : state.off
        ? ignoring.length === 0
          ? gt`Off in ${{ agents: names(obeying) }}.`
          : gt`Off in ${{ agents: names(obeying) }}. Still available to ${{ others: names(ignoring) }}.`
        : null;
  const projectState = !inProject ? null : state.from === "mixed" ? (
    <T>Different settings in this project's folders</T>
  ) : state.from === "project" ? (
    state.off ? (
      <T>Off in this project</T>
    ) : (
      <T>On in this project</T>
    )
  ) : state.off ? (
    <T>Off for the whole environment</T>
  ) : (
    <T>On for the whole environment</T>
  );
  const settingReason = canWriteSettings
    ? undefined
    : gt`This connection lacks permission to change settings on the selected environment.`;
  const canReset = inProject && state.from !== "environment" && canWriteSettings && !lockedReason;
  const canEdit = skill.managed !== undefined && canManage;

  return (
    <SettingsRow
      title={
        <span dir="ltr" className="wrap-anywhere">
          {skill.name}
        </span>
      }
      description={
        <span className="grid gap-1">
          {skill.description === undefined ? null : (
            <span className={details ? "wrap-anywhere" : "line-clamp-2 wrap-anywhere"}>
              {skill.description}
            </span>
          )}
          <span className="wrap-anywhere">
            {originLabel(skill.managed, m(SKILL_SOURCE_LABELS[skill.source]))} ·{" "}
            {names(skill.agents.map((agent) => agent.instanceId))} ·{" "}
            <InlineButton
              aria-expanded={details}
              aria-controls={detailsId}
              aria-label={gt`Technical details of ${{ name: skill.name }}`}
              onClick={() => setDetails(!details)}
            >
              <T>Technical details</T>
              <ChevronDownIcon aria-hidden className={cn("size-3", details && "rotate-180")} />
            </InlineButton>
          </span>
          {reach === null ? null : <span className="text-foreground/85">{reach}</span>}
          {projectState === null || obeying.length === 0 ? null : (
            <span id={projectStateId}>{projectState}</span>
          )}
        </span>
      }
      control={
        <div className="flex items-center justify-end gap-2">
          {obeying.length === 0 ? null : (
            <EditControl lockedReason={lockedReason} disabledReason={settingReason}>
              <Switch
                aria-label={
                  inProject
                    ? gt`Use ${{ skill: skill.name }} in this project`
                    : gt`Use ${{ skill: skill.name }} across the whole environment`
                }
                checked={!state.off}
                mixed={state.from === "mixed"}
                aria-describedby={projectState === null ? undefined : projectStateId}
                disabled={
                  saving || settings === null || !canWriteSettings || lockedReason !== undefined
                }
                onCheckedChange={(checked) => {
                  if (state.from === "mixed") setConfirming({ disabled: !checked });
                  else void apply(!checked);
                }}
              />
            </EditControl>
          )}
          {canEdit || canReset ? (
            <Menu>
              <MenuTrigger
                ref={menuTrigger}
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`More actions for ${{ name: skill.name }}`}
                  />
                }
              >
                <EllipsisIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end">
                {canReset ? (
                  <MenuItem disabled={saving} onClick={() => void apply(null)}>
                    <Undo2Icon aria-hidden />
                    <T>Use the environment's setting</T>
                  </MenuItem>
                ) : null}
                {canEdit ? (
                  <>
                    <MenuItem onClick={() => onEdit(menuTrigger.current)}>
                      <PencilIcon aria-hidden />
                      <T context="verb, opens an item to change it">Edit</T>
                    </MenuItem>
                    <MenuItem variant="destructive" onClick={() => onRemove(menuTrigger.current)}>
                      <Trash2Icon aria-hidden />
                      <T>Remove</T>
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      }
    >
      {details ? (
        <div className="mt-2">
          <TechnicalDetails
            id={detailsId}
            items={[
              ...skill.agents.map((agent) => ({
                key: `${agent.instanceId}:${agent.path}`,
                label: agentName(agent.instanceId),
                value: agent.path,
              })),
              ...(skill.managed?.type === "github"
                ? [
                    {
                      key: "commit",
                      label: <T>Installed version</T>,
                      value: skill.managed.commit,
                    },
                  ]
                : []),
            ]}
          />
        </div>
      ) : null}
      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Use one setting in all of this project's folders?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>This skill is on in some of them and off in others.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              onClick={() => {
                const choice = confirming;
                setConfirming(null);
                if (choice !== null) void apply(choice.disabled);
              }}
            >
              {confirming?.disabled ? <T>Turn off in all</T> : <T>Turn on in all</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsRow>
  );
}

const originLabel = (origin: ManagedSkillOrigin | undefined, label: string) =>
  origin?.type === "github" ? `GitHub · ${origin.owner}/${origin.repo}` : label;

function RemoveSkillDialog({
  environmentId,
  name,
  finalFocus,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  /** Null while closed. */
  readonly name: string | null;
  readonly finalFocus: () => HTMLElement | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const remove = useAtomCommand(serverEnvironment.removeSkill, { reportFailure: false });
  const restore = useRestoreSkill(environmentId);
  const [busy, setBusy] = useState(false);
  const confirm = async (skill: string) => {
    setBusy(true);
    const result = await remove({ environmentId, input: { name: skill } });
    setBusy(false);
    onClose();
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't remove ${{ skill }}`,
        description: formatSkillsError(result.cause, m),
      });
      return;
    }
    const { id } = result.value;
    toastManager.add({
      type: "success",
      title: gt`Skill removed`,
      actionProps: { children: gt`Undo`, onClick: () => void restore(id, skill) },
    });
  };
  return (
    <AlertDialog
      open={name !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <AlertDialogPopup finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt`Remove “${{ skill: name ?? "" }}”?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {gt`The skill will no longer be available on this environment. You can restore it for ${{ days: REMOVED_SKILL_DAYS }} days.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose disabled={busy} render={<Button variant="outline" disabled={busy} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            variant="destructive"
            disabled={busy || name === null}
            aria-busy={busy}
            onClick={() => {
              if (name !== null) void confirm(name);
            }}
          >
            {busy ? <Spinner size="sm" /> : null}
            <T>Remove</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function useRestoreSkill(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const restore = useAtomCommand(serverEnvironment.restoreSkill, { reportFailure: false });
  return async (id: string, skill: string) => {
    const result = await restore({ environmentId, input: { id } });
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't restore ${{ skill }}`,
            description: formatSkillsError(result.cause, m),
          }
        : { type: "success", title: gt`Skill restored` },
    );
    return result._tag === "Success";
  };
}

function RemovedSkillRow({
  environmentId,
  skill,
  disabledReason,
}: {
  readonly environmentId: EnvironmentId;
  readonly skill: RemovedSkill;
  readonly disabledReason: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}Z`);
  const restore = useRestoreSkill(environmentId);
  const [busy, setBusy] = useState(false);
  // The clock only moves each minute, so a skill just removed would round up past the limit.
  const days = Math.min(
    REMOVED_SKILL_DAYS,
    Math.max(1, Math.ceil((skill.expiresAt - now) / DAY_MS)),
  );
  const origin = originLabel(skill.origin, m(SKILL_SOURCE_LABELS.created));
  return (
    <SettingsRow
      title={
        <span dir="ltr" className="wrap-anywhere">
          {skill.name}
        </span>
      }
      description={gt`${{ origin }} · ${plural({ days }, { one: part`${{ days }} day left to restore`, other: part`${{ days }} days left to restore` })}`}
      control={
        <EditControl lockedReason={undefined} disabledReason={disabledReason}>
          <Button
            size="sm"
            variant="outline"
            disabled={disabledReason !== undefined}
            // Not `disabled` while busy, which would drop the focus.
            aria-disabled={busy}
            aria-busy={busy}
            aria-label={gt`Restore ${{ skill: skill.name }}`}
            onClick={async ({ currentTarget }) => {
              if (busy) return;
              setBusy(true);
              const restored = await restore(skill.id, skill.name);
              setBusy(false);
              // The row goes away, so its focus moves to the list the skill is back in.
              const focused = document.activeElement;
              if (restored && (focused === currentTarget || focused === document.body)) {
                document.getElementById("skills")?.focus();
              }
            }}
          >
            <T>Restore</T>
          </Button>
        </EditControl>
      }
    />
  );
}
