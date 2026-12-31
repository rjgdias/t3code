import type { CentralInput, CentralItem } from "@t3tools/client-runtime/central";

/** The same thing once it was answered, which no list of what waits has any more. */
function answeredItem(item: CentralItem, questions: CentralInput["questions"]): CentralItem {
  if (item.kind !== "question") return item;
  const question = questions.find(({ id }) => id === item.question.id);
  return question === undefined ? item : { ...item, question };
}

/**
 * The rows that show. While the user is in the list each one keeps its place, also once it is
 * answered: a row that moved up under the pointer would get the second click of a double click.
 */
export function needRows(input: {
  readonly waiting: ReadonlyArray<CentralItem>;
  /** The rows that showed until now. */
  readonly held: ReadonlyArray<CentralItem>;
  readonly isInside: boolean;
  readonly openKey: string | null;
  readonly questions: CentralInput["questions"];
}): { readonly items: ReadonlyArray<CentralItem>; readonly count: number } {
  const { waiting, held, isInside, openKey } = input;
  if (!isInside && openKey === null) return { items: waiting, count: waiting.length };
  const byKey = new Map(waiting.map((item) => [item.key, item]));
  const kept = held.flatMap((item) => {
    const current = byKey.get(item.key);
    if (current !== undefined) return [current];
    const isReviewed = item.kind === "question" && item.key === openKey;
    return isInside || isReviewed ? [answeredItem(item, input.questions)] : [];
  });
  const keptKeys = new Set(kept.map(({ key }) => key));
  // The card of an answered question shows its suggestion itself.
  const own = new Set(
    kept.flatMap((item) =>
      item.kind === "question" && item.question.rule?.status === "suggested"
        ? [`suggestion:${item.question.rule.suggestionId}`]
        : [],
    ),
  );
  const items = [...kept, ...waiting.filter(({ key }) => !keptKeys.has(key))].filter(
    ({ key }) => !own.has(key),
  );
  return { items, count: items.filter(({ key }) => byKey.has(key)).length };
}

/** What is sent for a question: the option, if one is chosen, and what the user wrote. */
export const answerOf = (option: string | undefined, text: string): string =>
  [option, text.trim()].filter(Boolean).join(". ");
