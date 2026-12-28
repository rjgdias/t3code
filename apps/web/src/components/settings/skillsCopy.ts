import {
  skillNameProblem,
  SkillsError,
  type SkillRisk,
  type SkillsErrorReason,
  type SkillSource,
} from "@t3tools/contracts/agentSkills";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { formatEnvironmentQueryError } from "../../state/query";

const SKILLS_ERROR_COPY: Readonly<Record<SkillsErrorReason, string>> = {
  "invalid-name": msg("Use letters and numbers in the name."),
  "reserved-name": msg("Choose another name. Windows reserves this one."),
  "invalid-description": msg("Describe when your agent should use this skill."),
  "invalid-instructions": msg("Write the instructions your agent should follow."),
  "name-taken": msg("A skill with this name already exists."),
  "not-managed": msg("Only skills created or installed by T3 Code can be changed here."),
  "not-found": msg("This skill is no longer there."),
  changed: msg("This skill changed after you opened it. Close it and open it again to edit it."),
  "unsafe-folder": msg(
    "The skills folder contains a link to another place on the computer. Nothing was changed.",
  ),
  "in-use": msg("Another program is using the skill's files. Close it and try again."),
  "write-failed": msg("Couldn't save the skill's files on this environment."),
  "github-url": msg("Paste a github.com link to a public repository or folder."),
  "github-not-found": msg("Nothing was found at this link. The repository may be private."),
  "github-rate-limited": msg("GitHub is limiting requests from this environment. Try again later."),
  "github-offline": msg("Couldn't reach GitHub from this environment."),
  "github-no-skill": msg("There is no skill at this link. A skill's folder has a SKILL.md file."),
  "github-invalid-skill": msg("This skill's SKILL.md has no valid name and description."),
  "github-too-large": msg("This skill is too large to install."),
  "github-unsafe-files": msg("This skill has links or file names that aren't safe to install."),
  "github-changed": msg("The files don't match the ones on GitHub, so nothing was installed."),
};

const isSkillsError = Schema.is(SkillsError);

export const skillsErrorReason = (cause: Cause.Cause<unknown>): SkillsErrorReason | undefined => {
  const error = Cause.squash(cause);
  return isSkillsError(error) ? error.reason : undefined;
};

export function formatSkillsError(cause: Cause.Cause<unknown>, resolve: MessageResolver): string {
  const reason = skillsErrorReason(cause);
  return reason === undefined
    ? formatEnvironmentQueryError(cause, resolve)
    : resolve(SKILLS_ERROR_COPY[reason]);
}

/** Why a skill can't have this folder name, if it can't. */
export function skillNameMessage(name: string): string | undefined {
  const problem = skillNameProblem(name);
  if (problem === undefined) return undefined;
  return SKILLS_ERROR_COPY[problem === "reserved" ? "reserved-name" : "invalid-name"];
}

/** Where a skill came from. GitHub's shows its repository when T3 Code installed it. */
export const SKILL_SOURCE_LABELS: Readonly<Record<SkillSource, string>> = {
  created: msg("Created here"),
  github: "GitHub",
  user: msg("Yours · Read-only"),
  project: msg("From the project · Read-only"),
  plugin: msg("From a plugin · Read-only"),
  builtin: msg("Built into the agent · Read-only"),
};

export const SKILL_RISK_LABELS: Readonly<Record<SkillRisk, string>> = {
  scripts: msg("Includes programs or scripts."),
  hooks: msg("Sets up commands that run on their own while an agent uses it."),
  "allowed-tools": msg("Lets the agent use some tools without asking you."),
  commands: msg("Runs commands as soon as an agent opens it."),
};
