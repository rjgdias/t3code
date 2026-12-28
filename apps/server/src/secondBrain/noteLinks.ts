import { leadingMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { wikiLinkMatches } from "@t3tools/shared/wikiLinks";
import { isCollection, isScalar, parseDocument, visit } from "yaml";

/** Frontmatter past this is not worth the time to parse, so its links are never rewritten. */
const FRONTMATTER_MAX_LENGTH = 64 * 1024;

interface YamlText {
  readonly start: number;
  readonly end: number;
  readonly type: string | undefined;
  /** Inside `[ ]` or `{ }`, where a comma ends a value. */
  readonly flow: boolean;
}

/** Every value and key of the frontmatter by its place in `markdown`, or null when it is unreadable. */
function yamlTexts(markdown: string, block: string): ReadonlyArray<YamlText> | null {
  if (block.length > FRONTMATTER_MAX_LENGTH) return null;
  const start = markdown.search(/[\r\n]/) + 1;
  const end = Math.max(start, block.search(/[^\r\n]*$/));
  const texts: YamlText[] = [];
  try {
    visit(parseDocument(markdown.slice(start, end)), {
      Scalar: (_, { range, type }, path) => {
        if (range == null) return;
        const flow = path.some((parent) => isCollection(parent) && parent.flow === true);
        texts.push({ start: start + range[0], end: start + range[1], type, flow });
      },
    });
    return texts;
  } catch {
    return null;
  }
}

/** Whether YAML reads `text`, without quotes, as one value in the same kind of place. */
function isPlainYaml(text: string, flow: boolean): boolean {
  const before = flow ? "[" : "k: ";
  const document = parseDocument(`${before}${text}${flow ? "]" : ""}`);
  const value = document.getIn([flow ? 0 : "k"], true);
  return (
    document.errors.length === 0 &&
    isScalar(value) &&
    value.type === "PLAIN" &&
    value.range?.[0] === before.length &&
    value.range[1] === before.length + text.length
  );
}

export interface NoteLink {
  /** What the link names, without the escapes of a quoted YAML value. */
  readonly target: string;
  readonly targetIndex: number;
  /** How much of the text names the note, before a `#section`. */
  readonly nameLength: number;
  /** `name` as this place of the file has to write it, or null where that would break the YAML. */
  readonly write: (name: string) => string | null;
}

/** Every `[[target]]` in a note. `searched` is the same text with its code blanked. */
export function noteLinks(markdown: string, searched: string): ReadonlyArray<NoteLink> {
  const matches = wikiLinkMatches(searched);
  if (matches.length === 0) return [];
  const block = leadingMarkdownFrontmatter(markdown);
  const texts = matches[0]!.targetIndex < block.length ? yamlTexts(markdown, block) : [];
  return matches.map(({ target: written, targetIndex }) => {
    const nameLength = written.split("#")[0]!.trimEnd().length;
    const link = (target: string, write: NoteLink["write"]): NoteLink => ({
      target,
      targetIndex,
      nameLength,
      write,
    });
    if (targetIndex >= block.length) return link(written, (name) => name);
    if (texts === null) return link(written, () => null);
    const text = texts.find(({ start, end }) => start <= targetIndex && targetIndex < end);
    switch (text?.type) {
      case "QUOTE_SINGLE":
        return link(written.replaceAll("''", "'"), (name) => name.replaceAll("'", "''"));
      case "QUOTE_DOUBLE":
        return link(written.replace(/\\(["\\])/g, "$1"), (name) => name.replace(/["\\]/g, "\\$&"));
      case "PLAIN": {
        const { start, end, flow } = text!;
        const before = markdown.slice(start, targetIndex);
        const after = markdown.slice(targetIndex + nameLength, end);
        return link(written, (name) => (isPlainYaml(before + name + after, flow) ? name : null));
      }
      default:
        return link(written, (name) => name);
    }
  });
}
