import { lazy, Suspense } from "react";

import { DialogWindow } from "../DialogWindow";
import { closeTeammateDialog, useTeammateDialog } from "./teammateDialogStore";

const TeammateDialog = lazy(() =>
  import("./TeammateDialog").then((module) => ({ default: module.TeammateDialog })),
);
const CodeTeamDialog = lazy(() =>
  import("./CodeTeamDialog").then((module) => ({ default: module.CodeTeamDialog })),
);
const TeammateRoutinesDialog = lazy(() =>
  import("./TeammateRoutinesDialog").then((module) => ({ default: module.TeammateRoutinesDialog })),
);

/** Hosted once at the root, so the sidebar, the palette and Settings open the same dialogs. */
export function TeammateDialogHost() {
  const request = useTeammateDialog((state) => state.request);
  if (request === null) return null;
  const close = () => closeTeammateDialog(request);
  return (
    <DialogWindow onWindowClosed={close}>
      <Suspense fallback={null}>
        {request.kind === "routines" ? (
          <TeammateRoutinesDialog
            key={request.key}
            teammateKey={request.key}
            start={request.start}
            closesWhenDone={request.closesWhenDone === true}
            onClose={close}
          />
        ) : request.kind === "team" ? (
          <CodeTeamDialog key="team" project={request.project} onClose={close} />
        ) : (
          <TeammateDialog
            key={request.kind === "edit" ? request.key : "create"}
            teammateKey={request.kind === "edit" ? request.key : null}
            project={request.kind === "create" ? request.project : undefined}
            onClose={close}
          />
        )}
      </Suspense>
    </DialogWindow>
  );
}
