// Home and End stay on the caret's line, and ArrowUp and ArrowDown do not jump over an embed's line
// (S1208 SR).
//
// CodeMirror finds a line's visual boundary by measuring: the caret's coordinates, then the position
// at the editor's left or right edge at that height. On a line whose source shows with its embed
// drawn after it (`![[Note]]` with the caret on the line), the caret at the line's end measures as
// the embed, which is many lines tall. The probe then lands inside the embed's own content, and that
// maps to an unrelated position near the top of the note: End moved the caret there, and the next
// keys were typed there.
//
// ArrowDown from the line above a drawn embed (`![[Note]]` alone on its line, drawn in its place) went
// straight past it to the line below, so the embed's source could not be reached from above. As
// `blocks.ts` does for tables and callouts, the arrow now stops on that line, at the caret's column
// in its visual row (or the line's end), and its source shows.
//
// Only a range that the embed throws off is changed, and only where Live Preview actually draws a
// note or base embed (`noteEmbedDrawnOn`): a literal `![[…]]` in code, or an image, is not one. Every
// other range gets exactly what the keys do without this keymap: CodeMirror's own move for that range
// (its wrap points, goal column and collapse of a selection), or the app's Markdown Home. When no range
// is next to such an embed, or any range is next to a block that `blocks.ts` steps into, the key is
// left to them entirely, before anything is measured.
import { foldedRanges } from "@codemirror/language";
import { countColumn, EditorSelection, findColumn, Prec, type SelectionRange } from "@codemirror/state";
import { Direction, type EditorView, keymap } from "@codemirror/view";
import { blockAhead } from "./blocks";
import { markdownHome } from "./format";
import { noteEmbedDrawnOn } from "./livePreview";

/** `moveByLineBoundary` from @codemirror/commands, which its Home and End run for each range. */
function nativeBoundary(view: EditorView, start: SelectionRange, forward: boolean): SelectionRange {
  const line = view.lineBlockAt(start.head);
  let moved = view.moveToLineBoundary(start, forward);
  if (moved.head === start.head && moved.head !== (forward ? line.to : line.from)) moved = view.moveToLineBoundary(start, forward, false);
  if (!forward && moved.head === line.from && line.length) {
    const space = /^\s*/.exec(view.state.sliceDoc(line.from, Math.min(line.from + 100, line.to)))![0].length;
    if (space && start.head !== line.from + space) moved = EditorSelection.cursor(line.from + space);
  }
  return moved;
}

/**
 * The repair for one range, or null when CodeMirror's answer stands: only on a line with a drawn
 * embed, and only for an answer outside the visible line the caret is on. A fold joins lines into one
 * visible line, and End may rightly go past its placeholder.
 */
function embedBoundary(view: EditorView, range: SelectionRange, moved: SelectionRange, forward: boolean): SelectionRange | null {
  const block = view.lineBlockAt(range.head);
  if (moved.head >= block.from && moved.head <= block.to) return null;
  const line = view.state.doc.lineAt(range.head);
  if (forward) return EditorSelection.cursor(line.to, -1);
  const space = /^\s*/.exec(line.text)![0].length;
  return EditorSelection.cursor(space && range.head !== line.from + space ? line.from + space : line.from, 1);
}

/** As @codemirror/commands' `extendSel`: an undirectional selection turns to face the move. */
const facing = (range: SelectionRange, forward: boolean) =>
  range.undirectional && (range.head >= range.anchor) !== forward ? EditorSelection.range(range.head, range.anchor) : range;
const extendTo = (range: SelectionRange, head: SelectionRange) =>
  EditorSelection.range(range.anchor, head.head, head.goalColumn, head.bidiLevel || undefined, head.assoc);

/** Applies the moves when at least one range was repaired; otherwise leaves the key to the rest. */
function apply(view: EditorView, moves: { repaired: boolean; range: SelectionRange }[]): boolean {
  if (!moves.some((move) => move.repaired)) return false;
  const selection = EditorSelection.create(moves.map((move) => move.range), view.state.selection.mainIndex);
  view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
  return true;
}

function lineBoundary(forward: boolean, extend: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    const onEmbedLine = (range: SelectionRange) => {
      const line = state.doc.lineAt(range.head);
      return noteEmbedDrawnOn(view, line.from, line.to);
    };
    // Nothing to repair without a drawn embed on a caret's line: no measuring, the key goes on.
    if (!state.selection.ranges.some((range) => onEmbedLine(extend ? facing(range, forward) : range))) return false;
    // The app's Markdown Home (after a list or quote marker) works from the text alone, so no embed
    // throws it off: when it applies, it runs as before.
    if (!forward && markdownHome(extend)({ state, dispatch: () => {} })) return false;
    return apply(view, state.selection.ranges.map((range) => {
      const from = extend ? facing(range, forward) : range;
      const moved = nativeBoundary(view, from, forward);
      const repair = onEmbedLine(from) ? embedBoundary(view, from, moved, forward) : null;
      const head = repair ?? moved;
      return { repaired: !!repair, range: extend ? extendTo(from, head) : head };
    }));
  };
}

/** The line an arrow from `range` would step onto, if a note embed is drawn in its place and it is not folded. */
function embedLineAhead(view: EditorView, range: SelectionRange, forward: boolean) {
  const { state } = view;
  const line = state.doc.lineAt(range.head);
  const n = line.number + (forward ? 1 : -1);
  if (n < 1 || n > state.doc.lines) return null;
  const next = state.doc.line(n);
  if (!noteEmbedDrawnOn(view, next.from, next.to)) return null;
  let folded = false;
  foldedRanges(state).between(next.from, next.to, () => { folded = true; });
  return folded ? null : { line, next };
}

/**
 * Where an arrow stops instead, when CodeMirror's move would jump over the whole of an embed's line:
 * that line, at the caret's column within its own visual row (so a wrapped paragraph's last row counts
 * from that row's start, and a tab counts as its width), keeping CodeMirror's goal column for the next
 * arrow. A row with right-to-left text has no such column, so it is left to CodeMirror.
 */
function embedStep(view: EditorView, range: SelectionRange, moved: SelectionRange, forward: boolean): SelectionRange | null {
  const ahead = embedLineAhead(view, range, forward);
  if (!ahead || (forward ? moved.head <= ahead.next.to : moved.head >= ahead.next.from)) return null;
  const spans = view.bidiSpans(ahead.line);
  if (spans.length > 1 || spans[0]?.dir === Direction.RTL) return null;
  const { state } = view;
  const rowStart = Math.min(range.head, view.moveToLineBoundary(EditorSelection.cursor(range.head, range.assoc), false).head);
  const column = countColumn(state.sliceDoc(rowStart, range.head), state.tabSize);
  const head = ahead.next.from + findColumn(ahead.next.text, column, state.tabSize);
  return EditorSelection.cursor(Math.min(ahead.next.to, head), 0, undefined, moved.goalColumn);
}

function lineStep(forward: boolean, extend: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    const ranges = state.selection.ranges;
    // Before any measuring: no caret (or extending head) next to a drawn embed's line, or any range at
    // a block that blocks.ts steps into, and the key goes on to them unchanged.
    if (!ranges.some((range) => extend ? embedLineAhead(view, facing(range, forward), forward) : range.empty && embedLineAhead(view, range, forward))) return false;
    if (ranges.some((range) => blockAhead(state, range.head, forward ? 1 : -1))) return false;
    return apply(view, ranges.map((range) => {
      if (extend) {
        // As @codemirror/commands' selectLineDown/Up: the head moves, the anchor stays.
        const from = facing(range, forward);
        const moved = view.moveVertically(from, forward);
        const repair = embedStep(view, from, moved, forward);
        return { repaired: !!repair, range: extendTo(from, repair ?? moved) };
      }
      // As its cursorLineDown/Up: a selection collapses to its edge in the arrow's direction.
      if (!range.empty) return { repaired: false, range: EditorSelection.cursor(forward ? range.to : range.from) };
      const moved = view.moveVertically(range, forward);
      const repair = embedStep(view, range, moved, forward);
      if (repair) return { repaired: true, range: repair };
      return { repaired: false, range: moved.head !== range.head ? moved : view.moveToLineBoundary(range, forward) };
    }));
  };
}

export const lineBoundaryKeys = Prec.high(keymap.of([
  { key: "Home", run: lineBoundary(false, false), shift: lineBoundary(false, true) },
  { key: "End", run: lineBoundary(true, false), shift: lineBoundary(true, true) },
  { key: "ArrowDown", run: lineStep(true, false), shift: lineStep(true, true) },
  { key: "ArrowUp", run: lineStep(false, false), shift: lineStep(false, true) },
]));
