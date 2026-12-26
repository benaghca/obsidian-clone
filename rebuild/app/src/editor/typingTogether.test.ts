// S1208 TE and TG both changed typing in lists and code fences: TE the lines Shift+Enter begins, TG formulas
// and code under an item. These are the places where the two meet, typed through the note's own handlers.
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, type TransactionSpec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { expect, test } from "vitest";
import { createNoteState } from "./editor";
import type { EditorHost } from "./host";

/** Types into `doc` ("|" is a caret): "\n" is Enter, "⇧" is Shift+Enter. */
function keys(doc: string, typed: string): string {
  const parts = doc.split("|"), carets: number[] = [];
  let at = 0;
  for (const part of parts.slice(0, -1)) carets.push((at += part.length));
  let state = createNoteState({ doc: parts.join(""), host: {} as EditorHost, selection: EditorSelection.create(carets.map((c) => EditorSelection.cursor(c))) });
  const view = { get state() { return state; }, composing: false, viewport: { from: 0, to: 0 }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
  for (const c of typed) {
    ensureSyntaxTree(state, state.doc.length, 1000);
    if (c === "\n" || c === "⇧") state.facet(keymap).flat().some((b) => b.key === "Enter" && !!(c === "⇧" ? b.shift : b.run)?.(view));
    else {
      const { from, to } = state.selection.main, insert = () => state.update(state.replaceSelection(c));
      if (!state.facet(EditorView.inputHandler).some((h) => h(view, from, to, c, insert))) state = insert().state;
    }
  }
  let out = state.doc.toString();
  for (const r of [...state.selection.ranges].reverse()) out = `${out.slice(0, r.head)}|${out.slice(r.head)}`;
  return out;
}

test.each([
  ["under a line of text", "|", "Example:\n```js\nlet a", "Example:\n```js\nlet a|\n```"],
  ["on a list item's second line", "|", "- x⇧```js\nlet a", "- x\n  ```js\n  let a|\n  ```"],
  ["after text on the line", "|", "a ```", "a ```|"],
  ["at several carets", "- a\n  |\n- b\n  |", "```", "- a\n  ```|\n- b\n  ```|"],
])("a code fence typed %s has no stray backtick", (_, doc, typed, after) => expect(keys(doc, typed)).toBe(after));

test.each([
  ["an open", "- x\n  $$\n  a|", "- x\n  $$\n  a\n  b|"],
  ["a closed", "- x\n  $$\n  a|\n  $$", "- x\n  $$\n  a\n  b|\n  $$"],
])("Enter in %s formula under a list item stays in the formula", (_, doc, after) => {
  expect(keys(doc, "\nb")).toBe(after);
  expect(keys(doc, "⇧b")).toBe(after);
});

test("a formula begun with Shift+Enter in a list stays in its item", () =>
  expect(keys("|", "- x⇧$$\na")).toBe("- x\n  $$\n  a|$$"));

test("Enter below a formula stays under the item", () => {
  expect(keys("- x\n  $$\n  a\n  $$|", "\nb")).toBe("- x\n  $$\n  a\n  $$\n  b|");
  expect(keys("- x\n  $$\n  a\n  $$\n  more|", "\nb")).toBe("- x\n  $$\n  a\n  $$\n  more\n  b|");
});

test("Enter on an item's own second line starts the next item, with or without a formula below", () => {
  expect(keys("- x\n  soft|", "\nb")).toBe("- x\n  soft\n- b|");
  expect(keys("1. x\n   soft|\n   $$\n   a\n   $$\n2. y", "\nb")).toBe("1. x\n   soft\n2. b|\n   $$\n   a\n   $$\n3. y");
});

test("Enter in code under a list item keeps the code's own indent", () =>
  expect(keys("- x\n  ```\n      a|\n  ```", "\nb")).toBe("- x\n  ```\n      a\n      b|\n  ```"));
