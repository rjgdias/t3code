import { useAtomValue } from "@effect/atom-react";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { T, useGT, useMessages } from "gt-react";
import { useId } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import {
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useTeammateEnvironments } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import {
  resolveRuntimeModeOption,
  resolveRuntimeModeOptions,
  runtimeModeConfig,
} from "../chat/runtimeModeConfig";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Label } from "../ui/label";
import { projectKeyOf, teammatePermission } from "./teammateDraft";

/** Where a teammate can be made: connected machines that keep teammates, and their projects. */
export function useTeammateProjects(input: {
  /** An existing teammate stays on its machine: its thread cannot move to a project elsewhere. */
  readonly environmentId: EnvironmentId | null;
  /** Listed even when archived, because it is the one in use. */
  readonly projectKey: string;
}) {
  const supporting = useTeammateEnvironments().filter(
    ({ environmentId, storageProblem }) =>
      storageProblem !== "unreadable" &&
      (input.environmentId === null || environmentId === input.environmentId),
  );
  const operable = useEnvironmentsWithScope(supporting, AuthOrchestrationOperateScope);
  const { environments } = useEnvironments();
  const connected = new Map(
    environments.flatMap((environment) =>
      environment.connection.phase === "connected" && operable.has(environment.environmentId)
        ? [[environment.environmentId, environment.label] as const]
        : [],
    ),
  );
  const projects = useProjects()
    .filter(
      (project) =>
        connected.has(project.environmentId) &&
        (project.archivedAt == null || projectKeyOf(project) === input.projectKey),
    )
    .toSorted((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  return { connected, projects };
}

export function TeammateProjectSelect(props: {
  readonly id: string;
  readonly describedBy?: string | undefined;
  readonly disabled?: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly project: EnvironmentProject | undefined;
  readonly connected: ReadonlyMap<EnvironmentId, string>;
  readonly onChange: (project: EnvironmentProject) => void;
}) {
  const gt = useGT();
  const { project, connected } = props;
  return (
    <Select
      disabled={props.disabled ?? false}
      value={project === undefined ? null : projectKeyOf(project)}
      onValueChange={(projectKey) => {
        const next = props.projects.find((candidate) => projectKeyOf(candidate) === projectKey);
        if (next) props.onChange(next);
      }}
    >
      <SelectTrigger
        size="sm"
        id={props.id}
        aria-invalid={project === undefined || undefined}
        aria-describedby={props.describedBy}
      >
        <SelectValue dir={textDirection(project?.title ?? "")}>
          {project?.title ?? gt`Choose a project`}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {props.projects.map((candidate) => (
          <SelectItem
            key={projectKeyOf(candidate)}
            value={projectKeyOf(candidate)}
            label={candidate.title}
          >
            <span className="block truncate" dir={textDirection(candidate.title)}>
              {candidate.title}
            </span>
            {connected.size > 1 ? (
              <span className="block max-w-72 truncate text-xs text-muted-foreground">
                {connected.get(candidate.environmentId)}
              </span>
            ) : null}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** What the chosen machine and project decide: the models on offer and the permission mode. */
export function useTeammateSetup(project: EnvironmentProject) {
  const { environmentId } = project;
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  const source = { settings, providers, managedPolicy };
  const instanceEntries = providerInstanceEntriesFor(providers, settings, project.id);
  const instanceOf = (selection: ModelSelection | null) =>
    instanceEntries.find(({ instanceId }) => instanceId === selection?.instanceId);
  /** `wanted`, or the project's mode, as far as the policy and the provider allow it. */
  const permissionFor = (selection: ModelSelection | null, wanted: RuntimeMode | null) =>
    teammatePermission({
      wanted:
        wanted ?? resolveProjectSettings(settings, project.id, project).settings.defaultRuntimeMode,
      supportedModes: instanceOf(selection)?.snapshot.supportedRuntimeModes,
      managedPolicy,
    });
  return {
    environmentId,
    folder: project.workspaceRoot,
    source,
    instanceEntries,
    instanceOf,
    defaultModel: scheduledTaskDefaultModel(source, project),
    permissionFor,
  };
}

/** The modes this provider and policy allow. The others stay listed with the reason. */
export function TeammatePermissionField(props: {
  readonly setup: ReturnType<typeof useTeammateSetup>;
  readonly modelSelection: ModelSelection | null;
  /** What was asked for, by the person or the role. Null follows the project. */
  readonly wanted: RuntimeMode | null;
  /** What the teammate is created with. */
  readonly runtimeMode: RuntimeMode;
  readonly disabled: boolean;
  readonly onChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { setup, modelSelection, wanted, runtimeMode } = props;
  const limits = useProviderRuntimeModeLimits(
    runtimeModeLimitsTarget(setup.environmentId, modelSelection?.instanceId, setup.folder),
  );
  const options = resolveRuntimeModeOptions(
    setup.permissionFor(modelSelection, wanted).modes,
    setup.source.managedPolicy,
    m,
    limits,
  );
  const shown =
    options.find(({ mode }) => mode === runtimeMode) ?? resolveRuntimeModeOption(runtimeMode, m);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        <T>Permission mode</T>
      </Label>
      <Select
        disabled={props.disabled}
        value={runtimeMode}
        onValueChange={(mode) => {
          if (mode) props.onChange(mode);
        }}
      >
        <SelectTrigger size="sm" id={id} aria-describedby={`${id}-hint`}>
          <shown.icon className="size-3.5 shrink-0 text-muted-foreground" />
          <SelectValue>{shown.label}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {options.map((option) => (
            <SelectItem
              key={option.mode}
              value={option.mode}
              label={option.label}
              disabled={option.disabledReason !== undefined}
            >
              <span className="flex items-center gap-1.5 font-medium">
                <option.icon className="size-3.5 shrink-0 text-muted-foreground" />
                {option.label}
              </span>
              <span className="block max-w-72 text-xs text-muted-foreground">
                {option.disabledReason ?? option.description}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <div id={`${id}-hint`} className="space-y-1 text-muted-foreground text-xs">
        <p>{shown.disabledReason ?? shown.description}</p>
        {wanted !== null && wanted !== runtimeMode ? (
          <p className="text-warning-foreground">
            {gt`${{ mode: m(runtimeModeConfig[wanted].label) }} is not available with this provider or policy. This mode is used instead.`}
          </p>
        ) : null}
        {runtimeMode === "approval-required" ? (
          <p>
            <T>
              The most restricted mode. It asks you before acting, but what it can read or change
              without asking depends on the provider.
            </T>
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function TeammateModelField(props: {
  readonly setup: ReturnType<typeof useTeammateSetup>;
  readonly modelSelection: ModelSelection | null;
  readonly disabled: boolean;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const gt = useGT();
  const { setup, modelSelection } = props;
  const { settings, providers } = setup.source;
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">
        <T>Provider and model</T>
      </p>
      {modelSelection === null || setup.instanceEntries.length === 0 ? (
        <p className="text-sm text-destructive-foreground">
          <T>No provider is ready here. Set one up in Settings, under Providers.</T>
        </p>
      ) : (
        <ProviderModelPicker
          environmentId={setup.environmentId}
          disabled={props.disabled}
          activeInstanceId={modelSelection.instanceId}
          model={modelSelection.model}
          lockedProvider={null}
          instanceEntries={setup.instanceEntries}
          modelOptionsByInstance={getCustomModelOptionsByInstance(
            settings,
            providers,
            modelSelection.instanceId,
            modelSelection.model,
            { keepHiddenSelection: true },
          )}
          isComposerOwned={false}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          settingLabel={gt`Model`}
          onInstanceModelChange={(instanceId, model) => {
            if (instanceId === modelSelection.instanceId && model === modelSelection.model) return;
            props.onChange(createModelSelection(instanceId, model));
          }}
        />
      )}
    </div>
  );
}
