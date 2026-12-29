import { projectLead } from "@t3tools/client-runtime/maestro";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAESTRO_PREFERENCES,
  type MaestroAction,
  type MaestroPlanPolicy,
  type MaestroPreferences,
} from "@t3tools/contracts/maestro";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { TeammateId } from "@t3tools/contracts/teammate";

import { randomUUID } from "../../lib/utils";

export interface OwnRuleDraft {
  readonly id: string;
  readonly text: string;
}

export interface MaestroDraft {
  /** Null follows the first environment that can have one. */
  readonly environmentId: EnvironmentId | null;
  /** Kept over retries, so a create whose answer got lost is found instead of made twice. */
  readonly newId: string;
  readonly name: string;
  readonly face: string;
  readonly color: string;
  /** Null follows the default model. */
  readonly modelSelection: ModelSelection | null;
  /** Null follows the default mode. */
  readonly runtimeMode: RuntimeMode | null;
  readonly planPolicy: MaestroPlanPolicy;
  readonly askFor: ReadonlyArray<MaestroAction>;
  readonly ownRules: ReadonlyArray<OwnRuleDraft>;
  /** Only the projects the person changed here. The others keep the lead they have. */
  readonly leads: Readonly<Record<string, TeammateId | null>>;
}

export const newOwnRule = (text = ""): OwnRuleDraft => ({ id: randomUUID(), text });

export const maestroDraft = (
  entry: TeammateEntry | null,
  preferences: MaestroPreferences = DEFAULT_MAESTRO_PREFERENCES,
): MaestroDraft => ({
  environmentId: entry?.environmentId ?? null,
  newId: randomUUID(),
  name: entry?.teammate.name ?? "Maestro",
  face: entry?.teammate.face ?? "curls",
  color: entry?.teammate.color ?? "amber",
  modelSelection: entry?.mainThread?.modelSelection ?? entry?.teammate.modelSelection ?? null,
  runtimeMode: entry?.mainThread?.runtimeMode ?? null,
  planPolicy: preferences.planPolicy,
  askFor: preferences.askFor,
  ownRules: preferences.ownRules.map(newOwnRule),
  leads: {},
});

export const draftPreferences = (draft: MaestroDraft): MaestroPreferences => ({
  planPolicy: draft.planPolicy,
  askFor: draft.askFor,
  ownRules: draft.ownRules.flatMap(({ text }) => (text.trim() === "" ? [] : [text.trim()])),
});

/** The leads to save: those that differ from what the projects have, and that still exist. */
export const draftLeads = (
  draft: MaestroDraft,
  entries: ReadonlyArray<TeammateEntry>,
  projects: ReadonlyArray<EnvironmentProject>,
): ReadonlyArray<{ readonly projectId: ProjectId; readonly teammateId: TeammateId | null }> =>
  projects.flatMap((project) => {
    const teammateId = draft.leads[project.id];
    if (teammateId === undefined) return [];
    const { team, leadId } = projectLead(entries, project);
    const exists = teammateId === null || team.some(({ teammate }) => teammate.id === teammateId);
    return exists && teammateId !== leadId ? [{ projectId: project.id, teammateId }] : [];
  });
