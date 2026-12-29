import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { matchingRepositories, noteSyncTarget } from "./secondBrainSync.ts";

const [a, b, old] = ["a", "b", "old"].map((id) => EnvironmentId.make(id)) as [
  EnvironmentId,
  EnvironmentId,
  EnvironmentId,
];

describe("matchingRepositories", () => {
  const repositories = Array.from({ length: 100 }, (_, index) => ({
    name: `you/${index === 70 ? "Notes" : `project-${index}`}`,
    address: `https://github.com/you/${index === 70 ? "Notes" : `project-${index}`}`,
    visibility: "private" as const,
  }));

  it("finds a single match wherever it is, and says when there is none", () => {
    expect(matchingRepositories(repositories, " notes ")).toEqual([repositories[70]]);
    expect(matchingRepositories(repositories, "github.com/you/notes")).toHaveLength(1);
    expect(matchingRepositories(repositories, "nothing")).toEqual([]);
    expect(matchingRepositories(repositories, "")).toHaveLength(100);
  });
});

describe("noteSyncTarget", () => {
  const environments = { withNotes: [old, a, b], withSync: [a, b], primary: a };

  it("never syncs another environment than the one the page shows", () => {
    expect(noteSyncTarget({ ...environments, shown: b })).toBe(b);
    expect(noteSyncTarget({ ...environments, shown: old })).toBeNull();
    expect(noteSyncTarget({ ...environments, shown: null, primary: null })).toBeNull();
    expect(noteSyncTarget({ ...environments, shown: null })).toBe(a);
  });

  it("takes the primary environment, or one that can sync, away from the page", () => {
    expect(noteSyncTarget({ ...environments, shown: undefined, primary: b })).toBe(b);
    expect(noteSyncTarget({ ...environments, shown: undefined, primary: old })).toBe(a);
    expect(noteSyncTarget({ ...environments, shown: undefined, withSync: [] })).toBeNull();
  });
});
