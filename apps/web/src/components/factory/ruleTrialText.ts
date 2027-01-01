import { PAIR_PROBLEMS } from "@t3tools/contracts/maestroPair";
import type { RuleTrial } from "@t3tools/contracts/ruleTrial";
import { type Msg, msg, useMessages } from "gt-react";

/** Short, because the rule shares the line. */
export const TRIAL_STATUSES: Readonly<
  Record<RuleTrial["status"], readonly [string | Msg, string]>
> = {
  suggested: [msg({ context: "the trial of a rule" })`waits for you`, "text-warning-foreground"],
  running: [msg({ context: "the trial of a rule" })`in progress`, "text-info-foreground"],
  ready: [msg({ context: "the trial of a rule" })`waits for you`, "text-warning-foreground"],
  failed: [msg({ context: "the trial of a rule" })`waits for you`, "text-warning-foreground"],
  stopped: [msg({ context: "the trial of a rule" })`stopped`, "text-muted-foreground"],
  deciding: [msg({ context: "the trial of a rule" })`applying your choice`, "text-info-foreground"],
  kept: [msg({ context: "the trial of a rule" })`stayed`, "text-success-foreground"],
  discarded: [msg({ context: "the trial of a rule" })`discarded`, "text-destructive-foreground"],
  closed: [msg({ context: "the trial of a rule" })`ended`, "text-muted-foreground"],
};

/** What the button does to the note depends on where the rule came from. */
export const TRIAL_CHOICES: Readonly<
  Record<
    RuleTrial["origin"],
    Readonly<
      Record<"keep" | "discard", { readonly action: string | Msg; readonly effect: string | Msg }>
    >
  >
> = {
  new: {
    keep: {
      action: msg({ context: "button, makes the tried rule one of the project's" })`Keep the rule`,
      effect: msg("It goes into Principles."),
    },
    discard: {
      action: msg({ context: "button, does not take the tried rule" })`Discard the rule`,
      effect: msg("The notes stay as they are."),
    },
  },
  suggestion: {
    keep: {
      action: msg({ context: "button, for a suggestion that was tried" })`Approve the suggestion`,
      effect: msg("It changes Principles."),
    },
    discard: {
      action: msg({ context: "button, for a suggestion that was tried" })`Reject the suggestion`,
      effect: msg("The notes stay as they are."),
    },
  },
  active: {
    keep: {
      action: msg({ context: "button, for a rule the project already has" })`Go on with it`,
      effect: msg("The notes stay as they are."),
    },
    discard: {
      action: msg({ context: "button, for a rule the project already has" })`Take the rule out`,
      effect: msg("It leaves Principles."),
    },
  },
};

const PROBLEMS: ReadonlyMap<string, string | Msg> = new Map([
  [PAIR_PROBLEMS.stopped, msg("An agent was stopped before it finished.")],
  [PAIR_PROBLEMS.failed, msg("An agent could not finish its turn.")],
  [PAIR_PROBLEMS.unchanged, msg("An agent ended without changing any file.")],
  [PAIR_PROBLEMS.unanswered, msg("A reviewer ended without an answer.")],
  [PAIR_PROBLEMS.deleted, msg("The conversation of an agent was deleted.")],
  [PAIR_PROBLEMS.unknown, msg("One of the tasks could not go on.")],
]);

/** Other texts come from the provider or from Git and show as they are. */
export function useTrialProblem() {
  const m = useMessages();
  return (problem: string) => {
    const known = PROBLEMS.get(problem);
    return known === undefined ? problem : m(known);
  };
}
