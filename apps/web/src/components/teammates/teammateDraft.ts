import {
  EMPTY_TEAMMATE_EVENT_DRAFT,
  type TeammateEventDraft,
  teammateEventSettings,
} from "@t3tools/client-runtime/teammate-event-draft";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  clampManagedRuntimeMode,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";

import { resolveCompatibleRuntimeMode } from "../chat/runtimeModeConfig";

export interface TeammateDraft {
  readonly name: string;
  readonly job: string;
  readonly face: string;
  readonly color: string;
  readonly projectKey: string;
  /** Null follows the project's default model. */
  readonly modelSelection: ModelSelection | null;
}

export interface RoutineDraft {
  /** `webhook` is set up in Settings, so nothing else here applies to it. */
  readonly kind: "time" | "event" | "webhook";
  readonly title: string;
  readonly prompt: string;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlyArray<number>;
  readonly event: TeammateEventDraft;
}

export const EMPTY_ROUTINE: RoutineDraft = {
  kind: "time",
  title: "",
  prompt: "",
  timeOfDay: "09:00",
  weekdays: [1, 2, 3, 4, 5],
  event: EMPTY_TEAMMATE_EVENT_DRAFT,
};

export function routineIsComplete(draft: RoutineDraft): boolean {
  if (draft.kind === "webhook") return true;
  if (draft.title.trim() === "") return false;
  return draft.kind === "event"
    ? teammateEventSettings(draft.event) !== null
    : draft.prompt.trim() !== "" && draft.timeOfDay !== "" && draft.weekdays.length > 0;
}

export const projectKeyOf = (project: { readonly environmentId: string; readonly id: string }) =>
  `${project.environmentId}:${project.id}`;

/**
 * The project a draft names, and the one that supplies the form's settings meanwhile. They differ
 * only for an existing teammate whose project was removed: the user picks its next one.
 */
export function draftProject<P extends { readonly environmentId: string; readonly id: string }>(
  projects: ReadonlyArray<P>,
  projectKey: string,
  isNew: boolean,
): { readonly chosen: P | undefined; readonly settingsFrom: P | undefined } {
  const first = projects[0];
  const named = projects.find((project) => projectKeyOf(project) === projectKey);
  const chosen = named ?? (isNew ? first : undefined);
  return { chosen, settingsFrom: chosen ?? first };
}

/**
 * The conversation decides over the stored project and model: both can change from inside the
 * thread, and an edit of the name alone must not take that back.
 */
export function draftOfTeammate({
  environmentId,
  teammate,
  mainThread,
}: TeammateEntry): TeammateDraft {
  return {
    name: teammate.name,
    job: teammate.job,
    face: teammate.face,
    color: teammate.color,
    projectKey: projectKeyOf({ environmentId, id: mainThread?.projectId ?? teammate.projectId }),
    modelSelection: mainThread?.modelSelection ?? teammate.modelSelection,
  };
}

/**
 * The permission mode a teammate starts in: `wanted`, as far as the policy and the provider allow
 * it. The choice itself stays with the draft, so it counts again once a provider offers it.
 */
export function teammatePermission(input: {
  readonly wanted: RuntimeMode;
  readonly supportedModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly managedPolicy: ManagedPolicySummary | undefined;
}) {
  const { wanted, managedPolicy } = input;
  return resolveCompatibleRuntimeMode(
    clampManagedRuntimeMode(managedPolicy, wanted) ?? wanted,
    input.supportedModes,
  );
}

/** A routine is a scheduled task that continues the teammate's own conversation. */
export function routineTask(
  draft: RoutineDraft,
  target: {
    readonly threadId: NonNullable<ScheduledTaskUpsertInput["threadId"]>;
    readonly projectId: ProjectId;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
  },
): ScheduledTaskUpsertInput {
  return {
    title: draft.title.trim(),
    prompt: draft.prompt.trim(),
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: draft.timeOfDay, weekdays: [...draft.weekdays] },
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    interactionMode: "default",
    creationSource: "web",
    ...target,
  };
}
