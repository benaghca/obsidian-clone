import { EditorState } from "@codemirror/state";
import { expect, test } from "vitest";
import { frontmatterField } from "./frontmatter";
import { headingLabel, headingPos, headingTarget, headingTargets } from "./headings";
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

// What "Bookmark heading under cursor" saves is a target of `headingTargets`: each has to lead back to its own line.
test.each([
  ["underlined, before a # line of the same text", "Intro.\n\nBudget\n------\n\n## Budget\n", [["Budget", 3], ["Budget", 6]]],
  ["underlined with = and on two lines", "Plan\n===\n\nCosts and\n  income\n---\n", [["Plan", 1], ["Costs and income", 4]]],
  ["not the same line in code, nor a --- under nothing", "```\n# Setup\n```\n\n---\n\n# Setup\n", [["Setup", 7]]],
  ["not the end of the properties", "---\ntitle: x\n---\n\nBody\n---\n", [["Body", 5]]],
  ["indented, and with a # in it", "  ## Inset\n\n## C# notes\n\n## #tagged\n", [["Inset", 1], ["C notes", 3], ["tagged", 5]]],
  ["with a block id, emphasis and a pipe", "Has *id* ^keep\n---\n\n## a | b\n", [["Has *id*", 1], ["a b", 4]]],
] as [string, string, [string, number][]][])("headings and their targets: %s", (_, text, want) => {
  const state = stateOf(text), found = headingTargets(state);
  expect(found.map((h) => [h.target, state.doc.lineAt(h.from).number])).toEqual(want);
  for (const { target, from } of found) if (found.find((h) => h.target === target)!.from === from) expect(headingPos(state, target)).toBe(from);
});
