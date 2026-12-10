// Typing `$` writes a formula's delimiters for you.
//
//   `$`            →  `$|$`      the caret between them
//   `$` again      →  `$$|$$`    a display formula (the pair just written is widened)
//   `$` at a `$`   →  steps over a closing `$` instead of adding another
//   Backspace      →  in an empty `$|$` or `$$|$$`, removes the pair
//   Enter          →  in an empty `$$|$$` alone on a line, opens a block: `$$`, the caret, `$$`
//   `$` on the empty line above the closing `$$` that Enter wrote  →  steps onto it (no second closer)
//   selected text  →  wrapped in `$…$` (Markdown pairing, config.ts)
//
// Money stays money. A `$` is only paired where a formula could start (after a space,
// an opening bracket, a quote or an emphasis mark, and before a space, a closing bracket or
// punctuation), never after a letter or a digit, never when the line already has a formula
// open, and a digit typed straight after a fresh `$|$` takes the closing `$` away again:
// "costs $5" stays "costs $5". Nothing happens in code, comments or properties, or after
// a backslash. Only the dollars Grove wrote are treated as its own (`closers`), so a `$`
// typed by hand is never removed or jumped over by a rule meant for the pair.

import { EditorSelection, type EditorState, MapMode, Prec, StateEffect, StateField, type TransactionSpec } from "@codemirror/state";
import { type Command, EditorView, keymap } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { inLiteral, openAt } from "./mathContext";

const addClosers = StateEffect.define<number[]>();

/** Where the closing `$` characters Grove wrote are, kept while the caret stays on their line. */
export const closers = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    let next = value;
    // A closer is the character after its position: once an edit deletes it, it is gone, and its
    // position is not carried onto a `$` that was typed or pasted next to it (TrackAfter).
    if (tr.docChanged && next.length) next = next.flatMap((p) => tr.changes.mapPos(p, 1, MapMode.TrackAfter) ?? []);
    for (const e of tr.effects) if (e.is(addClosers)) next = [...new Set([...next, ...e.value])];
    if (next.length && (tr.docChanged || tr.selection)) {
      const doc = tr.state.doc;
      const row = doc.lineAt(tr.state.selection.main.head).number;
      next = next.filter((p) => p >= 0 && p < doc.length && doc.sliceString(p, p + 1) === "$" && doc.lineAt(p).number === row);
    }
    return next.length === value.length && next.every((p, i) => p === value[i]) ? value : next;
  },
});

const setBlockCloser = StateEffect.define<number>();

/**
 * Where the closing `$$` line that Enter in `$$|$$` wrote starts, mapped through the typing of the
 * block's body, until that line changes or the caret goes past it. Only this closer is stepped
 * onto: a lone `$$` found by reading the lines could as well open the next block (S1208 RA review).
 */
export const blockCloser = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    if (next !== null && tr.docChanged) next = tr.changes.mapPos(next, 1, MapMode.TrackDel);
    for (const e of tr.effects) if (e.is(setBlockCloser)) next = e.value;
    if (next === null) return null;
    const { doc } = tr.state;
    const line = next <= doc.length ? doc.lineAt(next) : null;
    if (!line || line.from !== next || line.text !== "$$" || tr.state.selection.main.head > line.to) return null;
    return next;
  },
});

const ownCloser = (state: EditorState, pos: number) => state.field(closers, false)?.includes(pos) ?? false;

/** Whether `pos` is escaped by an odd run of backslashes before it. */
function escaped(state: EditorState, pos: number): boolean {
  let n = 0;
  while (pos - n > 0 && state.sliceDoc(pos - n - 1, pos - n) === "\\") n++;
  return n % 2 === 1;
}

/** Whether `pos` is on a formula's closing delimiter in the syntax tree (an inline formula's or a block's). */
function onClosingMark(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  for (let n: SyntaxNode | null = tree.resolveInner(pos, 1); n; n = n.parent) {
    if (n.name !== "InlineMath" && n.name !== "MathBlock") continue;
    const close = n.lastChild;
    if (close && close !== n.firstChild && pos >= close.from && pos < close.to) return true;
  }
  return false;
}

/**
 * When the caret is on an empty line directly above the closing `$$` that Enter in `$$|$$` wrote
 * (`blockCloser`), where that line starts; else null. Enter leaves the closer on its own line, so a
 * `$$` typed there out of habit is that closer, not a second one (which would open a block that
 * never ends).
 */
function closerBelow(state: EditorState, pos: number): number | null {
  const tracked = state.field(blockCloser, false);
  if (tracked === null || tracked === undefined) return null;
  const { doc } = state;
  const line = doc.lineAt(pos);
  if (line.text.trim() !== "" || line.number === doc.lines) return null;
  return doc.line(line.number + 1).from === tracked ? tracked : null;
}

const AFTER_OK = /[\s(\[{"'*_~=|>]/;
const BEFORE_OK = /[\s)\]}.,;:!?"'*_~=|<-]/;

/** The change a typed `$` makes at the caret `pos` (an empty selection), or null to let it be typed as it is. */
export function typedDollar(state: EditorState, pos: number): TransactionSpec | null {
  if (inLiteral(state, pos) || escaped(state, pos)) return null;
  const line = state.doc.lineAt(pos);
  const at = (from: number, to: number) => state.sliceDoc(from, to);
  const prev = at(pos - 1, pos);
  const next = at(pos, pos + 1);

  // On the empty line above a block's own closing `$$`: join that line and step over its first `$`.
  const closer = closerBelow(state, pos);
  if (closer !== null) {
    const close = state.doc.lineAt(closer);
    const markAt = line.from + close.text.indexOf("$");
    return {
      changes: { from: line.from, to: closer },
      selection: EditorSelection.cursor(markAt + 1),
      userEvent: "input.type",
    };
  }

  // `$|$` just written: widen it to `$$|$$`.
  if (prev === "$" && next === "$" && ownCloser(state, pos) && !ownCloser(state, pos - 1) && at(pos - 2, pos - 1) !== "$" && at(pos + 1, pos + 2) !== "$") {
    return {
      changes: [{ from: pos, insert: "$" }, { from: pos + 1, insert: "$" }],
      selection: EditorSelection.cursor(pos + 1),
      effects: addClosers.of([pos + 1, pos + 2]),
      userEvent: "input.type",
    };
  }

  // A closing `$` is in front of the caret: step over it.
  if (next === "$") {
    const open = openAt(state, pos);
    if (ownCloser(state, pos) || onClosingMark(state, pos) || open === "$" || (open === "$$" && prev !== "$")) {
      return { selection: EditorSelection.cursor(pos + 1), userEvent: "select" };
    }
    return null;
  }

  // A formula is already open on this line: this `$` closes it.
  if (openAt(state, pos) !== null) return null;
  // Not where a formula starts.
  if (pos > line.from && !AFTER_OK.test(prev)) return null;
  if (pos < line.to && !BEFORE_OK.test(next)) return null;
  return {
    changes: { from: pos, insert: "$$" },
    selection: EditorSelection.cursor(pos + 1),
    effects: addClosers.of([pos + 1]),
    userEvent: "input.type",
  };
}

/** A digit or a space typed in a fresh `$|$` is an amount or a plain dollar sign ("costs $5", "pay in $ or"): the closing `$` goes. */
export function typedDigit(state: EditorState, pos: number, digit: string): TransactionSpec | null {
  const at = (from: number, to: number) => state.sliceDoc(from, to);
  if (!/^[\d ]$/.test(digit) || at(pos - 1, pos) !== "$" || at(pos, pos + 1) !== "$") return null;
  if (!ownCloser(state, pos) || ownCloser(state, pos - 1) || at(pos - 2, pos - 1) === "$" || at(pos + 1, pos + 2) === "$") return null;
  return { changes: { from: pos, to: pos + 1, insert: digit }, selection: EditorSelection.cursor(pos + 1), userEvent: "input.type" };
}

/** Backspace in an empty pair the typing wrote: both characters go (`$$|$$` gives `$|$`). */
export function backspaceInPair(state: EditorState, pos: number): TransactionSpec | null {
  const at = (from: number, to: number) => state.sliceDoc(from, to);
  if (at(pos - 1, pos) !== "$" || at(pos, pos + 1) !== "$" || !ownCloser(state, pos) || ownCloser(state, pos - 1)) return null;
  // In `$$|$$` the inner two go, which leaves the `$|$` it was widened from.
  return {
    changes: { from: pos - 1, to: pos + 1 },
    selection: EditorSelection.cursor(pos - 1),
    userEvent: "delete.backward",
  };
}

/** Enter in `$$|$$` alone at the start of a line: a block, with the caret on the empty line inside it. */
export function enterInDisplayPair(state: EditorState, pos: number): TransactionSpec | null {
  const line = state.doc.lineAt(pos);
  if (line.from !== pos - 2 || line.text !== "$$$$" || inLiteral(state, pos)) return null;
  return {
    changes: { from: line.from, to: line.to, insert: "$$\n\n$$" },
    selection: EditorSelection.cursor(line.from + 3),
    effects: setBlockCloser.of(line.from + 4),
    userEvent: "input",
    scrollIntoView: true,
  };
}

const single = (view: EditorView) => {
  const { state } = view;
  const r = state.selection.main;
  return !state.readOnly && state.selection.ranges.length === 1 && r.empty ? r.head : null;
};

/** The typed character, as the input handler sees it. */
const dollarInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (text.length !== 1 || from !== to || view.composing) return false;
  const pos = single(view);
  if (pos === null || pos !== from) return false;
  const spec = text === "$" ? typedDollar(view.state, pos) : typedDigit(view.state, pos, text);
  if (!spec) return false;
  view.dispatch({ scrollIntoView: true, ...spec });
  return true;
});

const rule =
  (make: (state: EditorState, pos: number) => TransactionSpec | null): Command =>
  (view) => {
    const pos = single(view);
    const spec = pos === null ? null : make(view.state, pos);
    if (!spec) return false;
    view.dispatch(spec);
    return true;
  };

/** `$` pairing, with the keys that undo it. Shared by the note and its table cells. */
export const mathPairs = [
  closers,
  blockCloser,
  dollarInput,
  Prec.high(keymap.of([
    { key: "Backspace", run: rule(backspaceInPair) },
    { key: "Enter", run: rule(enterInDisplayPair) },
  ])),
];
