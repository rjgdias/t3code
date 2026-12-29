import { createFileRoute } from "@tanstack/react-router";

import {
  TeammateCanvasPage,
  type TeammateCanvasSearch,
} from "../components/teammates/canvas/TeammateCanvasPage";

const id = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" && value.length <= 1024 ? value : undefined;

export const Route = createFileRoute("/_chat/canvas")({
  validateSearch: (raw: Record<string, unknown>): TeammateCanvasSearch => ({
    // Always set so a number or blank in the URL cannot fall through from the unvalidated search.
    env: id(raw.env),
    project: id(raw.project),
  }),
  component: TeammateCanvasPage,
});
