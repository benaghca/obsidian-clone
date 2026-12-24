import { expect, test } from "vitest";
import { fromYaml, toYaml, yamlTexts } from "./yamlText";

test("tells what each place in a note's properties is part of (S1208 TI review r3)", () => {
  // Each @ is asked about; what it should be is written after its line.
  const rows: [string, ...string[]][] = [
    ["---"],
    ["a: '@ it''s @' @", "single", "single", "plain"],
    ['b: "@ \\"@" # \'@', "double", "double", "free"],
    ["c: it's @ 'x @'", "plain", "plain"],
    ["d: [@, '@', it's @, {k: \"@\"}] @", "flow", "single", "flow", "double", "plain"],
    ["  # don't @", "free"],
    ["- '@'", "single"],
    ["- - k: '@'", "single"],
    ["'e''s': '@'", "single"],
    ["f: |-"],
    ["  '@", "free"],
    [""],
    ["  \"@", "free"],
    ["g: 'over"],
    ["  two @", "single"],
    ["  it''s @' @", "single", "plain"],
    ["h: ["],
    ["  '@', @", "single", "flow"],
    ["  ] @", "plain"],
    ["i: goes"],
    ["  'on @'", "plain"],
    ["j: !!str &x '@'", "single"],
    ["- k: >"],
    ["    '@", "free"],
    ["  l: '@'", "single"],
    ["m:"],
    ["  '@'", "single"],
    ["---"],
    ["'@'", "null"],
  ];
  const at = yamlTexts(rows.map(([line]) => line));
  for (const [i, [line, ...kinds]] of rows.entries()) expect([...line.matchAll(/@/g)].map((m) => String(at(i, m.index))), line).toEqual(kinds);
  expect(yamlTexts(["a: '@'"])(0, 4)).toBeNull();
  expect(yamlTexts(["---", "a: '@'"])(1, 4)).toBeNull(); // never closed: no properties
});

test("text goes into YAML and comes back the same, or not at all (S1208 TI review r3)", () => {
  for (const text of ["O'Brien/Plan", 'a "b" \\c', "Smith, John", "a: b", "a #b", "'t is", "x"]) for (const kind of ["single", "double", "plain", "flow", "free", null] as const) {
    const out = toYaml(text, kind);
    if (out !== null) expect(fromYaml(out, kind), `${kind} ${text}`).toBe(text);
  }
  expect(["a: b", "a #b", "Smith, John", "O'Brien"].map((text) => toYaml(text, "plain") !== null)).toEqual([false, false, true, true]);
  expect(["a: b", "a #b", "Smith, John", "'t is", "O'Brien"].map((text) => toYaml(text, "flow") !== null)).toEqual([false, false, false, false, true]);
  expect(fromYaml('\\u00e9\\x41\\/\\n', "double")).toBe("\u00e9A/\\n");
});
