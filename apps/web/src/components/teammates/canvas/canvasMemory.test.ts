import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import { writeLocalStorageValue } from "../../../hooks/useLocalStorage";
import {
  forgetOpenPlaces,
  readCanvasPlaces,
  readLastCanvas,
  rememberCanvasPlaces,
  rememberLastCanvas,
} from "./canvasMemory";

it("keeps where the teammates of each canvas are, and starts over from a damaged value", () => {
  const ana = { x: 10, y: -20 };
  rememberCanvasPlaces("here:app", { "teammate:ana": ana, "thread:one": { x: 1, y: 1 } });
  rememberCanvasPlaces("there:app", { "teammate:ana": { x: 5, y: 5 } });
  rememberLastCanvas("here:app");
  expect(Object.keys(readCanvasPlaces("here:app"))).toHaveLength(2);

  forgetOpenPlaces();
  expect(readCanvasPlaces("here:app")).toEqual({ "teammate:ana": ana });
  expect(readCanvasPlaces("there:app")).toEqual({ "teammate:ana": { x: 5, y: 5 } });
  expect(readCanvasPlaces("here:other")).toEqual({});
  expect(readLastCanvas()).toBe("here:app");

  using _quiet = vi.spyOn(console, "error").mockReturnValue(undefined);
  writeLocalStorageValue("t3code:teammate-canvas:v1", () => ({ last: 3 }), {}, Schema.Any);
  expect(readCanvasPlaces("here:app")).toEqual({});
  expect(readLastCanvas()).toBeNull();
});
