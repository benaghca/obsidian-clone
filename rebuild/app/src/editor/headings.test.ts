import { EditorState } from "@codemirror/state";
import { expect, test } from "vitest";
import { embedPart } from "./embeds";
import { frontmatterField } from "./frontmatter";
import { isBlockTarget, headingLabel, headingPos, headingsIn, headingTarget, targetOf } from "./headings";
import { markdownSyntax } from "./syntax";

const stateOf = (doc: string) => EditorState.create({ doc, extensions: [markdownSyntax, frontmatterField] });

test("heading lookup is case-insensitive and skips the marker", () => {
  const state = stateOf("intro\n## Section 2\nbody\n# Title #\n"), { doc } = state;
  expect(headingPos(state, "section 2")).toBe(doc.line(2).from);
  expect(headingPos(state, "Title")).toBe(doc.line(4).from);
  expect(headingPos(state, "missing")).toBeNull();
  expect(headingPos(state, "  ")).toBeNull();
});

test("nested heading paths use the last segment; #^id finds the block's line", () => {
  const state = stateOf("# Top\ntext ^abc\n### Deep one\n- item ^Item-2 \n"), { doc } = state;
  expect(headingPos(state, "Top#Deep one")).toBe(doc.line(3).from);
  expect(headingPos(state, "^abc")).toBe(doc.line(2).from);
  expect(headingPos(state, "Top#^item-2")).toBe(doc.line(4).from);
  expect(headingPos(state, "^nope")).toBeNull();
  expect(headingPos(state, "^")).toBeNull();
});

test("block ids skip code fences and blank lines, and a first-line id resolves", () => {
  const fenced = stateOf("```\ncode ^abc\n```\npara ^abc\n");
  expect(headingPos(fenced, "^abc")).toBe(fenced.doc.line(4).from);
  expect(headingPos(stateOf("```\nonly ^abc\n```\n"), "^abc")).toBeNull();
  expect(headingPos(stateOf("^abc\n\npara\n"), "^abc")).toBe(0);
  expect(headingPos(stateOf("para\n\n\n^abc\n"), "^abc")).toBe(0);
  expect(headingPos(stateOf("\n^abc\n"), "^abc")).toBeNull();
  const tilde = stateOf("~~~\n^abc\n```\npara ^abc\n~~~\nout ^abc\n");
  expect(headingPos(tilde, "^abc")).toBe(tilde.doc.line(6).from);
  const two = "```\none\n```\n```\ntwo\n```\n\n^abc\n";
  expect(headingPos(stateOf(two), "^abc")).toBe(two.lastIndexOf("```\ntwo"));
  const longer = "before\n```\ncode\n````\n\n^abc\n";
  expect(headingPos(stateOf(longer), "^abc")).toBe(longer.indexOf("```\ncode"));
  const indented = "```\n    ```\ncode\n```\n\n^abc\n";
  expect(headingPos(stateOf(indented), "^abc")).toBe(0);
  const info = "```\n```foo`bar\ncode\n```\n\n^abc\n";
  expect(headingPos(stateOf(info), "^abc")).toBe(0);
});

test("heading targets omit block IDs and normalize pipes like Obsidian", () => {
  const state = stateOf("Intro.\n\n# Has id ^keep\n\n# Pipe | split\n"), { doc } = state;
  expect(headingLabel(doc.line(3).text)).toBe("Has id");
  expect(headingPos(state, "Has id")).toBe(doc.line(3).from);
  expect(headingTarget("Pipe | split")).toBe("Pipe split");
  expect(headingPos(state, "Pipe split")).toBe(doc.line(5).from);
  expect(headingPos(state, "Pipe | split")).toBe(doc.line(5).from);
});

// Each heading of a note, by its line, and the target "Bookmark heading under cursor" saves for it, which has to lead back there.
test.each([
  ["underlined, before a # line of the same text", "Intro.\n\nBudget\n------\n\n## Budget\n", [[3, "Budget"], [6, null]]],
  ["underlined with = and on two lines", "Plan\n===\n\nCosts and\n  income\n---\n", [[1, "Plan"], [4, "Costs and income"]]],
  ["not the same line in code, nor a --- under nothing", "```\n# Setup\n```\n\n---\n\n# Setup\n", [[7, "Setup"]]],
  ["not the end of the properties", "---\ntitle: x\n---\n\nBody\n---\n", [[5, "Body"]]],
  ["indented, and with a # in it", "  ## Inset\n\n## C# notes\n\n## #tagged\n", [[1, "Inset"], [3, "C notes"], [5, "tagged"]]],
  ["with a block id, emphasis and a pipe", "Has *id* ^keep\n---\n\n## a | b\n", [[1, "Has *id*"], [4, "a b"]]],
  ["alike but for a #", "## C# notes\n\n## C notes\n", [[1, "C# notes"], [3, "C notes"]]],
  ["alike but for a #, the other way round", "## C notes\n\n## C# notes\n", [[1, "C notes"], [3, "C# notes"]]],
  ["alike but for a #, the later one underlined", "## C# notes\n\nC notes\n---\n", [[1, "C# notes"], [3, "C notes"]]],
  ["alike but for a # at the start", "## #tagged\n\n## tagged\n\n#1 aim\n---\n\n## 1 aim\n", [[1, null], [3, "tagged"], [5, null], [8, "1 aim"]]],
  ["with a # and no target of its own", "## C# notes\n\n## C notes\n\n## Notes\n", [[1, null], [3, "C notes"], [5, "Notes"]]],
  ["beginning with a ^", "Intro.\n\n^start pattern\n---\n\n## ^two\n\n^my_id\n---\n", [[3, "start pattern"], [6, "two"], [8, "my_id"]]],
  ["beginning with a ^, beside the same without", "^start pattern\n---\n\n## start pattern\n", [[1, "^start pattern"], [4, "start pattern"]]],
  ["that reads as a block's id, beside the same without", "Intro.\n\n^abc\n---\n\n## abc\n", [[3, null], [6, "abc"]]],
  ["the same on the first line, with a block of that id", "^abc\n---\n\nHERE\n\n## abc\n\nReal block. ^abc\n", [[1, null], [6, "abc"]]],
  ["the same after #s", "## ^abc\n\n## abc\n", [[1, null], [3, "abc"]]],
  ["on the first line, that reads as an id no other heading has", "^abc\n---\n\nReal block. ^abc\n", [[1, "abc"]]],
] as [string, string, [number, string | null][]][])("a heading's target leads back to it: %s", (_, text, want) => {
  const state = stateOf(text), headings = headingsIn(state);
  expect(headings.map((h) => [state.doc.lineAt(h.from).number, targetOf(state, h)])).toEqual(want);
  for (const h of headings) { const target = targetOf(state, h); if (target) expect(headingPos(state, target)).toBe(h.from); }
});

test("a # or ^ in a heading's text is left out of the target only when no heading has it so", () => {
  const line = (text: string, target: string) => { const state = stateOf(text), pos = headingPos(state, target); return pos === null ? null : state.doc.lineAt(pos).number; };
  for (const [text, exact, other] of [["## C# notes\n\n## C notes\n", 3, 1], ["## C notes\n\n## C# notes\n", 1, 3], ["## C# notes\n\nC notes\n---\n", 3, 1]] as const) {
    expect(line(text, "C notes")).toBe(exact);
    expect(line(text, "C# notes")).toBe(other);
    expect(line(text, "Top#C notes")).toBe(exact);
  }
  expect(line("## Top\n\n## C# notes\n", "C notes")).toBe(3);
  expect(line("## Notes\n\n## C# notes\n", "C# notes")).toBe(1); // "Notes" under "C", as it always was
});

test("only an id is a block's: a heading may start with a ^", () => {
  const state = stateOf("Intro.\n\n^start pattern\n---\n\nText ^abc\n\nMore ^my_id\n"), { doc } = state;
  expect(["^abc", "A#^abc", "^start pattern", "Start"].map(isBlockTarget)).toEqual([true, true, false, false]);
  expect(headingPos(state, "^start pattern")).toBe(doc.line(3).from);
  expect(headingPos(state, "^abc")).toBe(doc.line(6).from);
  expect(headingPos(state, "^my_id")).toBe(doc.line(8).from);
  expect(headingPos(state, "^nope at all")).toBeNull();
});

test.each([
  ["a heading on the first line", "^abc\n---\n\nHERE\n\n## abc\n\nReal block. ^abc\n", 8],
  ["a heading further down", "Intro.\n\n^abc\n---\n\nReal block. ^abc\n", 6],
  ["a # heading", "## ^abc\n\nReal block. ^abc\n", 3],
  ["the first line of a heading of two", "^abc\nmore\n---\n\nReal block. ^abc\n", 5],
  ["the end of a line in a heading of two", "One ^abc\ntwo\n===\n\nReal block. ^abc\n", 5],
  ["a heading, the id written in another case", "^abc\n---\n\nHERE\n\n## abc\n\nReal block. ^AbC\n", 8],
  ["a heading, the id alone and in another case", "^abc\n---\n\nHERE\n\nReal block.\n\n^AbC\n", 6],
  ["a heading in another case itself", "^ABC\n---\n\nReal block. ^aBc\n", 4],
  ["a heading, before an id on a line of its own", "^abc\n---\n\nReal block.\n\n^abc\n", 4],
])("a block's id is not looked for in a heading's text: %s", (_, text, line) => {
  const state = stateOf(text);
  expect(state.doc.lineAt(headingPos(state, "^abc")!).number).toBe(line);
});

test("the id at the end of a heading is its own, and one on the first line is an id", () => {
  for (const text of ["## Title ^abc\n", "Title ^abc\n---\n", "Title\n^abc\n---\n", "Title ^abc\n\nLater. ^abc\n", "^abc\n\nLater. ^abc\n", "^abc\n---\n"]) expect(headingPos(stateOf(text), "^abc")).toBe(0);
  expect(headingPos(stateOf("Intro.\n\n## Title ^my_id\n"), "^my_id")).toBe(8);
});

test("of ids alike but for their case, the one written as the target is meant", () => {
  const state = stateOf("One. ^ABC\n\nTwo. ^abc\n\nThree.\n\n^Abc\n");
  expect(["^ABC", "^abc", "^Abc", "^aBC"].map((id) => state.doc.lineAt(headingPos(state, id)!).number)).toEqual([1, 3, 5, 1]);
});

const LITERAL = "---\ndescription: |\n  Intro\n  ---\n  See ^abc\n\n---\n";
test("an indented opener stays in the Markdown paragraph for links and embeds", () => {
  const text = " ---\ndescription: See ^abc\n\n---\nReal block. ^AbC\n";
  const state = stateOf(text);
  expect(state.doc.lineAt(headingPos(state, "^abc")!).number).toBe(2);
  expect(embedPart(text, "^abc")).toEqual({ line: 0, text: " ---\ndescription: See" });
});

const PROPERTY = "---\ndescription: See ^abc\n---\n", COLLISION = "^abc\n---\n\nHERE\n\n## abc\n\nReal block.";
test.each([
  ["an indented rule in a literal, inline id", LITERAL + "Real block. ^AbC\n", "^abc", 8],
  ["an indented rule in a literal, standalone id", LITERAL + "Real block.\n\n^AbC\n", "^abc", 8],
  ["an id in a property", `${PROPERTY}${COLLISION} ^AbC\n`, "^abc", 11],
  ["an id in a property, the block's alone", `${PROPERTY}${COLLISION}\n\n^AbC\n`, "^abc", 11],
  ["an id alone in a property", "---\nnote: |\n  ^abc\n---\nReal block. ^abc\n", "^abc", 5],
  ["an id in a property only", `${PROPERTY}\nText.\n`, "^abc", null],
  ["an id alone on the first line below the properties", "---\na: b\n---\n^abc\n\nText.\n", "^abc", 4],
  ["an id alone below the properties and a blank line", "---\na: b\n---\n\n^abc\n", "^abc", null],
  ["properties and no text", "---\na: ^abc\n---", "^abc", null],
  ["a code fence in a property, a block", "---\nnote: |\n  ```\n---\n# Head\n\nReal block. ^abc\n", "^abc", 7],
  ["a code fence in a property, a heading", "---\nnote: |\n  ```\n---\n# Head\n\nReal block. ^abc\n", "Head", 5],
  ["a formula in a property, a heading", "---\nnote: |\n  $$\n---\n\nText.\n\nHead\n---\n", "Head", 8],
  ["HTML in a property, a heading that reads as an id", "---\nnote: |\n  <!-- x\n---\n^abc\n---\n\nReal block. ^abc\n", "^abc", 8],
  ["an id alone and indented", "Real block.\n\n  ^AbC\n", "^abc", 1],
  ["an id alone and indented on the first line", "  ^abc\n\nText.\n", "^abc", 1],
  ["an id alone, its block right below a heading", "## Title\nReal block.\n\n^abc\n", "^abc", 2],
] as [string, string, string, number | null][])("a link goes to the line where its embed starts: %s", (_, text, target, line) => {
  const state = stateOf(text), pos = headingPos(state, target), part = embedPart(text, target);
  expect([pos === null ? null : state.doc.lineAt(pos).number, part && part.line + 1]).toEqual([line, line]);
  if (text.includes("Real block.") && target === "^abc") expect(part!.text).toBe("Real block.");
});

test("a heading below properties that hold a code fence is bookmarked like any other", () => {
  const state = stateOf("---\nnote: |\n  ```\n---\n# Head\n\n## ^abc\n\nText. ^abc\n");
  expect(headingsIn(state).map((h) => [state.doc.lineAt(h.from).number, targetOf(state, h)])).toEqual([[5, "Head"], [7, "abc"]]);
});
