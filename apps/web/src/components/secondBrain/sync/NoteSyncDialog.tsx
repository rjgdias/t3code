import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { noteSyncReasonText, noteSyncStatus } from "@t3tools/client-runtime/second-brain-sync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { NoteSyncState } from "@t3tools/contracts/secondBrainSync";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, GlobeIcon, LockIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { ensureLocalApi } from "../../../localApi";
import { secondBrainEnvironment } from "../../../state/secondBrain";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { NoteSyncIssues } from "./NoteSyncIssues";
import { NoteSyncSetup } from "./NoteSyncSetup";
import { useNoteSyncFailureText } from "./useNoteSyncFailure";

export function NoteSyncDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly state: NoteSyncState;
  readonly connected: boolean;
  readonly onClose: () => void;
  readonly onOpenNote: (path: string) => void;
}) {
  const { state, onClose } = props;
  const linked = state.link?.enabled === true;
  return (
    <Dialog
      open
      disablePointerDismissal={!linked}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-h-[85dvh] max-w-[560px]">
        {linked ? (
          <NoteSyncPanel {...props} />
        ) : (
          <NoteSyncSetup
            environmentId={props.environmentId}
            state={state}
            connected={props.connected}
            onClose={onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function NoteSyncPanel({
  environmentId,
  state,
  connected,
  onClose,
  onOpenNote,
}: Parameters<typeof NoteSyncDialog>[0]) {
  const gt = useGT();
  const m = useMessages();
  const failureText = useNoteSyncFailureText();
  const syncNow = useAtomCommand(secondBrainEnvironment.syncNow, { reportFailure: false });
  const disconnect = useAtomCommand(secondBrainEnvironment.syncDisconnect, {
    reportFailure: false,
  });
  const [failure, setFailure] = useState<string | null>(null);
  const { link } = state;
  if (link === null) return null;
  const { label } = noteSyncStatus(state, m);
  const { webUrl } = link;
  const sync = async () => {
    setFailure(null);
    const result = await syncNow({ environmentId, input: {} });
    if (result._tag === "Failure") setFailure(failureText(result));
  };
  const turnOff = async () => {
    const confirmed = await (requestConfirmDialog(
      gt`Turn off sync? The notes stay in this folder and in the repository. Changes made from now on are not sent or received.`,
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    const result = await disconnect({ environmentId, input: {} });
    if (result._tag === "Failure") setFailure(failureText(result));
    else onClose();
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Notes sync</T>
        </DialogTitle>
        <DialogDescription>
          <T>Changes go up a few seconds after you stop writing, and come down every 2 minutes.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-5">
          <div className="space-y-1">
            <p role="status" className="font-medium">
              {label}
            </p>
            <p className="text-muted-foreground text-sm">
              {link.lastSyncedAt === null
                ? gt`Not synced yet`
                : gt`Last synced ${{ time: formatRelativeTimeLabel(link.lastSyncedAt, m) }}`}
            </p>
            {state.problem === null ? null : (
              <p role="alert" className="text-sm wrap-anywhere">
                {noteSyncReasonText(state.problem, m)}
              </p>
            )}
            {failure === null ? null : (
              <p role="alert" className="text-destructive-foreground text-sm">
                {failure}
              </p>
            )}
          </div>
          <div className="space-y-1 text-sm">
            <p className="font-medium">
              <T>Repository</T>
            </p>
            <p className="font-mono text-xs wrap-anywhere" dir="ltr">
              {link.address}
            </p>
            <p className="flex items-center gap-1.5 text-muted-foreground">
              {link.visibility === "private" ? (
                <LockIcon className="size-3.5 shrink-0" />
              ) : (
                <GlobeIcon className="size-3.5 shrink-0" />
              )}
              {link.visibility === "private"
                ? gt`Private. Only people you invite can read it.`
                : link.visibility === "public"
                  ? gt`Public. Anyone can read these notes.`
                  : gt`T3 Code cannot tell who can read it.`}
            </p>
          </div>
          {state.restored ? (
            <Alert variant="info" size="compact">
              <AlertDescription>
                <T>
                  All notes were gone from the folder at once, so they were brought back from the
                  repository.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}
          <NoteSyncIssues
            environmentId={environmentId}
            state={state}
            onFailure={setFailure}
            onOpenNote={(path) => {
              onClose();
              onOpenNote(path);
            }}
          />
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button
          variant="ghost"
          className="sm:me-auto"
          disabled={!connected}
          onClick={() => void turnOff()}
        >
          <T>Turn off sync</T>
        </Button>
        {webUrl === null ? null : (
          <Button
            variant="outline"
            onClick={() => void ensureLocalApi().shell.openExternal(webUrl)}
          >
            <ExternalLinkIcon />
            <T>Open repository</T>
          </Button>
        )}
        <Button disabled={!connected || state.syncing} onClick={() => void sync()}>
          <T>Sync now</T>
        </Button>
      </DialogFooter>
    </>
  );
}
