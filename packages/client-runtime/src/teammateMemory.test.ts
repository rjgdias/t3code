import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SecondBrainSuggestion } from "@t3tools/contracts/secondBrain";
import { expect, it } from "@effect/vitest";

import { batchBlocker, changePreview, memorySuggestions } from "./teammateMemory.ts";

const suggestion = (
  path: string,
  source?: SecondBrainSuggestion["source"],
): SecondBrainSuggestion => ({
  id: path,
  kind: "change",
  path,
  reason: "Because",
  threadId: ThreadId.make("thread"),
  threadTitle: "Lia",
  createdAt: "2026-01-01T00:00:00.000Z",
  ...(source === undefined ? {} : { source }),
});

const detail = (item: SecondBrainSuggestion, changedSince: boolean) => ({
  suggestion: item,
  proposed: "After",
  current: { contents: "Before", revision: "one" },
  changedSince,
});

it("keeps the suggestions of teammates with similar names apart", () => {
  const paths = ["Colegas/Lia/A.md", "Colegas/Lia 2/A.md", "colegas/LIA/Arquivadas/B.md", "Lia.md"];
  const all = paths.map((path) => suggestion(path));
  const pathsOf = (folder: string) => memorySuggestions(all, folder).map(({ path }) => path);
  expect(pathsOf("Colegas/Lia")).toEqual([paths[0], paths[2]]);
  expect(pathsOf("Colegas/Lia 2")).toEqual([paths[1]]);
});

it("lets a batch approve only what the user could compare and that has a known origin", () => {
  const told = suggestion("Colegas/Lia/A.md", { kind: "user" });
  expect(batchBlocker(told, detail(told, false))).toBeNull();
  expect(batchBlocker(told, null)).toBe("loading");
  expect(batchBlocker(told, detail(told, true))).toBe("changed");
  const read = suggestion("Colegas/Lia/B.md", { kind: "external", detail: "https://example.com" });
  const unknown = suggestion("Colegas/Lia/C.md");
  expect(batchBlocker(read, detail(read, false))).toBe("origin");
  expect(batchBlocker(unknown, detail(unknown, false))).toBe("origin");
});

it("previews a change from where the versions differ, not from the note's start", () => {
  const start =
    "Deploys run from the main branch and always start with the same long checklist. ".repeat(3);
  const preview = changePreview(`${start}Ship on Monday.`, `${start}Ship on Friday.`);
  expect(preview?.before).toMatch(/^….*Ship on Monday\.$/);
  expect(preview?.after).toMatch(/^….*Ship on Friday\.$/);
  expect(changePreview("One\n\ntwo", "One two")).toBeNull();
});
