import { expect, it } from "vite-plus/test";

import { draftProject, projectKeyOf } from "./teammateDraft";

const alpha = { environmentId: "env", id: "alpha" };
const beta = { environmentId: "env", id: "beta" };

it("asks for another project when an existing teammate's was removed", () => {
  const removed = projectKeyOf({ environmentId: "env", id: "removed" });
  expect(draftProject([alpha, beta], removed, false)).toEqual({
    chosen: undefined,
    settingsFrom: alpha,
  });
  expect(draftProject([alpha, beta], projectKeyOf(beta), false)).toEqual({
    chosen: beta,
    settingsFrom: beta,
  });
  expect(draftProject([], removed, false).settingsFrom).toBeUndefined();
});

it("starts a new teammate on the first project when none is named", () => {
  expect(draftProject([alpha, beta], "", true).chosen).toBe(alpha);
});
