// The block widgets of Live Preview and Reading view: callouts, tables and
// ```base blocks drawn in place of their lines (callouts.ts, tables.ts,
// embeds.ts), and %%comment%%
// blocks hidden in Reading view. While the selection is in a
// callout (in the focused editor) its source shows instead. Tables stay drawn.
//
// Replacing whole lines has to come from a state field, so the blocks are
// kept in one: found among the syntax tree's top-level nodes, then mapped
// through each change, with only the stretch the change touched (and the
// top-level nodes around it, before and after) looked at again, and the
// tree's newly parsed part once the parser gets further. Typing doesn't walk
// the document. A widget is drawn again when its own text changes, or when
// the footnote numbers and previews inside a callout or table change.

import { syntaxTree } from "@codemirror/language";
import { type ChangeDesc, type EditorState, MapMode, Prec, type Range, StateEffect, StateField, type Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin, type WidgetType } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import { CalloutWidget, calloutHeader } from "./callouts";
import { BaseWidget, baseBlockYaml } from "./embeds";
import { QueryWidget, queryBlockSource } from "./queryBlock";
import { MathBlockWidget } from "./math";
import { mathTex } from "./mathSyntax";
import { duringFragmentPaint, footnoteBlockKey, footnotePaintFor, footnotesField, fragmentPaintActive, rememberFragment, setFootnotePaint } from "./footnoteView";
import { finding } from "./findMarks";
import { frontmatterField } from "./frontmatter";
import { filesChanged } from "./livePreview";
import { embedChain, hasFileRef, paintWith, readingMode } from "./render";
import { splitRow, tableSource, TableWidget } from "./tables";

interface Block {
  from: number;
  to: number;
  /** null: a comment block (hidden in Reading view, dimmed text in Live Preview). */
  widget: WidgetType | null;
  deco: Decoration;
}

const hiddenBlock = Decoration.replace({ block: true });
/** Counts the vault's file changes: a block drawn with embeds or links in it is drawn again after one (its targets may have come or gone). */
let files = 0;

/** The blocks among the top-level nodes overlapping `from`–`to`, and the formulas in their lists. */
function scan(state: EditorState, from: number, to: number): Block[] {
  const doc = state.doc;
  const chain = state.facet(embedChain);
  const bodyFrom = (state.field(frontmatterField, false)?.end ?? -1) + 1;
  const out: Block[] = [];
  // Under a list item only a formula is drawn as a block (mathSyntax.ts); a list with none is not looked into.
  let lists = 0;
  const isList = (name: string) => name === "BulletList" || name === "OrderedList";
  syntaxTree(state).iterate({
    from: Math.max(from, bodyFrom),
    to,
    leave(n) {
      if (isList(n.name)) lists--;
    },
    enter(n) {
      if (n.name === "Document" || n.name === "ListItem") return;
      if (isList(n.name) && /\$\$|\\\[/.test(doc.sliceString(n.from, n.to))) return void lists++;
      if (lists && n.name !== "MathBlock") return false;
      const start = doc.lineAt(n.from).from;
      const end = doc.lineAt(n.to).to;
      const text = doc.sliceString(start, end);
      let widget: WidgetType | null = null;
      const version = hasFileRef(text) ? files : 0;
      const base = n.name === "FencedCode" ? baseBlockYaml(text) : null;
      const query = base === null && n.name === "FencedCode" ? queryBlockSource(text) : null;
      const key = n.name === "Table" || (n.name === "Blockquote" && calloutHeader(doc.lineAt(n.from).text)) ? footnoteBlockKey(state, start, end) : "";
      if (n.name === "Table") widget = new TableWidget(text, chain, version, start, key);
      else if (n.name === "Blockquote" && calloutHeader(doc.lineAt(n.from).text)) widget = new CalloutWidget(text, chain, version, start, key);
      if (widget instanceof CalloutWidget || widget instanceof TableWidget) {
        const paint = footnotePaintFor(state, start, end);
        if (paint && widget instanceof TableWidget) setFootnotePaint(widget, paint);
        if (fragmentPaintActive()) rememberFragment(widget, state);
      }
      else if (n.name === "MathBlock") widget = new MathBlockWidget(mathTex(doc, n.node));
      else if (base !== null) widget = new BaseWidget(base, null, "", chain);
      else if (query !== null) widget = new QueryWidget(query);
      else if (n.name !== "CommentBlock") return false;
      out.push({ from: start, to: end, widget, deco: widget ? Decoration.replace({ widget, block: true }) : hiddenBlock });
      return false;
    },
  });
  return out;
}

/** The extent of each top-level node overlapping `from`–`to` (or next to it). */
function topLevel(tree: Tree, from: number, to: number, fn: (from: number, to: number) => void) {
  tree.iterate({ from: Math.max(0, from - 1), to: to + 1, enter: (n) => (n.name === "Document" ? undefined : (fn(n.from, n.to), false)) });
}

interface Blocks {
  list: Block[];
  /** How far the tree had been parsed when the list was last brought up to date. */
  scanned: number;
  focused: boolean;
  deco: DecorationSet;
}

const focusEffect = StateEffect.define<boolean>();

function decorations(state: EditorState, list: Block[], focused: boolean): DecorationSet {
  const reading = state.facet(readingMode);
  const sel = reading || !focused ? [] : state.selection.ranges;
  const out: Range<Decoration>[] = [];
  for (const b of list) {
    const touched = !!b.widget && (!(b.widget instanceof TableWidget) || state.field(tableSource, false) === b.from) && sel.some((r) => r.from <= b.to && r.to >= b.from);
    if (touched || (!b.widget && !reading)) {
      // A formula being edited keeps its drawing under the source.
      if (b.widget instanceof MathBlockWidget) out.push(Decoration.widget({ widget: new MathBlockWidget(b.widget.tex, true), block: true, side: 1 }).range(b.to));
      continue;
    }
    out.push(b.deco.range(b.from, b.to));
  }
  return Decoration.set(out);
}

/** The blocks after a change: unaffected ones mapped, the changed stretch scanned again. */
function remap(list: Block[], tr: Transaction): Block[] {
  const tree = syntaxTree(tr.state);
  const oldTree = syntaxTree(tr.startState);
  let lo = Infinity;
  let hi = -Infinity;
  const widen = (from: number, to: number) => {
    lo = Math.min(lo, from);
    hi = Math.max(hi, to);
  };
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    widen(fromB, toB);
    topLevel(oldTree, fromA, toA, (f, t) => widen(tr.changes.mapPos(f, -1), tr.changes.mapPos(t, 1)));
    topLevel(tree, fromB, toB, widen);
  });
  const kept = list
    .map((b) => ({ ...b, from: tr.changes.mapPos(b.from, 1), to: tr.changes.mapPos(b.to, -1) }))
    .filter((b) => b.to < lo || b.from > hi);
  return [...kept, ...scan(tr.state, lo, Math.min(hi, tree.length))].sort((a, b) => a.from - b.from);
}

/**
 * A callout drawn again from changed text stays folded or unfolded as it was, and so do the ones in it (S1208 TH),
 * each where the change left it: one deleted takes its fold with it (review r1).
 */
function keepFolds(list: Block[], was: Block[], changes: ChangeDesc) {
  if (list === was) return;
  const old = new Map(was.flatMap((b) => (b.widget instanceof CalloutWidget ? [[changes.mapPos(b.from, 1), { from: b.from, widget: b.widget }] as const] : [])));
  if (old.size) for (const b of list) {
    const before = b.widget instanceof CalloutWidget && old.get(b.from);
    if (!before || before.widget === b.widget) continue;
    const { folds, text } = before.widget;
    // The same text keeps the same set: its DOM, which folds by it, is not drawn again.
    (b.widget as CalloutWidget).folds = text === (b.widget as CalloutWidget).text ? folds : new Set([...folds].flatMap((at) => {
      const to = at ? changes.mapPos(before.from + at, 1, MapMode.TrackAfter) : b.from;
      return to === null ? [] : [to - b.from];
    }));
  }
}

/** A kept callout or table keeps its widget until the footnotes it shows change. Its origin moves with the block. */
function refreshFootnotes(state: EditorState, block: Block): Block {
  const widget = block.widget;
  if (!(widget instanceof CalloutWidget) && !(widget instanceof TableWidget)) return block;
  const key = footnoteBlockKey(state, block.from, block.to);
  widget.origin = block.from;
  if (widget.fnKey === key) return block;
  const next = widget instanceof CalloutWidget
    ? new CalloutWidget(widget.text, widget.chain, widget.files, block.from, key)
    : new TableWidget(widget.text, widget.chain, widget.files, block.from, key);
  return { ...block, widget: next, deco: Decoration.replace({ widget: next, block: true }) };
}

const blocksField = StateField.define<Blocks>({
  create(state) {
    const list = scan(state, 0, syntaxTree(state).length);
    return { list, scanned: syntaxTree(state).length, focused: false, deco: decorations(state, list, false) };
  },
  update(value, tr) {
    let { list, scanned, focused } = value;
    for (const e of tr.effects) if (e.is(focusEffect)) focused = e.value;
    const length = syntaxTree(tr.state).length;
    if (tr.docChanged) {
      const mapped = remap(list, tr);
      const sigChanged = (tr.startState.field(footnotesField, false)?.index.sig ?? "") !== (tr.state.field(footnotesField, false)?.index.sig ?? "");
      let lo = Infinity;
      let hi = -Infinity;
      tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
        lo = Math.min(lo, fromB);
        hi = Math.max(hi, toB);
      });
      list = mapped.map((b) => {
        const widget = b.widget;
        const outside = !sigChanged && (b.to < lo || b.from > hi);
        if (outside) {
          if (widget instanceof CalloutWidget || widget instanceof TableWidget) widget.origin = b.from;
          return b;
        }
        return refreshFootnotes(tr.state, b);
      });
      scanned = Math.min(tr.changes.mapPos(scanned), length);
    }
    if (tr.effects.some((e) => e.is(filesChanged))) {
      files++;
      list = list.flatMap((b) => (b.widget && hasFileRef(tr.state.sliceDoc(b.from, b.to)) ? scan(tr.state, b.from, b.to) : [b]));
    }
    if (length > scanned) {
      list = [...list.filter((b) => b.to < scanned), ...scan(tr.state, scanned, length)].sort((a, b) => a.from - b.from);
      scanned = length;
    }
    keepFolds(list, value.list, tr.changes);
    const same =
      list === value.list &&
      focused === value.focused &&
      !tr.selection &&
      tr.startState.field(tableSource, false) === tr.state.field(tableSource, false) &&
      tr.startState.facet(readingMode) === tr.state.facet(readingMode);
    return same ? value : { list, scanned, focused, deco: decorations(tr.state, list, focused) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

// The field follows the editor's focus, or its find panel's (a pane you're not typing in shows its blocks drawn).
const focusSync = ViewPlugin.define((view) => ({
  update(u) {
    const focused = () => view.hasFocus || finding(view);
    if (u.state.field(blocksField).focused !== focused()) {
      queueMicrotask(() => {
        if (view.state.field(blocksField, false)?.focused === !focused()) view.dispatch({ effects: focusEffect.of(focused()) });
      });
    }
  },
}));

// Arrow keys step into a block from the line above or below it (its source
// then shows), as in Obsidian, instead of jumping over it.
/** The drawn block an arrow from `head` steps into (see `enter`), if any. Also used by lineBoundary.ts, which stands aside for it. */
export function blockAhead(state: EditorState, head: number, dir: 1 | -1) {
  const line = state.doc.lineAt(head);
  const next = dir > 0 ? line.to + 1 : line.from - 1;
  const block = !state.facet(readingMode) && state.field(blocksField).list.find((b) => b.widget && b.from <= next && b.to >= next);
  // Already inside the block (its source is showing): the arrow key moves on as usual.
  if (!block || next < 0 || next > state.doc.length || (block.from <= line.from && block.to >= line.to)) return null;
  return block;
}

const enter = (dir: 1 | -1) => (view: EditorView) => {
  const { state } = view;
  const head = state.selection.main;
  const line = state.doc.lineAt(head.head);
  const block = head.empty && blockAhead(state, head.head, dir);
  if (!block) return false;
  const target = state.doc.lineAt(dir > 0 ? block.from : block.to);
  view.dispatch({ selection: { anchor: Math.min(target.to, target.from + head.head - line.from) }, scrollIntoView: true });
  return true;
};

// Backspace at the start of a line right under a drawn table (S1208 SX). Deleting the line break made the
// line the table's last row ("| milk | 1 |After the table…"): its text went into a cell past the table's
// columns, which no one sees, and the caret was left under the table. Obsidian 1.15.1 does not join the
// line either; here the caret goes to the end of the table's last cell instead, as ArrowUp goes into it.
const backspaceUnderTable = (view: EditorView) => {
  const { state } = view;
  const head = state.selection.main;
  const line = state.doc.lineAt(head.head);
  if (state.selection.ranges.length > 1 || !head.empty || head.head !== line.from || !line.text.trim()) return false;
  const block = blockAhead(state, head.head, -1);
  // A table whose source is showing (being edited as text) joins as text does.
  if (!block || !(block.widget instanceof TableWidget) || block.to !== line.from - 1 || state.field(tableSource, false) === block.from) return false;
  const row = state.doc.lineAt(block.to);
  // The last cell drawn, by the table's own reading of its pipes: a row may have more cells than there are columns.
  const cells = splitRow(row.text).slice(0, splitRow(state.doc.lineAt(block.from).text).length);
  view.dispatch({ selection: { anchor: row.from + (cells.at(-1)?.to ?? row.length) }, scrollIntoView: true, userEvent: "select" });
  return true;
};

// Rendered text draws its blocks too (a table in a callout, a callout in an embedded note).
paintWith((state) => duringFragmentPaint(() => scan(state, 0, state.doc.length).map((b) => b.deco.range(b.from, b.to))));

/** Whether a ```query fence is drawn as a result list. A focused caret inside the fence shows the source instead. */
export function queryBlockReplaced(state: EditorState, focused: boolean): boolean {
  const list = scan(state, 0, state.doc.length);
  if (!list.some((block) => block.widget instanceof QueryWidget)) return false;
  let drawn = 0;
  decorations(state, list, focused).between(0, state.doc.length, () => {
    drawn++;
  });
  return drawn > 0;
}

export const blocks = [
  blocksField,
  focusSync,
  keymap.of([
    { key: "ArrowDown", run: enter(1) },
    { key: "ArrowUp", run: enter(-1) },
  ]),
  Prec.high(keymap.of([{ key: "Backspace", run: backspaceUnderTable }])),
];
