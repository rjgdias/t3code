import type { TeamProposal, TeamProposalItem } from "@t3tools/contracts/teamProposal";
import type { Teammate } from "@t3tools/contracts/teammate";

/** The names of those who changed after the proposal was made. The server decides again when it is applied. */
export function changedSince(
  proposal: Pick<TeamProposal, "items" | "projectId">,
  teammates: ReadonlyArray<
    Pick<Teammate, "id" | "name" | "projectId" | "role" | "leads" | "updatedAt">
  >,
): ReadonlyArray<string> {
  const team = teammates.filter(({ projectId }) => projectId === proposal.projectId);
  const changed = (item: TeamProposalItem): string | null => {
    switch (item.kind) {
      case "create": {
        const taken = team.find(
          ({ id, role }) => id !== item.teammateId && item.role !== null && role === item.role,
        );
        return taken?.name ?? null;
      }
      case "edit":
      case "remove": {
        const current = team.find(({ id }) => id === item.person.teammateId);
        return current?.updatedAt === item.seenUpdatedAt ? null : item.person.name;
      }
      case "set_lead": {
        const lead = team.find(({ leads }) => leads === true);
        return (lead?.id ?? null) === (item.before?.teammateId ?? null)
          ? null
          : (lead?.name ?? item.before!.name);
      }
    }
  };
  return [...new Set(proposal.items.flatMap((item) => changed(item) ?? []))];
}

/** Removals last: they are what cannot be taken back. */
export const orderedItems = (proposal: TeamProposal): ReadonlyArray<TeamProposalItem> =>
  [...proposal.items].sort(
    (left, right) => Number(left.kind === "remove") - Number(right.kind === "remove"),
  );

const EXCERPT_LEAD = 40;

/** Two long texts cut to begin where they part, so a change near the end shows in two lines. */
export function changedExcerpts(before: string, after: string): readonly [string, string] {
  let same = 0;
  while (same < before.length && before[same] === after[same]) same += 1;
  if (same <= EXCERPT_LEAD * 2) return [before, after];
  const start = before.lastIndexOf(" ", same - EXCERPT_LEAD) + 1;
  if (start === 0) return [before, after];
  return [`…${before.slice(start)}`, `…${after.slice(start)}`];
}
