import { Text } from "@codemirror/state";
import { expect, test } from "vitest";
import { addLines, addProperty, aliasEdit, asType, type Change, fits, type Frontmatter, moveProperty, numberText, type Property, readFrontmatter, removeProperty, renameKey, rewriteProperty, setValue, shownTexts, withItem, withItemAt, withoutItem, yamlString } from "./frontmatter";

const NOTE = `---
title: Hello world
tags:
  - alpha
  - beta
count: 42
done: true
due: 2026-10-21
when: 2026-10-21T10:30
aliases: [Hi, "a, b"]
links:
  - "[[Other]]"
quoted: "42"
nested:
  a: 1
block: |
  two
  lines
# a comment of its own
noted: value # with a comment
empty:
---
Body text.
`;

const read = (text: string) => readFrontmatter(Text.of(text.split("\n")))!;
const apply = (text: string, c: Change) => text.slice(0, c.from) + c.insert + text.slice(c.to);
const prop = (fm: Frontmatter, key: string) => fm.props!.find((p) => p.key === key)!;

test("properties and their types, as Obsidian reads them", () => {
  const fm = read(NOTE);
  expect(fm.props!.map((p) => [p.key, p.type, p.value])).toEqual([
    ["title", "text", "Hello world"],
    ["tags", "tags", ["alpha", "beta"]],
    ["count", "number", "42"],
    ["done", "checkbox", true],
    ["due", "date", "2026-10-21"],
    ["when", "datetime", "2026-10-21T10:30"],
    ["aliases", "aliases", ["Hi", "a, b"]],
    ["links", "list", ["[[Other]]"]],
    ["quoted", "text", "42"],
    ["nested", "unknown", "a: 1"],
    ["block", "unknown", "|\n  two\n  lines"],
    ["noted", "unknown", "value # with a comment"],
    ["empty", "text", ""],
  ]);
  expect(NOTE.slice(fm.end)).toBe("\nBody text.\n");
  // Plain tags split like Obsidian's; a frontmatter-less note has none.
  expect(read("---\ntags: a, b c\n---\n").props![0].value).toEqual(["a", "b", "c"]);
  expect(readFrontmatter(Text.of(["# Title", "---"]))).toBeNull();
  expect(readFrontmatter(Text.of(["---", "never closed"]))).toBeNull();
});

test("YAML Grove can't place line by line is shown as source", () => {
  expect(read("---\nnot a property\n---\n").props).toBeNull();
  expect(read("---\n- a list at the top\n---\n").props).toBeNull();
  expect(read("---\nname: first\nName: second\n---\n").props).toBeNull();
  expect(read("---\n---\n").props).toEqual([]);
});

test("an indented rule stays in the read-only literal when another property changes", () => {
  const literal = "|\n  Intro\n  ---\n  See ^abc";
  const note = `---\ndescription: ${literal}\n\ntitle: Old\n---\nBody`;
  const fm = read(note);
  expect(prop(fm, "description")).toMatchObject({ type: "unknown", value: literal });
  expect(apply(note, setValue(fm, prop(fm, "title"), "New"))).toBe(note.replace("Old", "New"));
});

test("an edit rewrites only its own property's lines", () => {
  let fm = read(NOTE);
  let text = setValue(fm, prop(fm, "title"), "Hello again").insert;
  expect(text).toBe("title: Hello again");
  const after = apply(NOTE, setValue(fm, prop(fm, "tags"), ["alpha", "beta", "gamma delta"]));
  expect(after).toBe(NOTE.replace("  - beta\n", "  - beta\n  - gamma delta\n"));
  // Everything else, unknown values and comments included, is untouched.
  fm = read(after);
  expect(prop(fm, "nested").value).toBe("a: 1");
  expect(after).toContain("# a comment of its own\nnoted: value # with a comment\n");
  // Lists keep being lists when emptied; checkboxes, numbers and dates are written as such.
  expect(setValue(fm, prop(fm, "aliases"), []).insert).toBe("aliases: []");
  expect(read(apply(after, setValue(fm, prop(fm, "aliases"), []))).props!.find((p) => p.key === "aliases")!.value).toEqual([]);
  expect(setValue(fm, prop(fm, "done"), false).insert).toBe("done: false");
  expect(setValue(fm, prop(fm, "count"), "-1.5").insert).toBe("count: -1.5");
  expect(setValue(fm, prop(fm, "due"), "").insert).toBe("due:");
  text = apply(after, renameKey(fm, prop(fm, "title"), "Name"));
  expect(text).toContain("\nName: Hello world\n");
  text = apply(text, removeProperty(read(text), prop(read(text), "count")));
  expect(text).not.toContain("count");
  expect(text).toContain("tags:\n  - alpha");
  expect(text).toContain("  - gamma delta\ndone: true\n");
});

test("a key written in quotes stays quoted", () => {
  const note = '---\n"my: key": old\n---\n';
  const fm = read(note);
  expect(fm.props![0].key).toBe("my: key");
  expect(apply(note, setValue(fm, fm.props![0], "new"))).toBe('---\n"my: key": new\n---\n');
});

test("text that would read back as something else is quoted", () => {
  for (const s of ["42", "true", "2026-10-21", "[[Link]]", "#tag", "a: b", "a #b", " padded", "-x", "null", "", "it's"]) {
    const fm = read(`---\nx: ${yamlString(s)}\n---\n`);
    expect([s, fm.props![0].value]).toEqual([s, s]);
  }
  expect(yamlString("plain words")).toBe("plain words");
  expect(yamlString("https://example.com/a")).toBe("https://example.com/a");
});

test("adding a property: at the end, or a new frontmatter", () => {
  const fm = read(NOTE);
  const added = apply(NOTE, addProperty(fm, "status", "text", "draft"));
  expect(added).toContain("empty:\nstatus: draft\n---\nBody");
  expect(apply("Body.\n", addProperty(null, "status"))).toBe("---\nstatus:\n---\nBody.\n");
  expect(read(apply("Body.\n", addProperty(null, "my key: x", "list", ["a"]))).props![0]).toMatchObject({ key: "my key: x", value: ["a"] });
  // "Add file property" in Source mode: an empty line before the closing --- (one with trailing spaces too).
  const trailing = "---\na: 1\n--- \nbody\n---\n";
  expect(apply(trailing, addLines(read(trailing), ""))).toBe("---\na: 1\n\n--- \nbody\n---\n");
  expect(apply("body\n", addLines(null, ""))).toBe("---\n\n---\nbody\n");
});

test("YAML Grove could misread or rewrite is shown read-only, and stays as written", () => {
  const note = `---
octal: 012
sci: 1e3
half: .5
hex: 0x1F
plus: +5
under: 1_000
inf: .inf
clock: 10:30
trailing: value # a comment
list:
  - a # a comment
flow: [a, 012]
fine: 12.5
---
Body.
`;
  const fm = read(note);
  expect(Object.fromEntries(fm.props!.map((p) => [p.key, p.type]))).toEqual({
    octal: "unknown",
    sci: "unknown",
    half: "unknown",
    hex: "unknown",
    plus: "unknown",
    under: "unknown",
    inf: "unknown",
    clock: "unknown",
    trailing: "unknown",
    list: "unknown",
    flow: "unknown",
    fine: "number",
  });
  // Read-only values keep their text as written, and an edit next to them leaves them alone.
  expect(prop(fm, "octal").value).toBe("012");
  expect(prop(fm, "trailing").value).toBe("value # a comment");
  expect(apply(note, setValue(fm, prop(fm, "fine"), "13"))).toBe(note.replace("fine: 12.5", "fine: 13"));
  // Text that looks like one of those numbers is quoted when Grove writes it.
  for (const s of ["012", "1e3", ".5", "0x1F", "10:30"]) expect(yamlString(s)).toBe(JSON.stringify(s));
});

test("a `...` end line doesn't make frontmatter (as in Obsidian), so nothing is rewritten", () => {
  expect(readFrontmatter(Text.of(["---", "title: Dots", "...", "Body"]))).toBeNull();
  // Adding a property puts a new frontmatter above, leaving those lines as they were.
  expect(apply("---\ntitle: Dots\n...\n", addProperty(null, "a", "text", "b"))).toBe("---\na: b\n---\n---\ntitle: Dots\n...\n");
});

test("which values fit a chosen type, and how they are shown in it (Obsidian's rules)", () => {
  const p = (type: Property["type"], value: Property["value"]): Property => ({ key: "k", type, value, line: 0, count: 1 });
  const text = p("text", "hello"), num = p("number", "42"), yes = p("checkbox", true), date = p("date", "2026-10-21");
  const time = p("datetime", "2026-10-21T10:30"), list = p("list", ["a", "b"]), empty = p("text", "");
  const fitting = (v: Property) => ["text", "number", "checkbox", "date", "datetime", "list"].filter((t) => fits(v, t as Property["type"]));
  expect(fitting(text)).toEqual(["text", "list"]);
  expect(fitting(num)).toEqual(["number"]);
  expect(fitting(yes)).toEqual(["checkbox"]);
  expect(fitting(date)).toEqual(["text", "date", "datetime", "list"]);
  expect(fitting(time)).toEqual(["text", "date", "datetime", "list"]);
  expect(fitting(list)).toEqual(["list"]);
  expect(fitting(empty)).toHaveLength(6);
  expect(fitting(p("text", "2026-10-21"))).toContain("date"); // a quoted date
  expect([asType(text, "list"), asType(date, "datetime"), asType(time, "date")]).toEqual([["hello"], "2026-10-21T00:00", "2026-10-21"]);
  // After "Display as ...?": adapted as Obsidian's Update does.
  expect([asType(num, "text"), asType(list, "text"), asType(yes, "text"), asType(text, "number"), asType(time, "checkbox"), asType(num, "list")]).toEqual(["42", "a,b", "true", "", false, ["42"]]);
});

test("a value is written in the type it is shown as", () => {
  const fm = read("---\nstatus: draft\ncount: 42\n---\n");
  expect(setValue(fm, prop(fm, "status"), ["draft", "done"], "list").insert).toBe("status:\n  - draft\n  - done");
  expect(setValue(fm, prop(fm, "count"), "43", "text").insert).toBe('count: "43"');
});

test("All properties' Rename and Delete property in a note, as Obsidian writes them", () => {
  const rewrite = (note: string, key: string, to: string | null) => {
    const change = rewriteProperty(Text.of(note.split("\n")), key, to);
    return change && apply(note, change);
  };
  const note = "---\nstatus: draft\ntags:\n  - alpha\n  - beta\nrating: 3\n---\n\nBody";
  expect(rewrite(note, "status", "state")).toBe(note.replace("status:", "state:"));
  expect(rewrite(note, "tags", null)).toBe("---\nstatus: draft\nrating: 3\n---\n\nBody");
  expect(rewrite(note, "rating", null)).toBe("---\nstatus: draft\ntags:\n  - alpha\n  - beta\n---\n\nBody");
  // Left alone: no such property, a name the note already has, a frontmatter it can't read line by line.
  expect(rewrite(note, "missing", "x")).toBeNull();
  expect(rewrite(note, "status", "rating")).toBeNull();
  expect(rewrite("---\nstatus: a\nStatus: b\n---\n", "status", null)).toBeNull();
  // A name in another case is the same name: refused for another property, fine for this one (S1208 TC).
  expect(rewrite(note, "status", "Rating")).toBeNull();
  expect(rewrite(note, "status", "Status")).toBe(note.replace("status:", "Status:"));
});

test("Add alias writes a blank list item and leaves the caret after it", () => {
  const marked = (note: string) => {
    const edit = aliasEdit(Text.of(note.split("\n")));
    if (!edit) return null;
    const next = apply(note, edit);
    return next.slice(0, edit.caret) + "|" + next.slice(edit.caret);
  };
  expect(marked("Body\n")).toBe("---\naliases:\n  - |\n---\nBody\n");
  expect(marked("---\ntitle: Hi\n---\nBody\n")).toBe("---\ntitle: Hi\naliases:\n  - |\n---\nBody\n");
  expect(marked("---\naliases:\n  - one\n---\n")).toBe("---\naliases:\n  - one\n  - |\n---\n");
  expect(marked("---\naliases: [one]\n---\n")).toBe("---\naliases:\n  - one\n  - |\n---\n");
  expect(marked("---\naliases: []\n---\n")).toBe("---\naliases:\n  - |\n---\n");
  // The name as the note has it, not a second "aliases" beside it (S1208 TC).
  expect(marked("---\nAliases: [one]\n---\n")).toBe("---\nAliases:\n  - one\n  - |\n---\n");
});

test("editing a list keeps its numbers, dates and booleans as they are, and writes new items as text (S1208 TC)", () => {
  const fm = read('---\nnums: [1, 2.5, "3"]\nmix:\n  - 7\n  - true\n  - 2026-01-02\n  - words\n---\n');
  expect(setValue(fm, prop(fm, "nums"), ["1", "3", "4"]).insert).toBe('nums:\n  - 1\n  - "3"\n  - "4"');
  expect(setValue(fm, prop(fm, "mix"), ["7", "true", "2026-01-02", "words", "new"]).insert).toBe("mix:\n  - 7\n  - true\n  - 2026-01-02\n  - words\n  - new");
});

test("two list items that look alike keep their own types, whichever is removed (S1208 TC)", () => {
  const cases: [string[], string][] = [[['1', '"1"'], "1"], [["true", '"true"'], "true"], [["2026-01-02", "'2026-01-02'"], "2026-01-02"]];
  const quoted = (raw: string) => (/^['"]/.test(raw) ? JSON.stringify(raw.slice(1, -1)) : raw);
  for (const [pair, text] of cases) for (const raws of [[...pair, "drop"], [...pair].reverse().concat("drop")]) {
    for (const note of [`---\nitems: [${raws.join(", ")}]\n---\n`, `---\nitems:\n${raws.map((r) => `  - ${r}`).join("\n")}\n---\n`]) {
      const fm = read(note), p = prop(fm, "items"), items = p.value as string[];
      expect(items).toEqual([text, text, "drop"]);
      const lines = (value: string[]) => setValue(fm, p, value).insert.split("\n").slice(1).map((l) => l.replace("  - ", ""));
      expect(lines(withoutItem(items, 2)), note).toEqual([quoted(raws[0]), quoted(raws[1])]);
      expect(lines(withoutItem(items, 0)), note).toEqual([quoted(raws[1]), "drop"]);
      expect(lines(withoutItem(items, 1)), note).toEqual([quoted(raws[0]), "drop"]);
      // A new item is text, also one that reads like a number there already.
      expect(lines(withItem(items, text)), note).toEqual([quoted(raws[0]), quoted(raws[1]), "drop", JSON.stringify(text)]);
      // Two removals, each written: the second list is read from the note the first one left.
      const after = read(apply(note, setValue(fm, p, withoutItem(items, 2)))), q = prop(after, "items");
      for (const [gone, left] of [[0, 1], [1, 0]]) {
        expect(setValue(after, q, withoutItem(q.value as string[], gone)).insert, note).toBe(`items:\n  - ${quoted(raws[left])}`);
      }
    }
  }
});

test("each value a property shows is at its own scalar in the note, or nowhere (S1208 TC review r2)", () => {
  const at = (note: string, key = "items") => {
    const fm = read(note);
    return shownTexts(fm, prop(fm, key)).map(({ text, from }) => {
      if (from !== null) expect(note.slice(from, from + text.length)).toBe(text);
      return [text, from === null ? null : note.slice(0, from).match(/alpha|a/g)?.length ?? 0];
    });
  };
  // Two that look alike: the escaped one has no place, and never takes the other's.
  for (const note of ['---\nitems: ["\\u0061lpha", alpha]\n---\n', '---\nitems:\n  - "\\u0061lpha"\n  - alpha\n---\n']) {
    expect(at(note)).toEqual([["alpha", null], ["alpha", 1]]);
  }
  expect(at("---\nitems: [ alpha , 'alpha',, \"alpha\" ]  \n---\n")).toEqual([["alpha", 0], ["alpha", 1], ["alpha", 2]]);
  expect(at("---\nitems:\n\n- alpha\n- \n-   'alpha'  \n---\n")).toEqual([["alpha", 0], ["alpha", 1]]);
  expect(at("---\nitems: 'it''s alpha'\n---\n")).toEqual([["it's alpha", null]]);
  expect(at('---\n"items: alpha": alpha\n---\n', "items: alpha")).toEqual([["alpha", 1]]);
  expect(at("---\ntags: b, bb alpha\n---\n", "tags").map(([text]) => text)).toEqual(["b", "bb", "alpha"]);
  // More than Grove edits: shown as its YAML.
  expect(at("---\nitems: {alpha: 1}\n---\n")).toEqual([["{alpha: 1}", 0]]);
  expect(at("---\nitems:\n  alpha: 1\n  b: 2\n---\n")).toEqual([["alpha: 1\n  b: 2", 0]]);
  expect(at("---\nitems:\n---\n")).toEqual([]);
});

test("a number is written the way every YAML reader reads it, or not at all (S1208 TI)", () => {
  expect(["1e5", ".5", "007.50", "-0.25", "42", "", "1.20", "-1E3"].map(numberText)).toEqual(["100000", "0.5", "7.5", "-0.25", "42", "", "1.20", "-1000"]);
  expect(["1e300", "x"].map(numberText)).toEqual([null, null]);
});

test("a number keeps every digit it was typed with, or is not written (S1208 TI review r2)", () => {
  expect(["9007199254740993e0", "-0.1234567890123456789e2", "1.50e1", "1e-9", "1e21", "12345678901234567890.5e-3"].map(numberText))
    .toEqual(["9007199254740993", "-12.34567890123456789", "15", "0.000000001", null, "12345678901234567.8905"]);
  expect(["1e-400", "1e999999999", "-0e0", "000", "5.", ".", "e5", ""].map(numberText)).toEqual([null, null, "0", "0", "5", null, null, ""]);
});

test("a property moves with its own lines only, up, down and to the end (S1208 TI)", () => {
  const note = "---\ntitle: A\n# a comment\ntags:\n  - x\n  - y\n\ncount: 3\ndone: true\n---\nBody\n";
  const move = (key: string, before: string | null) => {
    const doc = Text.of(note.split("\n")), fm = readFrontmatter(doc)!;
    const find = (k: string | null) => fm.props!.find((p) => p.key === k) ?? null;
    const c = moveProperty(fm, find(key)!, find(before));
    if (typeof c === "string") throw new Error(c);
    return c && doc.replace(c.from, c.to, Text.of(c.insert.split("\n"))).toString();
  };
  expect(move("tags", "title")).toBe("---\ntags:\n  - x\n  - y\ntitle: A\n# a comment\n\ncount: 3\ndone: true\n---\nBody\n");
  expect(move("title", "count")).toBe("---\n# a comment\ntags:\n  - x\n  - y\n\ntitle: A\ncount: 3\ndone: true\n---\nBody\n");
  expect(move("tags", null)).toBe("---\ntitle: A\n# a comment\n\ncount: 3\ndone: true\ntags:\n  - x\n  - y\n---\nBody\n");
  // Where it is already.
  for (const [key, before] of [["tags", "tags"], ["tags", "count"], ["done", null]] as const) expect(move(key, before)).toBeNull();
});

test("an item edited in place is text, and the others keep their kind (S1208 TI)", () => {
  const doc = Text.of("---\nn: [1, 2.5, \"x\"]\n---\n".split("\n")), fm = readFrontmatter(doc)!, p = fm.props![0];
  expect(setValue(fm, p, withItemAt(p.value as string[], 2, "a, b")).insert).toBe("n:\n  - 1\n  - 2.5\n  - a, b");
  expect(setValue(fm, p, withItemAt(p.value as string[], 0, "7")).insert).toBe('n:\n  - "7"\n  - 2.5\n  - x');
});

/** A move by `moveProperty` in `note`, as text; the reason when it refuses, null when there is nothing to do. */
const moveIn = (note: string, key: string, before: string | null) => {
  const fm = read(note), c = moveProperty(fm, prop(fm, key), before === null ? null : prop(fm, before));
  return c && typeof c !== "string" ? apply(note, c) : c;
};

test("a move never puts a YAML alias before its anchor, up or down (S1208 TI review r1)", () => {
  const note = "---\ndefaults: &base hello\ntitle: A\ncopy: *base\nlist: [1, *base]\n---\n";
  expect(moveIn(note, "copy", "defaults")).toMatch(/“copy” and “defaults” share a YAML anchor/);
  expect(moveIn(note, "list", "defaults")).toMatch(/anchor/);
  expect(moveIn(note, "defaults", null)).toMatch(/“defaults” and “copy”/);
  // Past a property that has no part in it, and two that only read the value, they still move.
  expect(moveIn(note, "copy", "title")).toBe("---\ndefaults: &base hello\ncopy: *base\ntitle: A\nlist: [1, *base]\n---\n");
  expect(moveIn(note, "title", "defaults")).toBe("---\ntitle: A\ndefaults: &base hello\ncopy: *base\nlist: [1, *base]\n---\n");
  expect(moveIn(note, "list", "copy")).toBe("---\ndefaults: &base hello\ntitle: A\nlist: [1, *base]\ncopy: *base\n---\n");
  // A second anchor of the same name changes what the alias after it reads.
  expect(moveIn("---\na: &x 1\nb: *x\nc: &x 2\n---\n", "c", "b")).toMatch(/anchor/);
});

test("a text that keeps its last blank lines moves with them, and gains none (S1208 TI review r1)", () => {
  const note = "---\ntitle: A\npoem: |+\n  one\n\n\ncount: 3\n---\n";
  const up = "---\npoem: |+\n  one\n\n\ntitle: A\ncount: 3\n---\n";
  const down = "---\ntitle: A\ncount: 3\npoem: |+\n  one\n\n\n---\n";
  expect(moveIn(note, "poem", "title")).toBe(up);
  expect(moveIn(up, "poem", "count")).toBe(note);
  expect(moveIn(note, "poem", null)).toBe(down);
  expect(moveIn(down, "poem", "count")).toBe(note);
  expect(moveIn(note, "count", "title")).toBe("---\ncount: 3\ntitle: A\npoem: |+\n  one\n\n\n---\n");
  expect(moveIn(note, "title", null)).toBe("---\npoem: |+\n  one\n\n\ncount: 3\ntitle: A\n---\n");
  // The blank line after "b" would become the poem's.
  expect(moveIn("---\npoem: >+\n  one\nb: 1\n\nc: 2\n---\n", "b", null)).toMatch(/“poem” keeps the blank lines/);
  // Without the "+" they belong to nobody and stay.
  expect(moveIn("---\npoem: |\n  one\n\nb: 1\n---\n", "poem", null)).toBe("---\n\nb: 1\npoem: |\n  one\n---\n");
});
