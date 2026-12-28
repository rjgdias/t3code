export interface WikiLinkMatch {
  readonly index: number;
  readonly length: number;
  /** What the link names, as written: a note, a path or a note and its `#section`. */
  readonly target: string;
  /** Where `target` starts in the text. */
  readonly targetIndex: number;
  readonly label: string;
}

// Bounded, so text full of unclosed brackets stays linear.
const WIKI_LINK = /(!?)\[\[([^[\]\n|]{1,500})(?:\|([^[\]\n]{0,500}))?\]\]/g;
const EMBEDDED_FILE = /\.(?!md$)[a-z0-9]{2,5}$/i;

/** The `[[note]]`, `[[folder/note|label]]` and `[[note#section]]` links in text that is not code. */
export function wikiLinkMatches(text: string): WikiLinkMatch[] {
  if (!text.includes("[[")) return [];
  const matches: WikiLinkMatch[] = [];
  for (const match of text.matchAll(WIKI_LINK)) {
    // A table cell writes the separator as `\|`.
    const target = match[2]!.replace(/\\$/, "").trim();
    if (target === "" || (match[1] === "!" && EMBEDDED_FILE.test(target))) continue;
    matches.push({
      index: match.index,
      length: match[0].length,
      target,
      targetIndex:
        match.index + match[1]!.length + 2 + (match[2]!.length - match[2]!.trimStart().length),
      label: match[3]?.trim() || target,
    });
  }
  return matches;
}
