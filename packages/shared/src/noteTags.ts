import { leadingMarkdownFrontmatter } from "./markdownFrontmatter.ts";

export interface NoteTagMatch {
  readonly index: number;
  readonly length: number;
  /** Without its `#`, as written. */
  readonly tag: string;
}

const NAME = String.raw`[\p{L}\p{M}\p{N}_-]+(?:/[\p{L}\p{M}\p{N}_-]+)*`;
const INLINE_TAG = new RegExp(String.raw`(?<!\S)#(${NAME})`, "gu");
const WHOLE_TAG = new RegExp(`^#?(${NAME})$`, "u");
// Obsidian reads `#1984` as text.
const HAS_NON_NUMBER = /[^\p{N}/]/u;

/** Compares tags in any letter case, and with composed or decomposed accents. */
export const noteTagKey = (tag: string): string => tag.normalize("NFC").toLowerCase();

/** Whether the tag named `key` is `parentKey` or nested in it, as `trip/lisbon` is in `trip`. */
export const isTagWithin = (key: string, parentKey: string): boolean =>
  key === parentKey || key.startsWith(`${parentKey}/`);

/** The `#tag`s in prose. Callers leave out code, headings and links. */
export function inlineTagMatches(text: string): NoteTagMatch[] {
  if (!text.includes("#")) return [];
  const matches: NoteTagMatch[] = [];
  for (const match of text.matchAll(INLINE_TAG)) {
    const tag = match[1]!;
    if (HAS_NON_NUMBER.test(tag)) {
      matches.push({ index: match.index, length: match[0].length, tag });
    }
  }
  return matches;
}

/** Keeps the first spelling of each tag. */
export function distinctNoteTags(tags: Iterable<string>): string[] {
  const byKey = new Map<string, string>();
  for (const tag of tags) {
    const key = noteTagKey(tag);
    if (!byKey.has(key)) byKey.set(key, tag);
  }
  return [...byKey.values()];
}

/**
 * The frontmatter's `tags`: `[a, b]`, one `- a` per line, or `a, b`. Reads that field only, so the
 * rest of the YAML can be anything.
 */
export function frontmatterTags(markdown: string): string[] {
  const lines = leadingMarkdownFrontmatter(markdown).split(/\r\n|\r|\n/);
  const at = lines.findIndex((line) => /^tags[ \t]*:/i.test(line));
  if (at === -1) return [];
  const first = lines[at]!.slice(lines[at]!.indexOf(":") + 1).trim();
  const values: string[] = [];
  if (first.startsWith("[")) {
    const list = [first, ...lines.slice(at + 1)].join("\n").slice(1);
    values.push(...list.split("]", 1)[0]!.split(/[,\n]/));
  } else if (first === "" || /^#\s/.test(first)) {
    for (const line of lines.slice(at + 1)) {
      const item = /^[ \t]*-[ \t]+(.*)$/.exec(line);
      if (item !== null) values.push(item[1]!);
      else if (line.trim() !== "") break;
    }
  } else {
    values.push(...first.replace(/^(["'])(.*)\1$/, "$2").split(/[,\s]+/));
  }
  return distinctNoteTags(
    values.flatMap((value) => {
      const plain = value
        .replace(/[ \t]#[ \t].*$/, "")
        .trim()
        .replace(/^(["'])(.*)\1$/, "$2")
        .trim();
      const tag = WHOLE_TAG.exec(plain)?.[1];
      return tag !== undefined && HAS_NON_NUMBER.test(tag) ? [tag] : [];
    }),
  );
}
