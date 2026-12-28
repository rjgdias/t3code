import type { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_TEAMMATE_EVENT_LIMITS,
  hasEventPlaceholder,
  MAX_TEAMMATE_EVENT_RUNS_PER_DAY,
  MAX_TEAMMATE_EVENT_RUNS_PER_HOUR,
  type TeammateEventCheckScope,
  type TeammateEventFilters,
  type TeammateEventLimits,
  type TeammateEventListResult,
  type TeammateEventRoutine,
  type TeammateEventState,
  type TeammateEventTrigger,
  type TeammateEventWho,
  teammateEventFilterFields,
} from "@t3tools/contracts/teammateEvents";

import { TEAMMATE_EVENT_TEMPLATES } from "./teammateEventTemplates.ts";

export interface TeammateEventDraft {
  readonly trigger: TeammateEventTrigger;
  readonly scope: TeammateEventCheckScope;
  /** Null follows the suggestion of the chosen event. */
  readonly instructions: string | null;
  /** Null follows the usual choice for the event. */
  readonly who: TeammateEventWho | null;
  readonly branch: string;
  readonly label: string;
  /** Null while the field is empty. */
  readonly perHour: number | null;
  readonly perDay: number | null;
}

export const EMPTY_TEAMMATE_EVENT_DRAFT: TeammateEventDraft = {
  trigger: "pull-request-updated",
  scope: "pull-requests",
  instructions: null,
  who: null,
  branch: "",
  label: "",
  ...DEFAULT_TEAMMATE_EVENT_LIMITS,
};

/** `resolve` turns a suggestion into the user's language. */
export const teammateEventDraftInstructions = (
  draft: TeammateEventDraft,
  resolve: (message: string) => string,
) => draft.instructions ?? resolve(TEAMMATE_EVENT_TEMPLATES[draft.trigger].instructions);

export const teammateEventDraftWho = (draft: TeammateEventDraft): TeammateEventWho =>
  draft.who ?? TEAMMATE_EVENT_TEMPLATES[draft.trigger].who;

export function teammateEventDraftOf(
  routine: Pick<TeammateEventRoutine, "trigger" | "scope" | "filters" | "limits">,
  instructions: string,
  resolve: (message: string) => string,
): TeammateEventDraft {
  const { trigger, scope, filters, limits } = routine;
  const template = TEAMMATE_EVENT_TEMPLATES[trigger];
  return {
    trigger,
    scope,
    instructions: instructions === resolve(template.instructions) ? null : instructions,
    who: filters.who === template.who ? null : filters.who,
    branch: filters.branch ?? "",
    label: filters.label ?? "",
    ...limits,
  };
}

/** The filters worth naming in a list: null is one the event does not have, or that lets all in. */
export function teammateEventNamedFilters(
  routine: Pick<TeammateEventRoutine, "trigger" | "scope" | "filters">,
) {
  const { trigger, scope, filters } = routine;
  const fields = teammateEventFilterFields(trigger, scope);
  return {
    scope: trigger === "checks-failed" ? scope : null,
    who: fields.who && filters.who !== "anyone" ? filters.who : null,
    branch: (fields.branch && filters.branch) || null,
    label: (fields.label && filters.label) || null,
  };
}

const inRange = (value: number | null, max: number) =>
  value !== null && Number.isInteger(value) && value >= 1 && value <= max;

export interface TeammateEventDraftProblems {
  readonly instructions: "empty" | "placeholder" | "too-long" | null;
  readonly perHour: boolean;
  readonly perDay: boolean;
}

export function teammateEventDraftProblems(draft: TeammateEventDraft): TeammateEventDraftProblems {
  const text = draft.instructions?.trim();
  return {
    instructions:
      text === undefined
        ? null
        : text === ""
          ? "empty"
          : hasEventPlaceholder(text)
            ? "placeholder"
            : text.length > 20_000
              ? "too-long"
              : null,
    perHour: !inRange(draft.perHour, MAX_TEAMMATE_EVENT_RUNS_PER_HOUR),
    perDay: !inRange(draft.perDay, MAX_TEAMMATE_EVENT_RUNS_PER_DAY),
  };
}

/** What the server stores, or null while a field needs fixing. Filters that are not shown are left out. */
export function teammateEventSettings(draft: TeammateEventDraft): {
  readonly trigger: TeammateEventTrigger;
  readonly scope: TeammateEventCheckScope;
  readonly filters: TeammateEventFilters;
  readonly limits: TeammateEventLimits;
} | null {
  const problems = teammateEventDraftProblems(draft);
  const { trigger, scope, perHour, perDay } = draft;
  if (
    problems.instructions !== null ||
    problems.perHour ||
    problems.perDay ||
    perHour === null ||
    perDay === null
  ) {
    return null;
  }
  const fields = teammateEventFilterFields(trigger, scope);
  const branch = draft.branch.trim();
  const label = draft.label.trim();
  return {
    trigger,
    scope,
    filters: {
      who: fields.who ? teammateEventDraftWho(draft) : "anyone",
      ...(fields.branch && branch !== "" ? { branch } : {}),
      ...(fields.label && label !== "" ? { label } : {}),
    },
    limits: { perHour, perDay },
  };
}

/**
 * What to show for an event routine. Null while its state is loading. The task and its event side
 * are stored apart, so a task can be left without one.
 */
export function teammateEventTaskState(
  taskId: ScheduledTaskId,
  connected: boolean,
  list: TeammateEventListResult | null,
): TeammateEventState | "disconnected" | null {
  if (!connected) return "disconnected";
  if (list === null) return null;
  const routine = list.routines.find((candidate) => candidate.taskId === taskId);
  if (routine !== undefined) return routine.status.state;
  return list.storageProblem ? "storage-problem" : "trigger-changed";
}
