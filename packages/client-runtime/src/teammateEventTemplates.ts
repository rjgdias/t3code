import type { TeammateEventTrigger, TeammateEventWho } from "@t3tools/contracts/teammateEvents";
import { msg } from "gt-i18n";

export interface TeammateEventTemplate {
  readonly label: string;
  /** Fills the form in the user's language, so what they review is what the agent gets. */
  readonly instructions: string;
  readonly who: TeammateEventWho;
}

/** What each event starts with. A suggestion must not ask for anything visible outside the thread. */
export const TEAMMATE_EVENT_TEMPLATES: Readonly<
  Record<TeammateEventTrigger, TeammateEventTemplate>
> = {
  "pull-request-updated": {
    label: msg("Pull request opened or updated with new commits"),
    instructions: msg(
      "Read the changes, point out risks and suggest improvements. Do not post comments.",
    ),
    who: "others",
  },
  "pull-request-feedback": {
    label: msg("Comment or requested changes on a pull request"),
    instructions: msg("Explain what was asked and propose a reply or a fix."),
    who: "others",
  },
  "checks-failed": {
    label: msg("CI failed"),
    instructions: msg(
      "Investigate the failure and propose the smallest possible fix. Do not push commits.",
    ),
    who: "anyone",
  },
  "issue-opened": {
    label: msg("Issue opened"),
    instructions: msg(
      "Summarize the problem, look for likely causes or duplicates and suggest the next step.",
    ),
    who: "anyone",
  },
  "issue-assigned": {
    label: msg("Issue assigned to me"),
    instructions: msg(
      "Prepare a short plan to solve the issue and list the questions that need an answer.",
    ),
    who: "anyone",
  },
};
