import {
  SKILL_DESCRIPTION_MAX_CHARS,
  skillNameProblem,
  type SkillRisk,
} from "@t3tools/contracts/agentSkills";
import { isMap, parseDocument } from "yaml";

import { quoteSpecialValues } from "../provider/Drivers/skillFrontmatter.ts";

const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/;
const YAML_OPTIONS = { lineWidth: 0 } as const;

export interface SkillDocument {
  readonly name: string | undefined;
  readonly description: string | undefined;
  readonly body: string;
  readonly fields: ReadonlySet<string>;
}

const parseFrontmatter = (text: string) => {
  const strict = parseDocument(text);
  // Agents accept unquoted values that YAML refuses.
  return strict.errors.length === 0 ? strict : parseDocument(quoteSpecialValues(text));
};

export function readSkillDocument(contents: string): SkillDocument | undefined {
  const match = FRONTMATTER.exec(contents);
  if (match === null) return undefined;
  const document = parseFrontmatter(match[1] ?? "");
  if (document.errors.length > 0 || !isMap(document.contents)) return undefined;
  const text = (key: string) => {
    const value = document.get(key);
    return typeof value === "string" ? value.trim() : undefined;
  };
  return {
    name: text("name"),
    description: text("description"),
    body: contents.slice(match[0].length).replace(/^(?:[ \t]*\r?\n)+/, ""),
    fields: new Set(document.contents.items.map(({ key }) => String(key))),
  };
}

/** A SKILL.md with these values. Editing passes the current file, whose other fields stay. */
export function writeSkillDocument(
  values: { readonly name: string; readonly description: string; readonly instructions: string },
  current?: string,
): string | undefined {
  const match = current === undefined ? null : FRONTMATTER.exec(current);
  const document = parseFrontmatter(match?.[1] ?? "");
  if (document.errors.length > 0) return undefined;
  document.set("name", values.name);
  document.set("description", values.description);
  return `---\n${document.toString(YAML_OPTIONS).trimEnd()}\n---\n\n${values.instructions.trim()}\n`;
}

export const isSkillDescription = (description: string | undefined): description is string =>
  description !== undefined &&
  description.length > 0 &&
  description.length <= SKILL_DESCRIPTION_MAX_CHARS;

export const isSkillName = (name: string | undefined): name is string =>
  name !== undefined && skillNameProblem(name) === undefined;

const RESERVED_FILE_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const UNSAFE_CHARACTER = /[\u0000-\u001f\u007f<>:"|?*\\]/;
const MAX_DEPTH = 12;
const MAX_SEGMENT_CHARS = 200;

const isSafeSegment = (segment: string) =>
  segment.length > 0 &&
  segment.length <= MAX_SEGMENT_CHARS &&
  segment !== "." &&
  segment !== ".." &&
  segment.toLowerCase() !== ".git" &&
  !UNSAFE_CHARACTER.test(segment) &&
  !/[. ]$/.test(segment) &&
  !RESERVED_FILE_NAME.test(segment);

/** Whether these relative paths land where they say on every system, each in its own file. */
export function areSafeSkillPaths(paths: ReadonlyArray<string>): boolean {
  const files = new Set<string>();
  const folders = new Map<string, string>();
  for (const file of paths) {
    const segments = file.split("/");
    if (segments.length > MAX_DEPTH || !segments.every(isSafeSegment)) return false;
    // Windows and macOS see one file where names differ only in case or Unicode form.
    const key = file.normalize("NFC").toLowerCase();
    if (files.has(key)) return false;
    files.add(key);
    for (let depth = 1; depth < segments.length; depth += 1) {
      const folder = segments.slice(0, depth).join("/");
      const folderKey = folder.normalize("NFC").toLowerCase();
      if ((folders.get(folderKey) ?? folder) !== folder) return false;
      folders.set(folderKey, folder);
    }
  }
  return [...folders.keys()].every((folder) => !files.has(folder));
}

const SCRIPT_FILE =
  /\.(?:sh|bash|zsh|fish|ps1|psm1|bat|cmd|vbs|js|mjs|cjs|ts|mts|py|rb|pl|php|lua|exe|dll|so|dylib|jar|app|msi)$/i;

export const isRunnableFile = (path: string, mode: string): boolean =>
  mode === "100755" || SCRIPT_FILE.test(path);

/** What could run something once an agent uses the skill. */
export function skillRisks(
  document: SkillDocument,
  files: ReadonlyArray<{ readonly runnable: boolean }>,
): ReadonlyArray<SkillRisk> {
  return [
    ...(files.some(({ runnable }) => runnable) ? (["scripts"] as const) : []),
    ...(document.fields.has("hooks") ? (["hooks"] as const) : []),
    ...(document.fields.has("allowed-tools") ? (["allowed-tools"] as const) : []),
    // Claude runs these while it loads the skill, before the model reads it.
    ...(/!`[^`]+`|^```!/m.test(document.body) ? (["commands"] as const) : []),
  ];
}
