import type { ProjectRuleKind } from "@t3tools/contracts/projectRules";
import { type Msg, msg } from "gt-react";

export const PROJECT_RULE_LABELS: Readonly<Record<ProjectRuleKind, string | Msg>> = {
  principles: msg({ context: "a project's rules" })`Principles`,
  goals: msg({ context: "a project's rules" })`Goals`,
  research: msg({ context: "a project's rules" })`Research`,
};

export const PROJECT_RULE_DESCRIPTIONS: Readonly<Record<ProjectRuleKind, string>> = {
  principles: msg("Trade-offs, standards and what must never happen"),
  goals: msg("Priorities and how to measure each one"),
  research: msg("How to test an idea before building it"),
};

export const MAKE_RULE_LABELS: Readonly<Record<ProjectRuleKind, string>> = {
  principles: msg("Make this answer a rule, in Principles"),
  goals: msg("Make this answer a rule, in Goals"),
  research: msg("Make this answer a rule, in Research"),
};
