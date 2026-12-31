import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  moveTeammate,
  orderTeammates,
  type TeammateEntry,
  teammatesForScope,
} from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { isMaestro } from "@t3tools/contracts/maestro";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useProjects } from "../../state/entities";
import { useEnvironmentsWithScope } from "../../state/session";
import { useTeammateEnvironments, useTeammates } from "../../state/teammates";
import { useSidebarMobile } from "../ui/sidebar";
import { openTeammateDialog } from "./teammateDialogStore";
import { useTeammateActions } from "./useTeammateActions";

const Order = Schema.Array(Schema.String);
const NO_ORDER: typeof Order.Type = [];

/** Every list of the teammates in the sidebar follows the same filters. */
export interface SidebarTeammatesProps {
  readonly excludedEnvironmentIds: ReadonlySet<string>;
  /** What the sidebar is filtered to. Empty shows every team. */
  readonly scopedProjects: ReadonlyArray<ScopedProjectRef>;
  readonly routeThreadKey: string | null;
}

/** The Maestro opens its Central, where the work of all is. The others open their conversation. */
export function useOpenTeammate() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { openConversation, openTeammate } = useTeammateActions();
  return (entry: TeammateEntry, place: "main" | "conversation" = "main") => {
    if (isMobile) setOpenMobile(false);
    if (place === "main" && isMaestro(entry.teammate)) {
      void navigate({ to: "/central", search: { environmentId: entry.environmentId } });
    } else {
      void (place === "main" ? openTeammate : openConversation)(entry);
    }
  };
}

/** Opens the only teammate that waits in another project, or the Central when there are several. */
export function useOpenWaitingElsewhere() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const open = useOpenTeammate();
  return (waiting: ReadonlyArray<TeammateEntry>) => {
    if (waiting.length === 1) return open(waiting[0]!);
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/central", search: { environmentId: waiting[0]!.environmentId } });
  };
}

/** What to offer in a chosen project without a team. Null when it has one, or none is chosen. */
export function useMissingTeam(
  scopedProjects: ReadonlyArray<ScopedProjectRef>,
  hasTeam: boolean,
): { readonly create: (() => void) | null } | null {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const canCreate = useEnvironmentsWithScope(
    useTeammateEnvironments(),
    AuthOrchestrationOperateScope,
  );
  if (hasTeam || scopedProjects.length === 0) return null;
  const project = scopedProjects.find(({ environmentId }) => canCreate.has(environmentId));
  return {
    create:
      project === undefined
        ? null
        : () => {
            if (isMobile) setOpenMobile(false);
            openTeammateDialog({ kind: "team", project });
          },
  };
}

/** The teammates the sidebar shows, in the user's order, and how to change that order. */
export function useSidebarTeammates(props: SidebarTeammatesProps) {
  const [order, setOrder] = useLocalStorage("t3code:sidebar:teammate-order", NO_ORDER, Order);
  // The Board is the same page, opened by a row of its own.
  const isCentral = useLocation({
    select: ({ pathname, search }) => pathname === "/central" && search.panel !== "board",
  });
  const projects = useProjects();
  const ordered = orderTeammates(
    useTeammates().filter(
      ({ environmentId, teammate }) =>
        !teammate.hidden && !props.excludedEnvironmentIds.has(environmentId),
    ),
    order,
  );
  const { maestros, groups, waitingElsewhere } = teammatesForScope(ordered, props.scopedProjects);
  const team = groups.flatMap((group) => group.entries);
  // Each one moves inside its own project. The Maestro is always first, so it has no place to go.
  const siblingsOf = ({ key }: TeammateEntry) =>
    groups.find((group) => group.entries.some((entry) => entry.key === key))?.entries ?? [];
  return {
    entries: [...maestros, ...team],
    waitingElsewhere,
    /** The Maestro has none. One group needs no title. */
    projectTitleOf: (entry: TeammateEntry) =>
      isMaestro(entry.teammate)
        ? null
        : (projects.find(
            ({ environmentId, id }) =>
              environmentId === entry.environmentId && id === entry.teammate.projectId,
          )?.title ?? null),
    hasSeveralTeams: groups.length > 1,
    isOpen: (entry: TeammateEntry) =>
      (isCentral && isMaestro(entry.teammate)) ||
      (props.routeThreadKey !== null &&
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.teammate.mainThreadId)) ===
          props.routeThreadKey),
    canMove: (entry: TeammateEntry, by: -1 | 1) =>
      !isMaestro(entry.teammate) && siblingsOf(entry).at(by === -1 ? 0 : -1)?.key !== entry.key,
    move: (entry: TeammateEntry, by: -1 | 1) =>
      setOrder(
        moveTeammate(
          team.map(({ key }) => key),
          order,
          entry.key,
          by,
        ),
      ),
  };
}
