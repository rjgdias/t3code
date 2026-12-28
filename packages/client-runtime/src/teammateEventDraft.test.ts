import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  EMPTY_TEAMMATE_EVENT_DRAFT,
  teammateEventDraftInstructions,
  teammateEventDraftOf,
  teammateEventDraftProblems,
  teammateEventNamedFilters,
  teammateEventSettings,
  teammateEventTaskState,
} from "./teammateEventDraft.ts";
import { TEAMMATE_EVENT_TEMPLATES } from "./teammateEventTemplates.ts";

const translate = (message: string) => `pt:${message}`;

it("replaces the suggestion when the event changes, but keeps edited text", () => {
  const draft = { ...EMPTY_TEAMMATE_EVENT_DRAFT, trigger: "issue-opened" } as const;
  expect(teammateEventDraftInstructions(draft, translate)).toBe(
    translate(TEAMMATE_EVENT_TEMPLATES["issue-opened"].instructions),
  );
  const edited = { ...draft, instructions: "My own text" };
  expect(teammateEventDraftInstructions({ ...edited, trigger: "checks-failed" }, translate)).toBe(
    "My own text",
  );
});

it("reopens a saved routine as it was, still following an unedited suggestion", () => {
  const suggestion = translate(TEAMMATE_EVENT_TEMPLATES["pull-request-feedback"].instructions);
  const saved = {
    trigger: "pull-request-feedback",
    scope: "pull-requests",
    filters: { who: "me", branch: "main", label: "bug" },
    limits: { perHour: 2, perDay: 9 },
  } as const;
  const draft = teammateEventDraftOf(saved, suggestion, translate);
  expect(draft.instructions).toBeNull();
  expect(teammateEventDraftOf(saved, "Edited", translate).instructions).toBe("Edited");
  expect(teammateEventSettings(draft)).toEqual(saved);

  const usual = { ...saved, filters: { who: "others" } } as const;
  const reopened = teammateEventDraftOf(usual, suggestion, translate);
  expect(teammateEventSettings({ ...reopened, trigger: "issue-opened" })?.filters).toEqual({
    who: "anyone",
  });
});

it("leaves out filters the event does not show", () => {
  const draft = {
    ...EMPTY_TEAMMATE_EVENT_DRAFT,
    trigger: "checks-failed",
    scope: "both",
    who: "me",
    branch: "main",
    label: " ",
  } as const;
  expect(teammateEventSettings(draft)?.filters).toEqual({ who: "anyone" });
  expect(teammateEventSettings({ ...draft, scope: "pull-requests" })?.filters).toEqual({
    who: "me",
    branch: "main",
  });
});

it("names only the filters that narrow a routine", () => {
  const filters = { who: "me", branch: "main", label: "bug" } as const;
  const named = teammateEventNamedFilters;
  const scope = "pull-requests";
  expect(named({ trigger: "pull-request-updated", scope, filters })).toEqual({
    scope: null,
    ...filters,
  });
  expect(named({ trigger: "checks-failed", scope: "both", filters })).toEqual({
    scope: "both",
    who: null,
    branch: null,
    label: null,
  });
  expect(named({ trigger: "issue-opened", scope, filters: { who: "anyone" } })).toEqual({
    scope: null,
    who: null,
    branch: null,
    label: null,
  });
});

it("blocks saving empty text, placeholders and limits out of range", () => {
  const withText = (instructions: string) => ({ ...EMPTY_TEAMMATE_EVENT_DRAFT, instructions });
  expect(teammateEventDraftProblems(withText("  ")).instructions).toBe("empty");
  expect(teammateEventDraftProblems(withText("Read {{body}}")).instructions).toBe("placeholder");
  expect(teammateEventSettings(withText("Read {{body}}"))).toBeNull();
  for (const limits of [{ perHour: null }, { perHour: 0 }, { perHour: 21 }, { perDay: 101 }]) {
    expect(teammateEventSettings({ ...EMPTY_TEAMMATE_EVENT_DRAFT, ...limits })).toBeNull();
  }
});

it("never shows an event task as active when nothing watches for it", () => {
  const id = ScheduledTaskId.make("task");
  expect(teammateEventTaskState(id, false, { routines: [] })).toBe("disconnected");
  expect(teammateEventTaskState(id, true, null)).toBeNull();
  expect(teammateEventTaskState(id, true, { routines: [] })).toBe("trigger-changed");
  expect(teammateEventTaskState(id, true, { routines: [], storageProblem: true })).toBe(
    "storage-problem",
  );
});
