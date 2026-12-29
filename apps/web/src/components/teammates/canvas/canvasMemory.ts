import { teammateIdOfCard } from "@t3tools/client-runtime/teammate-canvas";
import type { CanvasPositions } from "@t3tools/client-runtime/teammate-canvas-layout";
import * as Schema from "effect/Schema";

import { readLocalStorageValue, writeLocalStorageValue } from "../../../hooks/useLocalStorage";

/** Stands for a project in the address and the key of the canvas that shows them all. */
export const ALL_PROJECTS = "*";

const STORAGE_KEY = "t3code:teammate-canvas:v1";
const CanvasMemory = Schema.Struct({
  /** The canvas that was open last, as `environment:project`. */
  last: Schema.NullOr(Schema.String),
  /** By canvas, then by teammate. */
  positions: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.Struct({ x: Schema.Finite, y: Schema.Finite })),
  ),
});
type CanvasMemory = typeof CanvasMemory.Type;
const EMPTY: CanvasMemory = { last: null, positions: {} };

// Conversations and subagents come and go, so their places last only as long as the app is open.
const openPlaces = new Map<string, CanvasPositions>();

const change = (update: (memory: CanvasMemory) => CanvasMemory) =>
  writeLocalStorageValue(STORAGE_KEY, update, EMPTY, CanvasMemory);

export const readLastCanvas = (): string | null =>
  readLocalStorageValue(STORAGE_KEY, EMPTY, CanvasMemory).last;

export const rememberLastCanvas = (canvasKey: string) => {
  if (readLastCanvas() !== canvasKey) change((memory) => ({ ...memory, last: canvasKey }));
};

export function readCanvasPlaces(canvasKey: string): CanvasPositions {
  return (
    openPlaces.get(canvasKey) ??
    Object.fromEntries(
      Object.entries(
        readLocalStorageValue(STORAGE_KEY, EMPTY, CanvasMemory).positions[canvasKey] ?? {},
      ).map(([teammateId, point]) => [`teammate:${teammateId}`, point]),
    )
  );
}

export function rememberCanvasPlaces(canvasKey: string, places: CanvasPositions) {
  if (openPlaces.get(canvasKey) === places) return;
  openPlaces.set(canvasKey, places);
  const teammates = Object.fromEntries(
    Object.entries(places).flatMap(([cardId, point]) => {
      const teammateId = teammateIdOfCard(cardId);
      return teammateId === null ? [] : [[teammateId, point]];
    }),
  );
  change((memory) => ({
    ...memory,
    positions: { ...memory.positions, [canvasKey]: teammates },
  }));
}

/** For a test that stands for the app opening again. */
export const forgetOpenPlaces = () => openPlaces.clear();
