import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { expect, it } from "vite-plus/test";

import { draftProject, projectKeyOf, teammatePermission } from "./teammateDraft";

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

it("starts a teammate in the chosen mode as far as its provider and the policy allow", () => {
  const start = (
    wanted: RuntimeMode,
    supportedModes?: ReadonlyArray<RuntimeMode>,
    maxRuntimeMode?: RuntimeMode,
  ) =>
    teammatePermission({
      wanted,
      supportedModes,
      managedPolicy: maxRuntimeMode && ({ limits: { maxRuntimeMode } } as ManagedPolicySummary),
    });
  const narrow: ReadonlyArray<RuntimeMode> = ["full-access", "approval-required"];

  expect(start("auto-accept-edits").mode).toBe("auto-accept-edits");
  // Another provider lacks the choice: the narrowest mode, never a broader one.
  expect(start("auto-accept-edits", narrow)).toEqual({
    modes: ["approval-required", "full-access"],
    mode: "approval-required",
  });
  expect(start("full-access", narrow, "auto-accept-edits").mode).toBe("approval-required");
  expect(start("full-access", undefined, "auto-accept-edits").mode).toBe("auto-accept-edits");
  expect(start("approval-required", ["full-access"]).mode).toBe("full-access");
});
