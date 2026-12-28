import { createFileRoute } from "@tanstack/react-router";

import { ImagesPage } from "../components/images/ImagesPage";

export const Route = createFileRoute("/_chat/images")({
  validateSearch: (raw: Record<string, unknown>): { readonly env?: string | undefined } => ({
    // Always set so a blank in the URL cannot fall through from the unvalidated search.
    env: typeof raw.env === "string" && raw.env.trim() !== "" ? raw.env : undefined,
  }),
  component: ImagesPage,
});
