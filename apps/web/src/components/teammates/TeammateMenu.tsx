import { nextWaitingThread, type TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { isMaestro } from "@t3tools/contracts/maestro";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import {
  CalendarClockIcon,
  CircleAlertIcon,
  ContactRoundIcon,
  CrownIcon,
  EyeIcon,
  EyeOffIcon,
  MessageSquareIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";

import { useMaestroSupported } from "../../state/maestro";
import { useEnvironmentConnected } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { openTeammateDialog } from "./teammateDialogStore";
import { useTeammateActions } from "./useTeammateActions";
import { useTeammateRoutines } from "./useTeammateRoutines";

export const teammatePageParams = ({
  environmentId,
  teammate,
}: Pick<TeammateEntry, "environmentId" | "teammate">) => ({
  environmentId,
  teammateId: teammate.id,
});

export function useCanChangeTeammate(entry: Pick<TeammateEntry, "environmentId">) {
  const canOperate = useEnvironmentScope(entry.environmentId, AuthOrchestrationOperateScope);
  return useEnvironmentConnected(entry.environmentId) && canOperate;
}

// Its own component, so the routines are read only while a menu is open.
export function TeammateMenuItems({ entry }: { readonly entry: TeammateEntry }) {
  const navigate = useNavigate();
  const actions = useTeammateActions();
  const canChange = useCanChangeTeammate(entry);
  const { routines } = useTeammateRoutines(entry);
  const hasLeads = useMaestroSupported(entry.environmentId);
  const leadsAll = isMaestro(entry.teammate);
  const leads = entry.teammate.leads === true;
  return (
    <>
      <MenuItem onClick={() => void actions.openConversation(entry)}>
        <MessageSquareIcon />
        <T>Open conversation</T>
      </MenuItem>
      <MenuItem
        onClick={() =>
          void navigate({
            to: "/teammates/$environmentId/$teammateId",
            params: teammatePageParams(entry),
          })
        }
      >
        <ContactRoundIcon />
        <T>Open page</T>
      </MenuItem>
      {nextWaitingThread([entry], () => false) === null ? null : (
        <MenuItem onClick={() => void actions.openNextWaiting([entry])}>
          <CircleAlertIcon />
          <T>Open the next one waiting for you</T>
        </MenuItem>
      )}
      <MenuItem onClick={() => openTeammateDialog({ kind: "routines", key: entry.key })}>
        <CalendarClockIcon />
        <T>Routines…</T>
      </MenuItem>
      <MenuItem
        disabled={!canChange}
        onClick={() => openTeammateDialog({ kind: "edit", key: entry.key })}
      >
        <PencilIcon />
        <T>Edit teammate…</T>
      </MenuItem>
      {hasLeads && !leadsAll ? (
        <MenuItem disabled={!canChange} onClick={() => void actions.setLead(entry, !leads)}>
          <CrownIcon />
          {leads ? <T>Remove as project lead</T> : <T>Make project lead</T>}
        </MenuItem>
      ) : null}
      <MenuSeparator />
      {leadsAll ? null : entry.teammate.hidden ? (
        <MenuItem disabled={!canChange} onClick={() => void actions.show(entry)}>
          <EyeIcon />
          <T>Show in sidebar</T>
        </MenuItem>
      ) : (
        <MenuItem disabled={!canChange} onClick={() => void actions.hide(entry)}>
          <EyeOffIcon />
          <T>Hide from sidebar…</T>
        </MenuItem>
      )}
      <MenuItem
        variant="destructive"
        disabled={!canChange}
        onClick={() =>
          void actions.remove(entry, routines?.filter((task) => task.enabled).length ?? null)
        }
      >
        <Trash2Icon />
        <T>Delete teammate…</T>
      </MenuItem>
    </>
  );
}

export function TeammateMenuPopup({ entry }: { readonly entry: TeammateEntry }) {
  return (
    <MenuPopup align="end">
      <TeammateMenuItems entry={entry} />
    </MenuPopup>
  );
}
