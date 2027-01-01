import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROJECT_RULE_KINDS, type ProjectRuleKind } from "@t3tools/contracts/projectRules";
import { createFileRoute } from "@tanstack/react-router";

import { CentralPage, type CentralSearch } from "../components/central/CentralPage";
import {
  CENTRAL_STEPS,
  CENTRAL_TABS,
  type CentralStep,
  type CentralTab,
} from "../components/central/CentralPanel";

const id = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" && value.length <= 1024 ? value : undefined;

export const Route = createFileRoute("/_chat/central")({
  validateSearch: (raw: Record<string, unknown>): CentralSearch => ({
    // Always set so a number or blank in the URL cannot fall through from the unvalidated search.
    environmentId: id(raw.environmentId) as EnvironmentId | undefined,
    project: id(raw.project),
    ...(PROJECT_RULE_KINDS.some((kind) => kind === raw.rule)
      ? { rule: raw.rule as ProjectRuleKind }
      : {}),
    ...(id(raw.need) === undefined ? {} : { need: id(raw.need) }),
    ...(CENTRAL_STEPS.some((step) => step === raw.step) ? { step: raw.step as CentralStep } : {}),
    ...(CENTRAL_TABS.some((tab) => tab === raw.panel) ? { panel: raw.panel as CentralTab } : {}),
  }),
  component: CentralPage,
});
