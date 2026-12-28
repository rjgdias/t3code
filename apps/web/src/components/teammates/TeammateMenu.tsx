import { nextWaitingThread, type TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { T } from "gt-react";
import {
  CalendarClockIcon,
  CircleAlertIcon,
  EyeIcon,
  EyeOffIcon,
  MessageSquareIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";

import { useEnvironmentConnected } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { openTeammateDialog } from "./teammateDialogStore";
import { useTeammateActions } from "./useTeammateActions";
import { useTeammateRoutines } from "./useTeammateRoutines";

export function useCanChangeTeammate(entry: Pick<TeammateEntry, "environmentId">) {
  const canOperate = useEnvironmentScope(entry.environmentId, AuthOrchestrationOperateScope);
  return useEnvironmentConnected(entry.environmentId) && canOperate;
}

// Its own component, so the routines are read only while a menu is open.
export function TeammateMenuItems({ entry }: { readonly entry: TeammateEntry }) {
  const actions = useTeammateActions();
  const canChange = useCanChangeTeammate(entry);
  const { routines } = useTeammateRoutines(entry);
  return (
    <>
      <MenuItem onClick={() => void actions.openConversation(entry)}>
        <MessageSquareIcon />
        <T>Open conversation</T>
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
      <MenuSeparator />
      {entry.teammate.hidden ? (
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
