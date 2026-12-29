import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecondBrainListEntry } from "@t3tools/contracts/secondBrain";
import {
  type NoteRepository,
  NoteSyncError,
  type NoteSyncErrorReason,
  type NoteSyncSkipReason,
  type NoteSyncState,
} from "@t3tools/contracts/secondBrainSync";
import * as Schema from "effect/Schema";
import { type M, mSource, msg } from "gt-i18n";

import { errorDisplayMessage } from "./errors/index.ts";

const isNoteSyncError = Schema.is(NoteSyncError);

/**
 * The environment whose notes a command outside the page syncs: the one the page shows while it is
 * open, and none when that one cannot sync, so that it never sends the notes of another.
 */
export function noteSyncTarget(input: {
  /** What the open page asks for, null for its default, and undefined while it is closed. */
  readonly shown: string | null | undefined;
  readonly withNotes: ReadonlyArray<EnvironmentId>;
  readonly withSync: ReadonlyArray<EnvironmentId>;
  readonly primary: EnvironmentId | null;
}): EnvironmentId | null {
  const { shown, withNotes, withSync, primary } = input;
  const byDefault = (ids: ReadonlyArray<EnvironmentId>) =>
    ids.find((id) => id === primary) ?? ids[0];
  if (shown === undefined) return byDefault(withSync) ?? null;
  const target = shown ?? byDefault(withNotes);
  return withSync.find((id) => id === target) ?? null;
}

/** The repositories whose name or address holds what was typed. */
export function matchingRepositories(
  repositories: ReadonlyArray<NoteRepository>,
  typed: string,
): ReadonlyArray<NoteRepository> {
  const text = typed.trim().toLowerCase();
  return repositories.filter(
    ({ name, address }) =>
      name.toLowerCase().includes(text) || address.toLowerCase().includes(text),
  );
}

export type NoteSyncTone = "off" | "ok" | "busy" | "waiting" | "attention";

/** The one line that says how the notes and their repository stand. What needs the user is first. */
export function noteSyncStatus(
  state: NoteSyncState,
  resolve: M,
): { readonly tone: NoteSyncTone; readonly label: string } {
  if (state.link === null) return { tone: "off", label: resolve(msg("Sync notes")) };
  if (!state.link.enabled) return { tone: "off", label: resolve(msg("Sync is off")) };
  if (state.syncing) return { tone: "busy", label: resolve(msg("Syncing…")) };
  if (state.problem === "offline") {
    return { tone: "waiting", label: resolve(msg("Offline")) };
  }
  if (state.problem === "sign-in") {
    return { tone: "attention", label: resolve(msg("Sign-in needed")) };
  }
  if (state.problem !== null) return { tone: "attention", label: resolve(msg("Not syncing")) };
  if (state.conflicts.length > 0) {
    return { tone: "attention", label: resolve(msg("Two versions of a note")) };
  }
  if (state.withheldTotal > 0) {
    return { tone: "attention", label: resolve(msg("Notes held back")) };
  }
  if (state.pending > 0 || state.link.lastSyncedAt === null) {
    return { tone: "waiting", label: resolve(msg("Waiting to sync")) };
  }
  return { tone: "ok", label: resolve(msg("Up to date")) };
}

/** What went wrong and what the user can do. The notes on the machine are never at risk. */
export function noteSyncReasonText(reason: NoteSyncErrorReason, resolve: M): string {
  switch (reason) {
    case "offline":
      return resolve(
        msg(
          "The repository could not be reached. Your notes are safe here and sync again by themselves.",
        ),
      );
    case "sign-in":
      return resolve(
        msg(
          "This computer is not signed in to the repository. Sign in to Git on it, for example with `gh auth login`, then sync again.",
        ),
      );
    case "host-key":
      return resolve(
        msg(
          "This computer does not know the repository's server yet. Connect to it once over SSH in a terminal, or use the https address.",
        ),
      );
    case "no-access":
      return resolve(
        msg("This account can read the repository but not change it. Ask its owner for access."),
      );
    case "not-found":
      return resolve(
        msg("The repository was not found. Check the address, and that this account can see it."),
      );
    case "git-missing":
      return resolve(msg("Git is not installed on this computer. Install it to sync the notes."));
    case "folder":
      return resolve(msg("The notes folder cannot be read right now."));
    case "folder-busy":
      return resolve(
        msg(
          "Another Git program stopped halfway in the notes folder. Finish or cancel what it was doing there.",
        ),
      );
    case "repository-emptied":
      return resolve(
        msg(
          "The repository no longer has the notes. Nothing was deleted here. To send them again, turn off sync and link the repository again.",
        ),
      );
    case "folder-in-repository":
      return resolve(
        msg(
          "The notes folder is inside a larger repository. Choose a folder of its own for the notes.",
        ),
      );
    case "folder-is-worktree":
      return resolve(
        msg("The notes folder is a part of another repository. Choose a folder of its own."),
      );
    case "folder-is-project":
      return resolve(
        msg("The notes folder belongs to a project open in T3 Code. Choose a folder of its own."),
      );
    case "address-invalid":
      return resolve(
        msg("Check the address or name. An address looks like https://github.com/you/notes."),
      );
    case "address-has-login":
      return resolve(
        msg("Remove the user name, password or token from the address. Git signs in by itself."),
      );
    case "repository-is-project":
      return resolve(
        msg("This is the repository of a project open in T3 Code. Notes need one of their own."),
      );
    case "repository-is-code":
      return resolve(
        msg("This repository holds code, not notes. Choose another, or create one for the notes."),
      );
    case "repository-unsupported":
      return resolve(msg("This repository uses a format that cannot hold the notes yet."));
    case "preview-expired":
      return resolve(msg("This check is out of date. Go back and check again."));
    case "needs-confirmation":
      return resolve(msg("Confirm who can read the repository before linking it."));
    case "create-failed":
      return resolve(
        msg(
          "The repository could not be created. The name may be taken, or this computer may not be signed in to GitHub.",
        ),
      );
    case "accounts-unavailable":
      return resolve(
        msg(
          "Your repositories could not be listed. Sign in to GitHub in Settings, or paste the address.",
        ),
      );
    case "failed":
      return resolve(
        msg("Something unexpected got in the way. Your notes are safe here. Try again."),
      );
  }
}

export const noteSyncErrorMessage = (error: unknown, resolve: M = mSource): string =>
  isNoteSyncError(error)
    ? noteSyncReasonText(error.reason, resolve)
    : (errorDisplayMessage(error, resolve) ?? resolve(msg("The environment request failed.")));

export function noteSyncSkipText(reason: NoteSyncSkipReason, resolve: M): string {
  switch (reason) {
    case "too-large":
      return resolve(msg("Too large"));
    case "not-text":
      return resolve(msg("Not a text file"));
    case "name":
      return resolve(msg("The name does not work on this system"));
    case "same-name":
      return resolve(msg("Another file has almost the same name"));
    case "ignored":
      return resolve(msg("Left out by .gitignore"));
    case "unreadable":
      return resolve(msg("Another program is using it"));
    case "not-written":
      return resolve(msg("Could not be saved here"));
  }
}

/** Whether the notes hold a memory with this name that no teammate here uses. */
export function hasUnusedMemory(
  name: string,
  entries: ReadonlyArray<SecondBrainListEntry>,
  used: ReadonlyArray<string | undefined>,
): boolean {
  const key = (text: string) => text.trim().normalize("NFC").toLowerCase();
  const folder = entries.find((entry) => entry.kind === "folder" && key(entry.name) === key(name));
  return folder !== undefined && !used.some((path) => key(path ?? "") === key(folder.path));
}
