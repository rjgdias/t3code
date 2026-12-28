import { msg, type Msg } from "gt-i18n";

export interface TeammateTemplate {
  readonly id: "reviewer" | "bug-fixer" | "day-planner" | "release-notes";
  readonly face: string;
  readonly color: string;
  readonly name: string | Msg;
  readonly summary: string;
  /** Fills the form in the user's language, so what they review is what the agent gets. */
  readonly job: string;
}

/** Starting points for a new teammate. A job must not promise an app or tool that may be missing. */
export const TEAMMATE_TEMPLATES: ReadonlyArray<TeammateTemplate> = [
  {
    id: "reviewer",
    face: "glasses",
    color: "blue",
    name: msg({ context: "name of an agent that reviews code" })`Reviewer`,
    summary: msg("Reads changes and points out what could break."),
    job: msg(
      "Review the code changes I point you to. Look for bugs, missing cases and anything hard to understand. Explain each problem in plain language, say which file it is in and why it matters. Do not edit files unless I ask.",
    ),
  },
  {
    id: "bug-fixer",
    face: "cap",
    color: "coral",
    name: msg({ context: "name of an agent that fixes bugs" })`Bug fixer`,
    summary: msg("Finds the cause of a problem and fixes it."),
    job: msg(
      "Fix the bugs I describe. First reproduce the problem and find its cause, then make the smallest change that fixes it and check that it works. Tell me what was wrong, what you changed and what you could not check.",
    ),
  },
  {
    id: "day-planner",
    face: "sprout",
    color: "teal",
    name: msg({ context: "name of an agent that plans the day" })`Day planner`,
    summary: msg("Turns open work into a short plan for today."),
    job: msg(
      "Help me plan the day. Look at the recent work in this project and at what I tell you, then suggest a short list for today in order of importance. Say what is blocked and what needs a decision from me. Do not start the work yourself.",
    ),
  },
  {
    id: "release-notes",
    face: "star",
    color: "violet",
    name: msg({ context: "name of an agent that writes about new features" })`News writer`,
    summary: msg("Explains what changed, for people who use the project."),
    job: msg(
      "Write short news about what changed in this project, for the people who use it. Use plain language, start with what matters most to them and leave out internal details. Check each statement against the actual changes. Show me the text and do not publish it.",
    ),
  },
];
