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
// `blocks.ts` does for tables and callouts, the arrow now stops on that line, and its source shows.
// The caret lands where CodeMirror's own arrow would aim: its horizontal goal in pixels, which an
// earlier short line does not lose, measured on the source once it shows (or the line's end).
//
// Only a range that the embed throws off is changed, and only where Live Preview actually draws a
// note or base embed (`noteEmbedDrawnOn`): a literal `![[…]]` in code, or an image, is not one. Every
// other range gets exactly what the keys do without this keymap: CodeMirror's own move for that range
// (its wrap points, goal column and collapse of a selection), or the app's Markdown Home. When no range
// is next to such an embed, or `blocks.ts` will step into a table, math block or callout with this key,
// the key is left to them entirely, before anything is measured.
//
// A plain ArrowUp or ArrowDown that lands before or inside a list item's marker lands after it, as in
// Obsidian (S1208 ST): typing there went before the bullet, number or checkbox and broke the item.
import { foldedRanges, syntaxTree } from "@codemirror/language";
import { EditorSelection, findClusterBreak, type Line, Prec, type SelectionRange, Transaction } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { blockAhead } from "./blocks";
import { lineMarkup, markdownHome } from "./format";
import { noteEmbedDrawnOn, noteEmbedsReplacing } from "./livePreview";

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
 * When CodeMirror's move would jump over the whole of an embed's line, or land in its drawing: that
 * line, and the horizontal goal to land at, in pixels from the content's left edge, as CodeMirror's
 * arrows keep it (so a short line passed on the way does not lose it). Null when CodeMirror's answer
 * stands.
 */
function embedStep(view: EditorView, range: SelectionRange, moved: SelectionRange, forward: boolean): { next: Line; goal: number } | null {
  const ahead = embedLineAhead(view, range, forward);
  if (!ahead) return null;
  const { next } = ahead;
  const h = moved.head;
  // CodeMirror's move skipped the whole line...
  const skipped = forward ? h > next.to : h < next.from;
  // ...or landed in the embed's drawing, which stands in place of its source until the caret is on the
  // line: a position there (its end, from a goal at the right edge) says nothing about where the source
  // will be. An edge of the drawing that touches text beside it is a place in that text, and stands.
  const inDrawing = !skipped && noteEmbedsReplacing(view, next.from, next.to)
    .some((span) => span.from <= h && h <= span.to && (h > span.from || span.from === next.from) && (h < span.to || span.to === next.to));
  if (!skipped && !inDrawing) return null;
  let goal = moved.goalColumn ?? range.goalColumn;
  if (goal == null) {
    const at = view.coordsAtPos(range.head, range.assoc || 1);
    goal = at ? at.left - view.contentDOM.getBoundingClientRect().left : 0;
  }
  return { next: ahead.next, goal };
}

/**
 * The caret on an embed's line, now showing as source, nearest the goal: on its first visual row for
 * ArrowDown, its last for ArrowUp. Each position is measured on both of its sides, since at a wrap
 * point or a change of text direction the two sides are drawn in different places (the end of one row
 * and the start of the next); the caret keeps the side that won, and the goal for the next arrow.
 * `coordsAtPos` measures the drawn text itself, so the source just shown is measured as it now stands.
 */
function landAt(view: EditorView, { next, goal }: { next: Line; goal: number }, forward: boolean): SelectionRange {
  const x = view.contentDOM.getBoundingClientRect().left + goal;
  const row = view.coordsAtPos(forward ? next.from : next.to, forward ? 1 : -1);
  let best = forward ? next.from : next.to, assoc: -1 | 1 = forward ? 1 : -1, distance = Infinity;
  for (let pos = next.from; row && pos <= next.to; pos = pos < next.to ? next.from + findClusterBreak(next.text, pos - next.from) : pos + 1) {
    // Side 1 first: where both sides are drawn alike, the caret keeps the usual affinity.
    for (const side of [1, -1] as const) {
      const at = view.coordsAtPos(pos, side);
      if (!at || Math.abs((at.top + at.bottom) / 2 - (row.top + row.bottom) / 2) > (row.bottom - row.top) / 2) continue;
      if (Math.abs(at.left - x) < distance) { distance = Math.abs(at.left - x); best = pos; assoc = side; }
    }
  }
  return EditorSelection.cursor(best, assoc, undefined, goal);
}

/**
 * Where a plain arrow's `moved` landing goes instead, or null when it stands. A plain arrow onto
 * another line, or onto another row of a wrapped item, that lands before or inside a list item's
 * drawn marker (its bullet, number or checkbox) lands just after it instead, as in Obsidian, so typing
 * goes into the item's text and does not break its marker (S1208 ST). Every other move is
 * CodeMirror's own.
 */
function afterMarker(view: EditorView, range: SelectionRange, moved: SelectionRange): SelectionRange | null {
  const { state } = view;
  const line = state.doc.lineAt(moved.head);
  const markup = lineMarkup(state, line);
  if (markup?.list == null || moved.head >= markup.text || syntaxTree(state).resolveInner(markup.list, 1).name !== "ListMark") return null;
  // On the caret's own line, only ArrowUp from a later row of a wrapped item, whose rows start under
  // the marker; on the note's first row CodeMirror's ArrowUp goes to its start, and still does.
  if (line.number === state.doc.lineAt(range.head).number && view.moveToLineBoundary(range, false).head <= markup.text) return null;
  return EditorSelection.cursor(markup.text, 1, undefined, moved.goalColumn);
}

/** Plain arrows with no embed beside a caret: CodeMirror's moves, repaired at list markers; false when none is. */
function listStep(view: EditorView, forward: boolean): boolean {
  const { state } = view;
  let repaired = false;
  const heads = state.selection.ranges.map((range) => {
    if (!range.empty) return EditorSelection.cursor(forward ? range.to : range.from);
    const moved = view.moveVertically(range, forward);
    const marker = afterMarker(view, range, moved);
    if (marker) repaired = true;
    return marker ?? moved;
  });
  if (!repaired) return false;
  view.dispatch({ selection: EditorSelection.create(heads, state.selection.mainIndex), scrollIntoView: true, userEvent: "select" });
  return true;
}

function lineStep(forward: boolean, extend: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    const ranges = state.selection.ranges;
    // Before any measuring: when blocks.ts will take the key, a plain arrow from an empty main caret into
    // a drawn table, math block or callout (it acts on nothing else, so other cases keep the embed
    // repair). With no caret (or extending head) next to a drawn embed's line, only a plain arrow onto a
    // list item's marker is repaired; anything else goes on unchanged.
    if (!extend && state.selection.main.empty && blockAhead(state, state.selection.main.head, forward ? 1 : -1)) return false;
    if (!ranges.some((range) => extend ? embedLineAhead(view, facing(range, forward), forward) : range.empty && embedLineAhead(view, range, forward))) return !extend && listStep(view, forward);
    const moves = ranges.map((range) => {
      if (extend) {
        // As @codemirror/commands' selectLineDown/Up: the head moves, the anchor stays.
        const from = facing(range, forward);
        const moved = view.moveVertically(from, forward);
        return { from, step: embedStep(view, from, moved, forward), range: extendTo(from, moved) };
      }
      // As its cursorLineDown/Up: a selection collapses to its edge in the arrow's direction.
      if (!range.empty) return { from: null, step: null, range: EditorSelection.cursor(forward ? range.to : range.from) };
      const moved = view.moveVertically(range, forward);
      const step = embedStep(view, range, moved, forward);
      // A caret beside the others that steps onto a list item's marker lands after it, as in listStep.
      const marker = step ? null : afterMarker(view, range, moved);
      return { from: null, step, range: marker ?? (moved.head !== range.head ? moved : view.moveToLineBoundary(range, forward)) };
    });
    // No embed to repair after all: only the list markers, if any caret steps onto one.
    if (!moves.some((move) => move.step)) return !extend && listStep(view, forward);
    const place = (move: (typeof moves)[number], head: SelectionRange) => move.from ? extendTo(move.from, head) : head;
    const select = (heads: SelectionRange[]) => EditorSelection.create(heads, state.selection.mainIndex);
    // First the carets go onto the embeds' lines, so that their source shows and can be measured...
    let heads = moves.map((move) => move.step && EditorSelection.cursor(forward ? move.step.next.from : move.step.next.to));
    view.dispatch({ selection: select(moves.map((move, i) => heads[i] ? place(move, heads[i]) : move.range)), userEvent: "select" });
    // ...then each lands at its goal there. What the line shows depends on where on it the caret is (a
    // link's brackets show only while the caret touches the link), so it is measured again until the
    // landing stays put. One key, one step back in the selection history.
    for (let round = 0; round < 3; round++) {
      const landed = moves.map((move) => move.step && landAt(view, move.step, forward));
      const settled = round === 2 || landed.every((head, i) => !head || (head.head === heads[i]!.head && head.assoc === heads[i]!.assoc));
      heads = landed;
      view.dispatch({
        selection: select(moves.map((move, i) => heads[i] ? place(move, heads[i]) : move.range)),
        // Only the final landing is scrolled to, not the steps on the way.
        scrollIntoView: settled,
        userEvent: "select",
        annotations: Transaction.addToHistory.of(false),
      });
      if (settled) break;
    }
    return true;
  };
}

export const lineBoundaryKeys = Prec.high(keymap.of([
  { key: "Home", run: lineBoundary(false, false), shift: lineBoundary(false, true) },
  { key: "End", run: lineBoundary(true, false), shift: lineBoundary(true, true) },
  { key: "ArrowDown", run: lineStep(true, false), shift: lineStep(true, true) },
  { key: "ArrowUp", run: lineStep(false, false), shift: lineStep(false, true) },
]));
