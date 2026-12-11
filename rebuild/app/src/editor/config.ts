// The editor settings (Settings → Editor), each in its own CodeMirror
// Compartment. Every note's state is created with the current settings; a
// change reconfigures the states on screen in place (one transaction per
// pane, nothing re-created), and a note that was off screen is brought up to
// date when it is next shown. Extensions are kept per value, so "is this
// state up to date" is an identity check.

import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { forceParsing, indentUnit, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { type ChangeSpec, ChangeSet, Compartment, EditorSelection, EditorState, type Extension, type Line, Prec, type SelectionRange, type StateCommand, type StateEffect, type Transaction } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { kept } from "../memo";
import { APP, defaults, type SettingsOf } from "../settings/schema";
import { autoConvertHTML } from "./clipboard";
import { backspaceList, closeCodeFence } from "./format";
import { folding } from "./fold";
import { frontmatterField } from "./frontmatter";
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
//   letter there could make a different block (`<address`), and neither is frontmatter.
//   Even a line of marks can change the parse (a math block runs on past a U+00A0 line
//   once it is "a", `*` U+00A0 `*` becomes emphasis), so a copy is used only where both
//   trees are parsed and the same at the caret and the rewritten lines.
// - It deletes them with the blanks around a caret, and its default Enter does too.
// So each caret's Enter is worked out on its own: its own copy, its own edit, changed to
// leave in place the odd spaces it would delete with blanks (those the user selected are
// replaced). If an edit deletes one with other text, the command steps aside for the next Enter.
const ODD_SPACE = /[^\S \t\r\n]/;
const ODD_SPACES = /[^\S \t\r\n]/g;
const MARKS_ONLY = /^(?:\s|>|[-+*]|\d+[.)])*$/;
/** Copies one Enter may parse (two per caret at most): past that, carets read the note as it is. */
const MAX_COPIES = 8;
const shape = (state: EditorState, pos: number, side: -1 | 1) => {
  const out: (string | number)[] = [];
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) out.push(n.name, n.from, n.to);
  return out.join();
};
/** The note with only this caret, as it is. */
const only = (state: EditorState, range: SelectionRange) =>
  state.selection.ranges.length === 1 && state.selection.main.eq(range) ? state : state.update({ selection: EditorSelection.create([range]) }).state;
/** Whether the tree CodeMirror reads (`syntaxTree`, not only the parse behind it) is parsed to `upto`. */
const parsed = (state: EditorState, upto: number) => syntaxTreeAvailable(state, upto) && syntaxTree(state).length >= upto;
/** The note with odd spaces on these adjacent lines read as "a", if both trees are parsed and the same there; else null. */
const readAs = (state: EditorState, range: SelectionRange, lines: Line[]) => {
  const from = lines[0].from, to = lines[lines.length - 1].to, { doc } = state;
  if (!parsed(state, Math.min(doc.length, to + 1))) return null;
  const copy = state.update({ changes: { from, to, insert: doc.sliceString(from, to).replace(ODD_SPACES, "a") }, selection: EditorSelection.create([range]), filter: false }).state;
  if (!parsed(copy, Math.min(doc.length, to + 1))) return null;
  const points: [number, -1 | 1][] = [[range.head, -1], [range.head, 1], ...lines.flatMap((l): [number, -1 | 1][] => [[l.from, 1], [l.to, -1]])];
  return points.every(([pos, side]) => shape(copy, pos, side) === shape(state, pos, side)) ? copy : null;
};
/** What CodeMirror's markup command reads for one caret: a copy with its line and the one above it rewritten, else its line alone, else the note. Exported for its tests. */
export const readForMarkup = (state: EditorState, range: SelectionRange, budget: { copies: number }) => {
  const { doc } = state, line = doc.lineAt(range.head), fm = state.field(frontmatterField, false);
  const rewrite = (l: Line) => ODD_SPACE.test(l.text) && MARKS_ONLY.test(l.text) && l.text.trim() !== "---" && !(fm && l.from <= fm.end);
  const own = rewrite(line) ? [line] : [];
  const above = line.number > 1 && rewrite(doc.line(line.number - 1)) ? [doc.line(line.number - 1)] : [];
  for (const lines of above.length && own.length ? [[...above, ...own], own] : [[...above, ...own]]) {
    if (!lines.length || budget.copies <= 0) break;
    budget.copies--;
    const copy = readAs(state, range, lines);
    if (copy) return copy;
  }
  return only(state, range);
};
/**
 * One caret's Enter edit, changed to leave in place the odd spaces it would delete with the
 * blanks around the caret: those before it end its line, those after it start the new one.
 * Odd spaces the user selected are replaced as usual. Kept in place rather than inserted
 * again, so carets whose blanks overlap each keep their own and none is doubled. Null if the
 * edit deletes one with other text.
 */
const keepOddSpaces = (state: EditorState, range: SelectionRange, tr: Transaction) => {
  const selected = state.selection.ranges.filter((r) => !r.empty), specs: ChangeSpec[] = [];
  const moves: { fromB: number; toB: number; shift: number; kept: number }[] = [];
  let lost = false, shift = 0;
  tr.changes.iterChanges((fromA, toA, fromB, toB, text) => {
    if (lost) return;
    let from = fromA, to = toA;
    const gone = state.doc.sliceString(fromA, toA);
    if ([...gone].some((c, i) => ODD_SPACE.test(c) && !selected.some((r) => r.from <= fromA + i && fromA + i < r.to))) {
      const before = state.doc.sliceString(fromA, range.from), after = state.doc.sliceString(range.to, toA);
      if (fromA > range.from || toA < range.to || !/^\s*$/.test(before + after)) { lost = true; return; }
      from = fromA + before.replace(/[ \t]+$/, "").length;
      to = range.to + after.length - after.replace(/^[ \t]+/, "").length;
    }
    moves.push({ fromB, toB, shift, kept: from - fromA });
    shift += from - fromA + toA - to;
    specs.push({ from, to, insert: text });
  }, true);
  if (lost) return null;
  const map = (pos: number) => {
    for (const m of moves) if (pos < m.fromB) return pos + m.shift; else if (pos <= m.toB) return pos + m.shift + m.kept;
    return pos + shift;
  };
  const { anchor, head } = tr.newSelection.main;
  return { changes: ChangeSet.of(specs, state.doc.length, state.lineBreak), range: EditorSelection.range(map(anchor), map(head)) };
};
/** Whether a caret, its line or the line above it holds an odd space (else Enter cannot lose one). */
const nearOddSpace = (state: EditorState) => state.selection.ranges.some((r) => {
  const { doc } = state, first = doc.lineAt(r.from);
  return ODD_SPACE.test(doc.sliceString(first.number > 1 ? doc.line(first.number - 1).from : first.from, doc.lineAt(r.to).to));
});
/**
 * An Enter command that keeps the odd spaces next to each caret. Each caret's edit is the
 * command's for that caret alone (on what `read` gives it), merged as CodeMirror merges carets.
 */
export const keepingOddSpaces = (command: StateCommand, read: (state: EditorState, range: SelectionRange, budget: { copies: number }) => EditorState = only) => (view: EditorView) => {
  const { state } = view;
  if (!nearOddSpace(state)) return command(view);
  const budget = { copies: MAX_COPIES }, edits: { changes: ChangeSet; range: SelectionRange }[] = [];
  for (const range of state.selection.ranges) {
    let made: Transaction | null = null;
    if (!command({ state: read(state, range, budget), dispatch: (tr) => { made = tr; } }) || !made) return false; // as CodeMirror: one caret declines, all do
    const kept = keepOddSpaces(state, range, made as Transaction);
    if (!kept) return false;
    edits.push(kept);
  }
  let i = 0;
  view.dispatch(state.update(state.changeByRange(() => edits[i++]), { scrollIntoView: true, userEvent: "input" }));
  return true;
};
const continueMarkupKeepingText = keepingOddSpaces(continueMarkup, readForMarkup);
const continueList = (view: EditorView) => {
  const { state } = view, heads = state.selection.ranges.map((r) => r.head);
  if (heads.some((h) => MARKUP_LINE.test(state.doc.lineAt(h).text))) forceParsing(view, Math.max(...heads), 100);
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
