import { createFileRoute } from "@tanstack/react-router";

import { SecondBrainPage, type SecondBrainSearch } from "../components/secondBrain/SecondBrainPage";

const text = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" && value.length <= 1024 ? value : undefined;

export const Route = createFileRoute("/_chat/second-brain")({
  validateSearch: (raw: Record<string, unknown>): SecondBrainSearch => ({
    // Always set so a number or blank in the URL cannot fall through from the unvalidated search.
    env: text(raw.env),
    note: text(raw.note),
    suggestion: text(raw.suggestion),
    ...(raw.view === "graph" || raw.view === "suggestions" || raw.view === "trash"
      ? { view: raw.view }
      : {}),
    tag: text(raw.tag),
    ...(raw.edit === true ? { edit: true } : {}),
    ...(raw.sync === true ? { sync: true } : {}),
  }),
  component: SecondBrainPage,
});
