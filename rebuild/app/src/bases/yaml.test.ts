import { expect, it } from "vitest";
import { addView, writeView } from "./write";
import { writeViewSetting } from "./groups";
import { readYaml } from "./yaml";

// S1208 TD: .base files Obsidian writes or reads that Grove refused to open.
it("reads a formula of several lines, as Obsidian writes it", () => {
  const source = 'formulas:\n  state: |-\n    if(done,\n      "yes",  # not a comment\n      "no")\n  next: 1\n';
  expect(readYaml(source)).toEqual({ formulas: { state: 'if(done,\n  "yes",  # not a comment\n  "no")', next: 1 } });
});

it.each([
  ["|", "a: |\n  x\n  y\n\nb: 1\n", "x\ny\n"],
  ["|+", "a: |+\n  x\n\nb: 1\n", "x\n\n"],
  [">", "a: >\n  x\n  y\n\n  z\nb: 1\n", "x y\nz\n"],
  [">-", "a: >-\n  x\n  y\nb: 1\n", "x y"],
  ["|2-", "a: |2-\n    x\n  y\nb: 1\n", "  x\ny"],
])("reads a block scalar %s", (_, source, text) => {
  expect(readYaml(source)).toEqual({ a: text, b: 1 });
});

it("takes an unpaired quote inside a plain value as a letter", () => {
  expect(readYaml("views:\n  - type: table\n    name: The '90s # shelf\n")).toEqual({ views: [{ type: "table", name: "The '90s" }] });
});

const flat = "views:\n- type: table\n  name: One\n  order:\n  - file.name\n  - note.rating\n  limit: 3\n- type: cards\n  name: Two\nproperties:\n  note.rating:\n    displayName: Stars\n";
it("reads lists at their key's own indentation", () => {
  expect(readYaml(flat)).toEqual({
    views: [{ type: "table", name: "One", order: ["file.name", "note.rating"], limit: 3 }, { type: "cards", name: "Two" }],
    properties: { "note.rating": { displayName: "Stars" } },
  });
});

it("writes into such a file without losing the rest of it", () => {
  const views = (source: string) => readYaml(source).views as Record<string, unknown>[];
  const order = writeView(flat, "order", ["file.name"], 0);
  expect(views(order)[0]).toEqual({ type: "table", name: "One", order: ["file.name"], limit: 3 });
  const grouped = writeViewSetting(flat, "groupBy", { property: "note.rating", direction: "ASC" }, 1);
  expect(views(grouped)[1]).toEqual({ type: "cards", name: "Two", groupBy: { property: "note.rating", direction: "ASC" } });
  const added = addView(flat, "Three");
  expect(views(added).map((v) => v.name)).toEqual(["One", "Two", "Three"]);
  for (const out of [order, grouped, added]) expect(readYaml(out).properties).toEqual({ "note.rating": { displayName: "Stars" } });
});

// S1208 TD review r1: a dash may stand alone on its line, and its keys at any column under it.
it.each([
  ["", "views:\n  -\n    type: table\n    name: One\n  - type: cards\n    name: Two\n"],
  [" at the key's own indentation, with a comment", "views:\n- # first\n    type: table\n    name: One\n-\n  type: cards\n  name: Two\n"],
  [" last in the file", "views:\n  - type: table\n    name: One\n  -\n    type: cards\n    name: Two"],
  [" with CRLF", "views:\r\n  -\r\n    type: table\r\n    name: One\r\n  -\r\n    type: cards\r\n    name: Two\r\n"],
])("edits the right view under a bare dash%s", (_, source) => {
  const views = (text: string) => readYaml(text).views as Record<string, unknown>[];
  const both = [{ type: "table", name: "One" }, { type: "cards", name: "Two" }];
  expect(views(source)).toEqual(both);
  const groupBy = { property: "note.rating", direction: "ASC" };
  for (const i of [0, 1]) {
    const other = both[1 - i];
    for (const [out, change] of [
      [writeView(source, "name", "New", i), { name: "New" }],
      [writeView(source, "order", ["file.name"], i), { order: ["file.name"] }],
      [writeViewSetting(source, "groupBy", groupBy, i), { groupBy }],
    ] as const) {
      expect(views(out)[i]).toEqual({ ...both[i], ...change });
      expect(views(out)[1 - i]).toEqual(other);
      expect(views(out)).toHaveLength(2);
    }
  }
  expect(views(addView(source, "Three"))).toEqual([...both, { type: "table", name: "Three" }]);
});
