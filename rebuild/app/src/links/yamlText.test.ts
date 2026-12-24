import { expect, test } from "vitest";
import { fromYaml, toYaml, yamlTexts } from "./yamlText";

test("tells what each place in a note's properties is part of (S1208 TI review r3)", () => {
  // Each @ is asked about; what it should be is written after its line.
  const rows: [string, ...string[]][] = [
    ["---"],
    ["a: '@ it''s @'", "single", "single"],
    ['b: "@ \\"@" # \'@', "double", "double", "free"],
    ["c: it's @ 'x @'", "plain", "plain"],
    ["d: [@, '@', it's @, {k: \"@\"}]", "flow", "single", "flow", "double"],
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
    ["  it''s @'", "single"],
    ["h: ["],
    ["  '@', @", "single", "flow"],
    ["  ]"],
    ["i: goes"],
    ["  'on @'", "plain"],
    ["j: !!str &x '@'", "single"],
    ["- k: >"],
    ["    '@", "free"],
    ["  l: '@'", "single"],
    ["m:"],
    ["  '@'", "single"],
    // A value right after the colon, which brackets allow after a quoted name (review r4).
    ["n: {\"k\":'@', 'l' :\"@\", [m]:'@', a:'@'}", "single", "double", "single", "flow"],
    ["o: [\"k\""],
    ["  :'@', it's", "single"],
    ["  '@']", "flow"],
    ["p:"],
    ["  goes"],
    ["  'on @'", "plain"],
    ["q:"],
    ["  |"],
    ["  '@", "free"],
    ["---"],
    ["'@'", "null"],
  ];
  const at = yamlTexts(rows.map(([line]) => line.replaceAll("@", "x"))); // YAML keeps "@" for itself
  for (const [i, [line, ...kinds]] of rows.entries()) expect([...line.matchAll(/@/g)].map((m) => String(at(i, m.index))), line).toEqual(kinds);
  expect(yamlTexts(["a: '@'"])(0, 4)).toBeNull();
  expect(yamlTexts(["---", "a: '@'"])(1, 4)).toBeNull(); // never closed: no properties
});

test("text goes into YAML and comes back the same, or not at all (S1208 TI review r3)", () => {
  for (const text of ["O'Brien/Plan", 'a "b" \\c', "Smith, John", "a: b", "a #b", "'t is", "x"]) for (const kind of ["single", "double", "plain", "flow", "free", null] as const) {
    const out = toYaml(text, kind, "x");
    if (out !== null) expect(fromYaml(out, kind), `${kind} ${text}`).toBe(text);
  }
  expect(["a: b", "a #b", "Smith, John", "O'Brien"].map((text) => toYaml(text, "plain", "x") !== null)).toEqual([false, false, true, true]);
  expect(["a: b", "a #b", "Smith, John", "'t is", "O'Brien"].map((text) => toYaml(text, "flow", "x") !== null)).toEqual([false, false, false, false, true]);
  expect(fromYaml('\\u00e9\\x41\\/\\n', "double")).toBe("\u00e9A/\\n");
});

test("what is quoted in properties that are not understood is unsure, and only a simple link is written there (S1208 TI review r4)", () => {
  const at = (...lines: string[]) => yamlTexts(["---", "x: '@'", ...lines, "---"])(1, 4);
  expect(at("a: 'b'")).toBe("single");
  for (const lines of [["a: 'b' c"], ["a: 'b"], ["a: [b"], ["a: [b}"], ["a: [b] 'c"], ["a: b: c"], ["a: 'b'", "  c"], ["? 'a'"], ["a: @b"], ["\ta: b"], ["a: b", "c"], ["a: ![[b]]"]]) expect(at(...lines), lines.join("|")).toBe("unsure");
  // Longer than Grove reads.
  const long = ["---", ...Array.from({ length: 2000 }, (_, i) => `k${i}: 'v'`), "---", "text"];
  expect([1, 2000, 2001, 2002].map((line) => yamlTexts(long)(line, 5))).toEqual(["unsure", "unsure", null, null]);
  expect(yamlTexts(long.slice(0, -2))(1, 5)).toBeNull(); // never closed
  const written = (text: string, was = "Plan") => toYaml(text, "unsure", was);
  expect(["Notes/Plan 2", "../Plan.md#Top", "Été/計画", "O'Brien", "a, b", "a: b", "a #b", "a ", "- a", "a\\b"].map((text) => written(text) === text)).toEqual([true, true, true, false, false, false, false, false, false, false]);
  expect(written("Plan", "O''Brien")).toBeNull();
  // An escape that is not read here is not lost, and no control character is written.
  expect(toYaml("Plan.md#a\\tb", "double", "Old.md#a\\tb")).toBeNull();
  expect(toYaml("a\u0001", "single", "x")).toBeNull();
});
