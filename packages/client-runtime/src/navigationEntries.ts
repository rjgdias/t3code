import { msg } from "gt-i18n";

export const OPTIONAL_NAVIGATION_ENTRIES = [
  "pullRequests",
  "issues",
  "secondBrain",
  "canvas",
  "usage",
] as const;

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
  secondBrain: msg("Second Brain"),
  canvas: msg({ context: "drawing of who works for whom among the teammates" })`Canvas`,
  usage: msg("Usage"),
};
