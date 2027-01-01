import { isMaestro } from "@t3tools/contracts/maestro";
import { lazy, Suspense, useState } from "react";

import { useTeammate } from "../../state/teammates";
import { DialogWindow } from "../DialogWindow";
import {
  closeTeammateDialog,
  type TeammateDialogRequest,
  useTeammateDialog,
} from "./teammateDialogStore";

const TeammateDialog = lazy(() =>
  import("./TeammateDialog").then((module) => ({ default: module.TeammateDialog })),
);
const CodeTeamDialog = lazy(() =>
  import("./CodeTeamDialog").then((module) => ({ default: module.CodeTeamDialog })),
);
const TeamGuideDialog = lazy(() =>
  import("./TeamGuideDialog").then((module) => ({ default: module.TeamGuideDialog })),
);
const GatekeeperDialog = lazy(() =>
  import("./GatekeeperDialog").then((module) => ({ default: module.GatekeeperDialog })),
);
const RuleTrialDialog = lazy(() =>
  import("./RuleTrialDialog").then((module) => ({ default: module.RuleTrialDialog })),
);
const MaestroDialog = lazy(() =>
  import("./MaestroDialog").then((module) => ({ default: module.MaestroDialog })),
);
const TeammateRoutinesDialog = lazy(() =>
  import("./TeammateRoutinesDialog").then((module) => ({ default: module.TeammateRoutinesDialog })),
);

/** Hosted once at the root, so the sidebar, the palette and Settings open the same dialogs. */
export function TeammateDialogHost() {
  const request = useTeammateDialog((state) => state.request);
  const edited = useTeammate(
    request?.kind === "edit" || request?.kind === "maestro" ? (request.key ?? null) : null,
  );
  // The list drops out with the connection, and the dialog must not turn into another one then.
  const [ofMaestro, setOfMaestro] = useState<TeammateDialogRequest | null>(null);
  if (edited !== null && isMaestro(edited.teammate) && request !== ofMaestro) setOfMaestro(request);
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
          <CodeTeamDialog
            key="team"
            project={request.project}
            include={request.include}
            onClose={close}
          />
        ) : request.kind === "guide" ? (
          <TeamGuideDialog key="guide" onClose={close} />
        ) : request.kind === "gatekeeper" ? (
          <GatekeeperDialog key="gatekeeper" project={request.project} onClose={close} />
        ) : request.kind === "rule-trial" ? (
          <RuleTrialDialog
            key="rule-trial"
            project={request.project}
            start={request.start}
            onClose={close}
          />
        ) : request.kind === "maestro" || (request.kind === "edit" && request === ofMaestro) ? (
          <MaestroDialog
            key="maestro"
            entry={edited}
            isNew={request.kind === "maestro" && request.key === undefined}
            draft={request.kind === "maestro" ? request.draft : undefined}
            onClose={close}
          />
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
