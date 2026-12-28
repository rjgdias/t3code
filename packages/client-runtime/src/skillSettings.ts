import { SKILL_NAME_MAX_CHARS, type ListedSkill } from "@t3tools/contracts/agentSkills";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { foldLatinDiacritics } from "@t3tools/shared/path";

/** The folder agents know a skill by, from a name as people write it: "Revisão de código". */
export const skillFolderName = (title: string): string =>
  foldLatinDiacritics(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SKILL_NAME_MAX_CHARS)
    .replace(/^-+|-+$/g, "");

export interface SkillSwitch {
  readonly off: boolean;
  /** Decided by the environment, by the project, or differently in each of its checkouts. */
  readonly from: "environment" | "project" | "mixed";
}

/** A skill's switch on the environment, or for the project whose checkouts are given. */
export function skillSwitch(
  settings: Pick<ServerSettings, "disabledSkills" | "projectSettingsOverrides">,
  name: string,
  projectIds: ReadonlyArray<ProjectId>,
): SkillSwitch {
  const environmentOff = isSkillDisabled(settings.disabledSkills, name);
  const key = name.toLowerCase();
  const own = projectIds.map(
    (id) =>
      Object.entries(settings.projectSettingsOverrides[id]?.disabledSkills ?? {}).find(
        ([other]) => other.toLowerCase() === key,
      )?.[1],
  );
  const [first] = own;
  if (own.some((choice) => choice !== first)) {
    return { off: own.every((choice) => choice ?? environmentOff), from: "mixed" };
  }
  return first === undefined
    ? { off: environmentOff, from: "environment" }
    : { off: first, from: "project" };
}

/** The agents that skip the skill once it's off, and those that may still use it. */
export function skillReach(skill: ListedSkill): {
  readonly obeying: ReadonlyArray<ProviderInstanceId>;
  readonly ignoring: ReadonlyArray<ProviderInstanceId>;
} {
  const ids = (canDisable: boolean) =>
    skill.agents
      .filter((agent) => agent.canDisable === canDisable)
      .map((agent) => agent.instanceId);
  return { obeying: ids(true), ignoring: ids(false) };
}
