import { plantedCount } from "@t3tools/client-runtime/factory";
import { type PlantedDefectKind, type PlantedRun } from "@t3tools/contracts/plantedDefects";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { type Msg, msg, part, plural, useGT, useLocale, useMessages } from "gt-react";

/** The swap that was made in the line. */
export const PLANTED_KINDS: Readonly<Record<PlantedDefectKind, string | Msg>> = {
  comparison: msg({ context: "a small error put in the code on purpose" })`comparison reversed`,
  "and-or": msg({ context: "a small error put in the code on purpose" })`“and” swapped with “or”`,
  boolean: msg({ context: "a small error put in the code on purpose" })`true and false swapped`,
  number: msg({ context: "a small error put in the code on purpose" })`number changed by one`,
  negation: msg({ context: "a small error put in the code on purpose" })`“not” taken out`,
};

/** How a try of the checks goes, or how it ended. */
export function usePlantedText(): (run: PlantedRun) => string {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  return (run) => {
    const { caught, decided, inconclusive } = plantedCount(run);
    const result =
      decided === 0
        ? inconclusive === 0
          ? null
          : gt`The checks could not tell for any defect`
        : inconclusive === 0
          ? gt`${{ caught }} of ${{ decided }} caught`
          : gt`${plural({ count: inconclusive }, { one: part`${{ caught }} of ${{ decided }} caught. ${{ count: inconclusive }} could not be told`, other: part`${{ caught }} of ${{ decided }} caught. ${{ count: inconclusive }} could not be told` })}`;
    // Said with every result, or the count would pass for all of the project's code.
    const leftOut =
      run.skippedLanguages.length === 0
        ? null
        : gt`Left out, for safety: ${{ endings: formatConjunctionList(run.skippedLanguages, locale, m) }}`;
    const say = (...parts: ReadonlyArray<string | null>) =>
      parts.filter((part) => part !== null).join(". ");
    switch (run.status) {
      case "preparing":
      case "checking-base":
        return run.queued
          ? gt`Waiting its turn. Deliveries go first`
          : gt`Checking the project without any defect`;
      case "planting": {
        if (run.queued) return gt`Waiting its turn. Deliveries go first`;
        const at = run.defects.findIndex(({ outcome }) => outcome === "running");
        const number = at === -1 ? run.defects.length : at + 1;
        return gt`Defect ${{ number }} of ${{ total: run.defects.length }}. ${{ caught }} caught so far`;
      }
      case "done":
        return say(result ?? gt`No defect could be tried`, leftOut);
      case "base-fails":
        return gt`The checks already fail without any defect. Nothing was planted`;
      case "nothing-to-plant":
        return say(gt`There is no recent code where a defect can be planted safely`, leftOut);
      case "stopped":
        return say(gt`You stopped it`, result, leftOut);
      case "interrupted":
        return run.leftover
          ? gt`The app closed halfway. The copy is deleted the next time it opens`
          : gt`The app closed halfway. The copy was deleted`;
      case "time-limit":
        return say(gt`It stopped at the limit of 2 hours`, result, leftOut);
      case "failed":
        return gt`It could not finish`;
    }
  };
}
