import { EditorSelection, EditorState } from "@codemirror/state";
import { expect, test } from "vitest";
import { backspaceInPair, enterInDisplayPair, mathPairs, typedDigit, typedDollar } from "./mathPair";
import { inCodeSpan } from "./mathContext";
import { frontmatterField } from "./frontmatter";
import { markdownSyntax } from "./syntax";

/** A note with `|` marking the caret. */
function start(text: string): EditorState {
  const at = text.indexOf("|");
  return EditorState.create({
    doc: text.replace("|", ""),
    selection: EditorSelection.cursor(at),
    extensions: [markdownSyntax, frontmatterField, mathPairs],
  });
}
const show = (s: EditorState) => {
  const h = s.selection.main.head;
  const d = s.doc.toString();
  return d.slice(0, h) + "|" + d.slice(h);
};

/** Type `keys` one at a time the way the input handler does: `$` and digits may be taken, the rest is typed as it is. */
function type(s: EditorState, keys: string): EditorState {
  for (const key of keys) {
    const pos = s.selection.main.head;
    const spec = key === "$" ? typedDollar(s, pos) : /[\d ]/.test(key) ? typedDigit(s, pos, key) : null;
    s = spec ? s.update(spec).state : s.update({ changes: { from: pos, insert: key }, selection: EditorSelection.cursor(pos + 1) }).state;
  }
  return s;
}

test("$ writes a pair with the caret between", () => {
  expect(show(type(start("|"), "$"))).toBe("$|$");
  expect(show(type(start("a |"), "$"))).toBe("a $|$");
  expect(show(type(start("(|)"), "$"))).toBe("($|$)");
});

test("$ again widens the pair to $$|$$", () => {
  expect(show(type(start("|"), "$$"))).toBe("$$|$$");
  expect(show(type(start("a |"), "$$"))).toBe("a $$|$$");
});

test("typing a formula through, then the closing $ steps over", () => {
  const s = type(start("|"), "$x^2$");
  expect(show(s)).toBe("$x^2$|");
  expect(show(type(start("|"), "$$x$$"))).toBe("$$x$$|");
  expect(show(type(start("|"), "$a + b $"))).toBe("$a + b $|");
});

test("a third $ steps over rather than adding more", () => {
  expect(show(type(start("|"), "$$$"))).toBe("$$$|$");
});

test("Backspace in an empty pair removes both", () => {
  const one = type(start("|"), "$");
  expect(show(one.update(backspaceInPair(one, 1)!).state)).toBe("|");
  const two = type(start("|"), "$$");
  const back = two.update(backspaceInPair(two, 2)!).state;
  expect(show(back)).toBe("$|$");
  expect(show(back.update(backspaceInPair(back, 1)!).state)).toBe("|");
});

test("Backspace leaves a $ the user typed alone", () => {
  expect(backspaceInPair(start("$|$"), 1)).toBeNull();
  expect(backspaceInPair(type(start("|"), "$x"), 2)).toBeNull();
});

test("Enter in $$|$$ on its own line opens a block", () => {
  const s = type(start("|"), "$$");
  expect(show(s.update(enterInDisplayPair(s, 2)!).state)).toBe("$$\n|\n$$");
  const mid = type(start("a |"), "$$");
  expect(enterInDisplayPair(mid, 4)).toBeNull();
});

test("closing an opened block by hand steps onto its closer instead of adding a second", () => {
  // S1208 RA: `$$`, Enter, the formula, Enter, `$$` left "$$\nx\n$$\n$$", and the stray `$$`
  // opened a block that never ended.
  const s = type(start("|"), "$$");
  const block = s.update(enterInDisplayPair(s, 2)!).state;
  expect(show(type(block, "x^2\n$$"))).toBe("$$\nx^2\n$$|");
  expect(show(type(block, "a\nb\n$$"))).toBe("$$\na\nb\n$$|");
  // Inside a note, with text above and below the block.
  const s2 = type(start("Sum:\n\n|\n\nmore"), "$$");
  const block2 = s2.update(enterInDisplayPair(s2, 8)!).state;
  expect(show(type(block2, "x^2\n$$"))).toBe("Sum:\n\n$$\nx^2\n$$|\n\nmore");
  // Not when the caret's line has text: the lines stay.
  expect(type(block, "x $").doc.lines).toBe(3);
});

test("between two finished blocks, $ starts a formula and leaves both blocks alone", () => {
  // S1208 RA review: the line above (one block's closer) and below (the next block's opener)
  // look like an open block's body and closer, but no closer was written by Enter here.
  const two = "$$\na\n$$\n|\n$$\nb\n$$";
  expect(show(type(start(two), "$"))).toBe("$$\na\n$$\n$|$\n$$\nb\n$$");
  // Even right after writing the first block with Enter: once the caret has gone past its
  // closer, that closer is no longer the one to step onto.
  const s = type(start("|"), "$$");
  let doc = type(s.update(enterInDisplayPair(s, 2)!).state, "a\n$$");
  expect(show(doc)).toBe("$$\na\n$$|");
  doc = doc.update({ changes: { from: doc.doc.length, insert: "\n\n$$\nb\n$$" } }).state;
  const between = doc.update({ selection: EditorSelection.cursor(8) }).state;
  expect(show(between)).toBe("$$\na\n$$\n|\n$$\nb\n$$");
  expect(show(type(between, "$"))).toBe("$$\na\n$$\n$|$\n$$\nb\n$$");
  // A `$$` typed by hand below an empty line is not a closer Grove wrote either: the `$` is typed
  // as it is (as before this round), and nothing is joined or skipped.
  expect(show(type(start("$$\nx\n|\n$$"), "$"))).toBe("$$\nx\n$|\n$$");
});

test("money stays money", () => {
  expect(show(type(start("costs |"), "$5"))).toBe("costs $5|");
  expect(show(type(start("|"), "it costs $5 and $10"))).toBe("it costs $5 and $10|");
  expect(show(type(start("|"), "$1,000.50"))).toBe("$1,000.50|");
});

test("a formula that starts with a digit still closes", () => {
  expect(show(type(start("|"), "$2x^2$"))).toBe("$2x^2$|");
});

test("not after a letter or a digit, not before a letter", () => {
  expect(typedDollar(start("abc|"), 3)).toBeNull();
  expect(typedDollar(start("5|"), 1)).toBeNull();
  expect(typedDollar(start("|word"), 0)).toBeNull();
});

test("escaped, code, comment and properties: just a dollar", () => {
  expect(typedDollar(start("\\|"), 1)).toBeNull();
  expect(typedDollar(start("`a |`"), 3)).toBeNull();
  expect(typedDollar(start("```\n|\n```"), 4)).toBeNull();
  expect(typedDollar(start("%% a | %%"), 5)).toBeNull();
  expect(typedDollar(start("---\ntitle: |\n---\nbody"), 11)).toBeNull();
});

test("a formula already open on the line: the $ closes it", () => {
  expect(show(type(start("$x |"), "$"))).toBe("$x $|");
});

test("a typed pair after a closer elsewhere on the line pairs afresh", () => {
  expect(show(type(start("$a$ and |"), "$"))).toBe("$a$ and $|$");
});

test("a space in a fresh pair is a plain dollar sign", () => {
  expect(show(type(start("pay in |"), "$ or"))).toBe("pay in $ or|");
});

test("Enter in $$$$ inside code is just Enter", () => {
  const s = start("```\n$$$$\n```").update({ selection: EditorSelection.cursor(6) }).state;
  expect(enterInDisplayPair(s, 6)).toBeNull();
});

test("the digit rule needs a pair Grove wrote", () => {
  expect(typedDigit(start("$|$"), 1, "5")).toBeNull();
});

test("a deleted closer is not handed to a pasted $ next to it", () => {
  let s = type(start("|"), "$"); // $|$, Grove's closer at 1
  s = s.update({ changes: { from: 2, insert: "$" } }).state; // paste a $ after it: $|$$
  s = s.update({ changes: { from: 1, to: 2 } }).state; // Delete the closer: $|$ (the pasted one)
  expect(show(s)).toBe("$|$");
  expect(typedDigit(s, 1, "5")).toBeNull();
  expect(show(type(s, "5"))).toBe("$5|$");
});

test("typing $$ over a block's closing $$ steps over both", () => {
  expect(show(type(start("$$\nx\n|$$"), "$$"))).toBe("$$\nx\n$$|");
});

test("the end of a code body that is not closed is still code", () => {
  expect(show(type(start("```\necho |"), "$"))).toBe("```\necho $|");
  expect(show(type(start("%%\nnote |"), "$"))).toBe("%%\nnote $|");
  expect(show(type(start("para\n\n    code |"), "$"))).toBe("para\n\n    code $|");
  expect(show(type(start("```\na\n```\n|"), "$"))).toBe("```\na\n```\n$|$");
});

test("with no Markdown tree (a table cell), a code span is read from the backticks", () => {
  const cell = (text: string) => {
    const at = text.indexOf("|");
    return EditorState.create({ doc: text.replace("|", ""), selection: EditorSelection.cursor(at), extensions: [mathPairs] });
  };
  expect(typedDollar(cell("`a |`"), 3)).toBeNull();
  expect(show(type(cell("`a` |"), "$"))).toBe("`a` $|$");
  expect(inCodeSpan("``a ` b``", 5)).toBe(true);
  expect(inCodeSpan("`a` b", 4)).toBe(false);
  expect(inCodeSpan("`open only", 5)).toBe(false);
});
