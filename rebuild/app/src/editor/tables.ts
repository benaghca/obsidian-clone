// GFM tables stay drawn in Live Preview. Only the active cell has a nested
// editor; its changes and selection go to the note's existing undo history.
// Row/column actions still use the same padded table formatter below.

import { acceptCompletion, closeCompletion, completionStatus, currentCompletions, moveCompletionSelection, selectedCompletionIndex } from "@codemirror/autocomplete";
import { defaultKeymap, invertedEffects, isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Annotation, ChangeSet, Compartment, EditorSelection, EditorState, MapMode, Prec, StateEffect, StateField, Text, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers, type ViewUpdate, type WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { h } from "../shell/dom";
import { attachmentPaste, autoConvertHTML, clipboard } from "./clipboard";
import { pairingExtensions } from "./config";
import { editorHost } from "./host";
import { cellLinkSuggest, cellMenuShown, inCellMenu, selectedOptionShown } from "./wikilinkComplete";
import { type FootnotePaint, footnotePaintOf, footnotesIn, withFootnotePaint, withFootnoteSlice } from "./footnoteView";
import { BlockWidget, decorate, editAt, editButton, embedChain, hasFileRef, hostPos, isLinkEvent, onDestroy, type Painted, paintRange, readingMode, sourceSpan, textPosAt } from "./render";

export type Align = "left" | "center" | "right" | "";

/** Where a row's pipes are, up to `end` (escaped ones aren't). */
function pipes(line: string, end = line.length): number[] {
  const at: number[] = [];
  for (let i = 0; i < end; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "|") at.push(i);
  }
  return at;
}

/** Whether text ends in an odd run of backslashes, which would escape a pipe right after it. */
const escapesEnd = (text: string) => /(^|[^\\])(\\\\)*\\$/.test(text);

/**
 * A cell ending in a typed backslash keeps one space before its closing pipe: right before it, the backslash would
 * escape the pipe, and the row would read as one cell ("|C:\|keep|"), to the drawing, the re-pad, Tab and the
 * Markdown alike (S1208 SU review r7). The space goes again when the cell stops ending so, if the cell has no space
 * after its opening pipe either (an unpadded row, as typed). The change for a cell `from`–`to` of `doc` whose text
 * goes from `was` to `now`, or null.
 */
function guardChange(doc: Text, from: number, to: number, was: string, now: string) {
  const next = doc.sliceString(to, to + 2);
  if (escapesEnd(now)) return next[0] === "|" ? { from: to, to, insert: " " } : null;
  return escapesEnd(was) && next === " |" && doc.sliceString(from - 1, from) === "|" ? { from: to, to: to + 1, insert: "" } : null;
}

/**
 * Those spaces, by position, kept with the changes that write them: an undo or redo puts the record back with the
 * text. The same two characters can be a backslash and its space (a redo of a typed "\") or a backslash and a space
 * typed or pasted after it ("\ "), and the history's caret after a redo can't tell them apart: the record does
 * (S1208 SU review r9). `on`: a guard at `at` goes on the record; or off it. Positions are in the document after the
 * transaction's changes, and a marker whose space a change deletes goes with it.
 */
const cellGuard = StateEffect.define<{ at: number; on: boolean }>({
  // Mapped through a change that deletes its space (the history joining "\" and a Space typed after it into one
  // undo), it says nothing any more: dropped (review r10).
  map: ({ at, on }, mapping) => {
    const to = mapping.mapPos(at, 1, MapMode.TrackAfter);
    return to === null ? undefined : { at: to, on };
  },
});
const cellGuards = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    // A guard goes off the record with its space.
    let next = tr.docChanged ? value.flatMap((p) => tr.changes.mapPos(p, 1, MapMode.TrackAfter) ?? []) : value;
    for (const e of tr.effects) {
      if (!e.is(cellGuard)) continue;
      if (e.value.on && !next.includes(e.value.at)) next = [...next, e.value.at];
      else if (!e.value.on && next.includes(e.value.at)) next = next.filter((p) => p !== e.value.at);
    }
    return next;
  },
});
/**
 * What an undo puts back on the record: worked out from how the record changed, not by flipping the effects, so a
 * history event that joins several changes ("\" then Space, typed together) carries only what the group did. An
 * inverted "on" for a guard the Space replaced, mapped through the backslash's undo, which deletes that space, drops
 * out; flipped effects instead kept a stray "on", and the redo put the user's space on the record (review r10).
 * Positions are in the document before the change: where the undo leaves them.
 */
const guardHistory = invertedEffects.of((tr) => {
  const was = tr.startState.field(cellGuards, false) ?? [], now = tr.state.field(cellGuards, false) ?? [];
  if (was === now || (!was.length && !now.length)) return [];
  const kept = was.map((p) => tr.changes.mapPos(p, 1, MapMode.TrackAfter));
  const back = tr.changes.invertedDesc;
  return [
    ...was.filter((_p, i) => kept[i] === null || !now.includes(kept[i]!)).map((p) => cellGuard.of({ at: p, on: true })),
    ...now.filter((p) => !kept.includes(p)).flatMap((p) => {
      const at = back.mapPos(p, 1, MapMode.TrackAfter);
      return at === null ? [] : [cellGuard.of({ at, on: false })];
    }),
  ];
});

/** The record for a guard written at `added`, after the change (one the change deletes goes off it by itself). */
export function guardEffects(added: number | null) {
  return added === null ? [] : [cellGuard.of({ at: added, on: true })];
}

/** Whether `from`–`to` of `doc` is a whole cell of its row, spaces aside: between unescaped pipes or the line's ends. */
function delimited(doc: Text, { from, to }: { from: number; to: number }) {
  const line = doc.lineAt(from);
  if (to > line.to) return false;
  const bars = pipes(line.text);
  let a = from - line.from, b = to - line.from;
  while (a > 0 && /[ \t]/.test(line.text[a - 1])) a--;
  while (b < line.text.length && /[ \t]/.test(line.text[b])) b++;
  return (a === 0 || bars.includes(a - 1)) && (b === line.text.length || bars.includes(b));
}

/**
 * A row's cells, as offsets into the line, trimmed: split at pipes that
 * aren't escaped; the pipes at either end are optional, as in GFM.
 */
export function splitRow(line: string): { from: number; to: number }[] {
  const bars = pipes(line);
  const bounds = [-1, ...bars, line.length];
  const cells: { from: number; to: number }[] = [];
  for (let k = 0; k + 1 < bounds.length; k++) {
    let from = bounds[k] + 1;
    let to = bounds[k + 1];
    const outer = (k === 0 || k === bounds.length - 2) && !line.slice(from, to).trim();
    if (outer && bars.length) continue;
    while (from < to && /\s/.test(line[from])) from++;
    while (to > from && /\s/.test(line[to - 1])) to--;
    cells.push({ from, to });
  }
  return cells;
}

/** What a row too short for column `col` needs after its text to have that cell, and the caret's place in it; null when it has it. */
function missingCell(line: string, col: number): { insert: string; caret: number } | null {
  const have = splitRow(line).length;
  if (col < have) return null;
  const closed = pipes(line).at(-1) === line.trimEnd().length - 1;
  const before = (closed ? "" : " |") + "  |".repeat(col - have) + " ";
  return { insert: before + " |", caret: before.length };
}

function cellPaste(body: string, gap: ReturnType<typeof missingCell>) {
  const text = cellSource(body);
  if (!gap) return { insert: text, caret: text.length };
  return { insert: gap.insert.slice(0, gap.caret) + text + gap.insert.slice(gap.caret), caret: gap.caret + text.length };
}

/** Each column's alignment, from the delimiter row ("| :--- | :-: | --: |"). */
export function alignments(row: string): Align[] {
  return splitRow(row).map(({ from, to }) => {
    const cell = row.slice(from, to);
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : "";
  });
}

/** Explicit source editing lasts while the caret stays in this table. */
export const editTableSource = StateEffect.define<number | null>();
export const tableSource = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    if (value !== null) value = tr.changes.mapPos(value, -1);
    for (const e of tr.effects) if (e.is(editTableSource)) value = e.value;
    // A key typed in the note that makes a table around the caret, or joins its line to one (the delimiter row's
    // last dash, a row's first "|" under a table), shows that table's source: drawn, it would take the caret into a
    // cell and the rest of the typed row with it (S1208 SY). As in Obsidian, keys typed in a cell stay in the cell.
    if (value === null && tr.docChanged && tr.isUserEvent("input.type") && !tr.annotation(cellEdit) && !tableAt(tr.startState, tr.startState.selection.main.head)) {
      value = tableAt(tr.state, tr.state.selection.main.head)?.from ?? null;
    }
    return value !== null && tableAt(tr.state, tr.state.selection.main.head)?.from === value ? value : null;
  },
});

const tableDOM = new WeakMap<HTMLElement, (widget: TableWidget) => void>();
/** A change typed in a table cell (the only kind that makes a re-pad due when the cell is left). */
const cellEdit = Annotation.define<boolean>();
const tableSync = new WeakMap<EditorView, Set<(u?: ViewUpdate) => void>>();
/**
 * The bounds of the cell being edited, kept with the note text they hold in. Text from outside the cell (a template
 * from the palette, which takes the keyboard from it) goes there while the note is unchanged: parsed again from the
 * row, they'd lose a typed trailing space ("New " + "Jersey"; S1208 SU review r5).
 */
const cellBounds = new WeakMap<Text, { from: number; to: number }>();
/**
 * A right-clicked cell its row is too short for, kept with the note text it was clicked in. Its place in the note is
 * the row's end, which is the cell before it to whoever reads the row alone; the row gets it with its first text (S1208
 * TH review r4). `from`: where the row starts, after a quote's prefix.
 */
const lackedCell = new WeakMap<Text, { from: number; at: number; cell: Cell; aimed?: boolean }>();
/** The menu's paste into `view`, where the right-click was in a cell its row lacks (a callout's table, which has no cell editor): it goes in that cell. */
export function aimPaste(view: EditorView) {
  const lacked = lackedCell.get(view.state.doc), { main } = view.state.selection;
  if (lacked && main.empty && main.head === lacked.at) lacked.aimed = true;
}
/** That paste, however it comes (text, rich text, a saved picture's embed): the row's missing cells with it, one step to undo (S1208 TH review r5). */
const aimedPaste = EditorState.transactionFilter.of((tr) => {
  const lacked = lackedCell.get(tr.startState.doc);
  if (!lacked?.aimed) return tr;
  if (!tr.docChanged) {
    if (tr.selection && tr.selection.main.head !== lacked.at) lacked.aimed = false;
    return tr;
  }
  const lacks = missingCell(tr.startState.sliceDoc(lacked.from, lacked.at), lacked.cell.col);
  let body: string | null = null, n = 0;
  tr.changes.iterChanges((from, to, _f, _t, insert) => { n++; if (from === lacked.at && to === from) body = insert.toString(); });
  if (!lacks || body === null || n !== 1 || !tr.isUserEvent("input.paste")) return tr;
  const { insert, caret } = cellPaste(body, lacks);
  return {
    changes: { from: lacked.at, insert },
    selection: { anchor: lacked.at + caret },
    userEvent: "input.paste", scrollIntoView: true, annotations: isolateHistory.of("full"),
  };
});
const cellEditors = new WeakMap<EditorView, EditorView>();
/** The editor of the table cell being edited in `view`: what cuts, copies and pastes there (a paste is escaped to stay in its cell). */
export const cellEditor = (view: EditorView) => {
  opening.get(view)?.();
  return cellEditors.get(view) ?? null;
};
/** A right-clicked cell whose editor opens once its menu is on screen: opens it now. */
const opening = new WeakMap<EditorView, () => void>();

/** Runs `fn` once what is on screen now has been painted. */
const afterPaint = (fn: () => void) => void requestAnimationFrame(() => setTimeout(fn));

/** The keys a [[ menu on screen takes in a cell; the layout is read only for these (never while typing). */
const MENU_KEYS = new Set(["Escape", "Enter", "Tab", "ArrowUp", "ArrowDown", "PageUp", "PageDown"]);

export class TableWidget extends BlockWidget {
  updateDOM(dom: HTMLElement) {
    tableDOM.get(dom)?.(this);
    return true;
  }
  toDOM(view: EditorView) {
    const table = h("table");
    const dom = h("div", { class: "cm-table-widget" }, table, editButton());
    let widget: TableWidget = this;
    interface CellPaint {
      /** Last rendered trimmed cell markdown; null when unmounted or opened in `inner`. */
      text: string | null;
      widgets: [WidgetType, HTMLElement][];
      line: number;
      from: number;
      to: number;
    }
    const cellRecords = new WeakMap<HTMLTableCellElement, CellPaint>();
    const cellRecord = (td: HTMLTableCellElement): CellPaint => {
      let rec = cellRecords.get(td);
      if (!rec) {
        rec = { text: null, widgets: [], line: 0, from: 0, to: 0 };
        cellRecords.set(td, rec);
      }
      return rec;
    };
    const releaseCell = (td: HTMLTableCellElement) => {
      const rec = cellRecords.get(td);
      if (!rec) return;
      for (const [w, d] of rec.widgets) w.destroy(d);
      rec.widgets.length = 0;
    };
    const releaseAll = () => {
      for (let r = 0; r < table.rows.length; r++) {
        const row = table.rows[r];
        for (let c = 0; c < row.cells.length; c++) releaseCell(row.cells[c]);
      }
    };
    let syncedText: string | null = null;
    let syncedFiles = -1;
    let syncedFnKey = "";
    let syncedChain = "";
    let syncedLength = 0;
    let inner: EditorView | null = null;
    let active: HTMLTableCellElement | null = null;
    let range: { from: number; to: number } | null = null;
    const pasteConfig = new Compartment();
    let syncing = false;
    let dirty = true;
    let dismissedAt: number | null = null;
    let pending = false;
    let held: AbortController | null = null;
    /** A non-collapsed selection touched this table before opening a cell: swap the cell element so WebKitGTK drops its stale RenderTableCell selection paint. */
    let clearPaint = false;
    const clearDomSelection = () => {
      const domSel = window.getSelection();
      if (domSel && !domSel.isCollapsed && domSel.containsNode(dom, true)) {
        domSel.removeAllRanges();
        clearPaint = true;
      }
    };
    /** Offset adjusted for live typing in `active` before the table offsets are re-synced. */
    const livePos = (pos: number) => active && pos >= Number(active.dataset.end) ? pos + widget.text.length - syncedLength : pos;
    const paintCell = (td: HTMLTableCellElement, rec: CellPaint, source: Painted, from: number, to: number, cellText: string) => {
      releaseCell(td);
      td.replaceChildren();
      const cellP: Painted = {
        state: source.state,
        decos: source.decos,
        view: source.view,
        widgets: rec.widgets,
        onTask: source.onTask ? () => widget.tick(view, dom, rec.line) : undefined,
        home: { dom, at: (pos) => livePos(rec.from + (pos - from)) },
      };
      paintRange(cellP, td, from, to);
      rec.text = cellText;
    };
    const paintSingle = (td: HTMLTableCellElement, rec: CellPaint, cellText: string, origin: number, paint: FootnotePaint | null, matched: boolean) => {
      if (!cellText) {
        releaseCell(td);
        td.replaceChildren();
        rec.text = "";
        return;
      }
      const mini = `| ${cellText} |\n| --- |`;
      const draw = () => decorate(mini, view, widget.chain, () => widget.tick(view, dom, rec.line));
      let p: Painted;
      if (paint) {
        const sub: FootnotePaint = {
          ...paint,
          toLocal: (pos) => {
            const local = paint.toLocal(pos);
            return local !== null && local >= rec.from && local <= rec.to ? 2 + (local - rec.from) : null;
          },
        };
        p = withFootnotePaint(sub, draw);
      } else if (matched && widget.fnKey) {
        const sliceFrom = origin + rec.from;
        const sliceTo = sliceFrom + cellText.length;
        const sub: FootnotePaint = {
          parent: footnotesIn(view.state),
          navEmbed: view.state.facet(embedChain).length > 0,
          spanFrom: sliceFrom,
          spanTo: sliceTo,
          toLocal: (pos) => (pos >= sliceFrom && pos <= sliceTo ? 2 + (pos - sliceFrom) : null),
        };
        p = withFootnotePaint(sub, draw);
      } else {
        p = draw();
      }
      paintCell(td, rec, p, 2, 2 + cellText.length, cellText);
    };
    /** The table's text when the caret came into it; null while no cell is being edited. */
    let visit: string | null = null;
    /** Whether the cell editor has the keyboard (kept when its DOM is taken out of the page while focused). */
    let owned = false;
    /**
     * A change not typed in a cell (an undo or redo, an outside edit from disk or another window, a re-pad) came
     * in: if it changed this table, what it left is where the visit starts from, not an edit to re-pad. `seen` is
     * the table's text at the last sync, to tell whether it did (an undo elsewhere in the note leaves it alone).
     */
    let foreign = false;
    /** An undo or redo came in since the last sync: the selection it put back may hold a cell's end spaces. */
    let restored = false;
    let seen = "";
    const start = () => view.posAtDOM(dom);
    /** Where a cell's text starts in the table's text. */
    const cellOffset = (td: HTMLElement) => {
      const row = (td.parentElement as HTMLTableRowElement).rowIndex;
      const n = row === 0 ? 0 : row + 1;
      const lines = widget.text.split("\n");
      const line = lines[n];
      const cell = splitRow(line)[(td as HTMLTableCellElement).cellIndex];
      // One the row is too short for is at the row's end (review r4).
      const offset = !cell ? line.trimEnd().length : cell.from !== cell.to ? cell.from : Math.min(cell.from, line.lastIndexOf("|", cell.from - 1) + 2);
      return lines.slice(0, n).reduce((sum, l) => sum + l.length + 1, 0) + offset;
    };
    const cellPos = (td: HTMLElement) => start() + cellOffset(td);
    /** Whether the table's text is the note's as it stands: not in a quote's lines (a callout), nor another file's (an embed). */
    const direct = () => view.state.sliceDoc(start(), start() + widget.text.length) === widget.text;
    /** The table's row `row` in the note when it is not `direct`: where it starts there and in the table's text; null when it is not the note's. */
    const quotedRow = (row: number) => {
      const lines = widget.text.split("\n"), n = row === 0 ? 0 : row + 1;
      const text = lines[n].trimEnd();
      const offset = lines.slice(0, n).reduce((sum, l) => sum + l.length + 1, 0);
      const end = sourceSpan(view, dom, offset + text.length)?.to;
      return end === undefined || view.state.sliceDoc(end - text.length, end) !== text ? null : { offset, from: end - text.length, to: end };
    };
    /**
     * The re-pad due as the caret leaves the table's cells (Escape, an arrow out, a click elsewhere), as Tab and
     * Enter re-pad: the row stayed padded wider in the source (S1208 SS; Obsidian keeps a table aligned however a
     * cell is left). Only the padding changes, and it is an undo step of its own, as Tab's re-pad is: Ctrl+Z
     * first takes back the leaving (the caret back in the cell), then the typing. Kept out of the history, its
     * insertions would outlive an older edit undone around them (the paste that made the table), leaving stray
     * pipes and spaces (review r2). Only typing in this visit's cells makes it due: a cell left as it was, an edit
     * undone before leaving, or a change from elsewhere (disk, another window) leaves the file alone (review r3).
     * Ends the visit. The changes are in the document as it is; null when none is due.
     */
    const padding = () => {
      const was = visit;
      visit = null;
      if (!dom.isConnected) return null;
      const from = start(), text = widget.text, { state } = view;
      if (was === null || was === text) return null;
      if (state.readOnly || state.facet(readingMode) || state.sliceDoc(from, from + text.length) !== text) return null;
      const after = formatTable(parseTable(text));
      const changes = padChanges(from, text, after);
      return changes?.length ? { changes, length: after.length } : null;
    };
    const realign = () => {
      const pad = padding();
      if (pad) view.dispatch({ changes: pad.changes, annotations: isolateHistory.of("full") });
    };
    const leave = (dir: number) => {
      const from = start();
      const pad = padding();
      // Leaving forward from a table that ends the note (only blank lines, or none, after it) puts
      // the caret at the start of the line after the first blank line, adding the line breaks the
      // note's end lacks for that (two after a bare table, one after a single final newline).
      // The end of the table's last line is inside its drawn source, where the next keys would edit
      // pipes and cells out of sight; and a line right under a table is one more row of it.
      // The re-pad and those line breaks are one change, so one Ctrl+Z takes back the leaving (review r3).
      const { doc } = view.state;
      const shift = pad ? pad.length - widget.text.length : 0;
      const at = Math.min(from + widget.text.length, doc.length);
      const end = at + shift;
      const tail = dir > 0 ? doc.sliceString(at) : null;
      const last = tail !== null && /^[ \t\n]*$/.test(tail);
      const second = last ? tail.indexOf("\n", tail.indexOf("\n") + 1) : -1;
      const insert = last && second < 0 ? (tail.includes("\n") ? "\n" : "\n\n") : "";
      const anchor = dir < 0 ? Math.max(0, from - 1) : !last ? end + 1 : second >= 0 ? end + second + 1 : doc.length + shift + insert.length;
      const changes = [...(pad?.changes ?? []), ...(insert ? [{ from: doc.length, to: doc.length, insert }] : [])];
      view.dispatch({ changes, selection: { anchor }, annotations: pad ? isolateHistory.of("full") : undefined });
      dismissedAt = anchor;
      view.focus();
      sync();
      return true;
    };
    /**
     * Close the cell editor. An undo or redo can take away the table, or the caret out of the cell, while
     * the cell has the keyboard: focus fell to the page, where Ctrl+Shift+Z and the arrows reach nothing
     * (S1208 SS). If nothing else took it, it goes back to the note, as in Obsidian.
     */
    const dropCell = (focused: boolean) => {
      if (inner && cellEditors.get(view) === inner) cellEditors.delete(view);
      inner?.destroy();
      inner = null;
      owned = false;
      if (focused) queueMicrotask(() => {
        const at = document.activeElement;
        // Not when the user is leaving for another pane (a press on its tab header activates it and keeps focus
        // where it was): focusing this note would make its pane the active one again.
        const pane = view.dom.closest(".workspace-tabs");
        if ((!at || at === document.body) && view.dom.isConnected && (!pane || pane.classList.contains("mod-active"))) view.focus();
      });
    };
    /** A cell was right-clicked: the table is brought up to date once its menu is on screen (review r2). */
    let waiting = false;
    const openCell = () => { if (waiting) sync(); };
    /** The right button went down outside while a cell was open: closes it, once that press's menu is on screen (review r3). */
    let leaving: (() => void) | null = null;
    /**
     * A right press or its menu went elsewhere, and the open cell only waits to be closed: a Cut or a paste whose
     * clipboard answers now has no place in it any more (review r4).
     */
    let revoked = false;
    /** The right-clicked cell its row is too short for, while the caret is in it. */
    let lacking: Cell | null = null;
    /** Says so for the note as it is now; an undo of the cell's first text puts the caret back in it. */
    const keepLacking = () => {
      if (!lacking) return;
      const lines = widget.text.split("\n"), n = lacking.row + 1;
      if (lines[n] !== undefined && !missingCell(lines[n], lacking.col)) return;
      const { doc, selection: { main } } = view.state;
      const at = start() + lines.slice(0, n).reduce((sum, l) => sum + l.length + 1, 0) + (lines[n] ?? "").trimEnd().length;
      if (lines[n] !== undefined && main.empty && main.head === at) lackedCell.set(doc, { from: doc.lineAt(at).from, at, cell: lacking });
      else { lacking = null; lackedCell.delete(doc); }
    };
    const sync = () => {
      waiting = false;
      if (opening.get(view) === openCell) opening.delete(view);
      if (!dom.isConnected) return;
      if (foreign) {
        foreign = false;
        if (visit !== null && widget.text !== seen) visit = widget.text;
      }
      seen = widget.text;
      const undone = restored;
      restored = false;
      const { state } = view;
      if (inner && inner.state.facet(autoConvertHTML) !== state.facet(autoConvertHTML)) {
        syncing = true;
        inner.dispatch({ effects: pasteConfig.reconfigure(autoConvertHTML.of(state.facet(autoConvertHTML))) });
        syncing = false;
      }
      keepLacking();
      const sel = state.selection.main;
      // The place a cell was left only keeps it closed while the caret stays there: a press outside the cell
      // records the caret before the press moves it, and coming back there later (Ctrl+Home to a table that
      // starts the note) must open the cell again (S1208 SU review r1).
      if (dismissedAt !== null && sel.head !== dismissedAt) dismissedAt = null;
      if (!dirty && !revoked && range && inner?.hasFocus && !state.facet(readingMode) && sel.head !== dismissedAt && sel.anchor === range.from + inner.state.selection.main.anchor && sel.head === range.from + inner.state.selection.main.head && state.sliceDoc(range.from, range.to) === inner.state.doc.toString()) {
        // Already in step (typing in the cell): its bounds still go with the new note text (review r5).
        cellBounds.set(state.doc, { ...range });
        return;
      }
      const from = start();
      const found = tableAt(state, sel.head);
      const direct = state.sliceDoc(from, from + widget.text.length) === widget.text;
      const editing = direct && state.field(tableSource, false) !== from && sel.head !== dismissedAt && !state.readOnly && !state.facet(readingMode) && (view.hasFocus || inner?.hasFocus);
      // Several ranges stay the note's own: a cell holds one (review r1).
      const row = editing && state.selection.ranges.length === 1 && found?.from === from && sel.from >= from && sel.to <= from + widget.text.length ? found.cell.row : -1;
      const col = found?.cell.col ?? -1;
      // A caret after a row's closing pipe (a note reopened there, Ctrl+End) is in its last cell: drawn over, it had
      // no cell to show it, and typed keys went nowhere (S1208 SU). Only a caret: a selection ending there (the whole
      // table) stays the note's (review r1).
      const cellAt = (r: number) => { const cells = table.rows[r]?.cells; return cells?.[sel.empty ? Math.min(col, cells.length - 1) : col] ?? null; };
      const target = cellAt(row);
      let leftCell: HTMLTableCellElement | null = null;
      if (active !== target || revoked) {
        revoked = false;
        leftCell = active;
        dropCell(!!inner?.hasFocus);
        if (leftCell) {
          leftCell.style.minWidth = "";
          cellRecord(leftCell).text = null;
        }
        if (!target) visit = null;
        active = target;
        range = null;
        dirty = true;
      }
      if (dirty) {
        const origin = start();
        const text = widget.text;
        const paint = footnotePaintOf(widget);
        const matched = !paint && view.state.sliceDoc(origin, origin + text.length) === text;
        const chainKey = widget.chain.join("\n");
        const filesChanged = syncedFiles !== widget.files;
        const forceAll = syncedFnKey !== widget.fnKey || syncedChain !== chainKey;
        const filesOnly = filesChanged && !forceAll && syncedText === text;
        if (!filesChanged && !forceAll && syncedText === text) {
          // Table markdown is unchanged (e.g. Tab/arrow/click moving between cells): repaint only the cell we just left.
          if (leftCell && leftCell.isConnected && leftCell !== active) {
            const rec = cellRecord(leftCell);
            paintSingle(leftCell, rec, text.slice(rec.from, rec.to), origin, paint, matched);
          }
        } else {
          const lines = text.split("\n");
          const align = alignments(lines[1] ?? "");
          const columns = splitRow(lines[0]).length;
          const rows = lines.filter((_, n) => n !== 1);
          while (table.rows.length > rows.length) {
            const dead = table.rows[table.rows.length - 1];
            for (let c = 0; c < dead.cells.length; c++) releaseCell(dead.cells[c]);
            table.deleteRow(-1);
          }
          const stale: { td: HTMLTableCellElement; rec: CellPaint; cellText: string; from: number; to: number }[] = [];
          let offset = 0;
          rows.forEach((line, r) => {
            if (r === 1) offset += lines[1].length + 1;
            const tr = table.rows[r] ?? (r === 0 ? table.createTHead() : table.tBodies[0] ?? table.createTBody()).insertRow();
            while (tr.cells.length > columns) {
              releaseCell(tr.cells[tr.cells.length - 1]);
              tr.deleteCell(-1);
            }
            const cells = splitRow(line);
            const lineIdx = r === 0 ? 0 : r + 1;
            for (let c = 0; c < columns; c++) {
              const end = line.trimEnd().length;
              const cell = cells[c] ?? { from: end, to: end };
              const td = tr.cells[c] ?? tr.appendChild(h(r === 0 ? "th" : "td"));
              const rec = cellRecord(td);
              const cellFrom = cells[c] && cell.from === cell.to ? Math.min(cell.from, line.lastIndexOf("|", cell.from - 1) + 2) : cell.from;
              const dsOffset = String(offset + cellFrom);
              const dsEnd = String(offset + (cell.from === cell.to ? cellFrom : cell.to));
              if (td.dataset.offset !== dsOffset) td.dataset.offset = dsOffset;
              if (td.dataset.end !== dsEnd) td.dataset.end = dsEnd;
              const al = align[c] ?? "";
              if (td.style.textAlign !== al) td.style.textAlign = al;
              rec.line = lineIdx;
              rec.from = offset + cell.from;
              rec.to = offset + cell.to;
              const cellText = line.slice(cell.from, cell.to);
              if ((td !== active || !inner) && (forceAll || (filesChanged && (!filesOnly || hasFileRef(cellText))) || rec.text !== cellText)) {
                stale.push({ td, rec, cellText, from: rec.from, to: rec.to });
              }
            }
            offset += line.length + 1;
          });
          syncedText = text;
          syncedFiles = widget.files;
          syncedFnKey = widget.fnKey;
          syncedChain = chainKey;
          syncedLength = text.length;
          if (stale.length > 0 && stale.length <= 16) {
            for (const item of stale) paintSingle(item.td, item.rec, item.cellText, origin, paint, matched);
          } else if (stale.length > 16) {
            const draw = () => decorate(text, view, widget.chain, (line) => widget.tick(view, dom, line));
            const batch = paint ? withFootnotePaint(paint, draw) : matched ? withFootnoteSlice(origin, text.length, view.state, draw) : draw();
            for (const item of stale) paintCell(item.td, item.rec, batch, item.from, item.to, item.cellText);
          }
        }
        dirty = false;
      }
      // A newly drawn table may already contain the note's caret (undo or arrow entry).
      active = row >= 0 ? cellAt(row) : null;
      if (!active) return;
      if (!range) {
        const drawn = { from: cellPos(active), to: from + Number(active.dataset.end) };
        // The drawing trims a cell's spaces. An undo or redo that put the selection back in them (an undo of a template
        // that also added properties, after a typed trailing space) keeps them in the cell, up to its pipes.
        if (undone) {
          const line = state.doc.lineAt(drawn.from);
          const bars = pipes(line.text).map((p) => line.from + p);
          const left = Math.max(line.from - 1, ...bars.filter((p) => p < drawn.from)) + 1;
          const right = Math.min(line.to, ...bars.filter((p) => p >= drawn.to));
          if (sel.from >= left && sel.from < drawn.from) drawn.from = sel.from;
          if (sel.to <= right && sel.to > drawn.to) drawn.to = sel.to;
        }
        range = drawn;
      }
      cellBounds.set(state.doc, { ...range });
      const at = range.from;
      const text = state.sliceDoc(at, range.to);
      const clamp = (p: number) => Math.max(0, Math.min(text.length, p - at));
      const selection = EditorSelection.single(clamp(sel.anchor), clamp(sel.head));
      syncing = true;
      if (!inner) {
        visit ??= widget.text;
        const width = active.getBoundingClientRect().width - 17;
        releaseCell(active);
        if (clearPaint) {
          clearPaint = false;
          const fresh = h(active.tagName === "TH" ? "th" : "td");
          fresh.dataset.offset = active.dataset.offset;
          fresh.dataset.end = active.dataset.end;
          fresh.style.textAlign = active.style.textAlign;
          const oldRec = cellRecords.get(active);
          if (oldRec) cellRecords.set(fresh, { ...oldRec, text: null, widgets: [] });
          active.replaceWith(fresh);
          active = fresh;
        } else {
          cellRecord(active).text = null;
          active.replaceChildren();
        }
        active.style.minWidth = `${width}px`;
        inner = new EditorView({
          parent: active,
          state: EditorState.create({ doc: text, selection, extensions: [
            EditorView.editorAttributes.of({ class: "cm-table-cell" }),
            EditorView.lineWrapping,
            attachmentPaste.of(async (files, keepNames) => {
              // Hold the column, not its separators. Typing may create the cell while the file is saved.
              const { doc, selection } = view.state;
              const lacked = lackedCell.get(doc);
              const col = lacked && selection.main.empty && selection.main.head === lacked.at ? lacked.cell.col : null;
              const host = view.state.facet(editorHost);
              return await host?.saveAttachments?.(view, files, null, keepNames, (body, from) => {
                if (col === null) return cellPaste(body, null);
                const line = view.state.doc.lineAt(from);
                const cell = splitRow(line.text)[col];
                if (cell) return { ...cellPaste(body, null), at: line.from + cell.from };
                return { ...cellPaste(body, missingCell(line.text, col)), at: line.to };
              }) ?? false;
            }),
            clipboard, pasteConfig.of(autoConvertHTML.of(state.facet(autoConvertHTML))),
            EditorState.transactionFilter.of((tr) => {
              if (!tr.docChanged || syncing) return tr;
              return cellTransaction(tr);
            }),
            // Ahead of the keymaps (clipboard's comes first and brings the default one's ArrowUp and
            // ArrowDown, which count as handled even at the cell's edge): the arrows leave the cell.
            Prec.highest(EditorView.domEventHandlers({ blur(e) {
              // To a player in this table: the cell stays open, as drawing the table again took the player from under
              // the press (review r3).
              const to = e.relatedTarget;
              if (to instanceof HTMLMediaElement && dom.contains(to)) return;
              queueMicrotask(() => { if (!waiting) sync(); });
            }, keydown(e, cellView) {
              e.stopPropagation();
              // A [[ menu on screen has these keys first: Escape closes it, Enter and Tab pick, the arrows move.
              // (Taken here, not left to the menu's keymap: that one ignores keys for 75 ms after it changes,
              // and the cell's own handling of the same keys would then move the caret or leave the cell.)
              // "On screen" is the tooltip itself: CodeMirror keeps the old list, dimmed, while a source (the
              // aliases) is still working on a longer query, and then reports no completions. Plain keys only:
              // Shift+Enter, Shift+Tab, Shift+arrows keep their meaning in the cell.
              if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && MENU_KEYS.has(e.key) && cellMenuShown(cellView)) {
                const live = currentCompletions(cellView.state).length > 0;
                if (e.key === "Escape" && closeCompletion(cellView)) return true;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { moveCompletionSelection(e.key === "ArrowDown")(cellView); return true; }
                if (e.key === "PageDown" || e.key === "PageUp") { moveCompletionSelection(e.key === "PageDown", "page")(cellView); return true; }
                if (e.key === "Enter" || e.key === "Tab") {
                  // Only a choice that shows is inserted: a list can show its first rows while the highlighted one is
                  // out of sight (a card's clip); then the key keeps its meaning in the cell.
                  if (live && selectedCompletionIndex(cellView.state) != null && selectedOptionShown(cellView)) { acceptCompletion(cellView); return true; }
                  if (!live) return true;
                }
              }
              if (e.key === "Escape") return leave(1);
              // Ctrl+End and Ctrl+Home leave the table (re-padded, as any way out) for the note's end or start, as in
              // Obsidian; under a table that ends the note, Ctrl+End stops on the line Escape makes (S1208 SU). Whether
              // this table is the note's end or start decides, not a table found there (review r1).
              if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "End" || e.key === "Home")) {
                const down = e.key === "End";
                const from = start(), { doc } = view.state;
                const edge = down ? !doc.sliceString(from + widget.text.length).trim() : from === 0;
                leave(down ? 1 : -1);
                if (!edge) { view.dispatch({ selection: { anchor: down ? view.state.doc.length : 0 }, scrollIntoView: true }); sync(); }
                return true;
              }
              if ((e.ctrlKey || e.metaKey) && /^(z|y)$/i.test(e.key) && runScopeHandlers(view, e, "editor")) return true;
              const go = (op: TableOp) => { editTable(view, op, true); sync(); return true; };
              if (e.key === "Tab") return go(e.shiftKey ? previousCell : nextCell);
              if (e.key === "Enter") {
                if (e.shiftKey) { cellView.dispatch(cellView.state.replaceSelection("<br>")); return true; }
                return go(cellBelow);
              }
              const s = cellView.state.selection.main;
              if (!s.empty || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
              const left = e.key === "ArrowLeft" && s.head === 0;
              const right = e.key === "ArrowRight" && s.head === cellView.state.doc.length;
              const up = e.key === "ArrowUp" && cellView.coordsAtPos(s.head)?.top === cellView.coordsAtPos(0)?.top;
              const down = e.key === "ArrowDown" && cellView.coordsAtPos(s.head)?.top === cellView.coordsAtPos(cellView.state.doc.length)?.top;
              if (!left && !right && !up && !down) return false;
              const model = tableModel(view.state, range!.from)!;
              const { row, col } = model.cell;
              if ((left || up) && row === 0 && (up || col === 0)) return leave(-1);
              if ((right || down) && row === model.table.rows.length - 1 && (down || col === model.table.cols.length - 1)) return leave(1);
              go(left ? previousCell : right ? nextCell : (t) => ({ table: t, to: { row: row + (up ? -1 : 1), col } }));
              const dest = view.state.selection.main;
              view.dispatch({ selection: { anchor: left || up ? dest.to : dest.from } });
              sync();
              return true;
            } })),
            pairingExtensions(),
            cellLinkSuggest(view),
            keymap.of(defaultKeymap.filter((binding) => binding.key !== "Alt-ArrowUp" && binding.key !== "Alt-ArrowDown" && binding.key !== "Mod-Enter")),
          ] }),
          dispatchTransactions(trs, cellView) {
            if (revoked && !syncing) return;
            cellView.update(trs);
            if (syncing) return;
            for (const tr of trs) {
              // The [[ menu's own updates (a late result, closing on blur) change neither text nor caret, and
              // can arrive after the cell was left and `range` cleared: nothing to carry to the note.
              if (!tr.docChanged && !tr.selection) continue;
              // A paste that waited for the clipboard outlives its cell (another one clicked, the table left): it has
              // no place in the note any more (review r1).
              if (inner !== cellView || !range) return;
              const at = range.from;
              const lacked = tr.docChanged ? lackedCell.get(view.state.doc) : undefined;
              const lacks = lacked?.at === at ? missingCell(view.state.sliceDoc(lacked.from, at), lacked.cell.col) : null;
              if (lacks) {
                // The row's pipes come with the cell's first text, one step to undo (review r4).
                const typed = tr.state.doc.toString(), from = at + lacks.caret, { anchor, head } = tr.state.selection.main;
                view.dispatch({ changes: { from: at, insert: lacks.insert.slice(0, lacks.caret) + typed + lacks.insert.slice(lacks.caret) }, selection: EditorSelection.single(from + anchor, from + head), userEvent: tr.annotation(Transaction.userEvent) ?? "input.type", annotations: cellEdit.of(true) });
                range = { from, to: from + typed.length };
                continue;
              }
              const changes: { from: number; to: number; insert: string }[] = [];
              tr.changes.iterChanges((f, t, _f, _t, insert) => changes.push({ from: at + f, to: at + t, insert: insert.toString() }));
              const guard = tr.docChanged ? guardChange(view.state.doc, at, range!.to, tr.startState.doc.toString(), tr.state.doc.toString()) : null;
              if (guard) changes.push(guard);
              const effects = guard?.insert ? guardEffects(at + tr.state.doc.length) : [];
              // A row's first cell left empty, or with only spaces, in a table written without outer pipes would leave
              // " | 2", one cell "2" (an outer pipe is optional), and the row would move left. The table's lines get their
              // leading pipe, and the emptied cell is after this row's (S1208 SY; SW item 8). Obsidian rewrites the
              // whole table here.
              const row = view.state.doc.lineAt(at);
              let shift = 0;
              if (tr.docChanged && !tr.state.doc.toString().trim() && !/^\s*\|/.test(row.text) && !view.state.sliceDoc(row.from, at).trim()) {
                const table = tableAt(view.state, at)!;
                for (let n = view.state.doc.lineAt(table.from).number; n <= view.state.doc.lineAt(table.to).number; n++) {
                  const line = view.state.doc.line(n);
                  if (/^\s*\|/.test(line.text)) continue;
                  // Ahead of the cell's own change, so a space typed there goes after the pipe.
                  changes.unshift({ from: line.from, to: line.from, insert: "|" });
                  // The cell moves with the pipes on its own line and the lines above it.
                  if (line.from <= at) shift++;
                }
              }
              const s = tr.state.selection.main;
              // A move of the cell's caret is a plain "select" for the note: a "select.pointer" (a click in the cell)
              // let the note write the page's selection after its drawn table, out of the cell that has the
              // keyboard, and WebKit then dropped typed keys (S1208 SU).
              view.dispatch({ changes, effects, selection: EditorSelection.single(at + shift + s.anchor, at + shift + s.head), userEvent: tr.docChanged ? tr.annotation(Transaction.userEvent) ?? "input.type" : "select", annotations: tr.docChanged ? cellEdit.of(true) : isolateHistory.of("after") });
              // The cell holds what was typed: not the space kept before the closing pipe, but a space typed after a backslash.
              const typed = tr.state.doc.toString();
              if ((range || shift) && tr.docChanged && view.state.sliceDoc(at + shift, at + shift + typed.length) === typed) range = { from: at + shift, to: at + shift + typed.length };
            }
          },
        });
        cellEditors.set(view, inner);
      } else if (inner.state.doc.toString() !== text || !inner.state.selection.eq(selection)) {
        inner.dispatch({ changes: inner.state.doc.toString() === text ? [] : { from: 0, to: inner.state.doc.length, insert: text }, selection });
      }
      syncing = false;
      if (editing) inner.focus();
    };
    const schedule = (u?: ViewUpdate) => {
      if (u?.transactions.some((tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo"))) { dismissedAt = null; restored = true; }
      if (u?.transactions.some((tr) => tr.docChanged && !tr.annotation(cellEdit))) foreign = true;
      if (u?.selectionSet && u.startState.selection.ranges.some((r) => !r.empty) && u.state.selection.main.empty && dom.isConnected && tableAt(u.state, u.state.selection.main.head)?.from === start()) clearPaint = true;
      if (range && u?.docChanged) {
        const old = range;
        let within = true;
        // Up to the cell's closing pipe: the space kept before it after a typed backslash goes with the backslash.
        let end = old.to;
        while (end < u.startState.doc.length && /[ \t]/.test(u.startState.doc.sliceString(end, end + 1))) end++;
        u.changes.iterChangedRanges((f, t) => { if (f < old.from || t > end) within = false; });
        const next = { from: u.changes.mapPos(old.from, -1), to: u.changes.mapPos(old.to, 1) };
        // A change inside the cell (typing, or undoing and redoing it) keeps the cell's bounds: found again in the
        // drawing, they'd lose a typed trailing space or take in the next cell after a typed backslash (review
        // r4). But a cell's text has no line break or unescaped pipe: a change leaving one in it (a redo writing a
        // cell a short row lacked, with its closing pipe) changed the row's cells, so the cell is found again in
        // the redrawn table (review r3).
        const text = within ? u.state.sliceDoc(next.from, next.to) : "";
        if (pipes(text).length || text.includes("\n")) within = false;
        // A space between a trailing backslash and the closing pipe is the pipe's, not the cell's, when it is a guard
        // on record (a redo of a typed "\", an undo of a letter typed after one). A space typed or pasted after the
        // backslash stays in the cell, whatever the undo or redo did around it (reviews r8, r9). Typing gives the
        // cell's bounds itself.
        if (within && text.endsWith(" ") && escapesEnd(text.slice(0, -1)) && u.state.sliceDoc(next.to, next.to + 1) === "|" && u.state.field(cellGuards, false)?.includes(next.to - 1)) next.to--;
        // The cell still ends where the row's cells do: at an unescaped pipe or the line's end, spaces aside, and starts
        // after one or the line's start. A change outside the cell that escapes its closing pipe (a space before it
        // taken away from disk, "|C:\ |keep|" back to "|C:\|keep|") makes the rest of the row part of it: the cell
        // is found again in the redrawn row (review r8).
        if (within && !delimited(u.state.doc, next)) within = false;
        // Ordinary typing changes only the nested editor, keeping every other cell DOM intact.
        if (within && inner) dirty = false;
        range = within ? next : null;
      }
      if (!pending) {
        pending = true;
        queueMicrotask(() => { pending = false; if (!waiting) sync(); });
      }
    };
    const listeners = tableSync.get(view) ?? new Set<(u?: ViewUpdate) => void>();
    tableSync.set(view, listeners);
    listeners.add(schedule);
    tableDOM.set(dom, (next) => { widget = next; dirty = true; schedule(); });
    /** The right button went down in the table: the menu it opens is the pointer's, not the keyboard's. */
    let pressed = false;
    // On an embedded table's padding, closest can walk up to the cell containing the embed.
    const hitCell = (target: EventTarget | null) => {
      const cell = (target as Element).closest<HTMLTableCellElement>("td, th");
      return cell?.closest("table") === table ? cell : null;
    };
    dom.addEventListener("mousedown", (e) => {
      leaving?.();
      pressed = e.button === 2;
      // The press takes the keyboard from the open cell, and closing it drew the table again ahead of the menu (review r3).
      if (pressed && inner && !active?.contains(e.target as Node)) { waiting = revoked = true; afterPaint(openCell); }
    }, true);
    dom.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || isLinkEvent(e) || view.state.readOnly || view.state.facet(readingMode)) return;
      // A player's controls are its own: the press opened the cell, and a recording in a table could not be played (review r2).
      if ((e.target as Element).closest("audio, video")) return;
      if (inner?.dom.contains(e.target as Node)) { e.stopPropagation(); return; }
      e.preventDefault();
      e.stopPropagation();
      if ((e.target as Element).closest(".embed-actions")) {
        const anchor = hostPos(view, dom);
        view.dispatch({ selection: { anchor }, effects: editTableSource.of(anchor), scrollIntoView: true });
        view.focus();
        return;
      }
      if (view.state.field(tableSource, false) != null) view.dispatch({ effects: editTableSource.of(null) });
      const td = hitCell(e.target) ?? table.rows[0].cells[0];
      dismissedAt = null;
      lacking = null;
      lackedCell.delete(view.state.doc);
      // A table drawn in a callout: the clicked cell's text in the note's quoted lines, not the callout's first line,
      // where typed keys went into its title (S1208 SY). An embed's table still goes to the embed.
      const row = (td.parentElement as HTMLTableRowElement).rowIndex;
      const col = td.cellIndex;
      if (!direct()) {
        const lacks = missingCell(widget.text.split("\n")[row === 0 ? 0 : row + 1], col);
        if (!lacks) { editAt(view, sourceSpan(view, dom, cellOffset(td))?.to ?? hostPos(view, dom)); return; }
        // A cell the row is too short for (the caret went into the cell before it): the row gets it, in the quoted line.
        const end = quotedRow(row)?.to;
        if (end === undefined) { editAt(view, hostPos(view, dom)); return; }
        view.dispatch({ changes: { from: end, insert: lacks.insert }, selection: { anchor: end + lacks.caret }, scrollIntoView: true, userEvent: "input.table", annotations: isolateHistory.of("full") });
        view.focus();
        return;
      }
      clearDomSelection();
      if (!splitRow(widget.text.split("\n")[row === 0 ? 0 : row + 1])[col]) {
        editTable(view, (table) => ({ table, to: { row, col } }), true, start());
        view.focus();
      } else editAt(view, cellPos(td));
      sync();
      inner!.focus();
      const anchor = inner!.posAtCoords({ x: e.clientX, y: e.clientY }) ?? 0;
      inner!.dispatch({ selection: { anchor } });
      held?.abort();
      held = new AbortController();
      window.addEventListener("mousemove", (move) => {
        if (!inner) return;
        const head = inner.posAtCoords({ x: move.clientX, y: move.clientY }, false) ?? anchor;
        inner.dispatch({ selection: { anchor, head } });
      }, { signal: held.signal });
      window.addEventListener("mouseup", () => held?.abort(), { signal: held.signal, once: true });
    });
    dom.addEventListener("contextmenu", (e) => {
      const menu = view.state.facet(editorHost)?.contextMenu;
      if (!menu) return;
      e.preventDefault();
      e.stopPropagation();
      const pressedCell = hitCell(e.target);
      const own = direct();
      // Beside the cells (the strip around the table) it is the first one, as for a left click: the callout's start, the
      // editor's place for what is drawn in it, is ahead of its ">" (review r8).
      const td = pressedCell ?? (own ? null : table.rows[0].cells[0]);
      const row = td ? (td.parentElement as HTMLTableRowElement).rowIndex : 0;
      // Whose text the table is comes first: an embed's offsets can be past this note's end (review r6). In a callout the
      // row is found in the quoted lines: the table's own offsets ended in the title (review r5). Another file's table is
      // not text to edit here: the embed is.
      const quoted = own ? null : quotedRow(row);
      const base = own ? start() : quoted ? quoted.from - quoted.offset : null;
      let pos = td && base !== null ? base + cellOffset(td) : hostPos(view, dom);
      let at = { x: e.clientX, y: e.clientY };
      // The Menu key and Shift+F10 come with no press; WebKitGTK gives them the right button all the same.
      const keyboard = !pressed;
      pressed = false;
      if (!view.state.facet(readingMode)) {
        // As in the note's own text: the caret goes where the press was, unless that is in the selection, which
        // stays, for Cut and Copy (S1208 TH: the press put the caret at the cell's start).
        const hit = inner && td === active ? inner.posAtCoords(at) : null;
        const drawn = keyboard || !pressedCell ? null : textPosAt(view, at.x, at.y);
        const keep = !inner && view.state.selection.ranges.some((r) => !r.empty && r.from <= pos && r.to >= pos);
        if (keep) {
          lackedCell.delete(view.state.doc);
        } else if (!inner || td !== active) {
          // Drawing the table again, for a long one, held its menu back: the note's caret goes there now, the cell opens
          // when the menu is on screen, or something in the menu needs it (review r2).
          dismissedAt = null;
          const missing = td && base !== null && row && missingCell(widget.text.split("\n")[row + 1], td.cellIndex) ? { row, col: td.cellIndex } : null;
          // A callout shows its source from here on: only the note's own table has a cell to open.
          lacking = quoted ? null : missing;
          // The menu's items go by the note's text: said before they are made.
          if (missing) lackedCell.set(view.state.doc, { from: quoted ? quoted.from : view.state.doc.lineAt(pos).from, at: pos, cell: missing });
          else {
            lackedCell.delete(view.state.doc);
            const end = td && base !== null ? livePos(Number(td.dataset.end)) : null;
            if (drawn !== null && end != null) pos = Math.max(pos, Math.min(drawn, base! + end));
          }
          clearDomSelection();
          waiting = true;
          revoked = !!inner;
          opening.set(view, openCell);
          editAt(view, pos);
          afterPaint(openCell);
        } else if (range) {
          const s = inner.state.selection.main;
          const to = keyboard ? null : hit ?? (drawn === null ? null : Math.max(0, Math.min(drawn - range.from, inner.state.doc.length)));
          if (to !== null && (to < s.from || to > s.to)) inner.dispatch({ selection: { anchor: to } });
          pos = range.from + (to ?? inner.state.selection.main.head);
          const caret = keyboard ? inner.coordsAtPos(inner.state.selection.main.head) : null;
          if (caret) at = { x: caret.left, y: caret.bottom };
        }
      }
      menu(view, at, pos, keyboard);
    });
    const outside = (e: MouseEvent) => {
      // The cell's [[ menu is drawn under the note's editor, outside the table, but a press on it (an option, the
      // list's scrollbar) is the cell's own: leaving the cell here would destroy it before the pick is applied.
      if (inner && !dom.contains(e.target as Node) && !(e.target as Element).closest(".menu") && !inCellMenu(inner, e.target as Node)) {
        const close = () => {
          leaving = null;
          waiting = false;
          if (!dom.isConnected || !inner) return;
          dismissedAt = view.state.selection.main.head;
          sync();
        };
        if (e.button === 2) {
          // Drawing a long table again held back the menu of what was pressed, another table say.
          waiting = revoked = true;
          leaving = close;
          if (cellEditors.get(view) === inner) cellEditors.delete(view);
          afterPaint(() => { if (leaving === close) close(); });
        }
        // Re-padded now, before the press moves the caret: undoing it puts the caret back in the cell, and the menu's
        // items get places in the note that hold.
        realign();
        if (!leaving) queueMicrotask(close);
      }
    };
    window.addEventListener("mousedown", outside, true);
    const focusMoved = (e: FocusEvent) => { owned = !!inner && inner.dom.contains(e.target as Node); };
    document.addEventListener("focusin", focusMoved, true);
    onDestroy(dom, () => {
      window.removeEventListener("mousedown", outside, true);
      document.removeEventListener("focusin", focusMoved, true);
      listeners.delete(schedule);
      held?.abort();
      // Its DOM may be out of the page already, so the cell's own focus cannot be asked here: whether it
      // had the keyboard was kept as focus moved.
      dropCell(owned);
      releaseAll();
    });
    // posAtDOM is available after CodeMirror has attached the widget.
    schedule();
    return dom;
  }
}

/** A cell's text as stored: unescaped pipes escaped, line breaks as `<br>` (what cellTransaction does with typing). */
function cellSource(text: string): string {
  let out = "";
  let slashes = 0;
  for (const c of text.replace(/\r\n?/g, "\n")) {
    out += c === "|" && slashes % 2 === 0 ? "\\|" : c === "\n" ? "<br>" : c;
    slashes = c === "\\" ? slashes + 1 : 0;
  }
  return out;
}

/**
 * Where text put into a drawn table cell from outside it (a template's body) goes: the cell holding `sel` as the
 * drawing shows it, or a range inside that one cell. A caret goes where the cell editor puts it: on the delimiter
 * row, at the end of the header's cell; past a row's last cell, in its last column (review r1); in a cell a short
 * row lacks, in that cell, written with the text (review r2). `text` gives the cell's whole new text, escaped as a
 * cell's is with the text around the insertion (a backslash before it, a pipe after it), and a space before the
 * closing pipe if the text would end by escaping it; `caret` is just after the inserted text. null outside a
 * top-level drawn table, for a selection across cells or rows, or the table's source being edited.
 */
export function cellInsertion(state: EditorState, sel: { from: number; to: number }): { from: number; to: number; text: (body: string) => { insert: string; caret: number; guarded?: boolean } } | null {
  const found = tableAt(state, sel.from);
  if (!found?.top || sel.to > found.to || state.field(tableSource, false) === found.from) return null;
  // The cell being edited, as the cell editor has it (a cell with text: an empty or missing one is found below).
  const open = cellBounds.get(state.doc);
  if (open && open.from < open.to && open.from <= sel.from && sel.to <= open.to) return insertion(state.doc.lineAt(open.from), open.from, open.to, sel);
  const header = state.doc.lineAt(found.from);
  const columns = splitRow(header.text).length;
  const at = state.doc.lineAt(sel.from);
  const colOf = (pos: number) => Math.max(0, pipes(at.text, pos - at.from).length - (at.text.trimStart().startsWith("|") ? 1 : 0));
  let line = at;
  let col = Math.min(found.cell.col, columns - 1);
  if (sel.from !== sel.to) {
    col = colOf(sel.from);
    if (state.doc.lineAt(sel.to).number !== at.number || at.number === header.number + 1 || colOf(sel.to) !== col || col >= columns) return null;
  } else if (found.cell.row === 0) line = header;
  const cells = splitRow(line.text);
  const cell = cells[col];
  if (!cell) {
    if (sel.from !== sel.to) return null;
    // The drawing shows the cells a short row lacks, empty: write them up to this one.
    const end = line.text.trimEnd().length;
    const fill = (pipes(line.text).includes(end - 1) ? "" : " |") + "  |".repeat(col - cells.length);
    return {
      from: line.from + end,
      to: line.from + end,
      text: (body) => {
        const text = cellSource(body);
        return { insert: `${fill} ${text} |`, caret: fill.length + 1 + text.length };
      },
    };
  }
  const from = cell.from === cell.to ? Math.min(cell.from, line.text.lastIndexOf("|", cell.from - 1) + 2) : cell.from;
  return insertion(line, line.from + from, line.from + Math.max(from, cell.to), sel);
}

/** Text put into the cell `from`–`to` of `line` in place of `sel` (clamped to the cell): see cellInsertion. */
function insertion(line: { from: number; text: string }, from: number, to: number, sel: { from: number; to: number }) {
  const clamp = (pos: number) => Math.max(from, Math.min(to, pos)) - line.from;
  const before = line.text.slice(from - line.from, clamp(sel.from));
  const after = line.text.slice(clamp(sel.to), to - line.from);
  // The space a typed backslash keeps before the closing pipe is replaced too, and written again if still needed.
  const guard = guardChange(Text.of([line.text]), from - line.from, to - line.from, line.text.slice(from - line.from, to - line.from), "");
  const end = guard ? to + 1 : to;
  return {
    from,
    to: end,
    text: (body: string) => {
      let insert = cellSource(before + body + after);
      const guarded = escapesEnd(insert) && line.text[end - line.from] === "|";
      if (guarded) insert += " ";
      return { insert, caret: cellSource(before + body).length, guarded };
    },
  };
}

/** Escape delimiter pipes (also after deleting their escape) and keep pasted lines in one cell. */
export function cellTransaction(tr: Transaction) {
  const corrections: { from: number; to: number; insert: string }[] = [];
  const text = tr.newDoc.toString();
  let slashes = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|" && slashes % 2 === 0) corrections.push({ from: i, to: i, insert: "\\" });
    if (text[i] === "\n") corrections.push({ from: i, to: i + 1, insert: "<br>" });
    slashes = text[i] === "\\" ? slashes + 1 : 0;
  }
  const escaped = ChangeSet.of(corrections, tr.newDoc.length);
  return { changes: tr.changes.compose(escaped), selection: tr.newSelection.map(escaped), effects: StateEffect.mapEffects(tr.effects, escaped), userEvent: tr.annotation(Transaction.userEvent) };
}

// ----- editing -----

export interface Column {
  align: Align;
  /** How wide it was written (it pads to at least this). */
  width: number;
}

export interface Table {
  /** The header first; the delimiter row is `cols`. */
  rows: string[][];
  cols: Column[];
}

export function parseTable(text: string): Table {
  const lines = text.split("\n");
  const cells = (line: string) => splitRow(line).map(({ from, to }) => line.slice(from, to));
  const rows = lines.filter((_, i) => i !== 1).map(cells);
  const align = alignments(lines[1] ?? "");
  const columns = Math.max(align.length, ...rows.map((r) => r.length));
  const full = rows.map((r) => Array.from({ length: columns }, (_, c) => r[c] ?? ""));
  return { rows: full, cols: Array.from({ length: columns }, (_, c) => ({ align: align[c] ?? "", width: Math.max(...full.map((r) => r[c].length)) })) };
}

const DELIMITER: Record<Align, (w: number) => string> = {
  "": (w) => "-".repeat(w),
  left: (w) => ":" + "-".repeat(w - 1),
  center: (w) => ":" + "-".repeat(w - 2) + ":",
  right: (w) => "-".repeat(w - 1) + ":",
};

function pad(text: string, width: number, align: Align) {
  const space = width - text.length;
  if (align === "right") return " ".repeat(space) + text;
  if (align === "center") return " ".repeat(space >> 1) + text + " ".repeat(space - (space >> 1));
  return text + " ".repeat(space);
}

export function formatTable({ rows, cols }: Table): string {
  const widths = cols.map((col, c) => Math.max(3, col.width, ...rows.map((r) => r[c].length)));
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const out = rows.map((r) => line(r.map((cell, c) => pad(cell, widths[c], cols[c].align))));
  out.splice(1, 0, line(cols.map((col, c) => DELIMITER[col.align](widths[c]))));
  return out.join("\n");
}

/**
 * The changes that turn a table's text into `after`, its re-padded form, touching only the padding. Each row is
 * cut into cells by the table's own rules: an escaped pipe, also one inside an inline code span, stays in its
 * cell (an unescaped one splits the row there, code span or not, as in GFM). Every cell must read the same in
 * both, except the delimiter row's dashes, which may grow or shrink with the same alignment. Only the gaps
 * between cells (spaces and pipes) and those dashes change, so text typed in a cell is never replaced and the
 * undo history of that typing keeps its place.
 * A short row may gain empty cells at its end, and `after` may add empty rows after the last line (Tab past the
 * last cell). Those are padding too: the cells already there keep their places, so a held paste does not collapse
 * to the table start (review int3). Null when the two do not line up that way.
 */
export function padChanges(from: number, before: string, after: string): { from: number; to: number; insert: string }[] | null {
  const a = before.split("\n"), b = after.split("\n");
  if (b.length < a.length) return null;
  const extra = b.slice(a.length);
  // An appended row is pipes and spaces (or a delimiter's dashes), never new cell text.
  if (extra.some((line) => !/^[ \t|:-]*\|[ \t|:-]*$/.test(line))) return null;
  const changes: { from: number; to: number; insert: string }[] = [];
  // The smallest change turning x into y, at `at` (their common start and end are kept).
  const diff = (at: number, x: string, y: string) => {
    if (x === y) return;
    let start = 0;
    while (start < x.length && start < y.length && x[start] === y[start]) start++;
    let end = 0;
    while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
    changes.push({ from: at + start, to: at + x.length - end, insert: y.slice(start, y.length - end) });
  };
  const GAP = /^[ \t]*\|?[ \t]*$/;
  const DASHES = /^:?-+:?$/;
  const PAD = /^[ \t|:-]*$/;
  let pos = from;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    const xs = splitRow(x), ys = splitRow(y);
    if (!xs.length || ys.length < xs.length) return null;
    for (let k = xs.length; k < ys.length; k++) {
      const added = y.slice(ys[k].from, ys[k].to);
      if (i === 1 ? !DASHES.test(added) : added !== "") return null;
    }
    let xAt = 0, yAt = 0;
    const shared = xs.length;
    for (let k = 0; k <= shared; k++) {
      const filling = k === shared && ys.length > shared;
      const xEnd = k < shared ? xs[k].from : x.length;
      const yEnd = filling || k === shared ? y.length : ys[k].from;
      const gx = x.slice(xAt, xEnd), gy = y.slice(yAt, yEnd);
      // The cells a short row lacked are empty, so the rest of the line is still only padding.
      if (filling) {
        if (!PAD.test(gx) || !PAD.test(gy)) return null;
        diff(pos + xAt, gx, gy);
        break;
      }
      // Between two cells, exactly the one pipe on each side; the row's outer pipes may be added.
      const inside = k > 0 && k < shared;
      if (!GAP.test(gx) || !GAP.test(gy) || (inside && !(gx.includes("|") && gy.includes("|"))) || (!inside && gx.includes("|") && !gy.includes("|"))) return null;
      diff(pos + xAt, gx, gy);
      if (k === shared) break;
      const cx = x.slice(xs[k].from, xs[k].to), cy = y.slice(ys[k].from, ys[k].to);
      if (cx !== cy) {
        const same = (s: string, t: string) => s.startsWith(":") === t.startsWith(":") && s.endsWith(":") === t.endsWith(":");
        if (i !== 1 || !DASHES.test(cx) || !DASHES.test(cy) || !same(cx, cy)) return null;
        diff(pos + xs[k].from, cx, cy);
      }
      xAt = xs[k].to;
      yAt = ys[k].to;
    }
    pos += x.length + 1;
  }
  if (extra.length) changes.push({ from: from + before.length, to: from + before.length, insert: "\n" + extra.join("\n") });
  return changes;
}

/** A cell, by row (0 is the header) and column. */
export interface Cell {
  row: number;
  col: number;
}

/** A table edit: the new table, and the cell the caret goes to. */
export type TableOp = (t: Table, at: Cell) => { table: Table; to: Cell } | null;

const moved = <T>(list: T[], from: number, to: number) => {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
};
const withRows = (t: Table, rows: string[][]) => ({ ...t, rows });
const emptyRow = (t: Table) => t.cols.map(() => "");
/** The same change to every row's cells and to the columns. */
const columns = (t: Table, fn: <T>(list: T[], fresh: T) => T[]): Table => ({
  rows: t.rows.map((r) => fn(r, "")),
  cols: fn<Column>(t.cols, { align: "", width: 0 }),
});
const align = (t: Table, col: number, a: Align) => ({ ...t, cols: t.cols.with(col, { ...t.cols[col], align: a }) });

/** 9 before 10 before 100, as Obsidian sorts a column (S1208 TH). */
const byText = new Intl.Collator(undefined, { numeric: true }).compare;

export const tableOps = {
  rowAbove: (t, { row, col }) => ({ table: withRows(t, t.rows.toSpliced(row, 0, emptyRow(t))), to: { row, col } }),
  rowBelow: (t, { row, col }) => ({ table: withRows(t, t.rows.toSpliced(row + 1, 0, emptyRow(t))), to: { row: row + 1, col } }),
  moveRowUp: (t, { row, col }) => (row > 0 ? { table: withRows(t, moved(t.rows, row, row - 1)), to: { row: row - 1, col } } : null),
  moveRowDown: (t, { row, col }) => (row < t.rows.length - 1 ? { table: withRows(t, moved(t.rows, row, row + 1)), to: { row: row + 1, col } } : null),
  duplicateRow: (t, { row, col }) => ({ table: withRows(t, t.rows.toSpliced(row + 1, 0, [...t.rows[row]])), to: { row: row + 1, col } }),
  deleteRow: (t, { row, col }) => (t.rows.length > 1 ? { table: withRows(t, t.rows.toSpliced(row, 1)), to: { row: Math.max(0, row - 1), col } } : null),
  // A new column takes the alignment of the one it was added next to.
  colLeft: (t, { row, col }) => ({ table: align(columns(t, (l, fresh) => l.toSpliced(col, 0, fresh)), col, t.cols[col].align), to: { row, col } }),
  colRight: (t, { row, col }) => ({ table: align(columns(t, (l, fresh) => l.toSpliced(col + 1, 0, fresh)), col + 1, t.cols[col].align), to: { row, col: col + 1 } }),
  moveColLeft: (t, { row, col }) => (col > 0 ? { table: columns(t, (l) => moved(l, col, col - 1)), to: { row, col: col - 1 } } : null),
  moveColRight: (t, { row, col }) => (col < t.cols.length - 1 ? { table: columns(t, (l) => moved(l, col, col + 1)), to: { row, col: col + 1 } } : null),
  duplicateCol: (t, { row, col }) => ({ table: columns(t, (l) => l.toSpliced(col + 1, 0, l[col])), to: { row, col: col + 1 } }),
  deleteCol: (t, { row, col }) => (t.cols.length > 1 ? { table: columns(t, (l) => l.toSpliced(col, 1)), to: { row, col: Math.max(0, col - 1) } } : null),
  alignLeft: (t, at) => ({ table: align(t, at.col, "left"), to: at }),
  alignCenter: (t, at) => ({ table: align(t, at.col, "center"), to: at }),
  alignRight: (t, at) => ({ table: align(t, at.col, "right"), to: at }),
  sortAsc: (t, at) => ({ table: withRows(t, [t.rows[0], ...t.rows.slice(1).sort((a, b) => byText(a[at.col], b[at.col]))]), to: at }),
  sortDesc: (t, at) => ({ table: withRows(t, [t.rows[0], ...t.rows.slice(1).sort((a, b) => byText(b[at.col], a[at.col]))]), to: at }),
  clearCell: (t, { row, col }) => ({ table: withRows(t, t.rows.with(row, t.rows[row].with(col, ""))), to: { row, col } }),
} satisfies Record<string, TableOp>;

/**
 * The table around `pos` (its lines' extent, `start`, after a quote's or list's prefix, and how many `quotes` it is
 * in) and the cell `pos` is in; null outside a table. `top`: a top-level table, the only kind the note draws with
 * cells to edit (one in a quote, a callout or a list is drawn whole or shows its source; S1208 SU review r2).
 */
export function tableAt(state: EditorState, pos: number): { from: number; to: number; start: number; quotes: number; cell: Cell; top: boolean } | null {
  const table = (side: -1 | 1) => {
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side);
    while (node && node.name !== "Table") node = node.parent;
    return node;
  };
  const node = table(-1) ?? table(1);
  if (!node) return null;
  const from = state.doc.lineAt(node.from).from;
  const to = state.doc.lineAt(node.to).to;
  const line = state.doc.lineAt(pos);
  const n = line.number - state.doc.lineAt(from).number;
  const lacked = lackedCell.get(state.doc);
  // The column: the pipes before the caret, not counting a leading one.
  const col = pipes(line.text, pos - line.from).length - (line.text.trimStart().startsWith("|") ? 1 : 0);
  let quotes = 0;
  for (let up = node.parent; up; up = up.parent) if (up.name === "Blockquote") quotes++;
  return { from, to, start: node.from, quotes, cell: lacked?.at === pos ? lacked.cell : { row: n < 2 ? 0 : n - 1, col: Math.max(0, col) }, top: node.parent?.name === "Document" };
}

/** Whether the selection is in a table drawn with cells to edit: a command on its lines would break the table there (S1208 TH). */
export function inDrawnTable(state: EditorState): boolean {
  const { from, to } = state.selection.main;
  const found = tableAt(state, from);
  return !!found?.top && to <= found.to && state.field(tableSource, false) !== found.from;
}

/** The table at `pos`, read, with the cell `pos` is in. */
export function tableModel(state: EditorState, pos: number) {
  const found = tableAt(state, pos);
  if (!found) return null;
  const table = parseTable(state.sliceDoc(found.from, found.to));
  const cell = { row: Math.min(found.cell.row, table.rows.length - 1), col: Math.min(found.cell.col, table.cols.length - 1) };
  return { ...found, table, cell };
}

/**
 * Rewrite the table at the caret with `op`; the caret goes to its cell (its text selected, `select`). Only a top-level
 * table: one in a quote, a callout or a list would lose its lines' prefixes (S1208 SY review r2).
 */
export function editTable(view: EditorView, op: TableOp, select = false, at = view.state.selection.main.head): boolean {
  const { state } = view;
  const found = tableModel(state, at);
  if (!found?.top || state.readOnly) return false;
  const done = op(found.table, found.cell);
  if (!done) return true;
  const text = formatTable(done.table);
  // Where the target cell's text is in the new lines.
  const lines = text.split("\n");
  const n = done.to.row === 0 ? 0 : done.to.row + 1;
  const start = found.from + lines.slice(0, n).reduce((sum, l) => sum + l.length + 1, 0);
  const cell = done.table.rows[done.to.row][done.to.col];
  // An empty cell's caret goes just inside its left edge ("| "), so typing fills the padded cell, as in Obsidian.
  const from = start + (cell ? splitRow(lines[n])[done.to.col].from : pipes(lines[n])[done.to.col] + 2);
  const end = from + cell.length;
  const anchor = select ? from : end;
  // Keep held paste ranges on their text when navigation only changes padding.
  const before = state.sliceDoc(found.from, found.to);
  view.dispatch({
    changes: text === before ? [] : padChanges(found.from, before, text) ?? { from: found.from, to: found.to, insert: text },
    selection: EditorSelection.single(anchor, end),
    scrollIntoView: true,
    userEvent: "input.table",
    annotations: done.table !== found.table ? isolateHistory.of("full") : undefined,
  });
  return true;
}

const go = (t: Table, row: number, col: number) => ({ table: t, to: { row, col } });

/** Tab: the next cell, or a new row after the last one. */
export const nextCell: TableOp = (t, { row, col }) => {
  if (col + 1 < t.cols.length) return go(t, row, col + 1);
  if (row + 1 < t.rows.length) return go(t, row + 1, 0);
  return { table: withRows(t, [...t.rows, emptyRow(t)]), to: { row: row + 1, col: 0 } };
};
export const previousCell: TableOp = (t, { row, col }) => (col > 0 ? go(t, row, col - 1) : row > 0 ? go(t, row - 1, t.cols.length - 1) : go(t, row, col));
/** Enter: the cell below, or a new row under the last one. */
export const cellBelow: TableOp = (t, at) => (at.row + 1 < t.rows.length ? go(t, at.row + 1, at.col) : tableOps.rowBelow(t, at));

/**
 * What a line of a table inside `quotes` quotes has before its row: each quote's ">" with the spaces around it, as the
 * callout painter takes them off level by level (">  > | a |" is two; S1208 SY review r4), and a list's indentation.
 */
const rowPrefix = (line: string, quotes: number) => new RegExp(`^(?:[ \\t]*>){0,${quotes}}[ \\t]*`).exec(line)![0];

/**
 * Tab, Shift+Tab and Enter in the source of a table in a quote, a callout or a list (S1208 SY review r2). Its text is
 * never rewritten: the caret goes to the next cell, the one before it or the one below (its text selected), and past
 * the last row a new one is added after the same prefix. A plain Tab would break the quote (it goes before its ">"),
 * and a plain Enter would split the row. After a row's closing pipe, Enter is a plain one: false.
 * The cells are the drawn ones, by the header's columns: one a short row lacks is added to it, and a longer row's
 * extra cells, which are not drawn, are passed over (review r3). Only for a caret or a selection inside one cell: a
 * wider one is the editor's to replace or indent, not a place to move from (false; review r5).
 */
function moveInSource(view: EditorView, found: { from: number; to: number; start: number; quotes: number }, key: "next" | "previous" | "below"): boolean {
  const { state } = view, { doc } = state, sel = state.selection.main;
  if (state.readOnly || sel.to > doc.lineAt(sel.from).to) return false;
  const first = doc.lineAt(found.from).number, last = doc.lineAt(found.to);
  // A row's text after its prefix, where that starts, and its cells.
  const rowAt = (n: number) => {
    const line = doc.line(n);
    const skip = n === first ? found.start - line.from : rowPrefix(line.text, found.quotes).length;
    const text = line.text.slice(skip);
    return { text, at: line.from + skip, cells: splitRow(text) };
  };
  const cols = rowAt(first).cells.length, rows = last.number - first;
  const send = (spec: TransactionSpec) => { view.dispatch({ ...spec, scrollIntoView: true, userEvent: spec.changes ? "input.table" : "select", ...(spec.changes ? { annotations: isolateHistory.of("full") } : {}) }); return true; };
  /** To the cell at `row` (0 the header) and `col`, adding what the note lacks for it. */
  const to = (row: number, col: number) => {
    if (row >= rows) {
      const insert = `\n${rowPrefix(last.text, found.quotes)}|`;
      return send({ changes: { from: last.to, insert: insert + "  |".repeat(cols) }, selection: { anchor: last.to + insert.length + col * 3 + 1 } });
    }
    const { text, at, cells } = rowAt(row === 0 ? first : first + row + 1);
    const lacks = missingCell(text, col);
    if (lacks) {
      const end = at + text.trimEnd().length;
      return send({ changes: { from: end, insert: lacks.insert }, selection: { anchor: end + lacks.caret } });
    }
    const cell = cells[col];
    // An empty cell's caret goes after its first space.
    const empty = Math.min((pipes(text).filter((b) => b < cell.from).at(-1) ?? -1) + 2, cell.to);
    return send({ selection: cell.from === cell.to ? { anchor: at + empty } : { anchor: at + cell.from, head: at + cell.to } });
  };

  const n = doc.lineAt(sel.from).number - first;
  const onDelimiter = n === 1, row = n < 2 ? 0 : n - 1;
  const { text, at, cells } = rowAt(first + (onDelimiter ? 0 : n));
  const pos = (key === "next" ? sel.to : sel.from) - at, bars = pipes(text);
  // The caret's column: its cell with the spaces around it, or a half before the first cell or after the last.
  const cellOf = (p: number) => (onDelimiter ? -1 : cells.findIndex((c) => p >= (bars.filter((b) => b < c.from).at(-1) ?? -1) + 1 && p <= (bars.find((b) => b >= c.to) ?? text.length)));
  const within = cellOf(pos);
  if (!sel.empty && (within < 0 || cellOf(sel.from - at) !== cellOf(sel.to - at))) return false;
  const col = within >= 0 ? within : onDelimiter || (cells.length && pos > cells[0].from) ? cells.length - 0.5 : -0.5;
  if (key === "below") {
    // At the end of a last row with no closing pipe, too: the next row is typed there.
    if (within < 0 || (row === rows - 1 && pos >= cells[within].to && !bars.some((b) => b >= cells[within].to))) return false;
    return to(row + 1, Math.min(within, cols - 1));
  }
  if (key === "next") return Math.floor(col) + 1 < cols ? to(row, Math.floor(col) + 1) : to(row + 1, 0);
  const before = Math.min(Math.ceil(col), cols) - 1;
  return before >= 0 ? to(row, before) : row > 0 ? to(row - 1, cols - 1) : true;
}

/** The caret is in a drawn table: a table showing its source is plain text, so Enter after a row typed by hand
 *  starts the next line as written (S1208 SY). A table in a quote or a list always shows its source here. */
const inTable = (fn: (view: EditorView) => boolean, inSource?: "next" | "previous" | "below") => (view: EditorView) => {
  if (completionStatus(view.state) === "active" || view.state.selection.ranges.length !== 1) return false;
  const found = tableAt(view.state, view.state.selection.main.head);
  if (!found) return false;
  const typed = view.state.field(tableSource, false) === found.from;
  if (!found.top && inSource) return typed && inSource === "below" ? false : moveInSource(view, found, inSource);
  return !typed && fn(view);
};

/** Keeps drawn tables in step with the note, in Live Preview and Reading view: a table is kept
 *  across Ctrl+E, so switching to Reading view must close the cell being edited. */
export const tableUpdates = EditorView.updateListener.of((u) => { if (u.docChanged || u.selectionSet || u.focusChanged || u.startState.facet(autoConvertHTML) !== u.state.facet(autoConvertHTML) || u.startState.facet(readingMode) !== u.state.facet(readingMode)) tableSync.get(u.view)?.forEach((sync) => sync(u)); });

/**
 * A click below a table that ends the note (S1208 SU) would put the caret at the end of the table's source, under
 * its drawing, where typed keys went nowhere (or above the table). As in Obsidian, the click starts a line under the
 * table instead, after a blank line, since a line right under a table is one of its rows (GFM). One undo step.
 */
const belowTable = EditorState.transactionFilter.of((tr) => {
  const sel = tr.selection?.main;
  const { state } = tr;
  const end = state.doc.length;
  if (!sel || tr.docChanged || !tr.isUserEvent("select.pointer") || tr.selection!.ranges.length > 1 || !sel.empty || sel.head !== end || state.readOnly || state.facet(readingMode)) return tr;
  const last = state.doc.lineAt(end);
  // The table's last row is the note's last line, or the line before an empty last line.
  const row = last.text === "" && last.number > 1 ? state.doc.line(last.number - 1) : last;
  const table = row.text.trim() ? tableAt(state, row.to) : null;
  if (!table?.top || table.to !== row.to || state.field(tableSource, false) === table.from) return tr;
  const insert = row === last ? "\n\n" : "\n";
  return { changes: { from: end, insert }, selection: { anchor: end + insert.length }, scrollIntoView: true, userEvent: "input.table", annotations: isolateHistory.of("full") };
});

/**
 * A caret in a drawn table scrolls to its cell. To CodeMirror the table is one block, and in one taller than the window
 * or its canvas card each click, Tab, arrow and undo took the view to the table's end (S1208 TH review r2, S1208 TN).
 * After find's own (findMarks.ts). In a canvas card scroll only the card's own body so the board itself never shifts.
 */
const cellInView = Prec.low(EditorView.scrollHandler.of((view, range, { y }) => {
  const found = tableAt(view.state, range.head);
  if (!found?.top || view.state.field(tableSource, false) === found.from) return false;
  const widget = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-table-widget")].find((dom) => view.posAtDOM(dom) === found.from);
  const table = widget?.querySelector("table");
  // A row just added is not drawn yet: the last one is next to it.
  const row = table && (table.rows[found.cell.row] ?? table.rows[table.rows.length - 1]);
  const cell = row && (row.cells[found.cell.col] ?? row.cells[row.cells.length - 1]);
  if (!cell) return false;
  const card = view.dom.closest<HTMLElement>(".canvas-node-content");
  const box = card ?? view.dom.closest<HTMLElement>(".view-content") ?? view.scrollDOM;
  const scrollAxis = (scroller: HTMLElement, axis: "x" | "y", center = false) => {
    const c = cell.getBoundingClientRect(), s = scroller.getBoundingClientRect();
    if (axis === "y") {
      const scale = scroller.offsetHeight ? s.height / scroller.offsetHeight : 1;
      const top = s.top + scroller.clientTop * scale, bottom = top + scroller.clientHeight * scale;
      if (center) {
        scroller.scrollTop += ((c.top + c.bottom) / 2 - (top + bottom) / 2) / scale;
      } else if (c.bottom - c.top > (bottom - top) / 2) {
        if (c.bottom <= top) scroller.scrollTop -= (top - c.top) / scale;
        else if (c.top >= bottom) scroller.scrollTop += (c.top - top) / scale;
        else if (c.bottom > bottom && c.top > top) scroller.scrollTop += Math.min(c.bottom - bottom, c.top - top) / scale;
      } else if (c.top < top) scroller.scrollTop -= (top - c.top) / scale;
      else if (c.bottom > bottom) scroller.scrollTop += (c.bottom - bottom) / scale;
    } else {
      const scale = scroller.offsetWidth ? s.width / scroller.offsetWidth : 1;
      const left = s.left + scroller.clientLeft * scale, right = left + scroller.clientWidth * scale;
      if (c.right - c.left > right - left) {
        if (c.right <= left) scroller.scrollLeft -= (left - c.left) / scale;
        else if (c.left >= right) scroller.scrollLeft += (c.left - left) / scale;
      } else if (c.left < left) scroller.scrollLeft -= (left - c.left) / scale;
      else if (c.right > right) scroller.scrollLeft += (c.right - right) / scale;
    }
  };
  if (widget && widget.scrollWidth > widget.clientWidth) scrollAxis(widget, "x");
  if (box.scrollWidth > box.clientWidth) scrollAxis(box, "x");
  scrollAxis(box, "y", !card && y === "center");
  return true;
}));

/** The keys, ahead of list continuation and indenting, while the caret is in a table. */
export const tableKeys = [
  tableSource,
  cellGuards,
  guardHistory,
  aimedPaste,
  tableUpdates,
  belowTable,
  cellInView,
  Prec.highest(keymap.of([
    { key: "Tab", run: inTable((v) => editTable(v, nextCell, true), "next") },
    { key: "Shift-Tab", run: inTable((v) => editTable(v, previousCell, true), "previous") },
    { key: "Enter", run: inTable((v) => editTable(v, cellBelow, true), "below") },
    { key: "Shift-Enter", run: inTable((v) => (v.dispatch({ ...v.state.replaceSelection("<br>"), userEvent: "input" }), true)) },
  ])),
];
