import type {
  SecondBrainSuggestion,
  SecondBrainSuggestionDetail,
} from "@t3tools/contracts/secondBrain";

const key = (path: string) => path.normalize("NFC").toLowerCase();

/** Whether a note is in this folder or below it. `Colegas/Lia 2` is not in `Colegas/Lia`. */
export const isInMemoryFolder = (folder: string, path: string): boolean =>
  key(path).startsWith(`${key(folder)}/`);

export const memorySuggestions = (
  suggestions: ReadonlyArray<SecondBrainSuggestion>,
  folder: string,
): ReadonlyArray<SecondBrainSuggestion> =>
  suggestions.filter(({ path }) => isInMemoryFolder(folder, path));

/** `unknown` is a suggestion that never said, such as one made with the general note tool. */
export const suggestionOrigin = (
  suggestion: Pick<SecondBrainSuggestion, "source">,
): "user" | "work" | "external" | "unknown" => suggestion.source?.kind ?? "unknown";

/**
 * Why a suggestion cannot be approved together with others. Text from elsewhere becomes something
 * the teammate believes, so the user answers it on its own, and a changed note needs a new look.
 */
export const batchBlocker = (
  suggestion: SecondBrainSuggestion,
  detail: SecondBrainSuggestionDetail | null,
): "origin" | "loading" | "changed" | null => {
  const origin = suggestionOrigin(suggestion);
  if (origin === "external" || origin === "unknown") return "origin";
  if (detail === null) return "loading";
  return detail.changedSince ? "changed" : null;
};

const flatText = (markdown: string) =>
  markdown
    .replace(/^---\r?\n[^]*?\r?\n---(?:\r?\n|$)/, "")
    .replaceAll(/\s+/g, " ")
    .trim();

function shorten(flat: string, length: number): string {
  const characters = Array.from(flat);
  return characters.length > length
    ? `${characters
        .slice(0, length - 1)
        .join("")
        .trimEnd()}…`
    : flat;
}

/** A line of each version from just before they differ. Null when only the layout changed. */
export function changePreview(
  before: string,
  after: string,
  length = 140,
): { readonly before: string; readonly after: string } | null {
  const [old, next] = [flatText(before), flatText(after)];
  if (old === next) return null;
  let same = 0;
  while (same < old.length && old[same] === next[same]) same += 1;
  const start = same < length / 2 ? 0 : old.lastIndexOf(" ", same - 20) + 1;
  const from = (text: string) => `${start > 0 ? "…" : ""}${shorten(text.slice(start), length)}`;
  return { before: from(old), after: from(next) };
}

/** Where to go after `id` is answered: the one after it, else the one before, else nothing. */
export function nextAfterAnswer(ids: ReadonlyArray<string>, id: string): string | null {
  const index = ids.indexOf(id);
  return ids[index + 1] ?? ids[index - 1] ?? null;
}
