import { createFileRoute } from "@tanstack/react-router";

import { CodePage } from "../components/code/CodePage";
import { parseCodeSearch } from "../components/code/codeSearch";

export const Route = createFileRoute("/_chat/code")({
  validateSearch: parseCodeSearch,
  component: CodePage,
});
