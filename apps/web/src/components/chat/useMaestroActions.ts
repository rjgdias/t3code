import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MaestroAskId, MaestroDecisionId, MaestroPlanId } from "@t3tools/contracts/maestro";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useEnvironmentConnected } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

/**
 * Moves the focus on once an answer took its button away: to the result, marked `data-result`, or
 * in the list of what waits, where the whole card goes, to the list. Never away from anything else.
 */
export async function followAnswer(button: HTMLElement, sent: Promise<boolean>) {
  const target =
    button.closest<HTMLElement>('[role="dialog"]') ?? button.closest<HTMLElement>("[data-result]");
  if (!(await sent) || target === null) return;
  const active = document.activeElement;
  if (active === null || active === document.body || target.contains(active)) target.focus();
}

/** What the user can answer the Maestro. One at a time, and shown only once the server has it. */
export function useMaestroActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const connected = useEnvironmentConnected(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const decide = useAtomCommand(serverEnvironment.decideMaestroPlan, { reportFailure: false });
  const answer = useAtomCommand(serverEnvironment.answerMaestroAsk, { reportFailure: false });
  const forget = useAtomCommand(serverEnvironment.deleteMaestroDecision, { reportFailure: false });

  /** Whether the server has it. */
  const run = async (send: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    const result = await send();
    running.current = false;
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`The Maestro did not get your answer`,
          description: atomCommandFailureMessage(result, m),
        }),
      );
    }
    return result._tag === "Success";
  };
  return {
    connected,
    canOperate,
    disabled: busy || !connected,
    decidePlan: (id: MaestroPlanId, action: "start" | "stop") =>
      run(() => decide({ environmentId, input: { id, action } })),
    answerAsk: (id: MaestroAskId, allow: boolean) =>
      run(() => answer({ environmentId, input: { id, allow } })),
    deleteDecision: (id: MaestroDecisionId) => run(() => forget({ environmentId, input: { id } })),
  };
}
