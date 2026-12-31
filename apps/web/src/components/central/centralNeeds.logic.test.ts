import type { CentralItem } from "@t3tools/client-runtime/central";
import type { ProjectRulesQuestion } from "@t3tools/contracts/projectRules";
import { expect, it } from "vite-plus/test";

import { answerOf, needRows } from "./centralNeeds.logic";

const question = (id: string, over: object = {}) =>
  ({ id, status: "open", rule: null, ...over }) as unknown as ProjectRulesQuestion;
const item = (one: ProjectRulesQuestion): CentralItem => ({
  kind: "question",
  key: `question:${one.id}`,
  since: "1",
  question: one,
});
const plan = (id: string) => ({ kind: "plan", key: `plan:${id}`, since: "1" }) as CentralItem;
const keys = (rows: ReturnType<typeof needRows>) => rows.items.map(({ key }) => key);

it("keeps an answered row in its place until the user leaves, and counts only what waits", () => {
  const held = [plan("a"), plan("b")];
  const waiting = [plan("new"), plan("b")];
  const input = { held, waiting, openKey: null, questions: [] };
  const inside = needRows({ ...input, isInside: true });
  expect(keys(inside)).toEqual(["plan:a", "plan:b", "plan:new"]);
  expect(inside.count).toBe(2);
  const outside = needRows({ ...input, isInside: false });
  expect(keys(outside)).toEqual(["plan:new", "plan:b"]);
  expect(outside.count).toBe(2);
});

it("shows the suggestion an answer became in the open question alone, and as a row after it", () => {
  const answered = question("q", {
    status: "answered",
    rule: { status: "suggested", suggestionId: "s" },
  });
  const suggestion = { kind: "suggestion", key: "suggestion:s", since: "2" } as CentralItem;
  const input = {
    held: [item(question("q")), plan("gone")],
    waiting: [suggestion, plan("b")],
    isInside: false,
    questions: [answered],
  };
  const open = needRows({ ...input, openKey: "question:q" });
  expect(open.items).toEqual([item(answered), plan("b")]);
  expect(open.count).toBe(1);
  expect(keys(needRows({ ...input, openKey: null }))).toEqual(["suggestion:s", "plan:b"]);
});

it.each([
  ["Fast", " ", "Fast"],
  ["Fast", " always ", "Fast. always"],
  [undefined, " my own ", "my own"],
  [undefined, " ", ""],
])("sends the option %s with the text %j as %j", (option, text, sent) => {
  expect(answerOf(option, text)).toBe(sent);
});
