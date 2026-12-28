import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/**
 * Skills T3 Code creates, installs and lists. Agents' own scans say which skills exist; T3 keeps a
 * record of the ones it wrote, and only those can be edited or removed from here.
 */

export const SKILL_NAME_MAX_CHARS = 64;
export const SKILL_DESCRIPTION_MAX_CHARS = 1_024;
export const SKILL_INSTRUCTIONS_MAX_CHARS = 100_000;
/** How long a removed skill can be restored. */
export const REMOVED_SKILL_DAYS = 30;

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

export type SkillNameProblem = "empty" | "invalid" | "reserved";

/** Why agents or Windows would refuse a skill folder with this name (agentskills.io). */
export function skillNameProblem(name: string): SkillNameProblem | undefined {
  if (name.length === 0) return "empty";
  if (name.length > SKILL_NAME_MAX_CHARS || !SKILL_NAME_PATTERN.test(name)) return "invalid";
  return WINDOWS_RESERVED_NAME.test(name) ? "reserved" : undefined;
}

/** Where a skill T3 Code wrote came from. */
export const ManagedSkillOrigin = Schema.Union([
  Schema.Struct({ type: Schema.Literal("created") }),
  Schema.Struct({
    type: Schema.Literal("github"),
    owner: Schema.String,
    repo: Schema.String,
    commit: Schema.String,
    /** The skill's folder in the repository; empty for the root. */
    path: Schema.String,
  }),
]);
export type ManagedSkillOrigin = typeof ManagedSkillOrigin.Type;

export const SkillSource = Schema.Literals([
  "created",
  "github",
  "user",
  "project",
  "plugin",
  "builtin",
]);
export type SkillSource = typeof SkillSource.Type;

export const SkillAgent = Schema.Struct({
  instanceId: ProviderInstanceId,
  path: Schema.String,
  /** The agent skips the skill when T3 Code has it off. */
  canDisable: Schema.Boolean,
});
export type SkillAgent = typeof SkillAgent.Type;

export const ListedSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  source: SkillSource,
  /** The agents whose own scan found it. */
  agents: Schema.Array(SkillAgent),
  /** Set for a skill T3 Code wrote, which can be edited and removed. */
  managed: Schema.optionalKey(ManagedSkillOrigin),
});
export type ListedSkill = typeof ListedSkill.Type;

export const RemovedSkill = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  origin: ManagedSkillOrigin,
  /** Epoch milliseconds. */
  expiresAt: Schema.Number,
});
export type RemovedSkill = typeof RemovedSkill.Type;

export const SkillsListInput = Schema.Struct({ projectId: Schema.optionalKey(ProjectId) });
export type SkillsListInput = typeof SkillsListInput.Type;

export const SkillsList = Schema.Struct({
  skills: Schema.Array(ListedSkill),
  removed: Schema.Array(RemovedSkill),
  /** Enabled agents whose skills couldn't be read. */
  unreadable: Schema.Array(ProviderInstanceId),
});
export type SkillsList = typeof SkillsList.Type;

export const SkillDetails = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  /** What follows the frontmatter in SKILL.md. */
  instructions: Schema.String,
  /** Send it back with an edit, which fails when the file changed since. */
  revision: Schema.String,
});
export type SkillDetails = typeof SkillDetails.Type;

export const SkillNameInput = Schema.Struct({ name: Schema.String });

export const SkillCreateInput = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  instructions: Schema.String,
});
export type SkillCreateInput = typeof SkillCreateInput.Type;

export const SkillUpdateInput = Schema.Struct({
  ...SkillCreateInput.fields,
  revision: Schema.String,
});
export type SkillUpdateInput = typeof SkillUpdateInput.Type;

export const SkillRestoreInput = Schema.Struct({ id: Schema.String });

export const GitHubSkillFile = Schema.Struct({
  /** Relative to the skill's folder. */
  path: Schema.String,
  size: Schema.Number,
  /** The git blob id, which the downloaded bytes must match. */
  sha: Schema.String,
  /** A program or script an agent could run. */
  runnable: Schema.Boolean,
});
export type GitHubSkillFile = typeof GitHubSkillFile.Type;

/** What in a skill could run something once an agent uses it. */
export const SkillRisk = Schema.Literals(["scripts", "hooks", "allowed-tools", "commands"]);
export type SkillRisk = typeof SkillRisk.Type;

const GitHubSkillLocation = Schema.Struct({
  owner: Schema.String,
  repo: Schema.String,
  commit: Schema.String,
  path: Schema.String,
});
export type GitHubSkillLocation = typeof GitHubSkillLocation.Type;

export const GitHubSkillPreview = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("choose"),
    ...GitHubSkillLocation.fields,
    /** Skill folders, each with the link that previews it at this commit. */
    skills: Schema.Array(Schema.Struct({ path: Schema.String, url: Schema.String })),
  }),
  Schema.Struct({
    type: Schema.Literal("skill"),
    ...GitHubSkillLocation.fields,
    name: Schema.String,
    description: Schema.String,
    skillFile: Schema.String,
    files: Schema.Array(GitHubSkillFile),
    risks: Schema.Array(SkillRisk),
    /** A skill with this name is already on the environment, so installing would fail. */
    nameTaken: Schema.Boolean,
  }),
]);
export type GitHubSkillPreview = typeof GitHubSkillPreview.Type;

export const GitHubSkillPreviewInput = Schema.Struct({ url: TrimmedNonEmptyString });

export const GitHubSkillFileInput = Schema.Struct({
  ...GitHubSkillLocation.fields,
  file: Schema.String,
  sha: Schema.String,
});
export type GitHubSkillFileInput = typeof GitHubSkillFileInput.Type;

export const GitHubSkillFileContents = Schema.Struct({
  /** Absent for a file that isn't text. */
  text: Schema.optionalKey(Schema.String),
});
export type GitHubSkillFileContents = typeof GitHubSkillFileContents.Type;

export const GitHubSkillInstallInput = GitHubSkillLocation;

/** Fixed text per reason: a path, a URL or a file's contents never reaches the message. */
const SKILLS_ERROR_MESSAGES = {
  "invalid-name": "Use lowercase letters, numbers and single hyphens in the skill's name.",
  "reserved-name": "Windows reserves this name. Choose another.",
  "invalid-description": "Describe when an agent should use the skill, in up to 1024 characters.",
  "invalid-instructions": "Write the skill's instructions.",
  "name-taken": "A skill with this name already exists.",
  "not-managed": "Only skills created or installed by T3 Code can be changed here.",
  "not-found": "This skill is no longer there.",
  changed: "The skill changed since you opened it.",
  "unsafe-folder": "The skills folder contains a link to another place, so nothing was changed.",
  "in-use": "Another program is using the skill's files. Close it and try again.",
  "write-failed": "Couldn't save the skill's files.",
  "github-url": "Enter a github.com link to a public repository or folder.",
  "github-not-found": "This link wasn't found. The repository may be private.",
  "github-rate-limited": "GitHub is limiting requests from this environment. Try again later.",
  "github-offline": "Couldn't reach GitHub from this environment.",
  "github-no-skill": "No SKILL.md was found at this link.",
  "github-invalid-skill": "This skill's SKILL.md has no valid name and description.",
  "github-too-large": "This skill is larger than T3 Code installs.",
  "github-unsafe-files": "This skill contains links or file names that aren't safe to install.",
  "github-changed": "The downloaded files don't match the ones on GitHub.",
} as const;
export type SkillsErrorReason = keyof typeof SKILLS_ERROR_MESSAGES;

export class SkillsError extends Schema.TaggedError<SkillsError>()("SkillsError", {
  reason: Schema.Literals(
    Object.keys(SKILLS_ERROR_MESSAGES) as [SkillsErrorReason, ...SkillsErrorReason[]],
  ),
}) {
  override get message(): string {
    return SKILLS_ERROR_MESSAGES[this.reason];
  }
}
