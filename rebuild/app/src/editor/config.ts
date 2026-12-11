// The editor settings (Settings → Editor), each in its own CodeMirror
// Compartment. Every note's state is created with the current settings; a
// change reconfigures the states on screen in place (one transaction per
// pane, nothing re-created), and a note that was off screen is brought up to
// date when it is next shown. Extensions are kept per value, so "is this
// state up to date" is an identity check.

import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { forceParsing, indentUnit, syntaxTree } from "@codemirror/language";
import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { type ChangeSpec, ChangeSet, Compartment, EditorSelection, EditorState, type Extension, type Line, Prec, type StateCommand, type StateEffect, type Transaction } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { kept } from "../memo";
import { APP, defaults, type SettingsOf } from "../settings/schema";
import { autoConvertHTML } from "./clipboard";
import { backspaceList, closeCodeFence } from "./format";
import { folding } from "./fold";
import { mathShortcutsOn } from "./mathHelp";
import { mathPairs } from "./mathPair";
import { propertiesDisplay } from "./properties";
import { webEmbedMode } from "./webEmbed";

/** The settings that are the editor's, under their app.json names. */
const KEYS = [
  "showLineNumber", "foldHeading", "foldIndent", "spellcheck", "autoPairBrackets",
  "autoPairMarkdown", "mathShortcuts", "autoConvertHTML", "smartIndentList", "useTab", "tabSize", "propertiesInDocument", "webEmbeds",
] as const;
export type EditorConfig = Pick<SettingsOf<"app.json">, (typeof KEYS)[number]>;

const NONE: Extension = [];

// Enter on an empty list item ends the list (or steps out one level) without
// leaving a blank line behind, as Obsidian does. CodeMirror's default would
// first turn a tight list loose. It reads the parsed tree, which in a long
// note just opened may not reach the caret yet: on a line that can be in a
// list or quote (a marker, ">" or indentation), parse that far first, for at
// most 100 ms, as the list commands in format.ts do. A plain line skips that.
const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });
const MARKUP_LINE = /^(?:\s|>|[-+*](?:\s|$)|\d+[.)])/;
// Enter on an empty quote line (nothing after its ">" marks) leaves the quote, or
// steps out one level, at once, as Obsidian does; CodeMirror's command only does that
// on a second empty quote line in a row. When the quote has text on the line above,
// the emptied line stays as the separator (blank, or ">" for an outer quote) and the
// caret goes below it: without it, text typed next would be a lazy continuation of the
// quote's paragraph and be drawn in the quote. After an empty quote line of the same
// depth, that line becomes the separator, so no stray ">" is left.
// "Empty" is Markdown's: only spaces and tabs besides the marks (a nonbreaking space is
// text), and every ">" must be a quote mark in the parse, not text or code.
const QUOTE_ONLY = /^([ \t>]*?)>[ \t]*$/;
const emptyQuote = (state: EditorState, line: Line) => {
  const outer = QUOTE_ONLY.exec(line.text)?.[1];
  if (outer === undefined) return null;
  const tree = syntaxTree(state);
  for (let i = line.text.indexOf(">"); i >= 0; i = line.text.indexOf(">", i + 1)) {
    if (tree.resolveInner(line.from + i, 1).name !== "QuoteMark") return null;
  }
  return outer;
};
const depth = (marks: string) => marks.split(">").length - 1;
const leaveQuote = (view: EditorView) => {
  const { state } = view, range = state.selection.main, line = state.doc.lineAt(range.head);
  if (state.selection.ranges.length > 1 || !range.empty) return false;
  const outer = emptyQuote(state, line);
  if (outer === null || range.head <= line.from + outer.length) return false;
  let quote: SyntaxNode | null = syntaxTree(state).resolveInner(line.from + outer.length, 1);
  while (quote && quote.name !== "Blockquote") quote = quote.parent;
  if (!quote) return false;
  const changes = [];
  let insert = outer;
  if (quote.from < line.from) {
    const above = state.doc.line(line.number - 1), aboveOuter = emptyQuote(state, above);
    if (aboveOuter === null) insert = outer.trimEnd() + state.lineBreak + outer;
    else if (depth(aboveOuter) === depth(outer)) changes.push({ from: above.from, to: above.to, insert: aboveOuter.trimEnd() });
  }
  changes.push({ from: line.from, to: line.to, insert });
  const change = state.changes(changes);
  view.dispatch({ changes: change, selection: { anchor: change.mapPos(line.to, 1) }, scrollIntoView: true, userEvent: "input" });
  return true;
};
// CodeMirror reads blank with JavaScript's \s, which takes a nonbreaking space and the
// like (U+00A0, U+2007, U+202F...), text to Markdown. Two ways that loses text:
// - A line of only quote or list marks and such characters looks empty to it, so it
//   clears the line (an empty list item, or two empty quote lines). On those lines,
//   and only those, it reads a copy where the characters are "a" (the same length, so
//   its edit applies to the real text). A line with other text is never rewritten, as a
//   letter there could make a different block (`<address`). Even a line of marks can
//   change Grove's own parsers, which also read blank with \s (a math block runs on
//   past a U+00A0 line once it is "a"), so the copy is used only where its syntax tree
//   is the note's at every caret and rewritten line: first with the lines above the
//   carets, then with the carets' own lines only, else not at all.
// - It deletes them with the blanks before a caret, and its default Enter with those
//   after it too. `keepOddSpaces` puts them back.
const ODD_SPACE = /[^\S \t\r\n]/;
const ODD_SPACES = /[^\S \t\r\n]/g;
const MARKS_ONLY = /^(?:\s|>|[-+*]|\d+[.)])*$/;
const shape = (state: EditorState, pos: number, side: -1 | 1) => {
  const out: (string | number)[] = [];
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) out.push(n.name, n.from);
  return out.join();
};
/** The note with odd spaces on these lines read as "a", if its syntax tree stays the note's there; null if not. */
const readAs = (state: EditorState, lines: Line[]) => {
  if (!lines.length) return state;
  const changes: { from: number; to: number }[] = []; // one change per caret, never the text between carets
  for (const l of lines) {
    const last = changes[changes.length - 1];
    if (last && last.to + 1 === l.from) last.to = l.to;
    else changes.push({ from: l.from, to: l.to });
  }
  const { doc } = state;
  const copy = state.update({ changes: changes.map((c) => ({ ...c, insert: doc.sliceString(c.from, c.to).replace(ODD_SPACES, "a") })), selection: state.selection, filter: false }).state;
  const points: [number, -1 | 1][] = [...state.selection.ranges.map((r): [number, -1] => [r.head, -1]), ...lines.flatMap((l): [number, -1 | 1][] => [[l.from, 1], [l.to, -1]])];
  return points.every(([pos, side]) => shape(copy, pos, side) === shape(state, pos, side)) ? copy : null;
};
/**
 * An Enter edit with the odd spaces it deleted, with the blanks next to a caret, put back:
 * those before the caret end its line, those after it start the new one. Each caret's own
 * edit is repaired on its own (CodeMirror puts the caret at the end of what it inserted).
 */
const keepOddSpaces = (state: EditorState, tr: Transaction) => {
  const ranges = state.selection.ranges, heads = tr.newSelection.ranges, fix: ChangeSpec[] = [];
  if (heads.length !== ranges.length) return null;
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const head = ranges[heads.findIndex((r) => r.head === toB)]?.head;
    if (fromA === toA || inserted.lines < 2 || head === undefined || head < fromA || head > toA) return;
    const gone = state.doc.sliceString(fromA, toA);
    if (!/^\s+$/.test(gone) || !ODD_SPACE.test(gone)) return;
    const before = gone.slice(0, head - fromA).replace(/[ \t]+$/, ""), after = gone.slice(head - fromA).replace(/^[ \t]+/, "");
    if (before) fix.push({ from: fromB, insert: before });
    if (after) fix.push({ from: toB, insert: after });
  }, true);
  if (!fix.length) return null;
  const extra = ChangeSet.of(fix, tr.newDoc.length, state.lineBreak);
  return { changes: tr.changes.compose(extra), selection: tr.newSelection.map(extra), scrollIntoView: true, userEvent: "input" };
};
/** A command whose Enter keeps the odd spaces next to each caret. `read` is the state it reads, the same length as the view's. */
export const keepingOddSpaces = (command: StateCommand, read?: (state: EditorState) => EditorState) => (view: EditorView) => {
  const { state } = view;
  let made: Transaction | null = null;
  if (!command({ state: read ? read(state) : state, dispatch: (tr) => { made = tr; } }) || !made) return false;
  const tr: Transaction = made;
  view.dispatch(keepOddSpaces(state, tr) ?? (tr.startState === state ? tr : { changes: tr.changes, selection: tr.newSelection, scrollIntoView: true, userEvent: "input" }));
  return true;
};
const continueMarkupKeepingText = keepingOddSpaces(continueMarkup, (state) => {
  const { doc } = state, near: Line[] = [], own: Line[] = [];
  for (const range of state.selection.ranges) {
    const line = doc.lineAt(range.head);
    if (line.number > 1) near.push(doc.line(line.number - 1));
    near.push(line);
    own.push(line);
  }
  const marks = (lines: Line[]) => [...new Map(lines.filter((l) => ODD_SPACE.test(l.text) && MARKS_ONLY.test(l.text)).map((l) => [l.number, l])).values()].sort((a, b) => a.from - b.from);
  return readAs(state, marks(near)) ?? readAs(state, marks(own)) ?? state;
});
const continueList = (view: EditorView) => {
  const head = view.state.selection.main.head;
  if (MARKUP_LINE.test(view.state.doc.lineAt(head).text)) forceParsing(view, head, 100);
  return leaveQuote(view) || continueMarkupKeepingText(view);
};
const smartLists = Prec.high(
  keymap.of([
    { key: "Enter", run: continueList },
    { key: "Backspace", run: backspaceList },
  ]),
);

const brackets = (pairBrackets: boolean, pairMarkdown: boolean) => [
  EditorState.languageData.of(() => [{ closeBrackets: { brackets: [
    ...(pairBrackets ? ["(", "[", "{", '\"'] : []), ...(pairMarkdown ? ["`", "*"] : []),
  ] } }]),
  closeBrackets(),
  keymap.of(closeBracketsKeymap),
];

// Obsidian's "Auto-pair Markdown syntax": typing one of these with text
// selected wraps the selection in it and keeps it selected, so ** around a
// word is two key presses.
const MARKDOWN_PAIRS = "*_`=~$";
const markdownPairs = EditorView.inputHandler.of((view, _from, _to, text) => {
  if (text.length !== 1 || !MARKDOWN_PAIRS.includes(text)) return false;
  const { state } = view;
  if (state.readOnly || state.selection.ranges.every((r) => r.empty)) return false;
  view.dispatch(
    state.changeByRange((r) =>
      r.empty
        ? { changes: { from: r.from, insert: text }, range: EditorSelection.cursor(r.from + 1) }
        : {
            changes: [
              { from: r.from, insert: text },
              { from: r.to, insert: text },
            ],
            range: EditorSelection.range(r.anchor + 1, r.head + 1),
          },
    ),
    { userEvent: "input.type", scrollIntoView: true },
  );
  return true;
});

const spellcheck = [true, false].map((on) =>
  EditorView.contentAttributes.of({
    spellcheck: String(on),
    autocorrect: on ? "on" : "off",
    autocapitalize: on ? "sentences" : "off",
  }),
);

const memo = new Map<string, Extension>();
const cached = (key: string, make: () => Extension) => kept(memo, key, make);

/** Pairing shared by the note and its nested cell editors, without block-level Enter commands. */
export function pairingExtensions(c: EditorConfig = current): Extension {
  return cached(`pairs:${c.autoPairBrackets}:${c.autoPairMarkdown}`, () => [
    c.autoPairBrackets || c.autoPairMarkdown ? brackets(c.autoPairBrackets, c.autoPairMarkdown) : NONE,
    c.autoPairMarkdown ? [markdownPairs, mathPairs] : NONE,
  ]);
}

const PARTS: { compartment: Compartment; ext: (c: EditorConfig) => Extension }[] = [
  { compartment: new Compartment(), ext: (c) => (c.showLineNumber ? cached("lines", () => lineNumbers()) : NONE) },
  {
    compartment: new Compartment(),
    ext: (c) => (c.foldHeading || c.foldIndent ? cached(`fold:${c.foldHeading}:${c.foldIndent}`, () => folding(c.foldHeading, c.foldIndent)) : NONE),
  },
  { compartment: new Compartment(), ext: (c) => cached(`html:${c.autoConvertHTML}`, () => autoConvertHTML.of(c.autoConvertHTML)) },
  { compartment: new Compartment(), ext: (c) => spellcheck[c.spellcheck ? 0 : 1] },
  {
    compartment: new Compartment(), ext: (c) => cached(`typing:${c.autoPairBrackets}:${c.autoPairMarkdown}`, () => [
      pairingExtensions(c),
      c.autoPairMarkdown ? Prec.highest(keymap.of([{ key: "Enter", run: closeCodeFence }])) : NONE,
    ]),
  },
  { compartment: new Compartment(), ext: (c) => (c.smartIndentList ? smartLists : NONE) },
  {
    compartment: new Compartment(),
    ext: (c) =>
      cached(`indent:${c.useTab}:${c.tabSize}`, () => [
        indentUnit.of(c.useTab ? "\t" : " ".repeat(c.tabSize)),
        EditorState.tabSize.of(c.tabSize),
      ]),
  },
  { compartment: new Compartment(), ext: (c) => cached(`properties:${c.propertiesInDocument}`, () => propertiesDisplay.of(c.propertiesInDocument)) },
  { compartment: new Compartment(), ext: (c) => cached(`mathkeys:${c.mathShortcuts}`, () => mathShortcutsOn.of(c.mathShortcuts)) },
  { compartment: new Compartment(), ext: (c) => cached(`web:${c.webEmbeds}`, () => webEmbedMode.of(c.webEmbeds)) },
];

let current: EditorConfig = defaults(APP);

/** Set the editor settings (the app.json settings; the others are left alone). Returns whether any changed. */
export function setEditorConfig(next: EditorConfig): boolean {
  const changed = KEYS.some((k) => next[k] !== current[k]);
  current = { ...next };
  return changed;
}

/** The settings' extensions for a new note state. */
export function configExtensions(): Extension {
  return PARTS.map((p) => p.compartment.of(p.ext(current)));
}

/** What a state needs to match the current settings (nothing if it already does). */
export function configEffects(state: EditorState): StateEffect<unknown>[] {
  const effects: StateEffect<unknown>[] = [];
  for (const p of PARTS) {
    const want = p.ext(current);
    if (p.compartment.get(state) !== want) effects.push(p.compartment.reconfigure(want));
  }
  return effects;
}
