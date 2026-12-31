import { SecondBrainError } from "@t3tools/contracts/secondBrain";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { errorDisplayMessage } from "./errors/index.ts";

const isSecondBrainError = Schema.is(SecondBrainError);

/** What a failed Second Brain request says to the user, in their language. */
export function secondBrainErrorMessage(error: unknown, resolve: M = mSource): string {
  if (isSecondBrainError(error)) {
    switch (error._tag) {
      case "SecondBrainFolderUnavailableError":
        switch (error.state) {
          case "missing":
            return resolve(
              msg("The notes folder was not found. Check that the drive is connected."),
            );
          case "unreadable":
            return resolve(msg("T3 Code has no permission to read the notes folder."));
          case "refused":
            return resolve(
              msg(
                "This folder cannot hold notes. Choose a normal folder on this machine, not a whole drive, a network share or a folder T3 Code uses.",
              ),
            );
        }
      // falls through
      case "SecondBrainPathInvalidError":
        return resolve(
          msg(
            'This name cannot be used. Avoid \\ : * ? " < > | and names that start or end with a period.',
          ),
        );
      case "SecondBrainNoteNotFoundError":
        return resolve(msg("This note is no longer in the folder."));
      case "SecondBrainNoteExistsError":
        return resolve(msg("A note with this name already exists here. Choose another name."));
      case "SecondBrainNoteChangedError":
        return resolve(msg("The note changed in the meantime. Nothing was overwritten."));
      case "SecondBrainNoteUnsupportedError":
        return error.problem === "too-large"
          ? resolve(msg("Notes can have up to 1 MB."))
          : resolve(msg("This file is not UTF-8 text, so it cannot be opened as a note."));
      case "SecondBrainSuggestionNotFoundError":
        return resolve(msg("This suggestion was already answered."));
      case "SecondBrainSecretRefusedError":
        return resolve(
          msg(
            "This looks like it holds a password, key or token, which notes that agents are given must not keep. Nothing was saved.",
          ),
        );
      case "SecondBrainSuggestionLimitError":
      case "SecondBrainOperationError":
        return resolve(
          msg(
            "The notes folder did not respond as expected. Another program can be using the file. Try again.",
          ),
        );
    }
  }
  return errorDisplayMessage(error, resolve) ?? resolve(msg("The environment request failed."));
}

/** The user's edit of a suggestion, and the version of the note they last compared it with. */
export interface SuggestionEdit {
  readonly text: string;
  readonly revision: string | null;
}

/** The comparison always shows the note as it is now; only the editor can cover a newer version. */
export const hidesNewerNote = (
  edit: SuggestionEdit | null,
  editing: boolean,
  revision: string | null,
): boolean => editing && edit !== null && edit.revision !== revision;

export const formatPendingCount = (count: number): string => (count > 99 ? "99+" : String(count));

export const noteFolder = (path: string): string =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

export const noteFileName = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** The path of a note the user names in `folder`; the name can hold folders of its own. */
export function notePathFromName(folder: string, name: string): string | null {
  const segments = name
    .replaceAll("\\", "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length === 0) return null;
  const path = [...(folder === "" ? [] : [folder]), ...segments].join("/");
  return /\.md$/i.test(path) ? path : `${path}.md`;
}

/** Where to create the note a `[[target]]` names when there is none yet. */
export function notePathFromLink(target: string, from: string): string | null {
  const name = target.split("#")[0]!.trim();
  return notePathFromName(name.includes("/") ? "" : noteFolder(from), name);
}

const withOneEnding = (text: string) => text.replace(/\r\n?/g, "\n");

/** Editors and servers write line endings their own way, which is no edit. */
const sameNoteText = (left: string, right: string): boolean =>
  left === right || withOneEnding(left) === withOneEnding(right);

export interface NoteOnDisk {
  readonly contents: string;
  readonly revision: string;
}

/** A note being edited. `base` is the text on disk the draft started from. */
export interface NoteDraft {
  readonly base: NoteOnDisk;
  readonly text: string;
  /** What another program wrote under the draft; null for a deleted file. */
  readonly conflict: NoteOnDisk | null | undefined;
}

export const startNoteDraft = (base: NoteOnDisk): NoteDraft => ({
  base,
  text: base.contents,
  conflict: undefined,
});

export const isDraftChanged = (draft: NoteDraft): boolean =>
  !sameNoteText(draft.text, draft.base.contents);

/** Takes in what is on disk now: an untouched draft follows it, an edited one holds a conflict. */
export function draftAfterDiskChange(draft: NoteDraft, disk: NoteOnDisk | null): NoteDraft {
  if (disk !== null) {
    if (disk.revision === draft.base.revision) {
      return draft.conflict === undefined ? draft : { ...draft, conflict: undefined };
    }
    if (!isDraftChanged(draft) || sameNoteText(draft.text, disk.contents)) {
      return startNoteDraft(disk);
    }
  }
  return { ...draft, conflict: disk };
}

/** `written` is the text the save sent; the user can have typed since. */
export const draftAfterSave = (draft: NoteDraft, written: NoteOnDisk): NoteDraft => ({
  base: written,
  text: draft.text,
  // The new file can arrive as a change on disk before the save answers.
  conflict: draft.conflict?.revision === written.revision ? undefined : draft.conflict,
});

/** Keeps the draft over what is on disk now, once the user has compared the two. */
export const draftOverConflict = (draft: NoteDraft): NoteDraft =>
  draft.conflict == null ? draft : { ...draft, base: draft.conflict, conflict: undefined };
