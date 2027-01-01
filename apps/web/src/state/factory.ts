import { useAtomValue } from "@effect/atom-react";
import {
  EMPTY_FACTORY,
  type FactoryCards,
  type FactoryState,
  isPairWaiting,
  type ProjectQueue,
  projectQueues,
} from "@t3tools/client-runtime/factory";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { FactoryError } from "@t3tools/contracts/factory";
import type {
  GatekeeperChangeActionInput,
  GatekeeperConfigureInput,
  GatekeeperDecideInput,
} from "@t3tools/contracts/gatekeeper";
import type { MaestroSetJobModeInput } from "@t3tools/contracts/maestro";
import type {
  MaestroPairDecideInput,
  MaestroPairDiscardInput,
} from "@t3tools/contracts/maestroPair";
import type { PlantedActInput } from "@t3tools/contracts/plantedDefects";
import type { RuleTrialActInput, RuleTrialDecideInput } from "@t3tools/contracts/ruleTrial";
import type { TeamProposalDecideInput } from "@t3tools/contracts/teamProposal";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { msg, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useNowMinute } from "../hooks/useNowMinute";
import { useEnvironmentConnected } from "./environments";
import { factoryStateAtom } from "./factoryAtoms";
import { useMaestroState } from "./maestro";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import { useEnvironmentScope } from "./session";
import { useAtomCommand } from "./use-atom-command";

const NO_STATE_ATOM = Atom.make((): null => null);

/** Null while it loads, and on an older server. */
export const useFactoryState = (environmentId: EnvironmentId | null): FactoryState | null =>
  useAtomValue(environmentId === null ? NO_STATE_ATOM : factoryStateAtom(environmentId));

/** An older server has no pairs, proposals or gatekeeper, and nothing of them shows. */
export const useFactorySupported = (environmentId: EnvironmentId): boolean =>
  useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.teamFactory === true,
  );

/** An older server cannot try its checks or a rule, so neither step shows. */
export const useTeamQualitySupported = (environmentId: EnvironmentId): boolean =>
  useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.teamQuality === true,
  );

export function useProjectQueues(environmentId: EnvironmentId): ReadonlyArray<ProjectQueue> {
  const factory = useFactoryState(environmentId);
  return projectQueues(factory ?? EMPTY_FACTORY, Date.parse(useNowMinute()));
}

/** What a conversation shows: the proposals made in it, and the choices of its plans. How a pair goes is on its plan. */
export function useFactoryCards(thread: ScopedThreadRef | null): FactoryCards | null {
  const factory = useFactoryState(thread?.environmentId ?? null);
  const maestro = useMaestroState(factory === null ? null : (thread?.environmentId ?? null));
  if (factory === null || thread === null) return null;
  const proposals = factory.proposals.filter(({ threadId }) => threadId === thread.threadId);
  const plans = new Set(
    maestro?.plans.flatMap(({ id, threadId }) => (threadId === thread.threadId ? [id] : [])),
  );
  const pairs = factory.pairs.filter(
    (pair) => plans.has(pair.planId) && (isPairWaiting(pair) || pair.chosenBy === "person"),
  );
  return proposals.length + pairs.length === 0 ? null : { proposals, pairs };
}

const isFactoryError = Schema.is(FactoryError);

const REASONS: Readonly<Record<FactoryError["reason"], string>> = {
  "not-found": msg("It is no longer here."),
  "not-allowed": msg("This session cannot do that."),
  invalid: msg("Something in it is not valid. Check it and try again."),
  stale: msg("It changed in the meantime. Look at it again before you decide."),
  work: msg("Could not do it now. Try again."),
  storage: msg("The file that keeps this could not be saved."),
};

/** What only the user can do with proposals, pairs and deliveries. One at a time. */
export function useFactoryActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const connected = useEnvironmentConnected(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const quiet = { reportFailure: false } as const;
  const setMode = useAtomCommand(serverEnvironment.setMaestroJobMode, quiet);
  const proposal = useAtomCommand(serverEnvironment.decideTeamProposal, quiet);
  const pair = useAtomCommand(serverEnvironment.decideMaestroPair, quiet);
  const discard = useAtomCommand(serverEnvironment.discardMaestroPairVersion, quiet);
  const configure = useAtomCommand(serverEnvironment.configureGatekeeper, quiet);
  const batch = useAtomCommand(serverEnvironment.decideGatekeeperBatch, quiet);
  const change = useAtomCommand(serverEnvironment.actOnGatekeeperChange, quiet);
  const planted = useAtomCommand(serverEnvironment.actOnPlantedDefects, quiet);
  const trial = useAtomCommand(serverEnvironment.actOnRuleTrial, quiet);
  const trialChoice = useAtomCommand(serverEnvironment.decideRuleTrial, quiet);
  // It writes a note, which not everyone who can operate may do.
  const canDecideTrial = useAtomValue(
    serverEnvironment.decideRuleTrial.permissionAtom(environmentId),
  );

  /** Whether the server has it. A toast says why not. */
  const run = async (send: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    const result = await send();
    running.current = false;
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Nothing was changed`,
          description: isFactoryError(error)
            ? m(REASONS[error.reason])
            : atomCommandFailureMessage(result, m),
        }),
      );
    }
    return result._tag === "Success";
  };
  return {
    connected,
    canOperate,
    canDecideTrial: canOperate && canDecideTrial,
    disabled: busy || !connected,
    setJobMode: (input: MaestroSetJobModeInput) => run(() => setMode({ environmentId, input })),
    decideProposal: (input: TeamProposalDecideInput) =>
      run(() => proposal({ environmentId, input })),
    decidePair: (input: MaestroPairDecideInput) => run(() => pair({ environmentId, input })),
    discardVersion: (input: MaestroPairDiscardInput) =>
      run(() => discard({ environmentId, input })),
    configureGatekeeper: (input: GatekeeperConfigureInput) =>
      run(() => configure({ environmentId, input })),
    decideBatch: (input: GatekeeperDecideInput) => run(() => batch({ environmentId, input })),
    actOnChange: (input: GatekeeperChangeActionInput) =>
      run(() => change({ environmentId, input })),
    actOnPlanted: (input: PlantedActInput) => run(() => planted({ environmentId, input })),
    actOnTrial: (input: RuleTrialActInput) => run(() => trial({ environmentId, input })),
    decideTrial: (input: RuleTrialDecideInput) => run(() => trialChoice({ environmentId, input })),
  };
}
