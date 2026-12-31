import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { TeammateRole } from "@t3tools/contracts/teammate";

/**
 * Those who judge the work of others ask before they act. Everybody else starts in the project's
 * own mode, which null stands for.
 */
export const startingRuntimeMode = (role: string | null): RuntimeMode | null =>
  role === "planner" || role === "reviewer" || role === "reviewer-2" || role === "gatekeeper"
    ? "approval-required"
    : null;

export const TEAMMATE_ROLE_LOOKS: Readonly<
  Record<TeammateRole, { readonly face: string; readonly color: string }>
> = {
  planner: { face: "star", color: "violet" },
  programmer: { face: "cap", color: "blue" },
  reviewer: { face: "glasses", color: "coral" },
  tester: { face: "robot", color: "teal" },
  docs: { face: "sprout", color: "amber" },
  "programmer-2": { face: "curls", color: "teal" },
  "reviewer-2": { face: "cat", color: "amber" },
  gatekeeper: { face: "robot", color: "violet" },
};
