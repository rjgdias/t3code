import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { wikiLinkMatches } from "@t3tools/shared/wikiLinks";
import { diffArrays } from "diff";

import { nameKey } from "./notePaths.ts";

const BOM = "\uFEFF";
const MAX_COMPARED_EDITS = 2_000;

export const withoutBom = (text: string): string => (text.startsWith(BOM) ? text.slice(1) : text);

const linesOf = (text: string) => {
  const parts = text.split(/(\r?\n)/);
  const lines: Array<{ readonly text: string; readonly ending: string }> = [];
  for (let index = 0; index < parts.length; index += 2) {
    lines.push({ text: parts[index]!, ending: parts[index + 1] ?? "" });
  }
  return lines;
};

/**
 * `next` with the byte order mark and line endings of the file it replaces. Editors and agents send
 * one ending for the whole text; in a file that mixes them, a line that did not change keeps its own.
 */
export function keepTextStyle(current: string, next: string): string {
  const mark = current.startsWith(BOM) ? BOM : "";
  const before = withoutBom(current);
  const after = withoutBom(next);
  const crlf = before.split("\r\n").length - 1;
  const lf = before.split("\n").length - 1 - crlf;
  if (crlf === 0 && lf === 0) return mark + after;
  const main = crlf > lf ? "\r\n" : "\n";
  if (crlf === 0 || lf === 0) return mark + after.replace(/\r?\n/g, main);

  const old = linesOf(before);
  const lines = linesOf(after);
  const endings = new Map<number, string>();
  const changes = diffArrays(
    old.map((line) => line.text),
    lines.map((line) => line.text),
    { maxEditLength: MAX_COMPARED_EDITS },
  );
  let oldIndex = 0;
  let index = 0;
  for (const change of changes ?? []) {
    if (change.removed) oldIndex += change.count;
    else if (change.added) index += change.count;
    else {
      for (let step = 0; step < change.count; step += 1) {
        endings.set(index++, old[oldIndex++]!.ending);
      }
    }
  }
  return (
    mark +
    lines
      .map((line, index) => line.text + (line.ending === "" ? "" : endings.get(index) || main))
      .join("")
  );
}

/** The frontmatter's `title`, else the first `# heading`, else the file name. */
export function noteTitle(path: string, markdown: string): string {
  const text = withoutBom(markdown);
  const body = maskMarkdownFrontmatter(text);
  if (body !== text) {
    const title = /^title:(.*)$/m
      .exec(text.slice(0, frontmatterLength(text, body)))?.[1]
      ?.slice(0, 300)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2")
      .trim();
    if (title) return title.slice(0, 200);
  }
  const heading = /^#[ \t](.*)$/m
    .exec(withoutCode(body))?.[1]
    ?.slice(0, 300)
    .trim()
    .replace(/(?:^|[ \t])#+$/, "")
    .trim();
  return heading ? heading.slice(0, 200) : fileTitle(path);
}

function frontmatterLength(text: string, masked: string): number {
  let index = text.length;
  while (index > 0 && text[index - 1] === masked[index - 1]) index -= 1;
  return index;
}

export const fileTitle = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** Blanks fenced blocks and code spans, which hold no links or headings. */
function withoutCode(markdown: string): string {
  if (!/`|~~~/.test(markdown)) return markdown;
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((line) => {
      const marker = /^[ \t]{0,3}(?:>[ \t]?)*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence !== null) {
        if (
          marker?.[1]?.startsWith(fence[0]!) &&
          marker[1].length >= fence.length &&
          marker[2]!.trim() === ""
        ) {
          fence = null;
        }
        return "";
      }
      if (marker && !(marker[1]!.startsWith("`") && marker[2]!.includes("`"))) {
        fence = marker[1]!;
        return "";
      }
      return withoutCodeSpans(line);
    })
    .join("\n");
}

function withoutCodeSpans(line: string): string {
  if (!line.includes("`")) return line;
  const runs = [...line.matchAll(/`+/g)];
  const nextOfLength = new Map<number, number>();
  const closing: Array<number | undefined> = [];
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const { length } = runs[index]![0];
    closing[index] = nextOfLength.get(length);
    nextOfLength.set(length, index);
  }
  let result = "";
  let offset = 0;
  for (let index = 0; index < runs.length; index += 1) {
    const close = closing[index];
    if (close === undefined) continue;
    result += `${line.slice(offset, runs[index]!.index)} `;
    offset = runs[close]!.index + runs[close]![0].length;
    index = close;
  }
  return result + line.slice(offset);
}

/** Every distinct `[[target]]` in a note, outside code. */
export const noteLinkTargets = (markdown: string): ReadonlyArray<string> => [
  ...new Set(wikiLinkMatches(withoutCode(markdown)).map((link) => link.target)),
];

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/**
 * Finds the note a `[[target]]` opens: the exact path, then a note of that name beside the note
 * that links, then the shortest path. `[[#section]]` is the linking note itself.
 */
export function makeLinkResolver(paths: Iterable<string>) {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const path of paths) {
    const key = nameKey(path.replace(/\.md$/i, ""));
    byPath.set(key, path);
    const name = key.slice(key.lastIndexOf("/") + 1);
    const named = byName.get(name);
    if (named === undefined) byName.set(name, [path]);
    else named.push(path);
  }
  for (const named of byName.values()) {
    named.sort((left, right) => left.length - right.length || (left < right ? -1 : 1));
  }
  return (target: string, from: string): string | null => {
    const note = target
      .split("#")[0]!
      .trim()
      .replaceAll("\\", "/")
      .replace(/^\.?\/+/, "")
      .replace(/\.md$/i, "");
    if (note === "") return from;
    const key = nameKey(note);
    const exact = byPath.get(key);
    if (exact !== undefined) return exact;
    const suffix = `/${key}`;
    const named = (byName.get(key.slice(key.lastIndexOf("/") + 1)) ?? []).filter((path) =>
      nameKey(path.replace(/\.md$/i, "")).endsWith(suffix),
    );
    return named.find((path) => folderOf(path) === folderOf(from)) ?? named[0] ?? null;
  };
}

/** The first line that holds one of `terms`, cut to a short run around it. */
export function searchExcerpt(
  markdown: string,
  terms: ReadonlyArray<string>,
  fold: (text: string) => string,
): string | undefined {
  for (const line of maskMarkdownFrontmatter(withoutBom(markdown)).split("\n")) {
    const folded = fold(line);
    const at = terms.reduce((first, term) => {
      const index = folded.indexOf(term);
      return index === -1 ? first : first === -1 ? index : Math.min(first, index);
    }, -1);
    if (at === -1) continue;
    const from = Math.max(0, at - 60);
    const text = line
      .slice(from, at + 120)
      .toWellFormed()
      .replaceAll("\uFFFD", "")
      .trim();
    return `${from > 0 ? "…" : ""}${text}${at + 120 < line.length ? "…" : ""}`;
  }
  return undefined;
}
