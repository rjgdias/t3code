import type { RuleTrial, RuleTrialTask } from "@t3tools/contracts/ruleTrial";

interface RuleItem {
  readonly text: string;
  readonly from: number;
  /** Not included. */
  readonly to: number;
}

const MARKER = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+(?=\S)/;
const STARTS_ANEW = /^ {0,3}(?:#{1,6}\s|```|~~~|>|(?:[-*_][ \t]*){3,}$)/;

/** The items of a note's lists, each with the lines that belong to it. */
export function ruleItems(contents: string): ReadonlyArray<RuleItem> {
  const lines = contents.split("\n").map((line) => line.replace(/\r$/, ""));
  const items: Array<RuleItem> = [];
  let isFenced = false;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (/^ {0,3}(?:```|~~~)/.test(line)) isFenced = !isFenced;
    if (isFenced || !MARKER.test(line) || STARTS_ANEW.test(line)) {
      index += 1;
      continue;
    }
    const from = index;
    const indent = line.search(/\S/);
    const isNext = (other: string) => MARKER.test(other) && other.search(/\S/) < indent + 2;
    const text = [line.replace(MARKER, "")];
    index += 1;
    while (index < lines.length) {
      const next = lines[index]!;
      if (next.trim() === "") {
        // A blank line belongs to the item only when more of it follows.
        const after = lines.slice(index).find((later) => later.trim() !== "");
        if (after === undefined || !/^(?: {2,}|\t)/.test(after) || isNext(after)) break;
      } else if (isNext(next) || (STARTS_ANEW.test(next) && !MARKER.test(next))) {
        break;
      } else {
        text.push(next);
      }
      index += 1;
    }
    items.push({ text: text.join(" ").replaceAll(/\s+/g, " ").trim(), from, to: index });
  }
  return items;
}

/** The note without one of its rules. Null when it does not hold that rule. */
export function withoutRule(contents: string, rule: string): string | null {
  const item = ruleItems(contents).find(({ text }) => text === rule);
  if (item === undefined) return null;
  return contents
    .split("\n")
    .filter((_, index) => index < item.from || index >= item.to)
    .join("\n");
}

/** What a suggestion for the note adds or takes out, as one rule to quote. */
export function suggestedRule(
  current: string | null,
  proposed: string,
): { readonly text: string; readonly several: boolean } {
  const before = ruleItems(current ?? "").map(({ text }) => text);
  const after = ruleItems(proposed).map(({ text }) => text);
  const added = after.filter((text) => !before.includes(text));
  const removed = before.filter((text) => !after.includes(text));
  const plain = (contents: string) =>
    contents.replaceAll(/^#.*$/gm, "").replaceAll(/\s+/g, " ").trim();
  return {
    text: added[0] ?? removed[0] ?? plain(proposed),
    // One that was only reworded is one rule.
    several: added.length > 1 || removed.length > 1 || added.length + removed.length === 0,
  };
}

const flatten = (text: string) =>
  ` ${text
    .toLowerCase()
    .replaceAll(/[*_`~#>"'“”‘’[\]-]/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim()} `;

/** Whether a text says the rule too, whatever its marks and line breaks. */
export const saysRule = (text: string, rule: string): boolean => {
  const wanted = flatten(rule).trim().replace(/[.!]$/, "");
  return wanted !== "" && flatten(text).includes(` ${wanted}`);
};

/** Files that agents read by themselves when they work in a folder. */
export const isAgentFile = (file: string): boolean =>
  /(?:^|\/)(?:(?:agents|claude|gemini|codex|copilot-instructions|warp|convention|conventions)(?:\.[a-z]+)?\.md|\.(?:cursor|windsurf|cline)rules)$/i.test(
    file,
  ) ||
  /(?:^|\/)\.(?:cursor|claude|windsurf|clinerules|github\/instructions)\/.*\.(?:md|mdc)$/i.test(
    file,
  );

/** Nothing here is a grade: with so few tasks there is only who was preferred more often. */
export function resultOf(
  tasks: ReadonlyArray<Pick<RuleTrialTask, "outcome">>,
): RuleTrial["result"] {
  const count = (outcome: RuleTrialTask["outcome"]) =>
    tasks.filter((task) => task.outcome === outcome).length;
  if (tasks.length === 0 || count("failed") > 0 || count(null) > 0) return null;
  const [better, worse] = [count("with"), count("without")];
  return better > worse ? "won" : worse > better ? "lost" : "tie";
}
