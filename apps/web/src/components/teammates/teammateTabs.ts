export const TEAMMATE_TABS = ["now", "conversations", "routines", "memory", "job"] as const;
export type TeammateTab = (typeof TEAMMATE_TABS)[number];

export const isTeammateTab = (value: unknown): value is TeammateTab =>
  TEAMMATE_TABS.some((tab) => tab === value);

export interface TeammatePageSearch {
  readonly tab?: TeammateTab | undefined;
  /** The suggestion open for review, in the memory tab. */
  readonly suggestion?: string | undefined;
}
