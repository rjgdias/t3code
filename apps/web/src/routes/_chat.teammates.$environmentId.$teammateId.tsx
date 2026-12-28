import { createFileRoute } from "@tanstack/react-router";

import { TeammatePage } from "../components/teammates/TeammatePage";
import { isTeammateTab, type TeammatePageSearch } from "../components/teammates/teammateTabs";

export const Route = createFileRoute("/_chat/teammates/$environmentId/$teammateId")({
  validateSearch: (raw: Record<string, unknown>): TeammatePageSearch => ({
    // Always set so an invalid value in the URL cannot fall through from the unvalidated search.
    tab: isTeammateTab(raw.tab) ? raw.tab : undefined,
    suggestion:
      typeof raw.suggestion === "string" && raw.suggestion.length <= 64
        ? raw.suggestion
        : undefined,
  }),
  component: TeammatePage,
});
