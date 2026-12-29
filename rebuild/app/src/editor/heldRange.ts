// A place in a note held while something is fetched for it (S1208 TE): a pasted image is read
// from the clipboard and saved before its embed goes in, and the user may type on meanwhile. The
// range follows those edits, so the embed lands where the paste was, and text typed over the
// selection that was pasted on is not replaced.

import { Annotation, type Text } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";

interface Held {
  readonly id: number;
  from: number;
  to: number;
  /** The document the positions are in: another one means the editor shows something else now. */
  doc: Text;
  /** The user edited the note or moved the caret since. */
  touched: boolean;
}

/** Identifies the held range whose insertion a transaction is landing, so overlapping pastes keep order (S1208 TS). */
const settledRange = Annotation.define<number>();
let nextId = 0;

const held = new WeakMap<EditorView, Set<Held>>();

export const heldRanges = EditorView.updateListener.of((u: ViewUpdate) => {
  if (!u.docChanged && !u.selectionSet) return;
  const settled = u.transactions?.map((tr) => tr.annotation(settledRange)).find((id) => id !== undefined);
  for (const range of held.get(u.view) ?? []) {
    if (range.doc !== u.startState.doc) continue;
    // An earlier paste landing before a later one does not count as user typing/caret movement,
    // and the later paste moves after it so quick successive pastes land in paste order (S1208 TS).
    const afterSettled = settled !== undefined && range.id > settled;
    if (!afterSettled) range.touched = true;
    // A held caret stays before what is typed at it: typing on goes after the embed. A held
    // selection moves past what is typed at its start, which is not part of it and must not be
    // replaced with it (review r1). Once the selection itself is edited (typed over, deleted),
    // nothing is left to replace: mapping would put its end after the new text.
    let edited = false;
    let editedEnd = -1;
    u.changes.iterChanges((from, to, _fromB, toB) => {
      if (from < range.to && to > range.from) {
        edited = true;
        editedEnd = Math.max(editedEnd, toB);
      }
    }, true);
    // A collapsed caret stays before what is typed at it. Tab's padding is not typing: a row
    // without an opening pipe gains "| " in front of the cell's text, and staying before that
    // pipe would put the paste outside the cell. Keep the caret's offset in the cell (review int3).
    // Spaces typed there are only the gap in front of the text. One space shares the formatted
    // gap's space, so Tab inserts "|" at the caret and the caret goes past it, staying before the
    // space (review int4). Two or more spaces share only the last one: the edit deletes the extra
    // spaces and inserts "|". A position at the start of that deletion stays in front of the
    // replacement for both associations, so the paste would open a cell of its own (review int5).
    // Step over the padding written at the caret.
    let assoc = afterSettled ? 1 : (edited || range.from === range.to ? -1 : 1);
    // Where the caret belongs after padding inserted at it, in the new document. Null keeps mapPos.
    let paddedAt: number | null = null;
    if (!edited && !afterSettled && range.from === range.to && u.transactions?.some((tr) => tr.isUserEvent("input.table"))) {
      const line = u.startState.doc.lineAt(range.from);
      const rest = line.text.slice(range.from - line.from);
      // The cell's text, or the character after spaces that are only the gap before it.
      // A pipe or the line's end is not.
      const next = /^\s*(.)/.exec(rest)?.[1] ?? "";
      if (next !== "" && !/[\s|]/.test(next)) {
        u.changes.iterChanges((from, to, _fromB, toB, inserted) => {
          if (from !== range.from || !/^[ \t|:-]*$/.test(inserted.toString())) return;
          // A longer gap deletes its extra spaces. Anything else deleted is not the gap.
          if (to !== from && !/^[ \t]*$/.test(u.startState.doc.sliceString(from, to))) return;
          paddedAt = toB;
        }, true);
      }
    }
    const from = edited && afterSettled ? editedEnd : paddedAt === null ? u.changes.mapPos(range.from, assoc) : paddedAt;
    range.to = edited ? from : Math.max(from, u.changes.mapPos(range.to, -1));
    range.from = from;
    range.doc = u.state.doc;
  }
});

/** Hold `from`..`to`. `take` gives where it is now, once, or null when the editor shows another text. */
export function holdRange(view: EditorView, from: number, to: number) {
  const id = ++nextId;
  const range: Held = { id, from, to, doc: view.state.doc, touched: false };
  const all = held.get(view) ?? new Set<Held>();
  held.set(view, all.add(range));
  return {
    /** Attach to the transaction that lands this range so overlapping pastes keep paste order. */
    annotation: settledRange.of(id),
    take(): { from: number; to: number; touched: boolean } | null {
      all.delete(range);
      return range.doc === view.state.doc ? { from: range.from, to: range.to, touched: range.touched } : null;
    },
  };
}
