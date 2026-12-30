import { deleteBracketPair } from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { EditorSelection, EditorState, type SelectionRange, type TransactionSpec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { afterEach, expect, test, vi } from "vitest";
import { APP, defaults } from "../settings/schema";
import { configExtensions, pairingExtensions, readForMarkup, setEditorConfig } from "./config";
import { createNoteState, noteKeymap } from "./editor";
import { frontmatterField } from "./frontmatter";
import type { EditorHost } from "./host";
import { cellTransaction } from "./tables";
import { markdownSyntax } from "./syntax";

// Exercise the installed input handlers, falling back to ordinary replacement as the view does.
function editor(doc = "", anchor = doc.length, head = anchor, cell = false) {
  let state = EditorState.create({ doc, selection: { anchor, head }, extensions: cell
    ? [pairingExtensions(), EditorState.transactionFilter.of(cellTransaction)]
    : [markdownSyntax, configExtensions()] });
  const view = { get state() { return state; }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
  return {
    get state() { return state; },
    backspace: () => deleteBracketPair(view),
    enter: () => state.facet(keymap).flat().some((b) => b.key === "Enter" && !!b.run?.(view)), // in keymap order
    type(text: string) {
      const { from, to } = state.selection.main;
      const insert = () => state.update(state.replaceSelection(text));
      if (!state.facet(EditorView.inputHandler).some((h) => h(view, from, to, text, insert))) state = insert().state;
      return { doc: state.doc.toString(), anchor: state.selection.main.anchor, head: state.selection.main.head };
    },
  };
}
afterEach(() => setEditorConfig(defaults(APP)));

test("quotes, backticks and stars pair at boundaries, skip closers and stay literal inside words", () => {
  for (const token of ['"', "`", "*"]) {
    const view = editor();
    expect(view.type(token)).toEqual({ doc: token + token, anchor: 1, head: 1 });
    expect(view.type(token)).toEqual({ doc: token + token, anchor: 2, head: 2 });
    expect(editor("word", 2).type(token).doc).toBe(`wo${token}rd`);
    expect(editor("word").type(token).doc).toBe(`word${token}`);
  }
});

test("quotes, brackets and markdown wrap selections without replacing their text", () => {
  for (const [open, close] of [['"', '"'], ["(", ")"], ["[", "]"], ["{", "}"], ["*", "*"], ["`", "`"], ["_", "_"]]) {
    expect(editor("word", 0, 4).type(open)).toEqual({ doc: open + "word" + close, anchor: 1, head: 5 });
    expect(editor("word", 4, 0).type(open)).toEqual({ doc: open + "word" + close, anchor: 5, head: 1 });
  }
});

test("bracket and Markdown pairing settings remain independent", () => {
  setEditorConfig({ ...defaults(APP), autoPairBrackets: false });
  expect(editor().type('"').doc).toBe('"');
  expect(editor().type("*").doc).toBe("**");
  setEditorConfig({ ...defaults(APP), autoPairMarkdown: false });
  expect(editor().type('"').doc).toBe('""');
  expect(editor().type("*").doc).toBe("*");
});

test("cell pairing retains closer effects through escaping and respects both settings", () => {
  for (const [open, close] of [['"', '"'], ["`", "`"], ["*", "*"], ["(", ")"], ["[", "]"], ["{", "}"]]) {
    const cell = editor("", 0, 0, true);
    expect(cell.type(open)).toEqual({ doc: open + close, anchor: 1, head: 1 });
    expect(cell.backspace()).toBe(true);
    expect(cell.state.doc.toString()).toBe("");
    cell.type(open);
    cell.type("|"); // escaping shifts the tracked closer by two positions
    expect(cell.type(close)).toEqual({ doc: open + "\\|" + close, anchor: 4, head: 4 });
    expect(editor("word", 0, 4, true).type(open)).toEqual({ doc: open + "word" + close, anchor: 1, head: 5 });
  }
  expect(editor("word", 0, 4, true).type("_").doc).toBe("_word_");
  setEditorConfig({ ...defaults(APP), autoPairMarkdown: false });
  expect(editor("", 0, 0, true).type("*").doc).toBe("*");
  expect(editor("", 0, 0, true).type("`").doc).toBe("`");
  expect(editor("", 0, 0, true).type('"').doc).toBe('""');
  setEditorConfig({ ...defaults(APP), autoPairBrackets: false });
  expect(editor("", 0, 0, true).type('"').doc).toBe('"');
  expect(editor("", 0, 0, true).type("(").doc).toBe("(");
  expect(editor("", 0, 0, true).type("*").doc).toBe("**");
});

test("Alt+Up/Down and Ctrl+Enter are not CodeMirror's line move or blank line", () => {
  const bound = (key: string) => noteKeymap.filter((binding) => binding.key === key);
  expect(bound("Alt-ArrowUp")).toHaveLength(1);
  expect(bound("Alt-ArrowDown")).toHaveLength(1);
  expect(bound("Mod-Enter")).toHaveLength(1);
  expect(bound("Alt-ArrowUp")[0].run?.({} as EditorView)).toBe(true);
  expect(bound("Mod-Enter")[0].run?.({} as EditorView)).toBe(true);
  expect(bound("Shift-Alt-ArrowUp")).toHaveLength(1);
});

test("Enter in Reading view leaves a list, a quote and a task as they are (S1208 TK)", () => {
  const reading = (doc: string) => {
    let state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [markdownSyntax, configExtensions(), EditorState.readOnly.of(true)],
    });
    const view = { get state() { return state; }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
    const handled = state.facet(keymap).flat().some((b) => b.key === "Enter" && !!b.run?.(view));
    return { handled, doc: state.doc.toString() };
  };
  expect(reading("- item")).toEqual({ handled: false, doc: "- item" });
  expect(reading("> a quote")).toEqual({ handled: false, doc: "> a quote" });
  expect(reading("- [/] doing")).toEqual({ handled: false, doc: "- [/] doing" });
});

test("Enter in a long note just opened continues a list there, and parses nothing for a plain line", () => {
  const lines = Array.from({ length: 5000 }, (_, i) => (i % 2 ? "" : `Paragraph ${i} with a few words of plain text in it.`));
  lines[4501] = "- item";
  const doc = lines.join("\n");
  const end = (i: number) => lines.slice(0, i + 1).join("\n").length;
  const plain = editor(doc, end(4400));
  const parsed = syntaxTree(plain.state).length;
  expect(parsed).toBeLessThan(end(4000)); // cold: the tree stops well short of the caret
  expect(plain.enter()).toBe(false); // not list markup: the default newline handles it
  expect(syntaxTree(plain.state).length).toBe(parsed);
  const list = editor(doc, end(4501));
  expect(list.enter()).toBe(true);
  expect(list.state.doc.lineAt(list.state.selection.main.head).text).toBe("- ");
});

test("Enter on an empty quote line leaves the quote, or one level of it, at once", () => {
  const enter = (doc: string, anchor = doc.length) => {
    const view = editor(doc, anchor);
    const handled = view.enter();
    const { state } = view, head = state.selection.main.head, text = state.doc.toString();
    return handled ? text.slice(0, head) + "|" + text.slice(head) : null;
  };
  // S1208 SE: it took a second empty "> " line; the first one now ends the quote.
  expect(enter("> [!note] Call\n> Bring the plan.\n> ")).toBe("> [!note] Call\n> Bring the plan.\n\n|");
  expect(enter("> a\n>")).toBe("> a\n\n|");
  expect(enter("> > a\n> > ")).toBe("> > a\n>\n> |");
  expect(enter("> one\n> \n> two", 8)).toBe("> one\n\n|\n> two");
  expect(enter("- item\n  > q\n  > ")).toBe("- item\n  > q\n\n  |");
  expect(enter("> - a\n> ")).toBe("> - a\n\n|"); // the empty quote line a list in it ended on
  // Nothing in the quote above: the marks go and the caret stays.
  expect(enter("> ")).toBe("|");
  expect(enter("text\n\n> ")).toBe("text\n\n|");
  // After an empty quote line of the same depth, that line becomes the separator, wherever
  // the marks are (S1208 SE r1: indented ones were left to CodeMirror, which went on quoting).
  expect(enter("> a\n>\n> ")).toBe("> a\n\n|");
  expect(enter("> text\n >\n > ")).toBe("> text\n\n |");
  expect(enter("> > a\n> >\n> > ")).toBe("> > a\n>\n> |");
  expect(enter("> > a\n> >\n> ")).toBe("> > a\n> >\n|"); // a deeper empty line already ends the paragraph
  // A nonbreaking space is text in Markdown: the line is not empty and nothing is removed (r1).
  expect(enter("> a\n> \u00a0")).toBe("> a\n> \u00a0\n> |");
  expect(enter("> a\n> \u00a0> ")).toBe("> a\n> \u00a0>\n> |");
  // A ">" that is not a quote mark: indented code inside the quote.
  expect(enter("> a\n>\n>      >")?.startsWith("> a\n>\n>      >\n")).toBe(true);
  // CodeMirror's own command keeps it too, before the caret and on an empty-looking list item.
  expect(enter("> a\n> b\u00a0")).toBe("> a\n> b\u00a0\n> |");
  expect(enter("- \u00a0")).toBe("- \u00a0\n- |");
  expect(enter("> a\n>\n> \u00a0")).toBe("> a\n>\n> \u00a0\n> |");
  // The copy CodeMirror reads makes no Markdown of them: a box with one in it is no task (r2).
  expect(enter("- [\u00a0] text")).toBe("- [\u00a0] text\n- |");
  // The other spaces JavaScript calls blank and Markdown does not, the same way (r2).
  for (const odd of ["\u2007", "\u202f", "\u3000", "\ufeff"]) {
    expect(enter(`> a\n> ${odd}`)).toBe(`> a\n> ${odd}\n> |`);
    expect(enter(`> a\n> b${odd}`)).toBe(`> a\n> b${odd}\n> |`);
    expect(enter(`- ${odd}`)).toBe(`- ${odd}\n- |`);
  }
  // Not a quote, or not at its end: CodeMirror's command or a plain newline.
  expect(enter("```\n> \n```", 6)).toBe(null);
  expect(enter("> a\n> ", 4)).toBe(null);
  expect(enter("> a\n> b")).toBe("> a\n> b\n> |");
  expect(enter("- a\n- ")).toBe("- a\n|");
});

test("Enter with several carets keeps a nonbreaking space at every one of them (S1208 SE r2)", () => {
  // Each caret's line is read by CodeMirror: the copy it reads covers them all, not just the main one's.
  const enter = (doc: string, carets: number[]) => {
    let state = EditorState.create({
      doc, selection: EditorSelection.create(carets.map((c) => EditorSelection.cursor(c)), carets.length - 1),
      extensions: [EditorState.allowMultipleSelections.of(true), markdownSyntax, configExtensions()],
    });
    const view = { get state() { return state; }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
    expect(state.facet(keymap).flat().some((b) => b.key === "Enter" && !!b.run?.(view))).toBe(true);
    return { doc: state.doc.toString(), carets: state.selection.ranges.map((r) => r.head), main: state.selection.mainIndex };
  };
  const doc = "> a\n> \u00a0\n\n> b";
  expect(enter(doc, [7, 12])).toEqual({ doc: "> a\n> \u00a0\n> \n\n> b\n> ", carets: [10, 18], main: 1 });
  expect(enter("> a\n> \u00a0\n\n> b\u00a0", [7, 13])).toEqual({ doc: "> a\n> \u00a0\n> \n\n> b\u00a0\n> ", carets: [10, 19], main: 1 });
  expect(enter("> \u00a0\n- \u00a0", [3, 7])).toEqual({ doc: "> \u00a0\n> \n- \u00a0\n- ", carets: [6, 13], main: 1 });
  // r3: the main caret earlier in the note, and two carets on one line, each after a U+00A0.
  expect(enter("> a\n\n> b\n> \u00a0", [12, 3].reverse())).toEqual({ doc: "> a\n> \n\n> b\n> \u00a0\n> ", carets: [6, 18], main: 1 });
  const earlier = (doc: string, carets: number[]) => {
    let state = EditorState.create({ doc, selection: EditorSelection.create(carets.map((c) => EditorSelection.cursor(c)), 0), extensions: [EditorState.allowMultipleSelections.of(true), markdownSyntax, configExtensions()] });
    ensureSyntaxTree(state, state.doc.length, 5000); // a note open for a while: parsed past every caret
    const view = { get state() { return state; }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
    state.facet(keymap).flat().some((b) => b.key === "Enter" && !!b.run?.(view));
    return { doc: state.doc.toString(), carets: state.selection.ranges.map((r) => r.head), main: state.selection.mainIndex };
  };
  expect(earlier("> a\n\n> b\n> \u00a0", [3, 12])).toEqual({ doc: "> a\n> \n\n> b\n> \u00a0\n> ", carets: [6, 18], main: 0 });
  expect(earlier("> a\u00a0b\u00a0c", [4, 6])).toEqual({ doc: "> a\u00a0\n> b\u00a0\n> c", carets: [7, 12], main: 0 });
  // Carets far apart: each one's own lines are read, the note between them is not touched.
  const far = ["> \u00a0", ...Array.from({ length: 2000 }, (_, i) => (i % 2 ? "" : `Paragraph ${i}.`)), "- \u00a0"].join("\n");
  const after = earlier(far, [3, far.length]);
  expect(after.doc).toBe(far.replace("> \u00a0", "> \u00a0\n> ") + "\n- ");
  expect(after).toEqual({ doc: after.doc, carets: [6, after.doc.length], main: 0 }); // r4
});

test("A letter in place of U+00A0 would make an HTML block: lines with other text are read as they are (S1208 SE r3)", () => {
  const enter = (doc: string, anchor: number) => {
    const view = editor(doc, anchor);
    const handled = view.enter();
    const { state } = view, head = state.selection.main.head, text = state.doc.toString();
    return handled ? text.slice(0, head) + "|" + text.slice(head) : null;
  };
  // "<" U+00A0 "ddress>" is text; with "a" it would open an <address> block and swallow the quote.
  const doc = "<\u00a0ddress> literal\n> y\u00a0z";
  expect(enter(doc, doc.indexOf("y") + 1)).toBe("<\u00a0ddress> literal\n> y\n> |\u00a0z");
  // The other way round: "<address" and U+00A0 is an HTML block to Markdown, also left as it is.
  expect(enter("<address\u00a0x\n> y\u00a0", 15)).toBe(null);
});

test("Enter keeps a nonbreaking space when Grove's parsers or CodeMirror's default Enter would lose it (S1208 SE r4)", () => {
  // The whole Enter chain of a note: Smart lists, then the note keymap's default Enter. "|" marks carets.
  const press = (marked: string, main = -1) => {
    const doc = marked.replaceAll("|", ""), carets = [...marked.matchAll(/\|/g)].map((m, i) => m.index - i);
    // A note's own state (r5): its frontmatter and count fields, its keymap.
    let state = createNoteState({ doc, host: {} as EditorHost, selection: EditorSelection.create(carets.map((c) => EditorSelection.cursor(c)), main < 0 ? carets.length - 1 : main) });
    ensureSyntaxTree(state, state.doc.length, 5000);
    const view = { get state() { return state; }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
    expect(state.facet(keymap).flat().some((b) => b.key === "Enter" && !!b.run?.(view))).toBe(true);
    let out = state.doc.toString();
    for (const r of [...state.selection.ranges].reverse()) out = out.slice(0, r.head) + "|" + out.slice(r.head);
    return { doc: out, main: state.selection.mainIndex };
  };
  // A U+00A0 line is blank to the math block's lookahead, so "$$" does not reach its closer. In a
  // copy with "a" there it would, swallow the quote, and CodeMirror would leave Enter to the default.
  expect(press("$$\n\u00a0\n> y|\u00a0z\n$$")).toEqual({ doc: "$$\n\u00a0\n> y\n> |\u00a0z\n$$", main: 0 });
  // The same with the caret on a line of marks: only that line is read as "a".
  expect(press("$$\n\u00a0\n- \u00a0|\n$$")).toEqual({ doc: "$$\n\u00a0\n- \u00a0\n- |\n$$", main: 0 });
  // And with a frontmatter closer, which "---a" would no longer be.
  expect(press("---\na: b\n---\u00a0\n- \u00a0|")).toEqual({ doc: "---\na: b\n---\u00a0\n- \u00a0\n- |", main: 0 });
  // CodeMirror's default Enter (no quote or list here) takes the blanks after the caret, and an
  // all-blank start of the line before it: U+00A0 among them stays.
  expect(press("```\ny|\u00a0z\n```")).toEqual({ doc: "```\ny\n|\u00a0z\n```", main: 0 });
  expect(press("```\n\u00a0|\n```")).toEqual({ doc: "```\n\u00a0\n |\n```", main: 0 }); // its indent, one column, as before
  expect(press("```\ny| \u00a0 \u00a0 z\n```")).toEqual({ doc: "```\ny\n|\u00a0 \u00a0 z\n```", main: 0 });
  // A caret in plain text makes CodeMirror's command decline for both: the quote's caret keeps it too.
  expect(press("> y|\u00a0z\n\nplain| text")).toEqual({ doc: "> y\n|\u00a0z\n\nplain\n|text", main: 1 });
  // Ordinary blanks go as before.
  expect(press("```\ny|  z\n```")).toEqual({ doc: "```\ny\n|z\n```", main: 0 });
  // Two carets around one U+00A0: each caret's edit is repaired on its own.
  expect(press("> a|\u00a0|b")).toEqual({ doc: "> a\n> |\u00a0\n> |b", main: 1 });
  expect(press("> a|\u00a0|b", 0)).toEqual({ doc: "> a\n> |\u00a0\n> |b", main: 0 });
  // The same with an ordinary space, which goes (S1208 SE r7): both carets continue the quote.
  expect(press("> a| |b")).toEqual({ doc: "> a\n> |\n> |b", main: 1 });
  expect(press("> a| |b", 0)).toEqual({ doc: "> a\n> |\n> |b", main: 0 });
});

// A note's own state; "|" marks carets, "[" a selection's anchor and "]" its head. Presses Enter
// (or Shift+Enter) through the note's keymap; returns the result and the note after one undo.
const pressMarked = (marked: string, main = -1, shift = false, ready = () => {}) => {
  const doc = marked.replace(/[|[\]]/g, ""), ranges: SelectionRange[] = [];
  let anchor = -1, head = -1, gone = 0;
  for (const m of marked.matchAll(/[|[\]]/g)) {
    const at = m.index - gone++;
    if (m[0] === "|") ranges.push(EditorSelection.cursor(at));
    else if (m[0] === "[") anchor = at;
    else head = at;
    if (anchor >= 0 && head >= 0) { ranges.push(EditorSelection.range(anchor, head)); anchor = head = -1; }
  }
  let state = createNoteState({ doc, host: {} as EditorHost, selection: EditorSelection.create(ranges, main < 0 ? ranges.length - 1 : main) });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const view = { get state() { return state; }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
  const bindings = state.facet(keymap).flat();
  ready();
  expect(bindings.some((b) => shift ? (b.key === "Shift-Enter" && !!b.run?.(view)) || (b.key === "Enter" && !!b.shift?.(view)) : b.key === "Enter" && !!b.run?.(view))).toBe(true);
  let out = state.doc.toString();
  for (const r of [...state.selection.ranges].reverse()) out = out.slice(0, r.head) + "|" + out.slice(r.head);
  const result = { doc: out, main: state.selection.mainIndex, undo: "" };
  undo(view);
  result.undo = state.doc.toString();
  return result;
};
/** The result without the undo check, once that check has passed. */
const press = (marked: string, main = -1, shift = false) => {
  const { doc, main: index, undo: back } = pressMarked(marked, main, shift);
  expect(back).toBe(marked.replace(/[|[\]]/g, ""));
  return { doc, main: index };
};

test("Each caret's Enter is its own: a rejected copy, a selection, overlapping blanks (S1208 SE r5); one undo (r6)", () => {
  // "*" U+00A0 "*" is text; read as "*a*" it is emphasis, so that caret reads the note as it is.
  // The other caret's "- " U+00A0 is still read as an item with text, and continues the list.
  expect(press("> *\u00a0*|\n\n- \u00a0|")).toEqual({ doc: "> *\u00a0*\n> |\n\n- \u00a0\n- |", main: 1 });
  expect(press("> *\u00a0*|\n\n- \u00a0|", 0)).toEqual({ doc: "> *\u00a0*\n> |\n\n- \u00a0\n- |", main: 0 });
  // More carets than copies: the last reads the note as it is, where CodeMirror would clear its
  // "- " U+00A0 as an empty item. Then the markup command steps aside and the default Enter keeps
  // every one; with as many carets as copies the list goes on.
  const items = (n: number) => Array.from({ length: n }, () => "- \u00a0|").join("\n");
  const continued = (n: number) => Array.from({ length: n }, () => "- \u00a0\n- |").join("\n");
  const nine = press(items(9)).doc;
  expect(nine.split("\n").filter((l) => l === "- \u00a0").length).toBe(9);
  expect(nine.split("\n").length).toBe(18);
  expect(nine).not.toContain("- \u00a0\n- |");
  expect(press(items(8)).doc).toBe(continued(8));
  expect(press(items(2)).doc).toBe(continued(2));
  // How long Enter takes never decides what it writes (S1208 TU): a busy machine used to pass a 5 ms
  // limit between two carets, and both lost their marker. Here each reading of the clock is 1 s on.
  let t = 1000;
  const late = vi.spyOn(performance, "now").mockImplementation(() => (t += 1000));
  try {
    expect(press(items(2)).doc).toBe(continued(2));
    expect(press(items(8)).doc).toBe(continued(8));
    expect(press("> a\n> \u00a0|\n\n> b|").doc).toBe("> a\n> \u00a0\n> |\n\n> b\n> |");
  } finally {
    late.mockRestore();
  }
  // Nor does one long pause, wherever in Enter it comes: CodeMirror ends a parse after 20 ms by Date.now().
  const real = Date.now, wrong: number[] = [];
  for (let at = 1; at <= 40; at++) {
    let reads = 0, late = 0;
    const paused = vi.spyOn(Date, "now").mockImplementation(() => { if (++reads === at) late = 60; return real() + late; });
    try {
      if (pressMarked(items(2), -1, false, () => { reads = 0; late = 0; }).doc !== continued(2)) wrong.push(at);
    } finally {
      paused.mockRestore();
    }
  }
  expect(wrong).toEqual([]);
  // A selected U+00A0 is replaced, in either direction.
  expect(press("x[\u00a0]y")).toEqual({ doc: "x\n|y", main: 0 });
  expect(press("x]\u00a0[y")).toEqual({ doc: "x\n|y", main: 0 });
  // A selection with an odd space after it: that one stays, it was not selected.
  expect(press("x[\u00a0]\u00a0y")).toEqual({ doc: "x\n|\u00a0y", main: 0 });
  // Overlapping blanks: each caret keeps the U+00A0 after it, on its own line.
  expect(press("y|\u00a0|\u00a0z")).toEqual({ doc: "y\n|\u00a0\n|\u00a0z", main: 1 });
  expect(press("y|\u00a0|\u00a0z", 0)).toEqual({ doc: "y\n|\u00a0\n|\u00a0z", main: 0 });
});

test("Enter and Shift+Enter keep what lies past a wide character, and no caret edits another's marker (S1208 SE r6)", () => {
  // An emoji is two UTF-16 units: the U+00A0 after a selected one is not selected, either way, either key.
  for (const shift of [false, true]) {
    expect(press("x[\u{1F600}]\u00a0y", -1, shift)).toEqual({ doc: "x\n|\u00a0y", main: 0 });
    expect(press("x]\u{1F600}[\u00a0y", -1, shift)).toEqual({ doc: "x\n|\u00a0y", main: 0 });
    // The r5 cases by Shift+Enter: selected U+00A0 replaced, overlapping blanks each kept.
    expect(press("x[\u00a0]y", -1, shift)).toEqual({ doc: "x\n|y", main: 0 });
    expect(press("y|\u00a0|\u00a0z", -1, shift)).toEqual({ doc: "y\n|\u00a0\n|\u00a0z", main: 1 });
  }
  // Carets on items of one ordered list: CodeMirror's commands for the first two would both renumber
  // "3." to "4." ("44. c"), so the markup command steps aside; the default Enter keeps every marker.
  expect(press("1. a|\n2. b|\n3. c|")).toEqual({ doc: "1. a\n|\n2. b\n|\n3. c\n|", main: 2 });
  expect(press("1. a\u00a0|\n2. b|\n3. c|")).toEqual({ doc: "1. a\u00a0\n|\n2. b\n|\n3. c\n|", main: 2 });
  // Two empty quote lines in a row, a caret on each: the second would clear the first's ">".
  expect(press("> a\n> |\n> |")).toEqual({ doc: "> a\n> \n|\n> \n|", main: 1 });
  // Carets whose edits stay on their own lines go on as before.
  expect(press("- a|\n- b|")).toEqual({ doc: "- a\n- |\n- b\n- |", main: 1 });
  expect(press("1. a|\n\ntext\n\n1. b|")).toEqual({ doc: "1. a\n2. |\n\ntext\n\n1. b\n2. |", main: 1 });
  expect(press("1. a|")).toEqual({ doc: "1. a\n2. |", main: 0 });
  expect(press("1. a|\n2. b")).toEqual({ doc: "1. a\n2. |\n3. b", main: 0 });
});

test("Carets on one line each continue the list or quote, when their edits only insert and trim blanks (S1208 SE r7)", () => {
  // The first caret inserts at the space, the second trims it: both new lines get the marker.
  for (const main of [-1, 0]) {
    expect(press("- a| |b", main).doc).toBe("- a\n- |\n- |b");
    expect(press("1. a| |b", main).doc).toBe("1. a\n2. |\n2. |b");
    expect(press("> a|  |b", main).doc).toBe("> a\n> |\n> |b");
    expect(press("- a|  |b", main).doc).toBe("- a\n- |\n- |b");
    // One caret's trim has the other inside it: only blanks go, both insertions stay.
    expect(press("- a |  |b", main).doc).toBe("- a\n- |\n- |b");
  }
  expect(press("> a| |b| |c")).toEqual({ doc: "> a\n> |\n> |b\n> |\n> |c", main: 3 });
  expect(press("- a|\n- b| |c")).toEqual({ doc: "- a\n- |\n- b\n- |\n- |c", main: 2 });
  // Both would renumber the "2." below ("33. c"): a marker that goes is never shared, so plain Enter.
  expect(press("1. a| |b\n2. c")).toEqual({ doc: "1. a\n|\n|b\n2. c", main: 1 });
});

test("A copy that rewrites only the line above needs the caret's own line parsed (S1208 SE r6)", () => {
  const doc = Array.from({ length: 400 }, (_, i) => `Paragraph ${i}.`).join("\n\n") + "\n\n> \u00a0\n> x";
  let state = createNoteState({ doc, host: {} as EditorHost, selection: EditorSelection.single(doc.length) });
  const line = state.doc.lineAt(doc.length), read = () => readForMarkup(state, state.selection.main, { copies: 8 });
  // Parsed, and handed to the state, up to the start of the caret's line only: that is all the
  // coverage CodeMirror reports (Lezer's Markdown parser happens to finish the line it stops in).
  ensureSyntaxTree(state, line.from, 5000);
  state = state.update({}).state;
  expect(syntaxTreeAvailable(state, line.from)).toBe(true);
  expect(syntaxTreeAvailable(state, line.to)).toBe(false);
  expect(read().doc).toBe(state.doc);
  // Parsed through it: the line above is read as "> a".
  ensureSyntaxTree(state, state.doc.length, 5000);
  state = state.update({}).state;
  expect(read().doc.toString()).toBe(doc.replace("> \u00a0", "> a"));
});

test("The copy CodeMirror reads leaves frontmatter alone and needs a parsed tree (S1208 SE r5)", () => {
  // "parse": parse it all; "publish": also hand that tree to the state, as the editor's parser does.
  const at = (doc: string, pos = doc.length, parse: "no" | "parse" | "publish" = "publish") => {
    let state = createNoteState({ doc, host: {} as EditorHost, selection: EditorSelection.single(pos) });
    if (parse !== "no") ensureSyntaxTree(state, state.doc.length, 5000);
    if (parse === "publish") state = state.update({}).state;
    return { state, read: readForMarkup(state, state.selection.main, { copies: 8 }) };
  };
  // "---" U+00A0 closes the frontmatter: it is never rewritten, so the copy keeps the same frontmatter.
  const fm = at("---\na: b\n---\u00a0\n- \u00a0");
  expect(fm.read.doc.toString()).toBe("---\na: b\n---\u00a0\n- a");
  expect(fm.read.field(frontmatterField)).toBe(fm.state.field(frontmatterField));
  expect(fm.state.field(frontmatterField)?.props).toMatchObject([{ key: "a", value: "b" }]);
  // Nor is a line inside it.
  expect(at("---\n- \u00a0\n---", 6).read.doc.toString()).toBe("---\n- \u00a0\n---");
  // Not parsed up to the caret (a new state parses its first 3000 characters): no copy.
  const long = Array.from({ length: 400 }, (_, i) => `Paragraph ${i}.`).join("\n\n") + "\n\n- \u00a0";
  const unparsed = at(long, long.length, "no");
  expect(syntaxTreeAvailable(unparsed.state, long.length)).toBe(false);
  expect(unparsed.read.doc).toBe(unparsed.state.doc);
  // Parsed but not yet handed to the state: CodeMirror would read the old, short tree. No copy.
  const unpublished = at(long, long.length, "parse");
  expect(syntaxTreeAvailable(unpublished.state, long.length)).toBe(true);
  expect(unpublished.read.doc).toBe(unpublished.state.doc);
  expect(at(long).read.doc.toString()).toBe(long.slice(0, -1) + "a");
});

// S1208 TE. The expected texts are Obsidian 1.15.1's for the same keys.
test("a code fence typed right under a line of text gets no stray backtick", () => {
  for (const doc of ["", "text\n", "text\n\n", "- item\n  "]) {
    const view = editor(doc);
    for (const c of "```") view.type(c);
    expect(view.state.doc.toString()).toBe(`${doc}\`\`\``);
    expect(view.state.selection.main.head).toBe(doc.length + 3);
  }
});

test("Enter after a custom task starts an empty task (S1208 TK)", () => {
  // press() reads "[" and "]" as a selection, so a task box is typed through the note's own Enter.
  const enter = (doc: string, at = doc.length) => {
    let state = createNoteState({ doc, host: {} as EditorHost, selection: EditorSelection.single(at) });
    ensureSyntaxTree(state, state.doc.length, 5000);
    const view = { get state() { return state; }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
    expect(state.facet(keymap).flat().some((b) => b.key === "Enter" && !!b.run?.(view))).toBe(true);
    const head = state.selection.main.head, text = state.doc.toString();
    undo(view);
    expect(state.doc.toString()).toBe(doc);
    return text.slice(0, head) + "|" + text.slice(head);
  };
  expect(enter("- [/] a")).toBe("- [/] a\n- [ ] |");
  expect(enter("- [-] done")).toBe("- [-] done\n- [ ] |");
  expect(enter("1. [?] q")).toBe("1. [?] q\n2. [ ] |");
  expect(enter("> - [>] next")).toBe("> - [>] next\n> - [ ] |");
  expect(enter("- [x] done")).toBe("- [x] done\n- [ ] |");
  expect(enter("- doing and [/] not a box", 4)).toBe("- do\n- |ing and [/] not a box");
  // A nonbreaking space is not a task state (the box test is /\s/), so the next line stays a bullet.
  expect(enter("- [\u00a0] text")).toBe("- [\u00a0] text\n- |");
});

test("Shift+Enter goes on in a list item, and Enter then starts the next one", () => {
  const keys = (typed: string) => {
    let state = createNoteState({ doc: "", host: {} as EditorHost });
    const view = { get state() { return state; }, viewport: { from: 0, to: 0 }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
    for (const c of typed) {
      ensureSyntaxTree(state, state.doc.length, 1000);
      const soft = c === "⇧";
      if (c !== "\n" && !soft) state = state.update(state.replaceSelection(c)).state;
      else state.facet(keymap).flat().some((b) => b.key === "Enter" && !!(soft ? b.shift : b.run)?.(view));
    }
    return state.doc.toString();
  };
  expect(keys("- x⇧soft\nmore")).toBe("- x\n  soft\n- more");
  expect(keys("- [ ] task⇧soft\nmore")).toBe("- [ ] task\n      soft\n- [ ] more");
  // A custom task state continues as an empty task, as [ ] and [x] already do (S1208 TH, TK).
  expect(keys("- [/] task⇧soft\nmore")).toBe("- [/] task\n      soft\n- [ ] more");
  expect(keys("10. ten⇧soft\nmore")).toBe("10. ten\n    soft\n11. more");
  expect(keys("> quote⇧soft\nmore")).toBe("> quote\n> soft\n> more");
  expect(keys("> - x⇧soft\nmore")).toBe("> - x\n>   soft\n> - more");
  expect(keys("- x⇧one⇧two\n\nout")).toBe("- x\n  one\n  two\nout");
  expect(keys("plain⇧next")).toBe("plain\nnext");
});

test("Enter on an item's soft line numbers the items below it, and leaves a later paragraph alone", () => {
  const enter = (doc: string) => {
    const at = doc.indexOf("|");
    let state = createNoteState({ doc: doc.replace("|", ""), host: {} as EditorHost, selection: EditorSelection.single(at) });
    ensureSyntaxTree(state, state.doc.length, 1000);
    const view = { get state() { return state; }, viewport: { from: 0, to: 0 }, dispatch(...specs: TransactionSpec[]) { state = state.update(...specs).state; } } as unknown as EditorView;
    state.facet(keymap).flat().some((b) => b.key === "Enter" && !!b.run?.(view));
    const head = state.selection.main.head, text = state.doc.toString();
    return `${text.slice(0, head)}|${text.slice(head)}`;
  };
  expect(enter("1. a\n   soft|\n2. b\n3. c")).toBe("1. a\n   soft\n2. |\n3. b\n4. c");
  expect(enter("1. a\n   so|ft\n2. b")).toBe("1. a\n   so\n2. |ft\n3. b");
  expect(enter("- a\n\n  second|\n")).toBe("- a\n\n  second\n  |\n");
});
