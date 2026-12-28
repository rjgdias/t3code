import { createFileRoute } from "@tanstack/react-router";

import { TeammatesSettings } from "../components/teammates/TeammatesSettings";

export const Route = createFileRoute("/_chat/settings/teammates")({
  component: TeammatesSettings,
});
