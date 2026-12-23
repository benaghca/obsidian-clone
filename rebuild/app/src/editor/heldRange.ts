// A place in a note held while something is fetched for it (S1208 TE): a pasted image is read
// from the clipboard and saved before its embed goes in, and the user may type on meanwhile. The
// range follows those edits, so the embed lands where the paste was, and text typed over the
// selection that was pasted on is not replaced.

import type { Text } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";

interface Held {
  from: number;
  to: number;
  /** The document the positions are in: another one means the editor shows something else now. */
  doc: Text;
  /** The user edited the note or moved the caret since. */
  touched: boolean;
}

const held = new WeakMap<EditorView, Set<Held>>();

export const heldRanges = EditorView.updateListener.of((u: ViewUpdate) => {
  if (!u.docChanged && !u.selectionSet) return;
  for (const range of held.get(u.view) ?? []) {
    if (range.doc !== u.startState.doc) continue;
    range.touched = true;
    // A held caret stays before what is typed at it: typing on goes after the embed. A held
    // selection moves past what is typed at its start, which is not part of it and must not be
    // replaced with it (review r1). Once the selection itself is edited (typed over, deleted),
    // nothing is left to replace: mapping would put its end after the new text.
    let edited = false;
    u.changes.iterChanges((from, to) => { if (from < range.to && to > range.from) edited = true; }, true);
    const from = u.changes.mapPos(range.from, edited || range.from === range.to ? -1 : 1);
    range.to = edited ? from : Math.max(from, u.changes.mapPos(range.to, -1));
    range.from = from;
    range.doc = u.state.doc;
  }
});

/** Hold `from`..`to`. `take` gives where it is now, once, or null when the editor shows another text. */
export function holdRange(view: EditorView, from: number, to: number) {
  const range: Held = { from, to, doc: view.state.doc, touched: false };
  const all = held.get(view) ?? new Set<Held>();
  held.set(view, all.add(range));
  return {
    take(): { from: number; to: number; touched: boolean } | null {
      all.delete(range);
      return range.doc === view.state.doc ? { from: range.from, to: range.to, touched: range.touched } : null;
    },
  };
}
