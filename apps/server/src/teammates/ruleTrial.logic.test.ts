import { assert, it } from "@effect/vitest";

import {
  isAgentFile,
  resultOf,
  ruleItems,
  saysRule,
  suggestedRule,
  withoutRule,
} from "./ruleTrial.logic.ts";

const NOTE = `# Principles

- Say what failed
- Keep it small,
  even when asked for more
  - Three files at most

\`\`\`md
- Not a rule
\`\`\`

1. Test first
`;

it("finds the rules of a note, and takes out one with all of its lines", () => {
  const rules = ruleItems(NOTE).map(({ text }) => text);
  assert.strictEqual(rules.length, 3);
  assert.strictEqual(rules[0], "Say what failed");
  assert.strictEqual(rules[2], "Test first");
  const left = withoutRule(NOTE, rules[1]!)!;
  assert.notInclude(left, "small");
  assert.notInclude(left, "Three files");
  assert.include(left, "- Say what failed\n");
  assert.include(left, "- Not a rule");
  assert.isNull(withoutRule(NOTE, "Not a rule"));
});

it("quotes what a suggestion changes, and says when it is more than one rule", () => {
  assert.deepStrictEqual(suggestedRule("- One\n", "- One\n- Two\n"), {
    text: "Two",
    several: false,
  });
  assert.deepStrictEqual(suggestedRule("- One\n", "- One, always\n"), {
    text: "One, always",
    several: false,
  });
  assert.isTrue(suggestedRule(null, "- One\n- Two\n").several);
  assert.isTrue(suggestedRule("Old text\n", "New text\n").several);
});

it("finds a rule that is said elsewhere with other marks", () => {
  assert.isTrue(saysRule("Be kind. **Say what\n  failed**, always", "say what failed."));
  assert.isFalse(saysRule("Essay what failed", "say what failed"));
  assert.isTrue(["AGENTS.md", "app/CLAUDE.md", ".cursor/rules/a.mdc"].every(isAgentFile));
  assert.isFalse(isAgentFile("docs/readme.md"));
});

it("names no winner when a task failed or both did the same", () => {
  const of = (...outcomes: ReadonlyArray<"with" | "without" | "tie" | "failed">) =>
    resultOf(outcomes.map((outcome) => ({ outcome })));
  assert.deepStrictEqual(
    [of("with", "tie"), of("without"), of("with", "without"), of("with", "with", "failed")],
    ["won", "lost", "tie", null],
  );
});
