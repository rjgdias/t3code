import type { TeammateMemoryNote } from "@t3tools/contracts/teammate";
import { TEAMMATE_MEMORY_MAX_BYTES } from "@t3tools/contracts/teammate";
import { leadingMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { looksLikeSecret } from "@t3tools/shared/secretText";
import * as DateTime from "effect/DateTime";

import { fileTitle, noteTitle } from "../secondBrain/noteText.ts";
import type { FolderNote } from "../secondBrain/SecondBrain.ts";
import { quoted } from "./standingInstructions.ts";

const EXCERPT_LENGTH = 160;
// Holds "- … and 200 more, plus others not listed." with room to spare.
const MORE_LINE_BYTES = 48;
const ENTRY_GAP = "\n\n";

const byteLength = (text: string) => Buffer.byteLength(text);

interface NoteText {
  readonly note: TeammateMemoryNote;
  /** Empty for a note that is left out. */
  readonly entry: string;
  readonly line: string;
}

// The notes folder hands out the same object while a file is unchanged, so each is read once.
const texts = new WeakMap<FolderNote, NoteText>();

const readNote = (source: FolderNote): NoteText => {
  const { path, contents, revision } = source;
  const updatedAt = DateTime.formatIso(DateTime.makeUnsafe(Math.trunc(source.modifiedAt)));
  if (contents === null || looksLikeSecret(contents) || looksLikeSecret(path)) {
    const excluded = contents === null ? "unreadable" : "secret";
    return {
      note: { path, title: fileTitle(path), excerpt: "", revision, updatedAt, excluded },
      entry: "",
      line: "",
    };
  }
  const title = noteTitle(path, contents).replaceAll(/\s+/g, " ");
  const body = contents.slice(leadingMarkdownFrontmatter(contents).length).trim();
  const heading = /^#[ \t]+(.*)(?:\r?\n|$)/.exec(body);
  const text = heading?.[1]?.trim() === title ? body.slice(heading[0].length).trim() : body;
  const flat = text.slice(0, EXCERPT_LENGTH * 4).replaceAll(/\s+/g, " ");
  const characters = Array.from(flat);
  return {
    note: {
      path,
      title,
      excerpt:
        characters.length > EXCERPT_LENGTH
          ? `${characters
              .slice(0, EXCERPT_LENGTH - 1)
              .join("")
              .trimEnd()}…`
          : flat,
      revision,
      updatedAt,
    },
    entry: quoted([`## ${title} (${path})`, text].filter(Boolean).join("\n")),
    line: quoted(title === fileTitle(path) ? `- ${path}` : `- ${title}: ${path}`),
  };
};

const noteText = (source: FolderNote): NoteText => {
  const known = texts.get(source);
  if (known !== undefined) return known;
  const text = readNote(source);
  texts.set(source, text);
  return text;
};

export const memoryNote = (source: FolderNote): TeammateMemoryNote => noteText(source).note;

/** What of these notes an agent is given: all of them within the limit, or else a list of them. */
export function composeMemory(
  sources: ReadonlyArray<FolderNote>,
  partial: boolean,
  maxBytes = TEAMMATE_MEMORY_MAX_BYTES,
) {
  const given = sources.map(noteText).filter(({ note }) => note.excluded === undefined);
  const full = given.map(({ entry }) => entry).join(ENTRY_GAP);
  const totalBytes = byteLength(full);
  if (totalBytes <= maxBytes && !partial) {
    return { mode: "full" as const, notes: full, totalBytes, sentBytes: totalBytes };
  }
  const lines: string[] = [];
  let bytes = MORE_LINE_BYTES;
  for (const { line } of given) {
    const next = byteLength(line) + 1;
    if (bytes + next > maxBytes) continue;
    lines.push(line);
    bytes += next;
  }
  const hidden = given.length - lines.length;
  if (partial) lines.push("- … and others not listed.");
  else if (hidden > 0) lines.push(`- … and ${hidden} more.`);
  const notes = lines.join("\n");
  return { mode: "index" as const, notes, totalBytes, sentBytes: byteLength(notes) };
}
