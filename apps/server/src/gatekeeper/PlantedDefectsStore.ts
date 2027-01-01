import { isPlantedRunOver, PlantedRun } from "@t3tools/contracts/plantedDefects";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

import { type FactoryFile, factoryList, makeFactoryFile } from "../teammates/factoryFile.ts";

export interface PlantedDefectsData {
  /** Oldest first. */
  readonly plantedRuns: ReadonlyArray<PlantedRun>;
}

export class PlantedDefectsStore extends Context.Service<
  PlantedDefectsStore,
  FactoryFile<PlantedDefectsData>
>()("t3/gatekeeper/PlantedDefectsStore") {}

export const layer = Layer.effect(
  PlantedDefectsStore,
  makeFactoryFile("planted-defects", {
    plantedRuns: factoryList(PlantedRun, {
      idOf: ({ id }) => id,
      isOpen: (run) => !isPlantedRunOver(run) || run.leftover,
      max: 30,
    }),
  }),
);
