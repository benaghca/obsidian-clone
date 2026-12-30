// The editor settings (Settings → Editor), each in its own CodeMirror
// Compartment. Every note's state is created with the current settings; a
// change reconfigures the states on screen in place (one transaction per
// pane, nothing re-created), and a note that was off screen is brought up to
// date when it is next shown. Extensions are kept per value, so "is this
// state up to date" is an identity check.

import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { ensureSyntaxTree, forceParsing, indentUnit, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { type ChangeSpec, ChangeSet, Compartment, EditorSelection, EditorState, type Extension, type Line, Prec, type SelectionRange, type StateCommand, type StateEffect, Transaction, type TransactionSpec } from "@codemirror/state";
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
/**
 * Copies one Enter may parse (two per caret at most): past that, carets read the note as it is. A count and not
 * a time: a time limit let a busy machine decide whether Enter goes on with a list or a quote (S1208 TU).
 */
const MAX_COPIES = 8;
type Budget = { copies: number };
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
const readAs = (state: EditorState, range: SelectionRange, lines: Line[], budget: Budget) => {
  const from = lines[0].from, to = lines[lines.length - 1].to, { doc } = state;
  const upto = Math.min(doc.length, Math.max(to, doc.lineAt(range.head).to) + 1); // the rewritten lines and the caret's
  if (!parsed(state, upto)) return null;
  budget.copies--;
  let copy = state.update({ changes: { from, to, insert: doc.sliceString(from, to).replace(ODD_SPACES, "a") }, selection: EditorSelection.create([range]), filter: false }).state;
  if (!parsed(copy, upto)) {
    // CodeMirror stops a parse after 20 ms, which one pause of a busy machine takes: let it finish, in the time `parseMarkup` has.
    if (!ensureSyntaxTree(copy, upto, 100)) {
      budget.copies = 0; // the next would take as long
      return null;
    }
    copy = copy.update({}).state; // hands it the tree
    if (!parsed(copy, upto)) return null;
  }
  const points: [number, -1 | 1][] = [[range.head, -1], [range.head, 1], ...lines.flatMap((l): [number, -1 | 1][] => [[l.from, 1], [l.to, -1]])];
  return points.every(([pos, side]) => shape(copy, pos, side) === shape(state, pos, side)) ? copy : null;
};
/** What CodeMirror's markup command reads for one caret: a copy with its line and the one above it rewritten, else its line alone, else the note. Exported for its tests. */
export const readForMarkup = (state: EditorState, range: SelectionRange, budget: Budget) => {
  const { doc } = state, line = doc.lineAt(range.head), fm = state.field(frontmatterField, false);
  const rewrite = (l: Line) => ODD_SPACE.test(l.text) && MARKS_ONLY.test(l.text) && l.text.trim() !== "---" && !(fm && l.from <= fm.end);
  const own = rewrite(line) ? [line] : [];
  const above = line.number > 1 && rewrite(doc.line(line.number - 1)) ? [doc.line(line.number - 1)] : [];
  for (const lines of above.length && own.length ? [[...above, ...own], own] : [[...above, ...own]]) {
    if (!lines.length || budget.copies <= 0) break;
    const copy = readAs(state, range, lines, budget);
    if (copy) return copy;
  }
  return only(state, range);
};
/**
 * One caret's Enter edit, changed to leave in place the odd spaces it would delete with the
 * blanks around the caret: those before it end its line, those after it start the new one.
 * What the caret selected is replaced as usual. Kept in place rather than inserted again, so
 * carets whose blanks overlap each keep their own and none is doubled. Null if the edit deletes
 * one with other text. Positions, not string indexes, so a character outside the BMP counts two.
 */
const keepOddSpaces = (state: EditorState, range: SelectionRange, tr: Transaction) => {
  const { doc } = state, specs: ChangeSpec[] = [], moves: { fromB: number; toB: number; shift: number; kept: number }[] = [];
  const odd = (from: number, to: number) => from < to && ODD_SPACE.test(doc.sliceString(from, to));
  let lost = false, shift = 0;
  tr.changes.iterChanges((fromA, toA, fromB, toB, text) => {
    if (lost) return;
    let from = fromA, to = toA;
    if (odd(fromA, Math.min(toA, range.from)) || odd(Math.max(fromA, range.to), toA)) {
      if (fromA > range.from || toA < range.to) { lost = true; return; }
      const before = doc.sliceString(fromA, range.from), after = doc.sliceString(range.to, toA);
      if (!/^\s*$/.test(before + after)) { lost = true; return; }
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
  return { changes: ChangeSet.of(specs, doc.length, state.lineBreak), range: EditorSelection.range(map(anchor), map(head)) };
};
/**
 * Whether Enter could lose an odd space: one on a caret's line, the line above it, or the line
 * where a selection ends. The middle of a selection is replaced anyway, so it is not scanned.
 */
const nearOddSpace = (state: EditorState) => state.selection.ranges.some((r) => {
  const { doc } = state, first = doc.lineAt(r.from), last = doc.lineAt(r.to);
  return ODD_SPACE.test(doc.sliceString(first.number > 1 ? doc.line(first.number - 1).from : first.from, first.to)) || ODD_SPACE.test(last.text);
});
type Edit = { changes: ChangeSet; range: SelectionRange };
/**
 * Whether one caret's markup edit reaches another caret or its edit, or another caret's line away
 * from its own. CodeMirror's own multi-caret markup Enter does that: two carets in an ordered list
 * renumber the same marker ("4" twice gives "44."), and two empty quote lines in a row clear the
 * marker of the line above, where another caret may be. An edit that removes text (a marker, or
 * what a caret selected) may not even touch another caret or edit. Edits that only insert, or trim
 * blanks, may meet or overlap ("> a| |b": an insertion at the space, and the next caret's trim of
 * it): every insertion stays and only blanks go, as CodeMirror's own multi-caret Enter has it. Odd
 * spaces are out of the trims by then. Sorted, so many carets cost little more than one each.
 */
const crosses = (state: EditorState, edits: Edit[]) => {
  const { doc } = state, ranges = state.selection.ranges;
  type Item = { from: number; to: number; owner: number; hard: boolean };
  const items: Item[] = ranges.map((r, owner) => ({ from: r.from, to: r.to, owner, hard: false }));
  const lines = ranges.map((r) => [doc.lineAt(r.from).from, doc.lineAt(r.to).to]), away: Item[] = [];
  edits.forEach((e, owner) => e.changes.iterChanges((from, to) => {
    const item = { from, to, owner, hard: !/^\s*$/.test(doc.sliceString(from, to)) };
    items.push(item);
    if (from < lines[owner][0] || to > lines[owner][1]) away.push(item);
  }, true));
  items.sort((a, b) => a.from - b.from);
  for (let k = 0; k < items.length; k++)
    for (let m = k + 1; m < items.length && items[m].from <= items[k].to; m++)
      if (items[k].owner !== items[m].owner && (items[k].hard || items[m].hard)) return true;
  // An edit off its caret's lines may not touch another caret's lines (sorted with the carets).
  return away.some((e) => {
    let lo = 0, hi = lines.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (lines[mid][1] < e.from) lo = mid + 1; else hi = mid; }
    for (let j = lo; j < lines.length && lines[j][0] <= e.to; j++) if (j !== e.owner) return true;
    return false;
  });
};
/**
 * An Enter command that keeps the odd spaces next to each caret. Each caret's edit is the
 * command's for that caret alone (on what `read` gives it), merged as CodeMirror merges carets.
 * For markup with several carets that is always done, and if one caret's edit reaches another
 * caret's lines, the command steps aside for the default Enter, which keeps every caret's text.
 */
export const keepingOddSpaces = (command: StateCommand, read: (state: EditorState, range: SelectionRange, budget: Budget) => EditorState = only, markup = false) => (view: EditorView) => {
  const { state } = view, { ranges } = state.selection;
  if (!(markup && ranges.length > 1) && !nearOddSpace(state)) return command(view);
  const budget = { copies: MAX_COPIES }, edits: Edit[] = [];
  for (const range of ranges) {
    let made: Transaction | null = null;
    if (!command({ state: read(state, range, budget), dispatch: (tr) => { made = tr; } }) || !made) return false; // as CodeMirror: one caret declines, all do
    const edit = keepOddSpaces(state, range, made as Transaction);
    if (!edit) return false;
    edits.push(edit);
  }
  if (markup && crosses(state, edits)) return false;
  let i = 0;
  view.dispatch(state.update(state.changeByRange(() => edits[i++]), { scrollIntoView: true, userEvent: "input" }));
  return true;
};
const continueMarkupKeepingText = keepingOddSpaces(continueMarkup, readForMarkup, true);
/** Parse (at most 100 ms, a note just opened) up to the farthest caret on a line of markup; plain-text carets need no tree. */
const parseMarkup = (view: EditorView) => {
  const { state } = view, heads = state.selection.ranges.map((r) => r.head).filter((h) => MARKUP_LINE.test(state.doc.lineAt(h).text));
  if (heads.length) forceParsing(view, Math.max(...heads), 100);
};
/**
 * A task whose box CodeMirror does not continue (`[ ]` and `[x]` it does), with text after the box,
 * and the caret in that text. `- [/] a` is one (S1208 TH). Several carets are left to CodeMirror.
 */
const customTaskAt = (state: EditorState) => {
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  const head = state.selection.main.head, line = state.doc.lineAt(head);
  const m = /^([ \t]*(?:>[ \t]*)*(?:[-+*]|\d+[.)])[ \t]+)\[([^\]\n])\][ \t]+(\S.*)$/.exec(line.text);
  // A nonbreaking space in the box is not a task (S1208 SE). CodeMirror already continues [ ] and [x].
  return !!m && m[2] !== "x" && !/\s/.test(m[2]) && head >= line.from + line.text.length - m[3].length;
};
/** The marker CodeMirror wrote for the next item, with an empty task box when that line has none. */
const withEmptyTask = (insert: string) => insert.replace(/^(\n?)([ \t]*(?:>[ \t]*)*(?:[-+*]|\d+[.)])[ \t]+)(?!\[[^\]\n]\][ \t])/, "$1$2[ ] ");
/** Enter's transaction, with `[ ] ` on the new item when a custom task was continued. One undo step. */
const blankCustomTask = (tr: Transaction): Transaction | null => {
  if (!customTaskAt(tr.startState) || tr.newSelection.ranges.length !== 1 || !tr.newSelection.main.empty) return null;
  const caret = tr.newSelection.main.head, line = tr.newDoc.lineAt(caret);
  const m = /^([ \t]*(?:>[ \t]*)*(?:[-+*]|\d+[.)])[ \t]+)(\[[^\]\n]\][ \t]+)?/.exec(line.text);
  if (!m || m[2]) return null;
  const at = line.from + m[1].length;
  const extra = ChangeSet.of([{ from: at, insert: "[ ] " }], tr.newDoc.length);
  return tr.startState.update({
    changes: tr.changes.compose(extra),
    selection: EditorSelection.cursor(extra.mapPos(caret, 1)),
    scrollIntoView: true,
    userEvent: "input",
    filter: false,
  });
};
/** Run `command` with its first dispatch replaced by `amend`. */
const amending = (view: EditorView, amend: (tr: Transaction) => Transaction, command: () => boolean) => {
  const own = Object.prototype.hasOwnProperty.call(view, "dispatch");
  const original = view.dispatch;
  view.dispatch = ((...input: TransactionSpec[]) => {
    const tr = input.length === 1 && input[0] instanceof Transaction ? input[0] : view.state.update(...input);
    original.call(view, amend(tr));
  }) as EditorView["dispatch"];
  try {
    return command();
  } finally {
    if (own) view.dispatch = original;
    else delete (view as { dispatch?: EditorView["dispatch"] }).dispatch;
  }
};
const continueList = (view: EditorView) => {
  // Reading view is read-only. Enter must not split a list or a quote and then save (S1208 TH, TK).
  if (view.state.readOnly) return false;
  parseMarkup(view);
  const run = () => leaveQuote(view) || nextItem(view) || continueMarkupKeepingText(view);
  return customTaskAt(view.state) ? amending(view, (tr) => blankCustomTask(tr) ?? tr, run) : run();
};

// Shift+Enter in a list (S1208 TE), as Obsidian has it: the item goes on on a new line, its text
// under the item's, and Enter there starts the next item. CodeMirror's Shift+Enter put the line at
// the margin, and the next Enter was then out of the list.
const BLOCK = /^(?:FencedCode|CodeBlock|HTMLBlock|Table)$/;
const inBlock = (state: EditorState, pos: number) => {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) if (BLOCK.test(n.name)) return true;
  return false;
};
/** The innermost list item around `pos` whose own text it is in, not code or a table in it. */
const itemAt = (state: EditorState, pos: number): SyntaxNode | null => {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (BLOCK.test(n.name)) return null;
    if (n.name === "ListItem") return n;
  }
  return null;
};
const ITEM_MARK = /^(?:[-+*]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?/;
const softBreak = (view: EditorView) => {
  parseMarkup(view);
  const { state } = view, { main } = state.selection, line = state.doc.lineAt(main.head);
  if (state.readOnly || !main.empty || state.selection.ranges.length > 1 || !MARKUP_LINE.test(line.text)) return false;
  const item = itemAt(state, main.head);
  // A quote's next line is quoted.
  if (!item) return /^[ \t]*>/.test(line.text) && !inBlock(state, main.head) && continueList(view);
  let indent = /^[ \t>]*/.exec(line.text)![0];
  if (item.from >= line.from) {
    const at = item.from - line.from, mark = ITEM_MARK.exec(line.text.slice(at))?.[0];
    if (!mark || main.head < item.from + mark.length) return false;
    indent = (line.text.slice(0, at) + mark.replace(/\S/g, " ")).replace(/[^\s>]/g, " ");
  } else if (!indent || main.head < line.from + indent.length) return false;
  view.dispatch(state.update(state.replaceSelection(state.lineBreak + indent), { scrollIntoView: true, userEvent: "input" }));
  return true;
};
/** Enter on a line Shift+Enter began: the item CodeMirror's Enter would start from the item's first line, put here. */
const nextItem = (view: EditorView) => {
  const { state } = view, { main } = state.selection, line = state.doc.lineAt(main.head);
  if (!main.empty || state.selection.ranges.length > 1) return false;
  const text = /^[ \t>]*[ \t](?=\S)/.exec(line.text)?.[0];
  if (!text || main.head < line.from + text.length) return false;
  const item = itemAt(state, main.head), first = item && state.doc.lineAt(item.from);
  const paragraph = item?.getChild("Paragraph") ?? item?.getChild("Task");
  // Only the item's first paragraph: a later one is written under the item on purpose.
  if (!first || first.from >= line.from || !paragraph || paragraph.from > first.to || paragraph.to < line.from) return false;
  let made: Transaction | null = null;
  if (!continueMarkup({ state: only(state, EditorSelection.cursor(first.to)), dispatch: (tr) => { made = tr; } }) || !made) return false;
  const changes: ChangeSpec[] = [];
  let insert = "";
  (made as Transaction).changes.iterChanges((from, to, _fromB, _toB, added) => {
    if (to <= first.to) insert += added.toString();
    else changes.push({ from, to, insert: added }); // the numbers of the items below
  });
  if (!insert) return false;
  // The item began as a custom task (`- [/]`). CodeMirror continues that as a plain bullet (S1208 TH, TK).
  if (/^[ \t]*(?:>[ \t]*)*(?:[-+*]|\d+[.)])[ \t]+\[[^\s\]x]\][ \t]+\S/.test(first.text)) insert = withEmptyTask(insert);
  changes.push({ from: main.head, insert });
  view.dispatch(state.update({ changes, selection: { anchor: main.head + insert.length }, scrollIntoView: true, userEvent: "input" }));
  return true;
};
const smartLists = Prec.high(
  keymap.of([
    { key: "Enter", run: continueList, shift: softBreak },
    { key: "Backspace", run: backspaceList },
  ]),
);

// The third backtick of a code fence is one backtick (S1208 TE, TG). CodeMirror pairs it unless the line starts
// a paragraph, so right under a line of text or in a list "```" became "````": Enter took the stray one along
// into the code, the fence was not closed, and the rest of the note became code.
const fenceTick = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view, { main, ranges } = state.selection;
  if (text !== "`" || state.readOnly || from !== main.from || to !== main.to) return false;
  if (!ranges.every((r) => r.empty && state.sliceDoc(Math.max(0, r.head - 2), r.head) === "``" && state.sliceDoc(r.head, r.head + 1) !== "`")) return false;
  view.dispatch(state.replaceSelection(text), { userEvent: "input.type", scrollIntoView: true });
  return true;
});

const brackets = (pairBrackets: boolean, pairMarkdown: boolean) => [
  EditorState.languageData.of(() => [{ closeBrackets: { brackets: [
    ...(pairBrackets ? ["(", "[", "{", '\"'] : []), ...(pairMarkdown ? ["`", "*"] : []),
  ] } }]),
  pairMarkdown ? fenceTick : NONE,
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
