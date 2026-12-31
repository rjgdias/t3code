import { msg } from "gt-i18n";

/**
 * How to build a good team, for people. The Maestro reads the same advice from
 * `apps/server/src/teammates/teamGuide.ts`: change both together.
 */
export const TEAM_GUIDE: ReadonlyArray<{ readonly title: string; readonly text: string }> = [
  {
    title: msg("Which roles"),
    text: msg(
      "A teammate is worth having when the same kind of work comes back. The planner turns a request into steps, the programmer writes the code, the reviewer looks for what breaks, the tester tries it and documentation keeps the text true. The gatekeeper checks and delivers, and only you turn it on.",
    ),
  },
  {
    title: msg("When one is enough"),
    text: msg(
      "Small, clear or easily undone work, and anything where a wrong result shows at once.",
    ),
  },
  {
    title: msg("When two are worth it"),
    text: msg(
      "Work that is costly to get wrong or hard to undo: login, payments, stored data, security, or a change many others build on. It costs almost twice as much, so it is not for everyday work.",
    ),
  },
  {
    title: msg("Which model for whom"),
    text: msg(
      "Give planning and writing a strong model. Give the reviewer another one than the writer, because a model overlooks its own mistakes. With two providers use one on each side. With one provider use two of its models.",
    ),
  },
  {
    title: msg("Who leads"),
    text: msg(
      "One per project, usually the planner, or the programmer in a team without one. The lead gets the work that names nobody.",
    ),
  },
  {
    title: msg("A job that works"),
    text: msg(
      "It says what to do, what to hand over, when to stop and ask, and what never to do. A few sentences are enough. Leave out character traits, lists of tools and what the project's rules already say.",
    ),
  },
  {
    title: msg("Keep it small"),
    text: msg(
      "Two or three teammates do most projects. Add one when work really waits, not in case it might.",
    ),
  },
  {
    title: msg("Signs of a bad team"),
    text: msg(
      "Two teammates with the same job, one that got nothing to do for weeks, a job that says “everything”, a reviewer that also writes, or work that goes back and forth more than twice. Merge, rewrite or remove instead of adding.",
    ),
  },
];
