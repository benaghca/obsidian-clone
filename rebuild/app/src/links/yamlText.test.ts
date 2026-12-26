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
    ["s:"],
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
    ["t:"],
    ["- k: >"],
    ["    '@", "free"],
    ["  l: '@'", "single"],
    ["m:"],
    ["  '@'", "single"],
    // A value right after the colon, which brackets allow after a quoted name (review r4).
    ["n: {\"k\":'@', 'l' :\"@\", a: '@'}", "single", "double", "single"],
    ["o: ["],
    ["  \"k\" :'@', it's", "single"],
    ["  '@']", "flow"],
    // A name is not written to (review r6).
    ["'@': '@'", "unsure", "single"],
    ["r: {'@': '@', b@: @}", "unsure", "single", "unsure", "flow"],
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
  expect(fromYaml('\\u00e9\\x41\\/\\n\\u0041\\U00000041\\U0001f600', "double")).toBe("\u00e9A/\\nAA\u{1F600}");
  // The ends of the scalar range, and eight digits that are not a character: a surrogate, or past U+10FFFF.
  expect(fromYaml('\\U0000D7FF\\U0000E000\\U0010FFFF\\U0000F600', "double")).toBe("\u{D7FF}\u{E000}\u{10FFFF}\u{F600}");
  expect(fromYaml('\\U0000D800\\U0000dfff\\U00110000\\U0041\\X41', "double")).toBe("\\U0000D800\\U0000dfff\\U00110000\\U0041\\X41");
});

test("what is quoted in properties that are not understood is unsure, and no link is written there (S1208 TI review r4 to r12)", () => {
  const at = (...lines: string[]) => yamlTexts(["---", "x: '@'", ...lines, "---"])(1, 4);
  expect(at("a: 'b'")).toBe("single");
  for (const lines of [["a: 'b' c"], ["a: 'b"], ["a: [b"], ["a: [b}"], ["a: [b] 'c"], ["a: b: c"], ["a: 'b'", "  c"], ["? 'a'"], ["a: @b"], ["\ta: b"], ["a: b", "c"], ["a: ![[b]]"],
    // A name given twice, there or deeper (review r5).
    ["x: 1"], ["X: 1"], ["a:", "  b: 1", "  'b': 2"], ["a:", "  - b: 1", "    b: 2"], ['a: {"b": 1, b: 2}'], ["a: [{b: 1, c: 2, b: 3}]"],
    // Escapes YAML has not, names that are empty twice or start on another line, and an alias of nothing (review r6).
    ['a: "\\q"'], ['a: "\\x1"'], ['a: "\\u12g4"'], ['a: "\\U00110000"'], ['a: "b', '  \\q"'], ['a: {"": 1, "": 2}'], ['a: {"b"', '  : 1}'], ['a: {"\\t": 1}'], ["a: *b"], ["a: [,]"],
    // Names without a colon, from an alias, in brackets, empty with no value, or the same in another spelling (review r7).
    ["a: {b}"], ["a: {b, c: 1}"], ["a: {c: 1, b}"], ["a: {b: 1, 'c'", "  }"], ["a: &b c", "d: {*b : 1}"], ["a: &b c", "d:", "  *b : 1"], ["a: {[b]: 1}"], ['a: {"", "": 2}'], ['a: {"": 1, ""}'], ["a: {~: 1, null: 2}"], ["a: {1: 1, 1.0: 2}"], ["a: {true: 1, True: 2}"],
    // `\U` of eight digits is that character, in either order, including one past U+FFFF (review r8).
    ['a: {"\\U00000041": 1, "A": 2}'], ['a: {"A": 1, "\\U00000041": 2}'], ['a: {"\\U0001F600": 1, "\u{1F600}": 2}'], ['a: {"\u{1F600}": 1, "\\U0001F600": 2}'],
    // `!!str` is that string, so it matches the quoted spelling, in either order. An anchor does not change it (review r9).
    ['a: {!!str Null: 1, "Null": 2}'], ['a: {"Null": 1, !!str Null: 2}'], ["!!str Null: 1", '"Null": 2'], ['"Null": 1', "!!str Null: 2"],
    [`a: {!!str 'Null': 1, "Null": 2}`], [`a: {"Null": 1, !!str 'Null': 2}`], ['a: {!!str \'\': 1, "": 2}'], ['a: {"": 1, !!str \'\': 2}'],
    ['a: {&a !!str Null: 1, "Null": 2}'], ['a: {"Null": 1, &a !!str Null: 2}'], ['a: {!!str &a Null: 1, "Null": 2}'], ['a: {"Null": 1, !!str &a Null: 2}'],
    ['a: {!!str 01: 1, "01": 2}'], ['a: {"01": 1, !!str 01: 2}'], ['a: {!!str 1.0: 1, "1.0": 2}'], ['a: {"1.0": 1, !!str 1.0: 2}'],
    ['a: {!!str ~: 1, "~": 2}'], ['a: {"~": 1, !!str ~: 2}'], ['a: {!!str True: 1, "True": 2}'], ['a: {"True": 1, !!str True: 2}'],
    ['a: {!!str +1: 1, "+1": 2}'], ['a: {"+1": 1, !!str +1: 2}'], ['a: {!!str 1e2: 1, "1e2": 2}'], ['a: {"1e2": 1, !!str 1e2: 2}'],
    ['a: {!!str "\\U00000041": 1, "A": 2}'], ['a: {"A": 1, !!str "\\U00000041": 2}'], ['a: {!!str Null: 1, !!str "Null": 2}'], ['a: {!!str "Null": 1, !!str Null: 2}'],
    // Any other tag is refused. Stripping it and reading a plain or quoted scalar misses the other spelling (review r9).
    ['a: {!!float "1.0": 1, 1.0: 2}'], ['a: {1.0: 1, !!float "1.0": 2}'], ['a: {!!int "0x10": 1, 16: 2}'], ['a: {16: 1, !!int "0x10": 2}'],
    ['a: {!!bool "True": 1, true: 2}'], ['a: {true: 1, !!bool "True": 2}'], ['a: {!!null "~": 1, ~: 2}'], ['a: {~: 1, !!null "~": 2}'],
    ['a: {!!binary "YQ==": 1, "a": 2}'], ['a: {"a": 1, !!binary "YQ==": 2}'], ['a: {!!timestamp 2020-01-01: 1, "2020-01-01": 2}'], ['a: {"2020-01-01": 1, !!timestamp 2020-01-01: 2}'],
    ['a: {!str Null: 1, "Null": 2}'], ['a: {"Null": 1, !str Null: 2}'], ['a: {! Null: 1, "Null": 2}'], ['a: {"Null": 1, ! Null: 2}'],
    ['a: {!!Str Null: 1, "Null": 2}'], ['a: {"Null": 1, !!Str Null: 2}'], ['a: {!<tag:yaml.org,2002:str> Null: 1, "Null": 2}'], ['a: {"Null": 1, !<tag:yaml.org,2002:str> Null: 2}'],
    ['a: {!!str"Null": 1, "Null": 2}'],
    // A capitalization the core schema does not name is that string, in either order. So is a number it does not resolve (review r10).
    ['a: {!!str TrUe: 1, TrUe: 2}'], ['a: {TrUe: 1, !!str TrUe: 2}'], ["!!str TrUe: 1", "TrUe: 2"], ["TrUe: 1", "!!str TrUe: 2"],
    ['a: {!!str FaLse: 1, FaLse: 2}'], ['a: {FaLse: 1, !!str FaLse: 2}'],
    ['a: {!!str nUll: 1, nUll: 2}'], ['a: {nUll: 1, !!str nUll: 2}'],
    ['a: {!!str 0X10: 1, 0X10: 2}'], ['a: {0X10: 1, !!str 0X10: 2}'],
    ['a: {!!str 0b10: 1, 0b10: 2}'], ['a: {0b10: 1, !!str 0b10: 2}'],
    ['a: {!!str 0B10: 1, 0B10: 2}'], ['a: {0B10: 1, !!str 0B10: 2}'],
    ['a: {!!str 0O10: 1, 0O10: 2}'], ['a: {0O10: 1, !!str 0O10: 2}'],
    ['a: {!!str .iNf: 1, .iNf: 2}'], ['a: {.iNf: 1, !!str .iNf: 2}'],
    // The spellings the core schema does name still compare.
    ['a: {true: 1, TRUE: 2}'], ['a: {False: 1, FALSE: 2}'], ['a: {NULL: 1, ~: 2}'],
    ['a: {0x10: 1, 16: 2}'], ['a: {0o10: 1, 8: 2}'], ['a: {0xAb: 1, 171: 2}'],
    ['a: {.inf: 1, .Inf: 2}'], ['a: {+.inf: 1, .INF: 2}'], ['a: {-.inf: 1, -.INF: 2}'], ['a: {.nan: 1, .NAN: 2}'],
    // A no-break space is part of the name, so the plain key and the quoted `\u00A0` are one, in either order (review r11).
    ['a: {Plan\u00A0: 1, "Plan\\u00A0": 2}'], ['a: {"Plan\\u00A0": 1, Plan\u00A0: 2}'],
    ["Plan\u00A0: 1", '"Plan\\u00A0": 2'], ['"Plan\\u00A0": 1', "Plan\u00A0: 2"],
    ['a: { Plan\u00A0 : 1, "Plan\\u00A0": 2}'], ['a: {\u00A0Plan: 1, "\\u00A0Plan": 2}'], ['a: {"\\u00A0Plan": 1, \u00A0Plan: 2}'],
    ['a: {!!str Plan\u00A0: 1, "Plan\\u00A0": 2}'], ['a: {"Plan\\u00A0": 1, !!str Plan\u00A0: 2}'],
    ['a: {!!str\u00A0Note: 1, Plan: 2}'], ['a: {Plan: 1, !!str\u00A0Note: 2}'],
    // An overflow is infinity, so the spellings are one name, in either order. So is `.inf`. A zero with a huge exponent is 0 (review r12).
    ['a: {1e400: 1, +1e400: 2}'], ['a: {+1e400: 1, 1e400: 2}'],
    ["1e400: 1", "+1e400: 2"], ["+1e400: 1", "1e400: 2"],
    ['a: { 1e400 : 1, +1e400 : 2}'], ['a: {1e+400: 1, +1E400: 2}'], ['a: {1.0e400: 1, 10e399: 2}'], ['a: {.5e400: 1, .inf: 2}'],
    ['a: {-1e400: 1, -1e500: 2}'], ['a: {-1e500: 1, -1e400: 2}'],
    ['a: {1e400: 1, .inf: 2}'], ['a: {.inf: 1, 1e400: 2}'],
    ["1e400: 1", ".inf: 2"], [".inf: 1", "1e400: 2"],
    ['a: {+1e400: 1, +.inf: 2}'], ['a: {+.inf: 1, +1e400: 2}'],
    ['a: {+.INF: 1, 1e400: 2}'], ['a: {1e400: 1, .Inf: 2}'],
    ["+1e400: 1", "+.inf: 2"], ["+.INF: 1", "1e400: 2"],
    ['a: {-1e400: 1, -.inf: 2}'], ['a: {-.inf: 1, -1e400: 2}'],
    ['a: {-1e500: 1, -.INF: 2}'], ['a: {-.INF: 1, -1e500: 2}'],
    ['a: {2e308: 1, .inf: 2}'], ['a: {.inf: 1, 2e308: 2}'], ['a: {+2e308: 1, +.inf: 2}'], ['a: {-2e308: 1, -.inf: 2}'],
    ['a: {1e10000: 1, .inf: 2}'], ['a: {-1e10000: 1, -.inf: 2}'], ['a: {-.inf: 1, -1e10000: 2}'], ['a: {1e-10000: 1, 0: 2}'],
    ['a: {1.8e308: 1, .inf: 2}'], ['a: {9e308: 1, .INF: 2}'],
    ['a: {0e400: 1, 0: 2}'], ['a: {0: 1, 0e400: 2}'], ['a: {-0e400: 1, 0.0: 2}'], ['a: {1e-400: 1, 0: 2}'],
    ['a: {1e2: 1, 100: 2}'], ['a: {1e308: 1, 1.0e308: 2}'], ['a: {+1e308: 1, 1e308: 2}'],
    ['a: {&a 1e400: 1, +1e400: 2}'], ['a: {+1e400: 1, &a 1e400: 2}'],
    ['a: {b: {1e400: 1, +1e400: 2}}'], ['a: {b: {+1e400: 1, .inf: 2}}'],
    [`a: {0x1${"0".repeat(400)}: 1, 0x2${"0".repeat(400)}: 2}`],
    [`a: {0x1${"0".repeat(400)}: 1, .inf: 2}`], [`a: {.inf: 1, 0x1${"0".repeat(400)}: 2}`],
    [`a: {0x1${"0".repeat(400)}: 1}`],
    [`a: {0o1${"0".repeat(400)}: 1, 0o2${"0".repeat(400)}: 2}`],
    ["a: [b#, #c]"], ["a: !!"], ["a: !b !c d"], ["a: {b: c: d}"], ["a: [:b]"], ["a: ['b'", "  c]"], ["a: b # c", "  d"], ["a: [b # c", "  d]"], ["a: b", "- c"], ["a:", "  - b", "  c: d"], ["a:", "    b: 1", "  c: 2"], ["a: |", "    b", "  c"], ["a: b", "\tc"], ["a: &b c", "d: *b c"], ["a: \u0001"]]) expect(at(...lines), lines.join("|")).toBe("unsure");
  // Longer than Grove reads.
  const long = ["---", ...Array.from({ length: 2000 }, (_, i) => `k${i}: 'v'`), "---", "text"];
  expect([1, 2000, 2001, 2002].map((line) => yamlTexts(long)(line, 5))).toEqual(["unsure", "unsure", null, null]);
  expect(yamlTexts(long.slice(0, -2))(1, 5)).toBeNull(); // never closed
  for (const lines of [['a: "\\t\\x1f\\u00e9\\U0001F600\\"\\\\"'], ['a: "b \\', '  c"'], ['a: {"": 1, b: 2}'], ["a: &b c", "d: *b"], ["a:", "- b: 1", "  c:", "  - d", "- - e", "  - f", "g: !!str h"], ["a:", "  b:", "    c: 1", "  d: 2", "e: |", "", "    f", "      g", "h: [i, ]"], ["a: {b: 1, }", "c: {}", "d: [{b: 1}, e, {}]", "f: {1: 1, 2: [g, h], 01a: 3}"],
    // Different characters, so eight digits are read, not refused, and the last 16 bits are not the whole name (review r8).
    ['a: {"\\U00000042": 1, "A": 2}'], ['a: {"\\U0000F600": 1, "\\U0001F600": 2}'],
    // `!!str Null` is the string "Null", not null, and `!!str 1.0` is not the number 1 (review r9).
    ['a: {!!str Null: 1, ~: 2}'], ['a: {~: 1, !!str Null: 2}'], ['a: {!!str 1.0: 1, 1: 2}'], ['a: {1: 1, !!str 1.0: 2}'],
    ['a: {!!str True: 1, true: 2}'], ['a: {true: 1, !!str True: 2}'], ['a: {!!str Note: 1, "Null": 2}'], ['a: {&a !!str Note: 1, b: 2}'],
    // `TrUe` is not true, `0X10` is not 16, `0b10` is not 2, and `.iNf` is not infinity (review r10).
    ['a: {!!str TrUe: 1, true: 2}'], ['a: {true: 1, !!str TrUe: 2}'], ['a: {TrUe: 1, true: 2}'], ['a: {nUll: 1, null: 2}'], ['a: {FaLse: 1, false: 2}'],
    ['a: {!!str 0X10: 1, 16: 2}'], ['a: {0X10: 1, 16: 2}'], ['a: {!!str 0x10: 1, 0x10: 2}'], ['a: {0x10: 1, !!str 0x10: 2}'],
    ['a: {!!str 0b10: 1, 2: 2}'], ['a: {0b10: 1, 2: 2}'], ['a: {!!str 0B10: 1, 2: 2}'], ['a: {0O10: 1, 8: 2}'], ['a: {!!str 0O10: 1, 8: 2}'],
    ['a: {!!str .Inf: 1, .inf: 2}'], ['a: {.inf: 1, !!str .Inf: 2}'], ['a: {.iNf: 1, .inf: 2}'], ['a: {+.nan: 1, .nan: 2}'], ['a: {-.inf: 1, .inf: 2}'],
    // `Plan\u00A0` is not `Plan`. The space stays, and the link is still followed (review r11).
    ['a: {Plan\u00A0: 1, "Plan": 2}'], ['a: {"Plan": 1, Plan\u00A0: 2}'], ['a: {Plan\u00A0: 1, Plan: 2}'],
    ['a: {!!str Plan\u00A0: 1, "Plan": 2}'], ['a: {"Plan": 1, !!str Plan\u00A0: 2}'],
    // `1e400` is not `-1e400` or `.nan`, `1e308` is finite, and a string keeps the spelling (review r12).
    ['a: {1e400: 1, -1e400: 2}'], ['a: {-1e400: 1, 1e400: 2}'],
    ['a: {1e400: 1, .nan: 2}'], ['a: {.nan: 1, 1e400: 2}'], ['a: {.NaN: 1, +1e400: 2}'],
    ['a: {-1e400: 1, .inf: 2}'], ['a: {.inf: 1, -1e400: 2}'], ['a: {-.inf: 1, 1e400: 2}'], ['a: {1e400: 1, -.INF: 2}'],
    ['a: {-1e400: 1, .nan: 2}'], ['a: {.NAN: 1, -1e500: 2}'], ['a: {.nan: 1, .inf: 2}'], ['a: {.inf: 1, .nan: 2}'],
    ['a: {1e308: 1, .inf: 2}'], ['a: {.inf: 1, 1e308: 2}'], ['a: {1.7e308: 1, .inf: 2}'],
    ['a: {1e308: 1, 1e307: 2}'], ['a: {1e2: 1, 1e3: 2}'],
    ['a: {0e400: 1, 1: 2}'], ['a: {1e-400: 1, .inf: 2}'], ['a: {-1e-400: 1, -.inf: 2}'], ['a: {1e-10000: 1, -.inf: 2}'], ['a: {-1e10000: 1, .inf: 2}'],
    ['a: {+.nan: 1, 1e400: 2}'], ['a: {1e400: 1, -.nan: 2}'],
    ['a: {!!str 1e400: 1, "+1e400": 2}'], ['a: {"+1e400": 1, !!str 1e400: 2}'],
    ['a: {!!str 1e400: 1, 1e400: 2}'], ['a: {1e400: 1, !!str 1e400: 2}'],
    ['a: {!!str .Inf: 1, 1e400: 2}'], ['a: {1e400: 1, !!str .Inf: 2}'],
    ['a: {"1e400": 1, "+1e400": 2}'], ['a: {"+1e400": 1, "1e400": 2}'],
    ['a: {"1e400": 1, 1e400: 2}'], ['a: {1e400: 1, "1e400": 2}']]) expect(at(...lines), lines.join("|")).toBe("single");
  // The same names in different maps are fine.
  for (const lines of [["a:", "  x: 1", "  a: 2"], ["a:", "  - b: 1", "  - b: 2", "c: {b: 1, a: {b: 2}}"], ["a: [{b: 1}, {b: 2}]"], ["a: {1e400: 1}", "b: {+1e400: 2}"], ["a: {.inf: 1}", "b: {-1e400: 2}"]]) expect(at(...lines), lines.join("|")).toBe("single");
  // Where they end is not certain: an indented "---" is text in a block, and Grove takes it for the end (review r5).
  for (const note of [["---", "a: |", "  ---", "b: 'c'", "---", "d"], ["---", "a: 1", " ---", "b: 'c'"], [" ---", "a: 1", "---"]]) {
    const end = note.findLastIndex((line) => line.trim() === "---");
    expect(note.map((_, i) => yamlTexts(note)(i, 0)), note.join("|")).toEqual(note.map((_, i) => (i > 0 && i < end ? "unsure" : null)));
  }
  expect([toYaml("M/Plan", "unsure", "Plan"), fromYaml("O''Brien", "unsure")]).toEqual([null, "O'Brien"]);
  // An escape that is not read here is not lost, and no control character is written.
  expect(toYaml("Plan.md#a\\tb", "double", "Old.md#a\\tb")).toBeNull();
  expect(toYaml("a\u0001", "single", "x")).toBeNull();
});
