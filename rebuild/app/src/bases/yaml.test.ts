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
