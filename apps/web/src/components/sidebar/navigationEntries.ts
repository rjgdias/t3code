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
  "images",
  ...OPTIONAL_NAVIGATION_ENTRIES,
] as const;
/** What a device may have saved as hidden. `conversations` was a shortcut before it became a filter. */
export const STORED_NAVIGATION_ENTRIES = [
  ...SECTIONED_NAVIGATION_ENTRIES,
  "conversations",
] as const;

export const SIDEBAR_NAVIGATION_LABELS = {
  ...NAVIGATION_ENTRY_LABELS,
  central: msg({ context: "page of the Maestro: what waits, the team and its work" })`Board`,
  scheduledTasks: msg("Scheduled tasks"),
  code: msg({ context: "page with a project's changes, history and files" })`Code`,
  images: msg("Images"),
};
