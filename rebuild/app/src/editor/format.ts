// Editor formatting commands for the Format / Paragraph / Insert menus, the
// command palette and their hotkeys: wrap or unwrap the selection in
// markdown markers, set the kind of the selected lines (heading, list, task,
// quote, body), and insert blocks. Each is a CodeMirror StateCommand, so it
// works on a bare EditorState in tests. They run only when invoked, never as
// part of typing.

import { indentLess, indentMore, invertedEffects, isolateHistory } from "@codemirror/commands";
import { deleteMarkupBackward } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, indentString, indentUnit, syntaxTree } from "@codemirror/language";
import { type ChangeDesc, ChangeSet, countColumn, EditorSelection, type EditorState, type Extension, type Line, StateEffect, StateField, type StateCommand, type Text, Transaction, type TransactionSpec } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { frontmatterField, readFrontmatter } from "./frontmatter";

type Target = { state: EditorState; dispatch: (tr: Transaction) => void };

const update = (target: Target, spec: TransactionSpec) =>
  target.dispatch(target.state.update(spec, { scrollIntoView: true, userEvent: "input.format" }));

/** A pair of markers a format key put around `from`–`to`, whose text was `text`. */
type Wrapped = { marker: string; from: number; to: number; text: string };

/** `w` after `changes`, or null if they touched either marker. */
function mapWrapped(w: Wrapped, changes: ChangeDesc): Wrapped | null {
  const m = w.marker.length, from = changes.mapPos(w.from, -1), to = changes.mapPos(w.to, 1);
  return from - changes.mapPos(w.from - m, 1) === m && changes.mapPos(w.to + m, -1) - to === m ? { ...w, from, to } : null;
}

const wrote = StateEffect.define<Wrapped[]>({ map: (list, changes) => list.flatMap((w) => mapWrapped(w, changes) ?? []) });

/**
 * The markers the format keys wrote, for the key to take the same ones off again where their text alone does
 * not tell them from the note's own: Ctrl+B on the rate of `x*rate` in code gives `x***rate**` (review r3).
 * A pair is forgotten once its text is edited, other than by a format key. The last 100 are kept.
 */
const wrappedField = StateField.define<Wrapped[]>({
  create: () => [],
  update(list, tr) {
    const added = tr.effects.flatMap((e) => (e.is(wrote) ? e.value : []));
    if (!added.length && (!list.length || !tr.docChanged)) return list;
    const doc: Text = tr.newDoc, format = tr.isUserEvent("input.format");
    const kept = list.flatMap((w) => {
      const now = mapWrapped(w, tr.changes);
      return now ? [format ? { ...now, text: doc.sliceString(now.from, now.to) } : now] : [];
    }).filter((w) => !added.some((a) => a.marker === w.marker && a.from === w.from && a.to === w.to));
    return [...kept, ...added].slice(-100).filter(({ marker, from, to, text }) =>
      doc.sliceString(from - marker.length, from) === marker && doc.sliceString(to, to + marker.length) === marker && doc.sliceString(from, to) === text);
  },
});

/** Undo and redo bring back what was known of the text they bring back. */
export const wrappedMarks: Extension = [
  wrappedField,
  invertedEffects.of((tr) => {
    const list = tr.startState.field(wrappedField);
    return tr.docChanged && list.length ? [wrote.of(list)] : [];
  }),
];

/** The markers a format key wrote around `part` (inside or outside it, or its edge within
 * one: the parser may pair only some of a run's stars), through others it wrote in between. */
function writtenMarks(state: EditorState, part: { from: number; to: number }, marker: string): { from: number; to: number }[] | null {
  const list = state.field(wrappedField, false) ?? [];
  let { from, to } = part;
  for (;;) {
    const around = list.filter((w) => w.from - w.marker.length <= from && from <= w.from && w.to <= to && to <= w.to + w.marker.length);
    const own = around.find((w) => w.marker === marker);
    if (own) return [{ from: own.from - marker.length, to: own.from }, { from: own.to, to: own.to + marker.length }];
    const next = around.find((w) => w.from - w.marker.length < from || w.to + w.marker.length > to);
    if (!next) return null;
    (from = next.from - next.marker.length), (to = next.to + next.marker.length);
  }
}

/**
 * Wrap each selection in `marker` (or unwrap it if it already is). With no
 * selection, the word around an interior caret is formatted; elsewhere an
 * empty pair is inserted with the caret inside it, or removed if already empty.
 */
export const toggleWrap =
  (marker: string): StateCommand =>
  ({ state, dispatch }) => {
    const m = marker.length;
    // "*" must not unwrap one side of a "**" pair.
    const isMarker = (from: number, to: number) =>
      state.sliceDoc(from, to) === marker &&
      (m > 1 || (state.sliceDoc(from - 1, from) !== marker && state.sliceDoc(to, to + 1) !== marker));
    // Whether `pos` starts the closing marker of a span the parser matched with an opener before it: an
    // emphasis, strikethrough, code, math or comment ending in this marker. A list's bullet, a star in code
    // or an escaped one is no opener, and a span's opening marker is no closer.
    const closesAt = (pos: number) => {
      if (state.sliceDoc(pos, pos + m) !== marker) return false;
      const tree = ensureSyntaxTree(state, Math.min(state.doc.length, pos + m), 50) ?? syntaxTree(state);
      for (let node: SyntaxNode | null = tree.resolveInner(pos, 1); node; node = node.parent) {
        const close = node.lastChild;
        if (node.from < pos && node.to === pos + m && close && close !== node.firstChild && close.from === pos && /Mark$/.test(close.name)) return true;
        if (node.from < pos) break;
      }
      return false;
    };
    const changes = state.changeByRange((range) => {
      const word = range.empty ? state.wordAt(range.head) : null;
      const target = word && word.from < range.head && range.head < word.to ? word : range;
      const { from, to } = target;
      if (target.empty) {
        // An empty pair the key wrote comes off again, whatever is beside it (review r8).
        const own = writtenMarks(state, target, marker);
        if (own) return { changes: own, range: EditorSelection.cursor(state.changes(own).mapPos(from)) };
        const outside = from >= m && isMarker(from - m, from) && isMarker(to, to + m);
        // The stars of an empty comment in code ("/****/") are not an empty pair (review r7).
        const comment = outside && marker[0] === "*" && (state.sliceDoc(from - m - 1, from - m) === "/" || state.sliceDoc(to + m, to + m + 1) === "/") && literalAt(syntaxTree(state), from);
        if (outside && !comment) return { changes: { from: from - m, to: to + m }, range: EditorSelection.cursor(from - m) };
        // At the end of a span (Ctrl+B, a word, Ctrl+B): the caret steps past its closing marker, as in
        // Obsidian, and nothing is inserted.
        if (closesAt(from)) return { range: EditorSelection.cursor(from + m) };
        return { changes: { from, insert: marker + marker }, effects: wrote.of([{ marker, from: from + m, to: from + m, text: "" }]), range: EditorSelection.cursor(from + m) };
      }
      // What is wrapped, as in Obsidian: the selected text of each line, past its quote, list, task or
      // heading markup and without white space at either end. "** word**" is no emphasis, and one pair
      // cannot span two list items or paragraphs (S1208 SX). Nothing changes until the note is parsed
      // through the selection: a line past the parse would look like a paragraph, a code block's too.
      const tree = ensureSyntaxTree(state, to, 200);
      const lines = tree && wrapParts(state, from, to, tree);
      if (!lines) return { range };
      // One span the selection is the text of, over a soft line break, comes off whole (review r4).
      const whole = lines.length > 1 ? { from: lines[0].from, to: lines[lines.length - 1].to } : null;
      const parts = whole && spanMarks(state, tree, whole, marker) ? [whole] : lines;
      // No line's text selected (a selection of white space, or in a code block, a table or a math block):
      // a selection inside one line's text is wrapped as it is; one that takes in the properties, a fence,
      // a table's pipes or a line's markup is left as it is (review r1).
      const inner = !parts.length;
      if (inner) {
        if (!interior(state, tree, from, to)) return { range };
        parts.push({ from, to });
      }
      // A part's markers: the opening and closing marks of one span the parser matched, each just inside
      // the part or just outside it (a line of a wrapped selection selected again ends with its own closing
      // marker, its opening one outside). Two marks of different spans ("**one** and **two**") are none.
      // The very markers a format key wrote come first. In code, math or white space nothing is parsed as
      // emphasis: there markers are also found by their text, if the parser took none of them as marks (review r2).
      const markers = (p: { from: number; to: number }) =>
        writtenMarks(state, p, marker) ?? spanMarks(state, tree, p, marker) ?? (inner || inLiteral(tree, p) ? plainMarks(state, tree, p, marker) : null);
      // Every part already formatted: its markers come off. Otherwise each part not yet formatted is
      // wrapped, and the same markers inside it come off, so they do not nest.
      const off = parts.every((p) => markers(p));
      const first = parts[0].from, last = parts[parts.length - 1].to;
      const specs = parts.flatMap((p) =>
        off ? markers(p)!
        : markers(p) ? []
        : [{ from: p.from, insert: marker }, ...marksWithin(state, tree, p, marker, { from: first, to: last }), { from: p.to, insert: marker }],
      );
      const set = state.changes(specs);
      const text = set.apply(state.doc);
      const written = off ? [] : parts.filter((p) => !markers(p)).map((p) => {
        const from = set.mapPos(p.from, -1) + m, to = set.mapPos(p.to, -1);
        return { marker, from, to, text: text.sliceString(from, to) };
      });
      return {
        changes: set,
        effects: written.length ? wrote.of(written) : [],
        range: range.empty ? EditorSelection.cursor(set.mapPos(range.head, 1)) : EditorSelection.range(set.mapPos(first, 1), set.mapPos(last, -1)),
      };
    });
    update({ state, dispatch }, changes);
    return true;
  };

/** Where a line's own text starts: past its indentation, quote, list or task markup and heading marks. */
function textStart(state: EditorState, line: Line, tree: Tree): number {
  const markup = lineMarkup(state, line, tree)?.text ?? line.from;
  const heading = /^#{1,6}[ \t]+/.exec(state.sliceDoc(markup, line.to))?.[0].length ?? 0;
  return markup + heading + (/^[ \t]*/.exec(state.sliceDoc(markup + heading, line.to))?.[0].length ?? 0);
}

/**
 * The text of each line `from`–`to` touches, past the line's block markup and trimmed; empty parts are
 * left out. Null when `tree` (a parse) does not reach `to`: past it, a line would not be known to be code.
 * Exported for its test.
 */
export function wrapParts(state: EditorState, from: number, to: number, tree: Tree): { from: number; to: number }[] | null {
  if (tree.length < to) return null;
  const parts: { from: number; to: number }[] = [];
  // Lines of the properties, a code block, a table or a math block are left as they are: markers there
  // would break the block (Obsidian 1.15.1 skips all but indented code, which Grove leaves alone too).
  const fm = state.field(frontmatterField, false) ?? readFrontmatter(state.doc);
  for (let n = state.doc.lineAt(from).number, end = state.doc.lineAt(to).number; n <= end; n++) {
    const line = state.doc.line(n);
    if (fm && line.from <= fm.end) continue;
    let start = Math.max(from, textStart(state, line, tree)), stop = Math.min(to, line.to);
    while (start < stop && /\s/.test(state.sliceDoc(start, start + 1))) start++;
    while (stop > start && /\s/.test(state.sliceDoc(stop - 1, stop))) stop--;
    if (start < stop && !inBlock(tree.resolveInner(start, 1))) parts.push(spanEdges(state, tree, start, stop, { from, to }));
  }
  return parts;
}

/**
 * `from`–`to` taken out over the marks it stops at, of spans that begin or end inside it: Live Preview hides
 * a span's marks until the caret reaches it, so Shift+End on "- **bold**" stops at "- **bold" (review r1).
 * A line of a larger selection `all` counts a span that begins or ends in another of its lines (review r5).
 */
function spanEdges(state: EditorState, tree: Tree, from: number, to: number, all: { from: number; to: number }): { from: number; to: number } {
  const pair = (node: SyntaxNode | null) => {
    const span = node?.parent, marks = span && markPair(state, span);
    return marks ? { span: span!, ...marks } : null;
  };
  for (let moved = true; moved; ) {
    moved = false;
    const end = pair(tree.resolveInner(to, 1));
    if (end && end.close.from === to && end.span.from >= Math.min(from, all.from)) (to = end.span.to), (moved = true);
    const start = pair(tree.resolveInner(from, -1));
    if (start && start.open.to === from && start.span.to <= Math.max(to, all.to)) (from = start.span.from), (moved = true);
  }
  return { from, to };
}

const KEPT_BLOCKS = new Set(["FencedCode", "CodeBlock", "Table", "MathBlock"]);
const inBlock = (node: SyntaxNode | null): boolean => !!node && (KEPT_BLOCKS.has(node.name) || inBlock(node.parent));

/** Whether `part` lies between the backticks of inline code or the dollars of inline math. */
function inLiteral(tree: Tree, part: { from: number; to: number }): boolean {
  let node: SyntaxNode | null = tree.resolveInner(part.from, 1);
  while (node && node.name !== "InlineCode" && node.name !== "InlineMath") node = node.parent;
  return !!node && part.from >= node.firstChild!.to && part.to <= node.lastChild!.from;
}

/** A fence and its language, a math block's $$, a table's pipes and delimiter row. */
const STRUCTURE = new Set(["CodeMark", "CodeInfo", "MathMark", "TableDelimiter"]);

/** Whether `from`–`to` lies inside one line's own text, out of the properties and clear of any block's marks. */
function interior(state: EditorState, tree: Tree, from: number, to: number): boolean {
  const line = state.doc.lineAt(from);
  if (to > line.to || from < textStart(state, line, tree)) return false;
  const fm = state.field(frontmatterField, false) ?? readFrontmatter(state.doc);
  if (fm && line.from <= fm.end) return false;
  let clear = true;
  tree.iterate({ from, to, enter: (node) => {
    if (STRUCTURE.has(node.name) && node.from < Math.max(to, from + 1) && node.to > from) clear = false;
  } });
  return clear;
}

/** A span whose first and last children are marks of the same text (emphasis, code, strikethrough, a comment...). */
function markPair(state: EditorState, node: SyntaxNode): { open: SyntaxNode; close: SyntaxNode } | null {
  const open = node.firstChild, close = node.lastChild;
  return open && close && open !== close && /Mark$/.test(open.name) && /Mark$/.test(close.name) &&
    open.from === node.from && close.to === node.to && state.sliceDoc(open.from, open.to) === state.sliceDoc(close.from, close.to)
    ? { open, close } : null;
}

/**
 * The marks of the span `part` is formatted with: the nearest span around the part the parser matched with
 * `marker` marks, the part being its content with or without either mark. Spans of other marks the part is
 * exactly the content of are passed through ("***[[Link]]***": the italic around the bold around the link,
 * review r2); any other node around the part ends the search, so marks of two spans are never a pair.
 */
function spanMarks(state: EditorState, tree: Tree, part: { from: number; to: number }, marker: string): { from: number; to: number }[] | null {
  let { from, to } = part;
  let node: SyntaxNode | null = tree.resolveInner(from, 1);
  while (node && (node.from > from || node.to < to)) node = node.parent;
  for (; node; node = node.parent) {
    const pair = markPair(state, node);
    const own = pair && state.sliceDoc(pair.open.from, pair.open.to) === marker;
    if (node.from === from && node.to === to) {
      // A node that is the part itself: its own marks if they are `marker`'s; a link or a span of other marks is passed.
      if (own) return [{ from: pair.open.from, to: pair.open.to }, { from: pair.close.from, to: pair.close.to }];
      continue;
    }
    if (!pair || (from !== node.from && from !== pair.open.to) || (to !== node.to && to !== pair.close.from)) return null;
    if (own) return [{ from: pair.open.from, to: pair.open.to }, { from: pair.close.from, to: pair.close.to }];
    (from = node.from), (to = node.to);
  }
  return null;
}

/**
 * Where nothing is parsed as emphasis (code and math, inline too, a selection of white space): `marker` runs just around
 * `part`, or at its ends, of the same length on both sides, none taken by the parser as a mark. A lone "*"
 * is an odd run, so "**a**" is not italic. Runs by operands ("x*rate*y", "x * rate * y") may be the note's own
 * multiplication or power signs: those come off only if a format key is known to have written them (review r4).
 */
function plainMarks(state: EditorState, tree: Tree, part: { from: number; to: number }, marker: string): { from: number; to: number }[] | null {
  const m = marker.length, c = marker[0];
  if (marker !== c.repeat(m)) return null;
  const run = (pos: number, dir: 1 | -1) => {
    let n = 0;
    while (state.sliceDoc(dir > 0 ? pos + n : pos - n - 1, dir > 0 ? pos + n + 1 : pos - n) === c) n++;
    return n;
  };
  const parsed = (from: number, to: number) => {
    let hit = false;
    tree.iterate({ from, to, enter: (node) => { if (/Mark$/.test(node.name) && node.from < to && node.to > from) hit = true; } });
    return hit;
  };
  const fits = (n: number) => n >= m && (m > 1 || n % 2 === 1);
  const { from, to } = part;
  const left = run(from, -1), right = run(to, 1);
  const head = run(from, 1), tail = run(to, -1);
  const text = state.sliceDoc(from + head, to - tail);
  // White space outside code and math has no operators around it.
  const literal = literalAt(tree, from) ?? (/\S/.test(text) ? state.doc.lineAt(from) : null);
  if (literal && betweenOperands(state, literal, from - left, to + right, /^\s|\s$/.test(text))) return null;
  if (left === right && fits(left) && !parsed(from - left, from) && !parsed(to, to + right))
    return [{ from: from - m, to: from }, { from: to, to: to + m }];
  if (!left && !right && head === tail && fits(head) && from + head < to - tail && !parsed(from, from + head) && !parsed(to - tail, to))
    return [{ from, to: from + m }, { from: to - m, to }];
  return null;
}

/** The code or math around `pos`, between its fences, backticks or dollars; null outside any. */
function literalAt(tree: Tree, pos: number): { from: number; to: number } | null {
  let node: SyntaxNode | null = tree.resolveInner(pos, 1);
  while (node && !/^(InlineCode|InlineMath|FencedCode|CodeBlock|MathBlock)$/.test(node.name)) node = node.parent;
  if (!node) return null;
  let { from, to } = node;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (!/^(CodeMark|CodeInfo|MathMark)$/.test(child.name)) continue;
    if (child.to <= pos) from = child.to;
    else if (child.from >= pos) to = Math.min(to, child.from);
  }
  return { from, to };
}

/** The quote of the string left open at the end of `text`'s last line, or "". A prime ("f'") or an apostrophe opens none. */
function openQuote(text: string): string {
  let quote = "";
  for (let i = text.lastIndexOf("\n") + 1; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || (c === "'" && !/[\p{L}\p{N}_)\]}']/u.test(text[i - 1] ?? ""))) quote = c;
  }
  return quote;
}

/**
 * Whether the marker runs that end at `from` and `to` may be operators of the code or math they are in: a value
 * touches either one ("x*rate*y"), or the nearest text before and after, past white space and line breaks, is
 * a value on both sides ("x *rate* y"). One side is enough for `spaced` runs, with white space just inside them
 * ("x * rate *"): emphasis is not written so. "let **a** = 1" has a value on one side only, and is a pair.
 * In "t = *p* y" the first star may be a pointer's: a value after is enough where an expression goes on (review r8).
 * A comment next to the runs may have a value past it, and a slash touching them may make them the comment's
 * own "/*": either is enough ("x /* units *\/ *rate* y", review r6 and r7).
 */
function betweenOperands(state: EditorState, literal: { from: number; to: number }, from: number, to: number, spaced: boolean): boolean {
  const before = state.sliceDoc(literal.from, from), after = state.sliceDoc(to, literal.to);
  if (/[\p{L}\p{M}\p{N}_)\]}/]$/u.test(before) || /^[\p{L}\p{N}_([{\\/]/u.test(after)) return true;
  // A quoted block's "> " at the start of a line is no part of the code.
  const prev = before.replace(/\n[\s>]*$/, "").trimEnd(), next = after.replace(/^\s*\n[\s>]*/, "").trimStart();
  if (/(\*\/|-->)$/.test(prev) || /^(\/[/*]|<!--)/.test(next)) return true;
  const shut = /["']$/.exec(prev)?.[0], open = /^["']/.exec(next)?.[0];
  // Anything else is taken for a value, so that an operator is never deleted, unless no language has a value end
  // or start with it: a slash may be a regex's, "?" and "^" may follow a value, "<" and ">" may be a type's.
  const line = prev.slice(prev.lastIndexOf("\n") + 1), comment = /\/[/*]|\*\/|--|[#%]/.test(line);
  const left = shut ? !openQuote(prev) : comment || !/(^|(^|[^\\])[([{,;:=<&]|[=-]>|(^|[^+])\+|(^|[^-])-)$/.test(prev);
  const right = open ? openQuote(before + after.slice(0, after.indexOf(open))) !== open
    : !/^($|[)\]},;=>]|:(?![:\p{L}_"'])|\?(?![\p{L}\p{N}_])|[-+&!]=|\.(?![\p{L}\p{N}_]))/u.test(next);
  // A sign that only stands between two values, with a space after it ("= *a* + b"), starts none. A minus may.
  const pointer = right && /[^;"']$/.test(prev) && !/^[+|&/%<^?.:]+(\s|$)/.test(next);
  return (left && !!shut && before.endsWith(shut)) || pointer || (spaced ? left || right : left && right);
}

/**
 * The parsed `marker` marks in `part` of spans that lie wholly inside the selection's text `all` ("**bold**" in
 * a selection Ctrl+B wraps), for removal. Such a span may go on into the next part, over a soft line break.
 */
function marksWithin(state: EditorState, tree: Tree, part: { from: number; to: number }, marker: string, all: { from: number; to: number }): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  tree.iterate({
    from: part.from,
    to: part.to,
    enter: (node) => {
      const span = node.node.parent;
      if (/Mark$/.test(node.name) && span && node.from >= part.from && node.to <= part.to && span.from >= all.from && span.to <= all.to && state.sliceDoc(node.from, node.to) === marker) out.push({ from: node.from, to: node.to });
    },
  });
  return out;
}

/** Obsidian's coloured highlights (1.14.4): an emoji just inside the opening ==, ==🔴like this==. */
export const HIGHLIGHT_COLORS = { red: "🔴", orange: "🟠", yellow: "🟡", green: "🟢", blue: "🔵", purple: "🟣" };
export type HighlightColor = keyof typeof HIGHLIGHT_COLORS;

/** The colour a highlight's text starts with (its emoji), or null. */
export const highlightColor = (text: string) =>
  (Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).find((c) => text.startsWith(HIGHLIGHT_COLORS[c])) ?? null;

/**
 * "Toggle highlight" (`color` null) and "Toggle red highlight" and the
 * rest, as Obsidian writes them (observed): the selection, or the word at
 * the caret, wrapped in ==, with the colour's emoji first. Inside a
 * highlight, the same command (or plain "Toggle highlight") removes it and
 * another colour recolours it.
 */
export const toggleHighlight =
  (color: HighlightColor | null): StateCommand =>
  ({ state, dispatch }) => {
    const emoji = color ? HIGHLIGHT_COLORS[color] : "";
    const changes = state.changeByRange((range) => {
      const line = state.doc.lineAt(range.from);
      // The line's ==highlights==, opening and closing marks paired in order.
      const marks = [...line.text.matchAll(/==/g)].map((m) => line.from + m.index);
      let around: [number, number] | null = null;
      for (let i = 0; i + 1 < marks.length; i += 2) if (marks[i] <= range.from && range.to <= marks[i + 1] + 2) around = [marks[i], marks[i + 1]];
      let specs: { from: number; to?: number; insert?: string }[];
      if (around) {
        const [open, close] = around;
        const current = highlightColor(state.sliceDoc(open + 2, open + 4));
        const had = current ? 2 : 0;
        specs =
          !color || current === color
            ? [{ from: open, to: open + 2 + had }, { from: close, to: close + 2 }]
            : [{ from: open + 2, to: open + 2 + had, insert: emoji }];
      } else {
        const word = range.empty ? state.wordAt(range.head) : null;
        if (range.empty && !word) return { changes: { from: range.from, insert: `==${emoji}==` }, range: EditorSelection.cursor(range.from + 2 + emoji.length) };
        const { from, to } = word ?? range;
        specs = [{ from, insert: "==" + emoji }, { from: to, insert: "==" }];
      }
      const set = state.changes(specs);
      // The selection keeps its text; a caret stays inside what it was in.
      const map = (pos: number, end: boolean) => set.mapPos(pos, end && pos !== range.from ? -1 : 1);
      return { changes: set, range: EditorSelection.range(map(range.anchor, range.anchor === range.to), map(range.head, range.head === range.to)) };
    });
    update({ state, dispatch }, changes);
    return true;
  };

/** Markdown inline formatting stripped from the selected text. */
export function stripFormatting(text: string): string {
  return text
    .replace(/(\*\*|__|~~|==|%%)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])([*_])(\S(?:.*?\S)?)\2(?![\w*])/g, "$1$3")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\$([^$\n]+)\$/g, "$1");
}

export const clearFormatting: StateCommand = ({ state, dispatch }) => {
  if (state.selection.ranges.every((r) => r.empty)) return false;
  const changes = state.changeByRange((range) => {
    if (range.empty) return { range };
    const insert = stripFormatting(state.sliceDoc(range.from, range.to));
    return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(range.from, range.from + insert.length) };
  });
  update({ state, dispatch }, changes);
  return true;
};

export type LineKind = "body" | "bullet" | "numbered" | "task" | "quote" | `h${1 | 2 | 3 | 4 | 5 | 6}`;

// Leading indentation, then at most one block prefix.
const PREFIX = /^([ \t]*)(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+\[[ xX]\][ \t]+|[-*+][ \t]+|\d+[.)][ \t]+)?/;

function kindOf(prefix: string | undefined): LineKind {
  if (!prefix) return "body";
  if (prefix.startsWith("#")) return `h${prefix.trimEnd().length}` as LineKind;
  if (prefix.startsWith(">")) return "quote";
  if (/^[-*+][ \t]+\[/.test(prefix)) return "task";
  if (/^[-*+]/.test(prefix)) return "bullet";
  return "numbered";
}

/**
 * A line's quote, list and task markers: where its text starts after them, and where its list marker
 * is (null without one). Null for a line without markers, or in code.
 */
export function lineMarkup(state: EditorState, line: { from: number; text: string }, tree: Tree = syntaxTree(state)): { text: number; list: number | null } | null {
  const m = /^([ \t]*(?:>[ \t]*)*)((?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/.exec(line.text)!;
  if (!m[0].trim()) return null;
  for (let node = tree.resolveInner(line.from + m[0].length, 1); node.parent; node = node.parent) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") return null;
  }
  return { text: line.from + m[0].length, list: m[2] ? line.from + m[1].length : null };
}

/** Home toggles between the text after a list/quote marker and column zero. */
export const markdownHome = (select = false): StateCommand => ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const ranges = state.selection.ranges.map((range) => {
    const line = state.doc.lineAt(range.head);
    const markup = lineMarkup(state, line);
    if (!markup) return null;
    const start = markup.text;
    const head = range.head === start ? line.from : start;
    return select ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head);
  });
  if (ranges.some((r) => r === null)) return false;
  dispatch(state.update({ selection: EditorSelection.create(ranges.filter((r) => r !== null), state.selection.mainIndex), scrollIntoView: true, userEvent: "select" }));
  return true;
};

/** The lines touched by the selection, each once, in order. */
function selectedLines(state: EditorState) {
  const seen = new Set<number>();
  const lines = [];
  for (const r of state.selection.ranges) {
    for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      lines.push(state.doc.line(n));
    }
  }
  return lines.sort((a, b) => a.from - b.from);
}

/** Keep indentation separate from the structural quote markers. */
function lineIndent(text: string) {
  const quote = /^[ \t]*(?:>[ \t]?)+/.exec(text)?.[0] ?? "";
  const space = /^[ \t]*/.exec(text.slice(quote.length))![0];
  return { quote, space };
}

/** Tab/Shift+Tab: use normal indentation, then renumber only the affected lists in the same undo step. */
export const indentList = (outdent = false): StateCommand => ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const roots = new Map<number, SyntaxNode>();
  const moved = new Set<number>();
  const items: SyntaxNode[] = [];
  const carried = new Set<number>();
  const lines = new Map(selectedLines(state).map(line => [line.number, line]));
  for (const line of [...lines.values()]) {
    const marker = /^([ \t>]*)(?:[-*+]|\d+[.)])[ \t]+/.exec(line.text);
    if (!marker) continue;
    const tree = ensureSyntaxTree(state, line.to, 100) ?? syntaxTree(state);
    const mark = tree.resolveInner(line.from + marker[1].length + 1, -1);
    if (mark.name !== "ListMark" || mark.parent?.name !== "ListItem") continue;
    if (items.some(item => item.from <= mark.from && item.to >= mark.to)) continue;
    items.push(mark.parent);
    const collect = (node: SyntaxNode) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.name === "OrderedList") carried.add(child.getChild("ListItem")!.getChild("ListMark")!.from);
        collect(child);
      }
    };
    collect(mark.parent);
    // Move the whole item, including continuation paragraphs and nested lists.
    for (let n = line.number; n <= state.doc.lineAt(mark.parent.to).number; n++) lines.set(n, state.doc.line(n));
    if (mark.parent.parent?.name === "OrderedList") moved.add(mark.from);
    let root: SyntaxNode | null = null;
    for (let node: SyntaxNode | null = mark; node; node = node.parent) {
      if (node.name === "OrderedList" || node.name === "BulletList") root = node;
    }
    if (root) roots.set(root.from, root);
  }
  const apply = (tr: Transaction) => {
    if (!roots.size || !tr.docChanged) return dispatch(tr);
    const changes: { from: number; to: number; insert: string }[] = [];
    const movedTo = new Set([...moved].map((pos) => tr.changes.mapPos(pos, 1)));
    const carriedTo = new Set([...carried].map(pos => tr.changes.mapPos(pos, 1)));
    for (const root of roots.values()) {
      const from = tr.changes.mapPos(root.from, -1), to = tr.changes.mapPos(root.to, 1);
      const tree = ensureSyntaxTree(tr.state, to, 100) ?? syntaxTree(tr.state);
      tree.iterate({ from, to, enter(ref) {
        if (ref.name !== "OrderedList") return;
        if (carriedTo.has(ref.node.getChild("ListItem")!.getChild("ListMark")!.from)) return false;
        let number = 1;
        for (const item of ref.node.getChildren("ListItem")) {
          const mark = item.getChild("ListMark")!;
          if (item.from === ref.node.firstChild?.from) {
            const oldPos = tr.changes.invertedDesc.mapPos(mark.from, 1);
            const oldFirst = syntaxTree(state).resolveInner(oldPos + 1, -1).parent?.parent?.getChild("ListItem")?.getChild("ListMark");
            number = ref.node.parent?.name !== "ListItem"
              ? Number(/^\d+/.exec(state.sliceDoc(root.from, root.to))?.[0] ?? 1)
              : movedTo.has(mark.from) || !oldFirst ? 1 : Number(state.sliceDoc(oldFirst.from, oldFirst.to - 1));
          }
          const to = mark.to - 1, insert = String(number++);
          if (tr.state.sliceDoc(mark.from, to) !== insert) changes.push({ from: mark.from, to, insert });
        }
      } });
    }
    const fixes = ChangeSet.of(changes, tr.newDoc.length);
    dispatch(state.update({ changes: tr.changes.compose(fixes), selection: tr.newSelection.map(fixes), userEvent: tr.annotation(Transaction.userEvent) }));
  };
  // List levels are at least four spaces; indentation belongs inside quotes.
  if (roots.size) {
    const step = Math.max(4, countColumn(state.facet(indentUnit), state.tabSize));
    const changes = [...lines.values()].sort((a, b) => a.from - b.from).map((line) => {
      const { quote, space } = lineIndent(line.text);
      const from = line.from + quote.length;
      const columns = Math.max(0, countColumn(space, state.tabSize) + (outdent ? -step : step));
      // Tabs after > start at the quote's column, so use spaces for a full level.
      return { from, to: from + space.length, insert: quote ? " ".repeat(columns) : indentString(state, columns) };
    });
    apply(state.update({ changes, userEvent: outdent ? "delete.dedent" : "input.indent" }));
    return true;
  }
  return (outdent ? indentLess : indentMore)({ state, dispatch: apply });
};

/** At an item's text start, remove its marker and keep its indent; the next press uses normal outdent/join handling. */
export const backspaceList: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  let all = true, listEdit = false;
  const changes = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head);
    const { quote, space } = lineIndent(line.text);
    const indentEnd = line.from + quote.length + space.length;
    const atIndent = space.length > 0 && range.head === indentEnd;
    const marker = /^([ \t]*(?:>[ \t]*)*)(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/.exec(line.text);
    if (range.empty && (atIndent || marker && range.head === line.from + marker[0].length)) {
      const tree = ensureSyntaxTree(state, line.to, 100) ?? syntaxTree(state);
      const fm = state.field(frontmatterField, false) ?? readFrontmatter(state.doc);
      let protectedText = !!fm && line.from <= fm.end;
      for (let node: SyntaxNode | null = tree.resolveInner(range.head, -1); node; node = node.parent) {
        if (node.name === "FencedCode" || node.name === "CodeBlock") protectedText = true;
      }
      // CodeMirror's default deletion also removes indent units; here it must be one character.
      if (protectedText) return { changes: { from: range.head - 1, to: range.head }, range: EditorSelection.cursor(range.head - 1) };
      if (atIndent) {
        const columns = Math.max(0, countColumn(space, state.tabSize) - Math.max(4, countColumn(state.facet(indentUnit), state.tabSize)));
        const from = line.from + quote.length, insert = quote ? " ".repeat(columns) : indentString(state, columns);
        listEdit = true;
        return { changes: { from, to: range.head, insert }, range: EditorSelection.cursor(from + insert.length) };
      }
      const from = line.from + marker![1].length;
      if (tree.resolveInner(from + 1, -1).name === "ListMark") {
        listEdit = true;
        return { changes: { from, to: range.head }, range: EditorSelection.cursor(from) };
      }
    }
    all = false;
    return { range };
  });
  if (!all) return deleteMarkupBackward({ state, dispatch });
  dispatch(state.update(changes, { scrollIntoView: true, userEvent: "delete.backward", annotations: listEdit ? isolateHistory.of("full") : undefined }));
  return true;
};

/** Keep every selection endpoint attached to its text as line prefixes change. */
function updateLines(target: Target, specs: Parameters<EditorState["changes"]>[0]) {
  const { state } = target;
  const changes = state.changes(specs);
  const selection = EditorSelection.create(
    state.selection.ranges.map((r) => EditorSelection.range(changes.mapPos(r.anchor, 1), changes.mapPos(r.head, 1))),
    state.selection.mainIndex,
  );
  update(target, { changes, selection });
}

/**
 * Make the selected lines headings, list items, tasks or quotes (or plain
 * body text). If every line already is that kind, it is toggled off.
 */
export const setLineKind =
  (kind: LineKind): StateCommand =>
  ({ state, dispatch }) => {
    const lines = selectedLines(state);
    const parsed = lines.map((line) => {
      const m = PREFIX.exec(line.text)!;
      return { line, indent: m[1], prefix: m[2] ?? "", kind: kindOf(m[2]) };
    });
    const off = kind !== "body" && parsed.every((p) => p.kind === kind);
    let n = 0;
    const specs = parsed.map(({ line, indent, prefix }) => {
      const target = off ? "body" : kind;
      let insert = "";
      if (target === "bullet") insert = "- ";
      else if (target === "task") insert = "- [ ] ";
      else if (target === "numbered") insert = `${++n}. `;
      else if (target === "quote") insert = "> ";
      else if (target.startsWith("h")) insert = "#".repeat(Number(target.slice(1))) + " ";
      // Headings can't be indented; everything else keeps its indentation.
      const from = target.startsWith("h") ? line.from : line.from + indent.length;
      return { from, to: line.from + indent.length + prefix.length, insert };
    });
    updateLines({ state, dispatch }, specs);
    return true;
  };

/** Obsidian's "Toggle checkbox status": plain line → task → checked → unchecked. */
export const toggleCheckbox: StateCommand = ({ state, dispatch }) => {
  const specs = selectedLines(state).map((line) => {
    const m = PREFIX.exec(line.text)!;
    const at = line.from + m[1].length;
    const prefix = m[2] ?? "";
    const kind = kindOf(m[2]);
    if (kind === "task") {
      const box = at + prefix.indexOf("[") + 1;
      return { from: box, to: box + 1, insert: /[xX]/.test(prefix) ? " " : "x" };
    }
    if (kind === "bullet") return { from: at + prefix.length, insert: "[ ] " };
    return { from: at, to: at + prefix.length, insert: "- [ ] " };
  });
  updateLines({ state, dispatch }, specs);
  return true;
};

/** Complete a newly typed fence; an existing closing fence is left to normal Enter handling. */
export const closeCodeFence: StateCommand = ({ state, dispatch }) => {
  const { main } = state.selection;
  if (state.readOnly || !main.empty || state.selection.ranges.length !== 1) return false;
  const line = state.doc.lineAt(main.head);
  const fence = /^([ \t]*)(`{3,}|~{3,})/.exec(line.text);
  if (!fence || main.head !== line.to) return false;
  let node = syntaxTree(state).resolveInner(line.from + fence[1].length, 1);
  while (node.parent && node.name !== "FencedCode") node = node.parent;
  if (node.name !== "FencedCode" || node.from !== line.from + fence[1].length || node.getChildren("CodeMark").length > 1) return false;
  const insert = state.lineBreak + fence[1] + state.lineBreak + fence[1] + fence[2];
  dispatch(state.update({ changes: { from: line.to, insert }, selection: { anchor: line.to + state.lineBreak.length + fence[1].length }, scrollIntoView: true, userEvent: "input" }));
  return true;
};

/**
 * Insert a block on its own line: on the caret's line if it is empty,
 * otherwise on a new line after it. `caret` is the offset within `text`
 * where the caret lands.
 */
export const insertBlock =
  (text: string, caret = text.length): StateCommand =>
  ({ state, dispatch }) => {
    const line = state.doc.lineAt(state.selection.main.head);
    const empty = !line.text.trim();
    const from = empty ? line.from : line.to;
    const insert = empty ? text : state.lineBreak + text;
    const offset = empty ? caret : caret + state.lineBreak.length;
    update({ state, dispatch }, { changes: { from, to: empty ? line.to : from, insert }, selection: { anchor: from + offset } });
    return true;
  };

const looksLikeUrl = (text: string) => /^(?:https?:\/\/|mailto:|www\.)\S+$/i.test(text.trim());

/** Ctrl+K: "[selection]()" with the caret in the parentheses, or "[](url)" for a selected address. */
export const insertMarkdownLink: StateCommand = ({ state, dispatch }) => {
  const changes = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    if (text && looksLikeUrl(text)) {
      return { changes: { from: range.from, to: range.to, insert: `[](${text})` }, range: EditorSelection.cursor(range.from + 1) };
    }
    const insert = `[${text}]()`;
    const caret = text ? range.from + insert.length - 1 : range.from + 1;
    return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(caret) };
  });
  update({ state, dispatch }, changes);
  return true;
};

/** "![[selection]]", or an empty "![[]]" with the caret inside for the link suggester. */
export const insertEmbed: StateCommand = ({ state, dispatch }) => {
  const changes = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const insert = `![[${text}]]`;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: text ? EditorSelection.cursor(range.from + insert.length) : EditorSelection.cursor(range.from + 3),
    };
  });
  update({ state, dispatch }, changes);
  return true;
};

/** "#selection" with the caret after it. A selection that already starts with # is not doubled. */
export const insertTag: StateCommand = ({ state, dispatch }) => {
  const changes = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to).replace(/^#+/, "");
    const insert = `#${text}`;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.cursor(range.from + insert.length),
    };
  });
  update({ state, dispatch }, changes);
  return true;
};

/** "[[selection]]", or an empty "[[]]" with the caret inside for the link suggester. */
export const insertWikilink: StateCommand = ({ state, dispatch }) => {
  const changes = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const insert = `[[${text}]]`;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: text ? EditorSelection.cursor(range.from + insert.length) : EditorSelection.cursor(range.from + 2),
    };
  });
  update({ state, dispatch }, changes);
  return true;
};

export const BLOCKS = {
  table: { text: "|  |  |\n| --- | --- |\n|  |  |", caret: 2 },
  callout: { text: "> [!NOTE]\n> ", caret: 12 },
  rule: { text: "---\n", caret: 4 },
  codeBlock: { text: "```\n\n```", caret: 4 },
  mathBlock: { text: "$$\n\n$$", caret: 3 },
};

/**
 * Obsidian's "Insert footnote": "[^n]" at the caret, with n one more than
 * the highest footnote in the note, and its "[^n]: " definition on a new
 * line at the end of the note, where the caret goes to write it.
 */
export const insertFootnote: StateCommand = ({ state, dispatch }) => {
  let n = 0;
  for (const m of state.doc.toString().matchAll(/\[\^(\d+)\]/g)) n = Math.max(n, Number(m[1]));
  const label = `[^${n + 1}]`;
  const at = state.selection.main.head;
  const end = state.doc.length;
  const lastLine = state.doc.line(state.doc.lines);
  // The last line as it will be, with the reference in it if the caret is there.
  const last = at >= lastLine.from ? lastLine.text + label : lastLine.text;
  const def = `${last.trim() ? state.lineBreak + state.lineBreak : end ? state.lineBreak : ""}${label}: `;
  update(
    { state, dispatch },
    { changes: [{ from: at, insert: label }, { from: end, insert: def }], selection: { anchor: end + label.length + def.length } },
  );
  return true;
};

/** Replace the selection with text, caret after it (Templates' "Insert current date/time"). */
export const insertText =
  (text: () => string): StateCommand =>
  ({ state, dispatch }) => {
    update({ state, dispatch }, state.replaceSelection(text()));
    return true;
  };
