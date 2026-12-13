// Home and End stay on the caret's line, and ArrowUp and ArrowDown do not jump over an embed's line
// (S1208 SR).
//
// CodeMirror finds a line's visual boundary by measuring: the caret's coordinates, then the position
// at the editor's left or right edge at that height. On a line whose source shows with its embed
// drawn after it (`![[Note]]` with the caret on the line), the caret at the line's end measures as
// the embed, which is many lines tall. The probe then lands inside the embed's own content, and that
// maps to an unrelated position near the top of the note: End moved the caret there, and the next
// keys were typed there. A boundary outside the caret's line is never right, so these keys fall
// back to the line's own end or start (after its indentation, as CodeMirror's Home does), and
// otherwise leave the key to CodeMirror.
//
// ArrowDown from the line above a drawn embed (`![[Note]]` alone on its line, drawn in its place) went
// straight past it to the line below, so the embed's source could not be reached from above. As
// `blocks.ts` does for tables and callouts, the arrow now stops on that line, at the same column or
// its end, and its source shows. Only a move CodeMirror would make past a whole line that holds an
// embed is changed; a folded section is still stepped over.
import { foldedRanges } from "@codemirror/language";
import { EditorSelection, Prec, type SelectionRange } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";

function lineBoundary(forward: boolean, extend: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    const stray = (range: SelectionRange) => {
      const line = state.doc.lineAt(range.head);
      const moved = view.moveToLineBoundary(range, forward);
      return moved.head < line.from || moved.head > line.to;
    };
    if (!state.selection.ranges.some(stray)) return false;
    const selection = EditorSelection.create(state.selection.ranges.map((range) => {
      const line = state.doc.lineAt(range.head);
      let head: number;
      if (!stray(range)) head = view.moveToLineBoundary(range, forward).head;
      else if (forward) head = line.to;
      else {
        const indent = line.from + /^\s*/.exec(line.text)![0].length;
        head = range.head !== indent && indent < line.to ? indent : line.from;
      }
      return extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head, forward ? -1 : 1);
    }), state.selection.mainIndex);
    view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

const EMBED = /!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]+\)/;

function lineStep(forward: boolean, extend: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    // The line CodeMirror's move would jump over, if it holds an embed and is not folded away.
    const skipped = (range: SelectionRange) => {
      const line = state.doc.lineAt(range.head);
      const n = line.number + (forward ? 1 : -1);
      if (n < 1 || n > state.doc.lines) return null;
      const next = state.doc.line(n);
      if (!EMBED.test(next.text)) return null;
      let folded = false;
      foldedRanges(state).between(next.from, next.to, () => { folded = true; });
      if (folded) return null;
      const moved = view.moveVertically(range, forward);
      return (forward ? moved.head > next.to : moved.head < next.from) ? { line, next } : null;
    };
    if (!state.selection.ranges.some((range) => skipped(range))) return false;
    const selection = EditorSelection.create(state.selection.ranges.map((range) => {
      const hit = skipped(range);
      const head = hit ? Math.min(hit.next.to, hit.next.from + (range.head - hit.line.from)) : view.moveVertically(range, forward).head;
      return extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head);
    }), state.selection.mainIndex);
    view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

export const lineBoundaryKeys = Prec.high(keymap.of([
  { key: "Home", run: lineBoundary(false, false), shift: lineBoundary(false, true) },
  { key: "End", run: lineBoundary(true, false), shift: lineBoundary(true, true) },
  { key: "ArrowDown", run: lineStep(true, false), shift: lineStep(true, true) },
  { key: "ArrowUp", run: lineStep(false, false), shift: lineStep(false, true) },
]));
