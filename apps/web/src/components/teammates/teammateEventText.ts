import {
  atomCommandFailureMessage,
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type TeammateEventCheckScope,
  TeammateEventError,
  type TeammateEventHistoryEntry,
  type TeammateEventKind,
  type TeammateEventReason,
  type TeammateEventState,
  type TeammateEventWho,
} from "@t3tools/contracts/teammateEvents";
import * as Schema from "effect/Schema";
import { type M, msg, type Msg } from "gt-react";

export const UNSUPPORTED_HOST_MESSAGE = msg(
  "For now, events only work with projects on GitHub. For this project, use a time or a webhook.",
);
const NO_REMOTE_MESSAGE = msg(
  "This project has no remote repository. Connect one on GitHub, or use a time.",
);
const STORAGE_MESSAGE = msg(
  "The file that keeps event routines cannot be read or saved, so events are not starting runs.",
);

export const EVENT_STATE_TEXT: Readonly<
  Record<
    TeammateEventState | "disconnected",
    { readonly label: string | Msg; readonly detail?: string }
  >
> = {
  active: { label: msg({ context: "a routine is following events" })`Active` },
  "checking-first-time": {
    label: msg("First check"),
    detail: msg("What already exists does not start a run. Only new activity will."),
  },
  paused: { label: msg("Paused") },
  "not-connected": {
    label: msg("GitHub account not connected"),
    detail: msg("Connect an account on this environment to receive events."),
  },
  "rate-limited": { label: msg("GitHub request limit reached") },
  offline: {
    label: msg("Could not reach GitHub"),
    detail: msg("It will try again on its own."),
  },
  "no-remote": { label: msg("No remote repository"), detail: NO_REMOTE_MESSAGE },
  "repository-unavailable": {
    label: msg("Could not read the project's repository"),
    detail: msg("It will try again on its own."),
  },
  "unsupported-host": { label: msg("Not available here"), detail: UNSUPPORTED_HOST_MESSAGE },
  "no-access": {
    label: msg("No access to the repository"),
    detail: msg("Check that the connected GitHub account can read it."),
  },
  "covered-by-webhook": { label: msg("A webhook already handles this") },
  "storage-problem": { label: msg("Events file problem"), detail: STORAGE_MESSAGE },
  "trigger-changed": {
    label: msg("Not receiving events"),
    detail: msg("This routine was changed somewhere else. Edit it and save it again."),
  },
  disconnected: {
    label: msg("Environment disconnected"),
    detail: msg("Reconnect to see whether this routine is working."),
  },
};

export const EVENT_SCOPE_TEXT: Readonly<Record<TeammateEventCheckScope, string>> = {
  "pull-requests": msg("On a pull request"),
  "main-branch": msg("On the main branch"),
  both: msg("On either one"),
};

export const EVENT_WHO_TEXT: Readonly<Record<TeammateEventWho, string>> = {
  anyone: msg("Anyone"),
  others: msg("Only other people"),
  me: msg("Only me"),
};

export const EVENT_KIND_TEXT: Readonly<Record<TeammateEventKind, string>> = {
  "pull-request-opened": msg("Pull request opened"),
  "pull-request-commits": msg("New commits"),
  "pull-request-comment": msg("Pull request comment"),
  "pull-request-review": msg("Pull request review"),
  "checks-failed": msg("CI failed"),
  "issue-opened": msg("Issue opened"),
  "issue-assigned": msg("Issue assigned"),
  "events-missed": msg("Activity not read"),
};

export const EVENT_RESULT_TEXT: Readonly<Record<TeammateEventHistoryEntry["result"], string>> = {
  waiting: msg("Waiting to run"),
  started: msg("Ran"),
  joined: msg("Joined into one run"),
  ignored: msg("Ignored"),
  failed: msg("Failed"),
};

export const EVENT_REASON_TEXT: Readonly<Record<TeammateEventReason, string>> = {
  "who-filter": msg("The person does not match the filter."),
  "branch-filter": msg("The branch does not match the filter."),
  "label-filter": msg("The label does not match the filter."),
  "own-action": msg("The teammate did this itself."),
  "own-checks-limit": msg("The teammate already tried three times to fix this CI."),
  "watched-pull-request": msg("The conversation already watches this pull request."),
  "still-broken": msg("CI was already failing before this."),
  "too-old": msg("It happened too long ago."),
  "waited-too-long": msg("It waited too long for room in the run limit."),
  "too-many-waiting": msg("Too many events were already waiting."),
  "limit-reached": msg("The run limit was reached. It runs when there is room."),
  paused: msg("The routine was paused."),
  "run-failed": msg("The run could not start."),
  retrying: msg("The run could not start yet. It will be tried again."),
  "message-too-long": msg("The message was too long to send."),
  "events-missed": msg("GitHub had more activity than one check can read."),
};

const isTeammateEventError = Schema.is(TeammateEventError);

const FAILURE_TEXT: Partial<Record<TeammateEventError["reason"], string>> = {
  "not-found": msg("This routine or its teammate no longer exists."),
  "unsupported-host": UNSUPPORTED_HOST_MESSAGE,
  "no-remote": NO_REMOTE_MESSAGE,
  "repository-unavailable": msg("Could not read this project's repository. Try again in a moment."),
  paused: msg("The routine is paused. Resume it to run a test."),
  storage: STORAGE_MESSAGE,
};

export function routineFailureMessage(
  failure: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  m: M,
): string {
  const error = squashAtomCommandFailure(failure);
  const known = isTeammateEventError(error) ? FAILURE_TEXT[error.reason] : undefined;
  return known === undefined ? atomCommandFailureMessage(failure, m) : m(known);
}
