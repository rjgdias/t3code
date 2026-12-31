import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export const CODE_TABS = ["changes", "history", "files", "worktrees"] as const;
export type CodeTab = (typeof CODE_TABS)[number];

export interface CodeSearch {
  readonly env?: EnvironmentId | undefined;
  readonly project?: string | undefined;
  /** The changes when unset. */
  readonly tab?: CodeTab | undefined;
  /** The commit that is open in the history. */
  readonly commit?: string | undefined;
  /** The folder that is open among the worktrees. */
  readonly worktree?: string | undefined;
  readonly file?: string | undefined;
}

const text = (value: unknown, maxLength: number) =>
  typeof value === "string" && value.trim() !== "" && value.length <= maxLength ? value : undefined;

export function parseCodeSearch(raw: Record<string, unknown>): CodeSearch {
  const tab = CODE_TABS.find((one) => one === raw.tab);
  const commit =
    typeof raw.commit === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(raw.commit)
      ? raw.commit
      : undefined;
  return {
    // Always set so a number or blank in the URL cannot fall through from the unvalidated search.
    env: text(raw.env, 1024) as EnvironmentId | undefined,
    project: text(raw.project, 1024),
    tab,
    commit: tab === "history" ? commit : undefined,
    worktree: tab === "worktrees" ? text(raw.worktree, 4096) : undefined,
    file: text(raw.file, 4096),
  };
}
