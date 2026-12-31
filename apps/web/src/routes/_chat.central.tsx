import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROJECT_RULE_KINDS, type ProjectRuleKind } from "@t3tools/contracts/projectRules";
import { createFileRoute } from "@tanstack/react-router";

import { CentralPage, type CentralSearch } from "../components/central/CentralPage";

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
    ...(raw.panel === "rules" || raw.panel === "results" ? { panel: raw.panel } : {}),
  }),
  component: CentralPage,
});
