import { expect, it } from "vitest";
import { addView, writeTop, writeView } from "./write";
import { writeViewSetting } from "./groups";
import { mapping, readYaml } from "./yaml";
import { baseModel } from "./model";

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

// S1208 TD review r3: `#` in the text of a block scalar is no comment, and an edit beside it goes after all of it.
it.each([
  ["|-", "views:\n- type: table\n  name: |-\n    #Inbox\n", "#Inbox", ""],
  ["|- over several lines", "views:\n  - type: table\n    name: |-\n      One\n\n      # two\n      #three\n", "One\n\n# two\n#three", ""],
  [">-", "views:\n- type: table\n  name: >-\n    #a\n    #b\n", "#a #b", ""],
  ["on the dash's line", "views:\n- name: |-\n    #Inbox\n  type: table\n- type: table\n  name: |-\n    #Inbox\n", "#Inbox", ""],
  ["|+, whose blank lines count", "views:\n- type: table\n  name: |+\n    #Inbox\n\n\n", "#Inbox\n\n\n", ""],
  ["with comments after it", "views:\n- type: table\n  name: |- # why\n    #Inbox\n\n  # kept\n# and this\n", "#Inbox", "\n  # kept\n# and this\n"],
  ["with CRLF", "views:\r\n- type: table\r\n  name: |-\r\n    #Inbox\r\n\r\n# kept\r\n", "#Inbox", "\r\n# kept\r\n"],
  ["last in a file without a final newline", "views:\n- type: table\n  name: |-\n    #Inbox", "#Inbox", ""],
])("edits beside a block scalar of # lines: %s", (_, source, name, tail) => {
  const views = (text: string) => readYaml(text).views as Record<string, unknown>[];
  const before = views(source), i = before.length - 1, sort = [{ property: "file.name", direction: "ASC" as const }];
  expect(before[i].name).toBe(name);
  const groupBy = { property: "note.rating", direction: "ASC" };
  const edits: [string, unknown[]][] = [
    [writeView(source, "sort", sort, i), [...before.slice(0, i), { ...before[i], sort }]],
    [writeViewSetting(source, "groupBy", groupBy, i), [...before.slice(0, i), { ...before[i], groupBy }]],
    [addView(source, "Three"), [...before, { type: "table", name: "Three" }]],
  ];
  for (const [out, want] of edits) {
    expect(views(out)).toEqual(want);
    // What was there is there still, byte for byte: the edit is one insertion, before the comments at the end.
    const kept = source.slice(0, source.length - tail.length);
    expect([out.startsWith(kept), out.endsWith(tail)]).toEqual([true, true]);
  }
  // Replaced, the value goes whole.
  const renamed = writeView(source, "name", "New", i);
  expect(views(renamed)).toEqual([...before.slice(0, i), { ...before[i], name: "New" }]);
  expect(renamed.endsWith(tail)).toBe(true);
  expect(renamed.match(/#Inbox|#a|#three/g)?.length ?? 0).toBe(i);
});

it("replaces a top-level block that ends in a block scalar of # lines", () => {
  const source = "properties:\n  note.a:\n    displayName: |-\n      #A\n# kept\nviews:\n- type: table\n  name: One\n";
  expect(readYaml(source).properties).toEqual({ "note.a": { displayName: "#A" } });
  const out = writeTop(source, "properties", { "note.a": { displayName: "B" } });
  expect(out).not.toContain("#A");
  expect(out).toContain("\n# kept\nviews:\n");
  expect(readYaml(out).properties).toEqual({ "note.a": { displayName: "B" } });
});

// S1208 TD review r4: a view's keys are where the one on its dash's line is, however far that is.
it.each([
  ["a block scalar", "views:\n-   name: |-\n      #Inbox\n", "#Inbox", 4],
  ["an indented list", "views:\n  -   name: One\n      type: table\n  - name: Two\n", "One", 6],
  ["CRLF, and a comment under it", "views:\r\n-  name: One\r\n# kept\r\n", "One", 3],
])("edits a view with more space after its dash: %s", (_, source, name, column) => {
  const views = (text: string) => readYaml(text).views as Record<string, unknown>[];
  const before = views(source), eol = source.includes("\r\n") ? "\r\n" : "\n", pad = " ".repeat(column);
  expect(before[0].name).toBe(name);
  const groupBy = { property: "note.rating", direction: "ASC" }, sort = [{ property: "file.name", direction: "ASC" as const }];
  const renamed = writeView(source, "name", "New");
  expect(views(renamed)).toEqual([{ ...before[0], name: "New" }, ...before.slice(1)]);
  expect(renamed.split(eol)[1]).toBe(source.split(eol)[1].slice(0, column) + "name: New");
  for (const [out, change, first] of [
    [writeView(source, "sort", sort), { sort }, "sort:"],
    [writeViewSetting(source, "groupBy", groupBy), { groupBy }, "groupBy:"],
  ] as const) {
    expect(views(out)).toEqual([{ ...before[0], ...change }, ...before.slice(1)]);
    expect(out.split(eol)).toContain(pad + first);
  }
  // On the dash's line, what groups.ts writes is replaced and removed there too.
  const grouped = "views:\n-   groupBy:\n      property: note.a\n      direction: ASC\n    name: One\n";
  expect(writeViewSetting(grouped, "groupBy", groupBy)).toBe(grouped.replace("note.a", "note.rating"));
  expect(views(writeViewSetting(grouped, "groupBy", undefined))).toEqual([{ name: "One" }]);
});

it("takes a comment on a view's dash for no key", () => {
  const source = "views:\n- # name: x\n   type: table\n";
  const out = writeView(source, "name", "New");
  expect(out).toBe(source + "   name: New\n");
  expect(readYaml(out).views).toEqual([{ type: "table", name: "New" }]);
});

// S1208 TD review r5: a key ends at a colon with a space or nothing after it, for the writers as for the reader.
it("leaves keys that begin with an edited key and a colon alone", () => {
  const groupBy = { property: "note.rating", direction: "ASC" }, old = { property: "note.a", direction: "ASC" };
  const source = [
    "views:old: 1", "filters:old: 2", "properties:old: 3", "views:",
    "-   name:legacy: Saved", "    groupBy:legacy: Kept", "    name :x: Too", "    name: Inbox", "    groupBy:", "      property: note.a", "      direction: ASC", "    type: table", "",
  ].join("\n");
  const top = { "views:old": 1, "filters:old": 2, "properties:old": 3 };
  const view = { "name:legacy": "Saved", "groupBy:legacy": "Kept", "name :x": "Too", name: "Inbox", groupBy: old, type: "table" };
  expect(readYaml(source)).toEqual({ ...top, views: [view] });
  const cases: [string, string, object][] = [
    [writeView(source, "name", "New"), source.replace("name: Inbox", "name: New"), { ...view, name: "New" }],
    [writeViewSetting(source, "groupBy", groupBy), source.replace("note.a", "note.rating"), { ...view, groupBy }],
  ];
  for (const [out, want, now] of cases) {
    expect(out).toBe(want);
    expect(readYaml(out)).toEqual({ ...top, views: [now] });
  }
  // Without the key itself, it is added beside them.
  const bare = "views:\n- name:legacy: Saved\n  groupBy:legacy: Kept\n";
  expect(writeView(bare, "name", "New")).toBe(bare + "  name: New\n");
  expect(writeViewSetting(bare, "groupBy", groupBy)).toBe(bare + "  groupBy:\n    property: note.rating\n    direction: ASC\n");
  // At the top level too.
  expect(readYaml(writeTop(source, "properties", { "note.a": { displayName: "A" } }))).toEqual({ ...top, properties: { "note.a": { displayName: "A" } }, views: [view] });
  expect(readYaml(writeTop(source, "filters", "a == 1"))).toEqual({ ...top, filters: "a == 1", views: [view] });
  expect(readYaml(addView(source, "Two"))).toEqual({ ...top, views: [view, { type: "table", name: "Two" }] });
});

it("finds a key however it is quoted, and the views under a byte order mark", () => {
  const source = `\uFEFFviews:\n- "name" : One\n  'type': table\n`;
  expect(writeView(source, "name", "New")).toBe("\uFEFFviews:\n- name: New\n  'type': table\n");
  expect(readYaml(addView(source, "Two")).views).toHaveLength(2);
  for (const out of [addView("\uFEFFviews: []\n", "Two"), writeView("\uFEFFviews: []\n", "limit", 5)]) {
    expect(out.lastIndexOf("\uFEFF")).toBe(0);
    expect(readYaml(out).views).toBeTruthy();
  }
});

// S1208 TD review r6: what the comment on `views:` says is no value.
it.each([
  ["at the key's own indentation", "views: # default: []\n- type: cards\n  name: Inbox\n# end\n", 2],
  ["two spaces in", "views: # default: []\n  - type: cards\n    name: Inbox\n# end\n", 4],
  ["with CRLF", "views:   # was views: []\r\n- type: cards\r\n  name: Inbox\r\n# end\r\n", 2],
])("a comment ending in `: []` does not empty the views, %s", (_, source, column) => {
  const views = (text: string) => readYaml(text).views, eol = source.includes("\r\n") ? "\r\n" : "\n", pad = " ".repeat(column);
  const view = { type: "cards", name: "Inbox" }, groupBy = { property: "note.a", direction: "ASC" };
  const end = `# end${eol}`, body = source.slice(0, -end.length);
  const renamed = writeView(source, "name", "New");
  expect(renamed).toBe(source.replace("Inbox", "New"));
  expect(views(renamed)).toEqual([{ ...view, name: "New" }]);
  const grouped = writeViewSetting(source, "groupBy", groupBy), added = addView(source, "Two");
  expect(grouped).toBe(`${body}${pad}groupBy:${eol}${pad}  property: note.a${eol}${pad}  direction: ASC${eol}${end}`);
  expect(added).toBe(`${body}${pad.slice(2)}- type: table${eol}${pad}name: Two${eol}${end}`);
  expect(views(grouped)).toEqual([{ ...view, groupBy }]);
  expect(views(added)).toEqual([view, { type: "table", name: "Two" }]);
});

// S1208 TD review r9: it was written beside the first view's "type: table", and a key twice is no base.
it("a layout chosen first is the first view's only type, however the empty views are written", () => {
  const cases = [["views: []", "views:"], ["views: [ ] # mine", "views: # mine"], ["views: null  # none: []", "views:  # none: []"], ["views: ~", "views:"], ["", "views:"]];
  for (const eol of ["\n", "\r\n"]) for (const [line, header] of cases) {
    const top = `# top${eol}a: 1 # one${eol}`, end = line && `# end${eol}`;
    for (const type of ["cards", "list", "table"]) {
      const out = writeView(top + (line && line + eol) + end, "type", type);
      expect(out).toBe(`${top}${header}${eol}  - type: ${type}${eol}    name: View${eol}${end}`);
      expect(readYaml(out)).toEqual({ a: 1, views: [{ type, name: "View" }] });
      // The next change is to that view.
      expect(readYaml(writeView(out, "name", "Mine")).views).toEqual([{ type, name: "Mine" }]);
    }
    expect(readYaml(writeView(top + (line && line + eol) + end, "name", "Mine")).views).toEqual([{ type: "table", name: "Mine" }]);
  }
});

// S1208 TD review r14: a comment less deep than the text, but deeper than the key, ends the value.
it("a comment ends a value of several lines where it is less deep than its text", () => {
  // The header, its lines, and the name they give. "@" is the comment that is kept.
  const cases: [string, string[], string][] = [
    ["|-", ["      Inbox", "    @"], "Inbox"], ["|4-", ["      Inbox", "    @"], "Inbox"], ["|-4", ["        Inbox", "     @"], "  Inbox"],
    [">-", ["      In", "      box", "   @"], "In box"], [">4-", ["      In", "", "      box", "   @"], "In\nbox"],
    // As deep as the text, or the first line under an open width, it is text.
    ["|-", ["      Inbox", "      # data", "    @"], "Inbox\n# data"], ["|-", ["    # data", "   @"], "# data"], ["|2-", ["    Inbox", "      # data", "   @"], "Inbox\n  # data"],
    // Blank lines before and after it, and a header with a comment of its own.
    ["|- # own", ["", "      Inbox", "", "    @", "", "      # deeper, after it"], "\nInbox"], ["|", ["      Inbox", " ", "    @"], "Inbox\n"], ["|+", ["      Inbox", "", "    @"], "Inbox\n\n"],
    // No text at all.
    ["|4-", ["    @"], ""], ["|4+", ["", "    @"], "\n"],
  ];
  for (const eol of ["\n", "\r\n"]) for (const first of [false, true]) for (const [header, rows, name] of cases) {
    const lines = (own: string[]) => ["views:", ...(first ? [`- ${own[0].slice(2)}`, ...own.slice(1), "  type: table"] : ["- type: table", ...own]), "  order: [file.name]", ""].join(eol).replace("@", "# Keep");
    const source = lines([`  name: ${header}`, ...rows]), what = JSON.stringify(source), view = { type: "table", name, order: ["file.name"] };
    expect(readYaml(source), what).toEqual({ views: [view] });
    // What is not the value's stays; under a "+" the blank lines before the comment are the value's.
    const at = rows.findIndex((r) => r.includes("@")), blank = rows[at - 1]?.trim() === "" && !header.includes("+") ? at - 1 : at;
    const renamed = writeView(source, "name", "New");
    expect(renamed, what).toBe(lines(["  name: New", ...rows.slice(blank)]));
    expect(readYaml(renamed), what).toEqual({ views: [{ ...view, name: "New" }] });
    // Another change leaves the value and the comment.
    expect(readYaml(writeView(source, "limit", 5)), what).toEqual({ views: [{ ...view, limit: 5 }] });
    expect(writeView(source, "limit", 5).startsWith(source), what).toBe(true);
  }
  // Less deep, and no comment.
  expect(() => readYaml("a:\n  b: |\n      x\n    y\n")).toThrow("Unexpected indentation at line 4");
  expect(() => readYaml("a:\n  b: |\n      x\n    # c\n      y\n")).toThrow("Unexpected indentation at line 5");
});

it("folds and keeps lines, white space and tabs in a value of several lines as YAML does", () => {
  const read = (header: string, ...rows: string[]) => readYaml(`a: ${header}\n${rows.join("\n")}\nb: 1\n`).a;
  // The YAML 1.2 specification's example 8.10.
  const bullets = ["", "  folded", "  line", "", "  next", "  line", "    * bullet", "", "    * list", "    * lines", "", "  last", "  line", "", "# Comment"];
  expect(read(">", ...bullets)).toBe("\nfolded line\nnext line\n  * bullet\n\n  * list\n  * lines\n\nlast line\n");
  expect(read("|", ...bullets)).toBe("\nfolded\nline\n\nnext\nline\n  * bullet\n\n  * list\n  * lines\n\nlast\nline\n");
  expect(read(">-", "  a", "", "", "  b")).toBe("a\n\nb");
  // White space past the text's column is text, up to it a blank line; a tab is no indentation.
  expect(read("|-", "  a", "    ", "  b", "  ", " ")).toBe("a\n  \nb");
  expect(read("|", "  a", "    ")).toBe("a\n  \n");
  expect(read("|-", "  \ta", "  b")).toBe("\ta\nb");
  expect(read("|", "")).toBe("");
});

// S1208 TD review r15: with only white space on the first line, the comment under it gave the text's column.
it("a nonbreaking space or a tab alone begins a value of several lines", () => {
  for (const eol of ["\n", "\r\n"]) for (const space of ["\u00a0", "\t"]) for (const [header, rows, name] of [
    ["|-", [`      ${space}`], space], [">-", [`      ${space}`], space], ["|", ["", `      ${space}`, ""], `\n${space}\n`], [">", ["", `      ${space}`, ""], `\n${space}\n`], ["|4-", [`      ${space}`], space],
    ["|-", [`      ${space}`, "      a"], `${space}\na`], [">-", [`      ${space}`, "      a"], space === "\t" ? "\t\na" : "\u00a0 a"],
  ] as const) {
    const file = (...own: string[]) => ["views:", "- type: table", ...own, "  order: [file.name]", ""].join(eol), what = JSON.stringify([header, rows]);
    const source = file(`  name: ${header}`, ...rows, "    # Keep"), view = { type: "table", name, order: ["file.name"] };
    expect(readYaml(source), what).toEqual({ views: [view] });
    const renamed = writeView(source, "name", "New");
    expect(renamed, what).toBe(file("  name: New", ...(rows.at(-1) ? [] : [""]), "    # Keep"));
    expect(readYaml(renamed), what).toEqual({ views: [{ ...view, name: "New" }] });
  }
});

// S1208 TD review r11: a new block was written before the `---` or after the `...`.
it("a new top-level block stays inside the file's document", () => {
  const groupBy = { property: "note.a", direction: "ASC" }, keep = ["views:", "- type: table", "  name: Keep"];
  const filters = ["filters:", "  and:", "    - a == 1"], properties = ["properties:", "  note.a:", "    displayName: A"];
  const grouped = ["    groupBy:", "      property: note.a", "      direction: ASC"], view = (type: string) => ["views:", `  - type: ${type}`, "    name: View"];
  const writes: [string, (source: string) => string, string[], string[]][] = [
    // What is written: into a document with a view, and into one without.
    ["a filter", (s) => writeTop(s, "filters", { and: ["a == 1"] }), [...filters, "@", ...keep], [...filters, "@", "formulas: {}"]],
    ["properties", (s) => writeTop(s, "properties", { "note.a": { displayName: "A" } }), ["@", ...properties, ...keep], ["@", "formulas: {}", ...properties]],
    ["a layout", (s) => writeView(s, "type", "cards"), ["@", "views:", "- type: cards", "  name: Keep"], ["@", "formulas: {}", ...view("cards")]],
    ["a limit", (s) => writeView(s, "limit", 5), ["@", ...keep, "  limit: 5"], ["@", "formulas: {}", ...view("table"), "    limit: 5"]],
    ["a grouping", (s) => writeViewSetting(s, "groupBy", groupBy), ["@", ...keep, ...grouped.map((l) => l.slice(2))], ["@", "formulas: {}", ...view("table"), ...grouped]],
    ["a view", (s) => addView(s, "Two"), ["@", ...keep, "- type: table", "  name: Two"], ["@", "formulas: {}", ...view("table"), "  - type: table", "    name: Two"]],
  ];
  const wraps = [[["---"], ["..."]], [["# top", "--- # start"], ["... # end", "# after", ""]], [["\uFEFF---"], ["..."]], [["---"], []], [[], ["..."]]];
  for (const eol of ["\n", "\r\n"]) for (const [head, tail] of wraps) for (const [name, write, withView, without] of writes) for (const [body, want] of [[["@", ...keep], withView], [["@", "formulas: {}"], without]]) {
    // `@` is a comment in the document; with no `---`, a filter goes before it as before.
    const file = (rows: string[]) => [...head, ...rows.map((l) => l.replace("@", "# in")), ...tail].map((l) => l + eol).join("");
    const out = write(file(body));
    expect(out, name).toBe(file(want));
    expect(readYaml(out), name).toEqual(readYaml(want.filter((l) => l !== "@").join("\n")));
  }
  expect(writeView("---", "type", "cards")).toBe("---\nviews:\n  - type: cards\n    name: View\n");
  expect(writeTop("---", "filters", "a")).toBe("---\nfilters: a\n");
  expect(writeTop("\uFEFFviews: []\n", "filters", "a")).toBe("\uFEFFfilters: a\nviews: []\n");
});

it("reads one document, and refuses text outside it", () => {
  for (const source of ["---\na: 1\n...\n", "\uFEFF# x\n\n--- # y\na: 1\n... # z\n# after\n\n...\n", "a: 1\r\n...\r\n", "---\na: 1"]) expect(readYaml(source)).toEqual({ a: 1 });
  expect(readYaml("---\n...\n")).toEqual({});
  // In a text of several lines they are text.
  expect(readYaml("a: |\n  ---\n  ...\nb: '---'\n")).toEqual({ a: "---\n...\n", b: "---" });
  for (const source of ["filters: a\n---\nviews: []\n", "---\na: 1\n---\n", "---\n---\na: 1\n", "a: |\n  x\n---\nb: 1\n"]) expect(() => readYaml(source), source).toThrow("A second YAML document starts at line");
  for (const source of ["---\nformulas: {}\n...\nviews: []\n", "a: 1\n...\n---\nb: 1\n", "...\na: 1\n"]) expect(() => readYaml(source), source).toThrow("Text after the end of the YAML document at line");
  for (const source of ["--- a: 1\n", "a: 1\n... b: 1\n"]) expect(() => readYaml(source), source).toThrow("beside a document marker");
});

// S1208 TD review r10: the key went under `- {}`, which holds none, and the base no longer opened.
it("a view that is an empty mapping or null is opened up for its first key", () => {
  const groupBy = { property: "note.a", direction: "ASC" }, keep = { type: "table", name: "Keep" };
  for (const eol of ["\n", "\r\n"]) for (const pad of ["", "  "]) for (const [item, dash] of [["- {} # mine", "- # mine"], ["- {}", "-"], ["-   { }  # a: {}", "-  # a: {}"], ["- null # none", "- # none"], ["- ~", "-"]]) {
    const kept = `${pad}- type: table # its own${eol}${pad}  name: Keep${eol}# end${eol}`, column = pad + " ".repeat(/^-\s+/.exec(item)![0].length);
    for (const first of [true, false]) {
      const [before, after] = first ? ["", `${pad}# next${eol}${kept}`] : [kept.replace(`# end${eol}`, ""), ""], index = first ? 0 : 1;
      const source = `# top${eol}views:${eol}${before}${pad}${item}${eol}${after}`, start = `# top${eol}views:${eol}${before}${pad}${dash}${eol}${column}`;
      const views = (text: string) => readYaml(text).views, both = (view: object) => first ? [view, keep] : [keep, view];
      const typed = writeView(source, "type", "cards", index), grouped = writeViewSetting(source, "groupBy", groupBy, index);
      expect(typed).toBe(`${start}type: cards${eol}${after}`);
      expect(views(typed)).toEqual(both({ type: "cards" }));
      expect(grouped).toBe(`${start}groupBy:${eol}${column}  property: note.a${eol}${column}  direction: ASC${eol}${after}`);
      expect(views(grouped)).toEqual(both({ groupBy }));
      // The next changes go to that view too; a change to the other one, and taking away what isn't there, leave the item.
      expect(views(writeViewSetting(writeView(typed, "name", "Mine", index), "groupBy", groupBy, index))).toEqual(both({ type: "cards", name: "Mine", groupBy }));
      expect(writeView(source, "name", "New", 1 - index)).toBe(source.replace("Keep", "New"));
      expect(writeView(source, "limit", undefined, index)).toBe(source);
    }
  }
  // At the end of a file without a last line break.
  expect(writeView("views:\n- {}", "type", "cards")).toBe("views:\n-\n  type: cards\n");
});

it("fills views that are empty, however that is written, and keeps the comment there", () => {
  for (const [value, comment] of [["[]", " # mine: []"], ["[ ]", ""], ["null", "  # none yet"], ["~", ""]]) {
    const source = `a: 1\nviews: ${value}${comment}\n# end\n`, table = { type: "table", name: "View" };
    const outs = [writeView(source, "limit", 5), writeViewSetting(source, "groupBy", { property: "note.a" }), addView(source, "Two")];
    for (const out of outs) {
      expect(out.startsWith(`a: 1\nviews:${comment}\n  - `)).toBe(true);
      expect(out.endsWith("\n# end\n")).toBe(true);
    }
    expect(outs.map((out) => readYaml(out).views)).toEqual([[{ ...table, limit: 5 }], [{ ...table, groupBy: { property: "note.a" } }], [table, { type: "table", name: "Two" }]]);
  }
});

it.each(["The '90s", "Hits, '90s", "Mid-'90s"])("keeps comments out of %s during a sibling rename", era => {
  const views = "views:\n- type: table\n  order: [note.status, note.era, note.rank]\n";
  const source = `properties:
  note.status:
    displayName: |-
      Status
  note.era:
    displayName: ${era} # Bob's shelf
  note.rank:
    displayName: 'Rank # one'
` + views;
  const props = mapping(baseModel(source).root.properties);
  const output = writeTop(source, "properties", { ...props, "note.status": { displayName: "State" } });
  expect(output).toBe(`properties:
  note.status:
    displayName: State
  note.era:
    displayName: ${era}
  note.rank:
    displayName: "Rank # one"
` + views);
  const reopened = baseModel(output);
  expect(["note.status", "note.era", "note.rank"].map(key => reopened.label(key))).toEqual(["State", era, "Rank # one"]);
});
