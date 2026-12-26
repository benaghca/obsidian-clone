// @vitest-environment node
import { ChangeSet, type ChangeSpec, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { expect, test } from "vitest";
import { heldRanges, holdRange } from "./heldRange";

/** A stand-in view that tells the listener of each change, as EditorView does. */
function editor(doc: string) {
  let state = EditorState.create({ doc, extensions: heldRanges });
  const view = { get state() { return state; } } as unknown as EditorView;
  return {
    view,
    change(changes: ChangeSpec) {
      const startState = state;
      state = state.update({ changes }).state;
      const set = ChangeSet.of(changes, startState.doc.length);
      for (const listen of state.facet(EditorView.updateListener)) listen({ view, startState, state, changes: set, docChanged: true, selectionSet: false } as unknown as ViewUpdate);
    },
    swap(other: string) { state = EditorState.create({ doc: other, selection: EditorSelection.single(0), extensions: heldRanges }); },
  };
}

test("a held place stays before what is typed at it, and follows edits above it", () => {
  const e = editor("one two");
  const place = holdRange(e.view, 4, 4);
  e.change({ from: 4, insert: "X" });
  e.change({ from: 5, insert: "Y" });
  e.change({ from: 0, insert: ">>" });
  expect(place.take()).toEqual({ from: 6, to: 6, touched: true });
});

test("a held selection that is typed over or edited is not replaced any more", () => {
  const typed = editor("keep old end"), over = holdRange(typed.view, 5, 8);
  typed.change({ from: 5, to: 8, insert: "N" });
  typed.change({ from: 6, insert: "EW" });
  expect(over.take()).toEqual({ from: 5, to: 5, touched: true });
  const cut = editor("keep old end"), part = holdRange(cut.view, 5, 8);
  cut.change({ from: 6, to: 7 });
  expect(part.take()).toEqual({ from: 5, to: 5, touched: true });
  // An edit elsewhere leaves it to be replaced, as a paste does.
  const other = editor("keep old end"), kept = holdRange(other.view, 5, 8);
  other.change({ from: 12, insert: "." });
  other.change({ from: 0, to: 1 });
  expect(kept.take()).toEqual({ from: 4, to: 7, touched: true });
});

test("what is typed at the start of a held selection is not part of it (review r1)", () => {
  const e = editor("keep old end"), place = holdRange(e.view, 5, 8);
  e.change({ from: 5, insert: "N" });
  e.change({ from: 6, insert: "EW" });
  expect(place.take()).toEqual({ from: 8, to: 11, touched: true });
  const after = editor("keep old end"), end = holdRange(after.view, 5, 8);
  after.change({ from: 8, insert: "NEW" });
  expect(end.take()).toEqual({ from: 5, to: 8, touched: true });
  const both = editor("keep old end"), over = holdRange(both.view, 5, 8);
  both.change({ from: 5, insert: "N" });
  both.change({ from: 6, to: 9, insert: "X" });
  expect(over.take()).toEqual({ from: 6, to: 6, touched: true });
});

test("another note in the editor has no such place", () => {
  const e = editor("one two"), place = holdRange(e.view, 4, 7);
  e.swap("another");
  expect(place.take()).toBeNull();
});
