import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { TeammateRole } from "@t3tools/contracts/teammate";
import {
  firstListedModel,
  isProviderRunnable,
  type ModelListSource,
} from "@t3tools/shared/listedModels";
import type { LegacyProjectSettingsFields } from "@t3tools/shared/projectSettings";
import { msg, type Msg } from "gt-i18n";

import { scheduledTaskDefaultModel } from "./scheduledTaskModel.ts";

export interface CodeTeamRole {
  readonly role: TeammateRole;
  readonly face: string;
  readonly color: string;
  readonly name: string | Msg;
  readonly job: string;
  /** Judges the work of the others, so it starts on another provider and asks before acting. */
  readonly checks: boolean;
}

export const CODE_TEAM_ROLES: ReadonlyArray<CodeTeamRole> = [
  {
    role: "planner",
    face: "star",
    color: "violet",
    name: msg({ context: "name of an agent that plans code changes" })`Planner`,
    job: msg(
      "Turn a request into a short plan before anyone writes code. Read the code it touches and deliver: the goal, the files to change, the steps in order, the risks and how to check the result. Ask me when a choice changes what gets built. When the plan is ready and I asked for the work to go on, pass it to the programmer. Do not edit files or run commands that change anything.",
    ),
    checks: true,
  },
  {
    role: "programmer",
    face: "cap",
    color: "blue",
    name: msg({ context: "name of an agent that writes code" })`Programmer`,
    job: msg(
      "Write the code. Follow the plan or request you get, read the code around it first and make the smallest change that does the job. Run the checks closest to what you changed. Deliver: what changed, in which files, what you checked and what you could not. When it is ready and I asked for a review, pass it to the reviewer with that summary. Fix the concrete problems you get back. Do not widen the scope, and do not commit, push or publish unless I ask.",
    ),
    checks: false,
  },
  {
    role: "reviewer",
    face: "glasses",
    color: "coral",
    name: msg({ context: "name of an agent that reviews code" })`Reviewer`,
    job: msg(
      "Review code changes that someone else wrote. Look for bugs, missing cases, security problems and anything that breaks what already works. Deliver a list ordered by severity: the file and line, what goes wrong and when. Say so plainly when there is nothing to fix. Send work back to the programmer only for concrete problems, not for taste. If you still disagree after one reply, leave the choice to me. Do not edit files.",
    ),
    checks: true,
  },
  {
    role: "tester",
    face: "robot",
    color: "teal",
    name: msg({ context: "name of an agent that tests code" })`Tester`,
    job: msg(
      "Check that a change works. Run the tests related to it, try the cases most likely to break and add a test only when it protects behavior that matters. Deliver: what you ran, what passed, what failed with the exact error and the steps to repeat it. Pass a failure to the programmer with those steps. Do not fix the product code, do not weaken a test to make it pass and never report a test you did not run.",
    ),
    checks: false,
  },
  {
    role: "docs",
    face: "sprout",
    color: "amber",
    name: msg({ context: "name of an agent that writes documentation" })`Documentation`,
    job: msg(
      "Keep the documentation true. After a change, find the pages, comments and examples it makes wrong and correct them in plain language, checking each statement against the code. Deliver: what you updated and what still needs an answer from me. If the code and the docs disagree and you cannot tell which is right, ask. Do not change how the code behaves and do not describe things that do not exist.",
    ),
    checks: false,
  },
];

/** How the team's models were spread, for the one line that explains it. */
export type CodeTeamMix = "two-providers" | "two-models" | "one-model" | "none";

/** Claude writes and Codex checks when both are ready. */
const WRITER_DRIVER = "claudeAgent";
const CHECKER_DRIVER = "codex";

/**
 * The model each side of the team starts on. Two accounts of one provider count as one: they would
 * review their own kind of work.
 */
export function suggestCodeTeam(
  source: ModelListSource | null,
  project: LegacyProjectSettingsFields & { readonly id: ProjectId },
): {
  readonly mix: CodeTeamMix;
  readonly writer: ModelSelection | null;
  readonly checker: ModelSelection | null;
} {
  const preferred = scheduledTaskDefaultModel(source, project);
  if (source === null || preferred === null) return { mix: "none", writer: null, checker: null };
  const ready = source.providers.flatMap((provider) => {
    if (!isProviderRunnable(source, project.id, provider)) return [];
    const selection =
      provider.instanceId === preferred.instanceId
        ? preferred
        : firstListedModel({ ...source, providers: [provider] }, project.id, null);
    return selection === null ? [] : [{ driver: String(provider.driver), provider, selection }];
  });
  const mine = ready.find(({ selection }) => selection === preferred);
  if (mine === undefined) return { mix: "one-model", writer: preferred, checker: preferred };
  // The person's own default stands for its provider when there are several accounts of it.
  const onDriver = (driver: string) =>
    mine.driver === driver ? mine : ready.find((candidate) => candidate.driver === driver);
  const writer =
    onDriver(WRITER_DRIVER) ??
    (mine.driver === CHECKER_DRIVER
      ? (ready.find(({ driver }) => driver !== CHECKER_DRIVER) ?? mine)
      : mine);
  const checker =
    writer.driver === CHECKER_DRIVER
      ? undefined
      : (onDriver(CHECKER_DRIVER) ?? ready.find(({ driver }) => driver !== writer.driver));
  if (checker !== undefined) {
    return { mix: "two-providers", writer: writer.selection, checker: checker.selection };
  }
  const second = firstListedModel(
    {
      ...source,
      providers: [
        {
          ...writer.provider,
          models: writer.provider.models.filter(({ slug }) => slug !== writer.selection.model),
        },
      ],
    },
    project.id,
    null,
  );
  return second === null
    ? { mix: "one-model", writer: writer.selection, checker: writer.selection }
    : { mix: "two-models", writer: writer.selection, checker: second };
}
