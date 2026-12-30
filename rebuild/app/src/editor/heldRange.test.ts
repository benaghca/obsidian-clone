// @vitest-environment node
import { type Annotation, ChangeSet, type ChangeSpec, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { expect, test } from "vitest";
import { heldRanges, holdRange } from "./heldRange";
import { formatTable, padChanges, parseTable, splitRow } from "./tables";

/** A stand-in view that tells the listener of each change, as EditorView does. */
function editor(doc: string) {
  let state = EditorState.create({ doc, extensions: heldRanges });
  const view = { get state() { return state; } } as unknown as EditorView;
  return {
    view,
    change(changes: ChangeSpec, userEvent?: string, annotation?: Annotation<unknown>) {
      const startState = state;
      const tr = state.update({ changes, ...(annotation ? { annotations: annotation } : {}) });
      state = tr.state;
      const set = ChangeSet.of(changes, startState.doc.length);
      const transactions = [{
        isUserEvent: (event: string) => !!userEvent && (userEvent === event || userEvent.startsWith(`${event}.`)),
        annotation: tr.annotation.bind(tr),
      }];
      for (const listen of state.facet(EditorView.updateListener)) listen({ view, startState, state, changes: set, docChanged: true, selectionSet: false, transactions } as unknown as ViewUpdate);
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

test("a collapsed caret keeps its offset when table padding is inserted in front of the cell (review int3)", () => {
  const before = "name|qty\n---|---\nmilk|100";
  const after = formatTable(parseTable(before));
  const e = editor(before);
  const at = before.indexOf("milk");
  const place = holdRange(e.view, at, at);
  e.change(padChanges(0, before, after)!, "input.table");
  const got = place.take();
  expect(got?.from).toBe(got?.to);
  expect(e.view.state.doc.sliceString(got!.from, got!.from + 4)).toBe("milk");
  // Typing at the caret is not padding: the caret stays before it, so the embed leads.
  const typed = editor("milk"), space = holdRange(typed.view, 0, 0);
  typed.change({ from: 0, insert: " " }, "input.type");
  expect(space.take()).toEqual({ from: 0, to: 0, touched: true });
  const opened = editor("milk|100"), end = holdRange(opened.view, 8, 8);
  opened.change({ from: 8, insert: " |" }, "input.table");
  expect(end.take()).toEqual({ from: 8, to: 8, touched: true });
});

test("two or more spaces typed at a collapsed caret stay inside the cell when Tab inserts the opening pipe (review int5)", () => {
  for (const gap of ["  ", "   ", "    "]) {
    const before = "name|qty\n---|---\nmilk|100";
    const e = editor(before);
    const at = before.indexOf("milk");
    const place = holdRange(e.view, at, at);
    // Each space is typed after the last, and the held caret stays before all of them.
    let typedAt = at;
    for (let i = 0; i < gap.length; i++) {
      e.change({ from: typedAt, insert: " " }, "input.type");
      typedAt += 1;
    }
    const spaced = e.view.state.doc.toString();
    expect(spaced).toBe(`name|qty\n---|---\n${gap}milk|100`);
    const padded = formatTable(parseTable(spaced));
    e.change(padChanges(0, spaced, padded)!, "input.table");
    const got = place.take()!;
    expect(got.from).toBe(got.to);
    // After the inserted pipe, before the space and milk: still the first cell.
    const want = padded.lastIndexOf("| milk") + 1;
    expect(got.from).toBe(want);
    expect(padded[got.from - 1]).toBe("|");
    expect(padded.slice(got.from, got.from + 5)).toBe(" milk");
    const embed = "![[Pasted image.png]]";
    const landed = padded.slice(0, got.from) + embed + padded.slice(got.from);
    expect(landed).toBe(padded.replace("| milk |", `|${embed} milk |`));
    const row = landed.split("\n").at(-1)!;
    const cells = splitRow(row);
    expect(cells).toHaveLength(2);
    expect(row.slice(cells[0].from, cells[0].to)).toBe(`${embed} milk`);
    expect(row.slice(cells[1].from, cells[1].to)).toBe("100");
  }
  // Typing the spaces is not padding: the caret stays before them.
  const typed = editor("milk"), spaces = holdRange(typed.view, 0, 0);
  typed.change({ from: 0, insert: " " }, "input.type");
  typed.change({ from: 1, insert: " " }, "input.type");
  expect(spaces.take()).toEqual({ from: 0, to: 0, touched: true });
});

test("a space typed at a collapsed caret stays inside the cell when Tab inserts the opening pipe (review int4)", () => {
  const before = "name|qty\n---|---\nmilk|100";
  const e = editor(before);
  const at = before.indexOf("milk");
  const place = holdRange(e.view, at, at);
  e.change({ from: at, insert: " " }, "input.type");
  const spaced = e.view.state.doc.toString();
  expect(spaced).toBe("name|qty\n---|---\n milk|100");
  const padded = formatTable(parseTable(spaced));
  e.change(padChanges(0, spaced, padded)!, "input.table");
  const got = place.take()!;
  expect(got.from).toBe(got.to);
  // After the inserted pipe, before the typed space and milk: the image is inside the first cell.
  const want = padded.lastIndexOf("| milk") + 1;
  expect(got.from).toBe(want);
  expect(padded.slice(got.from, got.from + 5)).toBe(" milk");
  const embed = "![[Pasted image.png]]";
  const landed = padded.slice(0, got.from) + embed + padded.slice(got.from);
  expect(landed).toBe(padded.replace("| milk |", `|${embed} milk |`));
});

test("a held cell survives filling a short row and appending a row (review int3)", () => {
  const short = "|name|qty|\n|---|---|\n|milk|100|\n|eggs|";
  const e = editor(short);
  const milk = holdRange(e.view, short.indexOf("milk"), short.indexOf("milk") + 4);
  e.change(padChanges(0, short, formatTable(parseTable(short)))!, "input.table");
  const kept = milk.take()!;
  expect(e.view.state.doc.sliceString(kept.from, kept.to)).toBe("milk");

  const base = "| a | b | c |\n| --- | --- | --- |\n| one | two | q |";
  const parsed = parseTable(base);
  const added = formatTable({ ...parsed, rows: [...parsed.rows, parsed.cols.map(() => "")] });
  const row = editor(base);
  // Where typing `q` left the caret: before that letter, in the typed cell (review int4).
  const at = base.indexOf("q");
  const caret = holdRange(row.view, at, at);
  row.change(padChanges(0, base, added)!, "input.table");
  const there = caret.take()!;
  expect(there.from).toBe(there.to);
  const doc = row.view.state.doc;
  const line = doc.lineAt(there.from);
  const cells = splitRow(line.text);
  const col = cells.findIndex((c) => line.from + c.from <= there.from && there.from <= line.from + c.to);
  expect(col).toBeGreaterThanOrEqual(0);
  expect(line.text.slice(cells[col].from, cells[col].to)).toBe("q");
});

// S1208 TS (from TJ): quick successive pastes held at the same place land in paste order,
// whichever finishes saving first, and keep typing done after them behind all of them.
test("quick successive held pastes land in paste order in every completion order", () => {
  const perms: [number, number, number][] = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  const labels = ["![[a.png]]", "![[b.png]]", "![[c.png]]"];
  const settle = (e: ReturnType<typeof editor>, place: ReturnType<typeof holdRange>, insert: string) => {
    const at = place.take()!;
    const ann = (place as { annotation?: Annotation<unknown> }).annotation;
    e.change({ from: at.from, to: at.to, insert }, "input.paste", ann);
    return at;
  };
  for (const order of perms) {
    // At a collapsed caret.
    const e = editor("X");
    const places = [holdRange(e.view, 0, 0), holdRange(e.view, 0, 0), holdRange(e.view, 0, 0)];
    for (const i of order) settle(e, places[i], labels[i]);
    expect(e.view.state.doc.toString()).toBe("![[a.png]]![[b.png]]![[c.png]]X");

    // Over the same selection.
    const sel = editor("keep old end");
    const sPlaces = [holdRange(sel.view, 5, 8), holdRange(sel.view, 5, 8), holdRange(sel.view, 5, 8)];
    for (const i of order) settle(sel, sPlaces[i], labels[i]);
    expect(sel.view.state.doc.toString()).toBe("keep ![[a.png]]![[b.png]]![[c.png]] end");

    // With typing after the pastes: typed text stays after all of them.
    const typed = editor("X");
    const tPlaces = [holdRange(typed.view, 0, 0), holdRange(typed.view, 0, 0), holdRange(typed.view, 0, 0)];
    typed.change({ from: 0, insert: " typed" }, "input.type");
    for (const i of order) {
      const at = settle(typed, tPlaces[i], labels[i]);
      expect(at.touched).toBe(true);
    }
    expect(typed.view.state.doc.toString()).toBe("![[a.png]]![[b.png]]![[c.png]] typedX");
  }

  // An earlier paste finishing first does not mark a later untouched paste as touched,
  // while a later paste finishing first marks an earlier one touched so it won't pull the caret back.
  const inOrder = editor("X");
  const p1 = holdRange(inOrder.view, 0, 0), p2 = holdRange(inOrder.view, 0, 0);
  expect(settle(inOrder, p1, "A").touched).toBe(false);
  expect(settle(inOrder, p2, "B").touched).toBe(false);
  expect(inOrder.view.state.doc.toString()).toBe("ABX");

  const rev = editor("X");
  const r1 = holdRange(rev.view, 0, 0), r2 = holdRange(rev.view, 0, 0);
  expect(settle(rev, r2, "B").touched).toBe(false);
  expect(settle(rev, r1, "A").touched).toBe(true);
  expect(rev.view.state.doc.toString()).toBe("ABX");

  // A selection whose end meets an earlier held paste does not swallow that paste's insertion.
  const edge = editor("hello");
  const atEnd = holdRange(edge.view, 5, 5);
  const whole = holdRange(edge.view, 0, 5);
  settle(edge, atEnd, "!");
  expect(whole.take()).toEqual({ from: 0, to: 5, touched: false });
});
