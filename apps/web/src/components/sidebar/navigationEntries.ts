import {
  NAVIGATION_ENTRY_LABELS,
  OPTIONAL_NAVIGATION_ENTRIES,
} from "@t3tools/client-runtime/navigation-entries";
import { msg } from "gt-react";

/** The date layout adds shortcuts above the list; the classic sidebar has the shared entries only. */
export const SECTIONED_NAVIGATION_ENTRIES = [
  "central",
  "scheduledTasks",
  "code",
  "conversations",
  "images",
  ...OPTIONAL_NAVIGATION_ENTRIES,
] as const;
export type SidebarNavigationEntry = (typeof SECTIONED_NAVIGATION_ENTRIES)[number];

export const SIDEBAR_NAVIGATION_LABELS = {
  ...NAVIGATION_ENTRY_LABELS,
  central: msg({ context: "page of the Maestro: what waits, the team and its work" })`Central`,
  scheduledTasks: msg("Scheduled tasks"),
  code: msg({ context: "sidebar filter: threads that belong to a project" })`Code`,
  conversations: msg({ context: "sidebar filter: threads outside projects" })`Conversations`,
  images: msg("Images"),
};
