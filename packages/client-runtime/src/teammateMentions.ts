import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TeammateId } from "@t3tools/contracts/teammate";
import { MAX_TEAMMATE_MENTIONS } from "@t3tools/contracts/teammateRequest";
import { foldSearchText } from "@t3tools/shared/path";

import type { EnvironmentProject } from "./state/models.ts";
import type { TeammateEntry } from "./state/teammates.ts";

/**
 * A teammate picked in the `@` menu. Only this record makes someone a recipient: the same text
 * typed, pasted or written by an agent has none, even next to the one that was picked.
 */
export interface TeammateMention {
  readonly teammateId: TeammateId;
  /** What the prompt holds for it, between `@"` and `"`. */
  readonly token: string;
  /** Where the picked one is in the prompt, which may hold copies of its text. */
  readonly start: number;
}

/** Always quoted: an unquoted name could read as a package or lose its last character. */
export const teammateMentionSource = (token: string) => `@"${token}"`;

export function newTeammateMention(
  teammate: { readonly id: TeammateId; readonly name: string },
  prompt: string,
  start: number,
): TeammateMention {
  const name = teammate.name.replaceAll(/["\\\s]+/gu, " ").trim() || teammate.id;
  let token = name;
  for (let count = 2; prompt.includes(teammateMentionSource(token)); count += 1) {
    token = `${name} ${count}`;
  }
  return { teammateId: teammate.id, token, start };
}

/** Whether the prompt holds the mention where it says it is. */
export const holdsTeammateMention = (prompt: string, { token, start }: TeammateMention) =>
  prompt.startsWith(teammateMentionSource(token), start);

/**
 * The mentions a change made outside the editor left alone, where they are now. It sees only text,
 * so whoever puts a whole other prompt in place drops the mentions instead of asking here.
 */
export function survivingTeammateMentions(
  previous: string,
  next: string,
  mentions: ReadonlyArray<TeammateMention>,
): ReadonlyArray<TeammateMention> {
  if (mentions.length === 0 || previous === next) return mentions;
  const shorter = Math.min(previous.length, next.length);
  let before = 0;
  while (before < shorter && previous[before] === next[before]) before += 1;
  let after = 0;
  while (after < shorter - before && previous.at(-1 - after) === next.at(-1 - after)) after += 1;
  return mentions.flatMap((mention) => {
    if (mention.start + teammateMentionSource(mention.token).length <= before) return [mention];
    return mention.start >= previous.length - after
      ? [{ ...mention, start: mention.start + next.length - previous.length }]
      : [];
  });
}

/** The message as its readers get it, with names in place of the editor's own syntax. */
export function plainTeammateMentions(
  text: string,
  mentions: ReadonlyArray<TeammateMention>,
): string {
  return mentions.reduce(
    (plain, { token }) => plain.replaceAll(teammateMentionSource(token), token),
    text,
  );
}

const EMPTY_QUERY_LIMIT = 4;
const QUERY_LIMIT = 6;

export interface ComposerTeammateItem {
  readonly id: string;
  readonly type: "teammate";
  readonly entry: TeammateEntry;
  readonly label: string;
  readonly description: string;
  /** Set when they work in another project, since every team has a "Reviewer". */
  readonly otherProject: string | null;
  /** The message already has as many teammates as it may call. */
  readonly full: boolean;
}

/** The start of the name, the start of a word in it, then the start of a word in the job. */
function matchRank(entry: TeammateEntry, query: string): number | null {
  const name = foldSearchText(entry.teammate.name);
  if (name.startsWith(query)) return 0;
  const startsWord = (text: string) =>
    text.split(/[^\p{L}\p{M}\p{N}]+/u).some((word) => word.startsWith(query));
  if (startsWord(name)) return 1;
  return startsWord(foldSearchText(entry.teammate.job)) ? 2 : null;
}

/**
 * Teammates for the `@` menu. They go above the files only when their name matches and the text does
 * not look like a path, so looking for a file stays as it was.
 */
export function matchComposerTeammates(input: {
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly environmentId: EnvironmentId;
  /** The open thread. A teammate is not offered in its own conversation. */
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly mentions: ReadonlyArray<TeammateMention>;
  readonly query: string;
}): {
  readonly items: ReadonlyArray<ComposerTeammateItem>;
  readonly placement: "first" | "last";
} {
  const query = foldSearchText(input.query.trim());
  const chosen = new Set(input.mentions.map(({ teammateId }) => teammateId));
  const projectOf = ({ teammate, mainThread }: TeammateEntry) =>
    mainThread?.projectId ?? teammate.projectId;
  const elsewhere = (entry: TeammateEntry) => Number(projectOf(entry) !== input.projectId);
  const otherProject = (entry: TeammateEntry) =>
    elsewhere(entry)
      ? (input.projects.find(
          ({ environmentId, id }) =>
            environmentId === entry.environmentId && id === projectOf(entry),
        )?.title ?? null)
      : null;
  const ranked = input.entries
    .filter(
      ({ environmentId, teammate }) =>
        environmentId === input.environmentId &&
        teammate.mainThreadId !== input.threadId &&
        !chosen.has(teammate.id),
    )
    .flatMap((entry) => {
      const rank = query === "" ? 0 : matchRank(entry, query);
      return rank === null ? [] : [{ entry, rank }];
    })
    .sort((left, right) => left.rank - right.rank || elsewhere(left.entry) - elsewhere(right.entry))
    .slice(0, query === "" ? EMPTY_QUERY_LIMIT : QUERY_LIMIT);
  const namesMatch = ranked.some(({ rank }) => rank < 2);
  return {
    items: ranked.map(({ entry }) => ({
      id: `teammate:${entry.key}`,
      type: "teammate",
      entry,
      label: entry.teammate.name,
      description: entry.teammate.job.split("\n")[0]!,
      otherProject: otherProject(entry),
      full: chosen.size >= MAX_TEAMMATE_MENTIONS,
    })),
    placement: namesMatch && !/[./\\]/u.test(query) ? "first" : "last",
  };
}
