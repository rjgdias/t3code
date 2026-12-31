import { PROJECT_RULE_FILES, PROJECT_RULES_ROOT } from "@t3tools/contracts/projectRules";
import { TEAMMATE_MEMORY_ROOT } from "@t3tools/contracts/secondBrain";

const PATH_MAX_LENGTH = 1024;
const SEGMENT_MAX_LENGTH = 255;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

/**
 * Whether a file or folder name can be part of a note's path. The rules are the same on every
 * platform, so a folder synced between machines shows the same notes on each: `:` opens an NTFS
 * stream, Windows drops a trailing dot or space, and a leading dot is hidden (`.obsidian`).
 */
export const isNoteSegment = (segment: string): boolean =>
  segment.length > 0 &&
  segment.length <= SEGMENT_MAX_LENGTH &&
  !segment.startsWith(".") &&
  !/[. ]$/.test(segment) &&
  !/[\\/:]/.test(segment) &&
  !CONTROL_CHARACTER.test(segment) &&
  !WINDOWS_RESERVED.test(segment);

/** The segments of any file's relative path under the same rules, or null. */
export const fileSegments = (value: string): ReadonlyArray<string> | null => {
  if (value.length > PATH_MAX_LENGTH || !value.isWellFormed()) return null;
  const segments = value.split("/");
  return segments.every(isNoteSegment) ? segments : null;
};

export const isNoteName = (name: string): boolean => /[^.]\.md$/i.test(name);

/** The segments of a note's `/`-separated relative path, or null when it is not one. */
export const noteSegments = (value: string): ReadonlyArray<string> | null => {
  const segments = fileSegments(value);
  return segments !== null && isNoteName(segments.at(-1)!) ? segments : null;
};

export const isFolderPath = (value: string): boolean =>
  value === "" || fileSegments(value) !== null;

/** Names Windows refuses. Existing files elsewhere may hold them; new notes may not. */
export const isPortablePath = (value: string): boolean => !/[<>"|?*]/.test(value);

/** Compares names the way note links do: any letter case, and composed or decomposed accents. */
export const nameKey = (value: string): string => value.normalize("NFC").toLowerCase();

const RULE_FILES = new Set(Object.values(PROJECT_RULE_FILES));

/** `Regras/<project>/metas.md`. Anything else under `Regras` is the user's own. */
const isProjectRulePath = (value: string): boolean => {
  const [root, , file, ...rest] = nameKey(value).split("/");
  return root === nameKey(PROJECT_RULES_ROOT) && RULE_FILES.has(file ?? "") && rest.length === 0;
};

/** Notes that agents are given in every conversation, where a secret must never end up. */
export const isGivenToAgents = (value: string): boolean =>
  nameKey(value).startsWith(`${nameKey(TEAMMATE_MEMORY_ROOT)}/`) || isProjectRulePath(value);
