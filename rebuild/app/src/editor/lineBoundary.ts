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
// `blocks.ts` does for tables and callouts, the arrow now stops on that line, at the same column or
// its end, and its source shows.
//
// Only a range that the embed throws off is changed. Every other range gets exactly what the keys
// do without this keymap: CodeMirror's own move for that range (its wrap points, goal column and
// collapse of a selection), or the app's Markdown Home. When no range is thrown off the key is left
// to them entirely.
import { foldedRanges } from "@codemirror/language";
import { EditorSelection, Prec, type SelectionRange } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { markdownHome } from "./format";

/** An embed in the source: `![[Note]]` or `![alt](path)`. */
const EMBED = /!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]+\)/;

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
 * The repair for one range, or null when CodeMirror's answer stands. Only a line holding an embed,
 * and only an answer outside the visible line the caret is on: a fold joins lines into one visible
 * line, and End may rightly go past its placeholder.
 */
function embedBoundary(view: EditorView, range: SelectionRange, moved: SelectionRange, forward: boolean): SelectionRange | null {
  const block = view.lineBlockAt(range.head);
  if (moved.head >= block.from && moved.head <= block.to) return null;
  const line = view.state.doc.lineAt(range.head);
  if (!EMBED.test(line.text)) return null;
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
    // The app's Markdown Home (after a list or quote marker) works from the text alone, so no embed
    // throws it off: when it applies, it runs as before.
    if (!forward && markdownHome(extend)({ state, dispatch: () => {} })) return false;
    return apply(view, state.selection.ranges.map((range) => {
      const from = extend ? facing(range, forward) : range;
      const moved = nativeBoundary(view, from, forward);
      const repair = embedBoundary(view, from, moved, forward);
      const head = repair ?? moved;
      return { repaired: !!repair, range: extend ? extendTo(from, head) : head };
    }));
  };
}

/** Where an arrow stops instead, when CodeMirror's move would jump over the whole of an embed's line. */
function embedStep(view: EditorView, range: SelectionRange, moved: SelectionRange, forward: boolean): SelectionRange | null {
  const { state } = view;
  const line = state.doc.lineAt(range.head);
  const n = line.number + (forward ? 1 : -1);
  if (n < 1 || n > state.doc.lines) return null;
  const next = state.doc.line(n);
  if (!EMBED.test(next.text)) return null;
  let folded = false;
  foldedRanges(state).between(next.from, next.to, () => { folded = true; });
  if (folded || (forward ? moved.head <= next.to : moved.head >= next.from)) return null;
  // The goal column is CodeMirror's, so the next arrow keeps the column it started from.
  return EditorSelection.cursor(Math.min(next.to, next.from + (range.head - line.from)), 0, undefined, moved.goalColumn);
}

function lineStep(forward: boolean, extend: boolean) {
  return (view: EditorView) => apply(view, view.state.selection.ranges.map((range) => {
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
}

export const lineBoundaryKeys = Prec.high(keymap.of([
  { key: "Home", run: lineBoundary(false, false), shift: lineBoundary(false, true) },
  { key: "End", run: lineBoundary(true, false), shift: lineBoundary(true, true) },
  { key: "ArrowDown", run: lineStep(true, false), shift: lineStep(true, true) },
  { key: "ArrowUp", run: lineStep(false, false), shift: lineStep(false, true) },
]));
