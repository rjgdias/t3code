import { assert, it } from "@effect/vitest";

import { candidatesIn, placeOf, plant } from "./plantedDefects.logic.ts";

const swaps = (source: string, file = "src/app.ts") =>
  candidatesIn(file, source, null).map(({ line, after }) => `${line}: ${after.trim()}`);

it("swaps what runs, and never text, comments, types or imports", () => {
  assert.deepStrictEqual(
    swaps(`import { a } from "./a1.ts";
// if (a === 1) return true;
const text = "a === b && true";
const pattern = /a===1/;
interface Options { readonly limit: 10; on: true }
type Mode = 1 | 2;
if (a === b) run();
`),
    ["7: if (a !== b) run();"],
  );
  assert.deepStrictEqual(swaps("const label = `${a && b} === true`;\n"), []);
  // Mixed with `??` it would not even be read.
  assert.deepStrictEqual(swaps("const c = a ?? (b && d);\n"), []);
  assert.deepStrictEqual(swaps("const ready = !isBusy;\n"), ["1: const ready = isBusy;"]);
});

it("leaves tests, generated files and other languages alone", () => {
  for (const file of ["src/app.test.ts", "dist/app.js", "src/app.d.ts", "src/app.generated.ts"]) {
    assert.notStrictEqual(placeOf(file), "code", file);
  }
  assert.strictEqual(placeOf("src/app.py"), "other-language");
  assert.strictEqual(placeOf("src/app.tsx"), "code");
});

it("keeps Windows line endings, and plants nothing in a line that changed", () => {
  const [found] = candidatesIn("a.ts", "x();\r\nif (a === b) y();\r\n", null);
  assert.strictEqual(
    plant("x();\r\nif (a === b) y();\r\n", found!),
    "x();\r\nif (a !== b) y();\r\n",
  );
  assert.isNull(plant("x();\r\nif (a === c) y();\r\n", found!));
});
