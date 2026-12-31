import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

/** `rows`: a line per teammate. `faces`: one strip of faces above the search. */
export const TeammatesView = Schema.Literals(["rows", "faces"]);
export type TeammatesView = typeof TeammatesView.Type;

export const useTeammatesView = () =>
  useLocalStorage("t3code:sidebar:teammates-view", "rows", TeammatesView);

const SectionState = Schema.Literals(["open", "folded", "hidden"]);

/** Its own key: an older version would drop an unknown name from the list of hidden links. */
export const useProjectRulesSectionState = () =>
  useLocalStorage("t3code:sidebar:project-rules", "open", SectionState);

export const useSidebarProjectsState = () =>
  useLocalStorage("t3code:sidebar:projects", "open", SectionState);

/** What the app calls the user, on this device. Empty until they say it. */
export const useUserName = () => useLocalStorage("t3code:user-name", "", Schema.String);

export const useTeammateRowsFolded = () =>
  useLocalStorage("t3code:sidebar:teammates-folded", false, Schema.Boolean);
