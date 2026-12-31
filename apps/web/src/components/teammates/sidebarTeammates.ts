import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  moveTeammate,
  orderTeammates,
  type TeammateEntry,
} from "@t3tools/client-runtime/state/teammates";
import { isMaestro } from "@t3tools/contracts/maestro";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useTeammates } from "../../state/teammates";
import { useSidebarMobile } from "../ui/sidebar";
import { useTeammateActions } from "./useTeammateActions";

const Order = Schema.Array(Schema.String);
const NO_ORDER: typeof Order.Type = [];

/** The Maestro opens its Central, where the work of all is. The others open their conversation. */
export function useOpenTeammate() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { openConversation } = useTeammateActions();
  return (entry: TeammateEntry, place: "main" | "conversation" = "main") => {
    if (isMobile) setOpenMobile(false);
    if (place === "main" && isMaestro(entry.teammate)) {
      void navigate({ to: "/central", search: { environmentId: entry.environmentId } });
    } else {
      void openConversation(entry);
    }
  };
}

/** The teammates the sidebar shows, in the user's order, and how to change that order. */
export function useSidebarTeammates(props: {
  readonly excludedEnvironmentIds: ReadonlySet<string>;
  readonly routeThreadKey: string | null;
}) {
  const [order, setOrder] = useLocalStorage("t3code:sidebar:teammate-order", NO_ORDER, Order);
  const isCentral = useLocation({ select: ({ pathname }) => pathname === "/central" });
  const entries = orderTeammates(
    useTeammates().filter(
      ({ environmentId, teammate }) =>
        !teammate.hidden && !props.excludedEnvironmentIds.has(environmentId),
    ),
    order,
  );
  // The Maestro is always first, so it has no place to move to.
  const keys = entries.filter(({ teammate }) => !isMaestro(teammate)).map(({ key }) => key);
  return {
    entries,
    isOpen: (entry: TeammateEntry) =>
      (isCentral && isMaestro(entry.teammate)) ||
      (props.routeThreadKey !== null &&
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.teammate.mainThreadId)) ===
          props.routeThreadKey),
    canMove: (entry: TeammateEntry, by: -1 | 1) =>
      !isMaestro(entry.teammate) && keys.at(by === -1 ? 0 : -1) !== entry.key,
    move: (entry: TeammateEntry, by: -1 | 1) => setOrder(moveTeammate(keys, order, entry.key, by)),
  };
}
