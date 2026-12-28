import { localDayTick } from "@t3tools/client-runtime/clock";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  createOpenThreadHold,
  matchesThreadKind,
  sectionThreadsByDate,
  THREAD_DATE_SECTIONS,
  threadNeedsUser,
  type ThreadDateSection,
  type ThreadKindFilter,
} from "@t3tools/client-runtime/state/thread-date-sections";
import { resolveSidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings } from "../../hooks/useSettings";

const threadKeyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export function useSidebarSectioned(): boolean {
  return useClientSettings((settings) => settings.sidebarOrganization === "sections");
}

const KindFilter = Schema.Literals(["all", "code", "conversations"]);

/** Which kind of thread the list shows. A filter whose shortcut is hidden is off. */
export function useSidebarKindFilter() {
  const sectioned = useSidebarSectioned();
  const [hidden] = useHiddenNavigationEntries();
  const [stored, setStored] = useLocalStorage<ThreadKindFilter, string>(
    "t3code:sidebar:kind-filter",
    "all",
    KindFilter,
  );
  const active = stored !== "all" && sectioned && !hidden.includes(stored);
  return [active ? stored : "all", setStored] as const;
}

/** Rows under a group heading keep to one line, like every other row of the date layout. */
export const COMPACT_ROW_LAYOUT = resolveSidebarRowLayout({
  top: ["title", "time"],
  middle: [],
  bottom: [],
  hidden: [
    "projectIcon",
    "projectName",
    "environment",
    "branch",
    "terminals",
    "subagents",
    "issues",
    "pullRequest",
    "agents",
  ],
  keep: [],
});

const EXPANDED_KEY = "t3code:sidebar:date-sections-expanded";
const ExpandedSections = Schema.Struct({
  today: Schema.Boolean,
  yesterday: Schema.Boolean,
  older: Schema.Boolean,
});
const DEFAULT_EXPANDED: typeof ExpandedSections.Type = {
  today: true,
  yesterday: true,
  older: false,
};

export interface SidebarDateSection {
  readonly id: ThreadDateSection;
  readonly threads: readonly EnvironmentThreadShell[];
  /** What the list draws: every thread, or in a closed section those it may not hide. */
  readonly listed: readonly EnvironmentThreadShell[];
  readonly expanded: boolean;
  readonly waiting: number;
}

const openThreadHold = createOpenThreadHold();

function dateSections(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly routeThreadKey: string | null;
  readonly expanded: typeof ExpandedSections.Type;
  // The clock is read below, so the day is an input: a new day sorts the list again.
  readonly day: string;
}): readonly SidebarDateSection[] {
  const placeAt = openThreadHold({
    threads: input.threads,
    openKey: input.routeThreadKey,
    day: input.day,
  });
  const sections = sectionThreadsByDate({ threads: input.threads, nowMs: Date.now(), placeAt });
  return THREAD_DATE_SECTIONS.map((id) => {
    const threads = sections[id];
    const expanded = input.expanded[id];
    return {
      id,
      threads,
      expanded,
      listed: expanded
        ? threads
        : threads.filter(
            (thread) => threadKeyOf(thread) === input.routeThreadKey || threadNeedsUser(thread),
          ),
      waiting: threads.filter(threadNeedsUser).length,
    };
  });
}

/** Active threads by day, or null where the list keeps one order. */
export function useSidebarDateSections(input: {
  readonly enabled: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly routeThreadKey: string | null;
}) {
  const day = useSyncExternalStore(localDayTick.subscribe, localDayTick.getSnapshot);
  const [expanded, setExpanded] = useLocalStorage(EXPANDED_KEY, DEFAULT_EXPANDED, ExpandedSections);
  const sections = input.enabled
    ? dateSections({
        threads: input.threads,
        routeThreadKey: input.routeThreadKey,
        expanded,
        day,
      })
    : null;
  return {
    sections,
    toggleSection: (id: ThreadDateSection) =>
      setExpanded((current) => ({ ...current, [id]: !current[id] })),
  };
}

interface KindProject {
  readonly id: string;
  readonly environmentId: string;
  readonly isScratch?: boolean | undefined;
}

/** The list the Code or Conversations shortcut leaves, and what waits for the user outside it. */
export function useSidebarKindScope<P extends KindProject>(input: {
  readonly enabled: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly projects: readonly P[];
  readonly projectByKey: ReadonlyMap<string, P>;
  readonly routeThreadKey: string | null;
  /** Threads that show elsewhere, so they are not missing from the list. */
  readonly shownElsewhere: ReadonlySet<string>;
}) {
  const [filter, setFilter] = useSidebarKindFilter();
  if (filter === "all" || !input.enabled) {
    return {
      filter,
      setFilter,
      listedThreads: input.threads,
      projectKeys: null,
      waitingOutside: 0,
    };
  }
  const listedThreads: EnvironmentThreadShell[] = [];
  let waitingOutside = 0;
  for (const thread of input.threads) {
    const project = input.projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    const key = threadKeyOf(thread);
    // The open thread stays listed, so a filter never takes the user's place away.
    if (matchesThreadKind(filter, project) || key === input.routeThreadKey) {
      listedThreads.push(thread);
    } else if (
      thread.archivedAt === null &&
      thread.settledOverride !== "settled" &&
      thread.lineage.relationshipToParent === null &&
      !input.shownElsewhere.has(key) &&
      threadNeedsUser(thread)
    ) {
      waitingOutside += 1;
    }
  }
  const projectKeys: ReadonlySet<string> = new Set(
    input.projects
      .filter((project) => matchesThreadKind(filter, project))
      .map((project) => `${project.environmentId}:${project.id}`),
  );
  return { filter, setFilter, listedThreads, projectKeys, waitingOutside };
}
