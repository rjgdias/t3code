import { useAtomValue } from "@effect/atom-react";
import { noteSyncStatus, type NoteSyncTone } from "@t3tools/client-runtime/second-brain-sync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import {
  CloudAlertIcon,
  CloudCheckIcon,
  CloudIcon,
  CloudOffIcon,
  type LucideIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect } from "react";

import { cn } from "../../../lib/utils";
import { secondBrainEnvironment } from "../../../state/secondBrain";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../ui/button";
import { NoteSyncDialog } from "./NoteSyncDialog";

// None of them moves: a sync is short, and its label says it is going on.
export const NOTE_SYNC_ICONS: Record<NoteSyncTone, LucideIcon> = {
  off: CloudIcon,
  ok: CloudCheckIcon,
  busy: RefreshCwIcon,
  waiting: CloudOffIcon,
  attention: CloudAlertIcon,
};

/** Says in words how the sync stands, where the button has room for its icon only. */
export function NoteSyncNotice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const state = useAtomValue(secondBrainEnvironment.syncAtom(environmentId));
  const canSync = useAtomValue(secondBrainEnvironment.syncNow.permissionAtom(environmentId));
  // Always there once linked: a line that came and went would move the note being written.
  if (state === null || state.link === null || !canSync) return null;
  const { tone, label } = noteSyncStatus(state, m);
  const Icon = NOTE_SYNC_ICONS[tone];
  return (
    <p className="flex items-center gap-2 border-b px-4 py-2 text-sm sm:hidden">
      <Icon
        aria-hidden
        className={cn("size-4 shrink-0", tone === "attention" && "text-warning-foreground")}
      />
      {label}
    </p>
  );
}

/** How the notes and their repository stand, and the way to everything about it. */
export function NoteSyncButton(props: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenNote: (path: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, connected } = props;
  const state = useAtomValue(secondBrainEnvironment.syncAtom(environmentId));
  const canSync = useAtomValue(secondBrainEnvironment.syncNow.permissionAtom(environmentId));
  const syncNow = useAtomCommand(secondBrainEnvironment.syncNow, { reportFailure: false });
  const follows = canSync && connected && state?.link?.enabled === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another computer can have sent notes while this window was in the background
  useEffect(() => {
    if (!follows) return;
    const onFocus = () => void syncNow({ environmentId, input: { ifStale: true } });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [environmentId, follows, syncNow]);
  if (state === null || !canSync) return null;
  const { tone, label } = noteSyncStatus(state, m);
  const Icon = NOTE_SYNC_ICONS[tone];
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={!connected}
        aria-label={state.link === null ? label : gt`Notes sync: ${{ label }}`}
        title={label}
        onClick={() => props.onOpenChange(true)}
      >
        <Icon className={tone === "attention" ? "text-warning-foreground" : undefined} />
        <span className="hidden sm:inline">{label}</span>
      </Button>
      {props.open ? (
        <NoteSyncDialog
          environmentId={environmentId}
          state={state}
          connected={connected}
          onClose={() => props.onOpenChange(false)}
          onOpenNote={props.onOpenNote}
        />
      ) : null}
    </>
  );
}
