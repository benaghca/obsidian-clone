import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { BLOCKS, insertBlock } from "./format";
import { markdownSyntax } from "./syntax";
import { cellBelow, cellTransaction, editTable, editTableSource, formatTable, nextCell, padChanges, parseTable, previousCell, splitRow, type TableOp, tableAt, tableOps, tableSource } from "./tables";

// The table and the results below are what Obsidian 1.14.4 wrote (observed).
const SOURCE = "| Name | Value | Note |\n| --- | :---: | ---: |\n| alpha | 1 | first |\n| beta longer | 22 | second |";
const PADDED = "| Name        | Value |   Note |\n| ----------- | :---: | -----: |\n| alpha       |   1   |  first |\n| beta longer |  22   | second |";
const table = parseTable(SOURCE);
const run = (op: TableOp, row: number, col: number) => {
  const done = op(table, { row, col });
  return done && formatTable(done.table);
};

describe("table rewrites", () => {
  it("pads every column to its widest cell, as aligned", () => {
    expect(formatTable(table)).toBe(PADDED);
    expect(formatTable(parseTable("|a|b\n|-|-\n|c"))).toBe("| a   | b   |\n| --- | --- |\n| c   |     |");
  });
  it("adds, moves, duplicates and deletes rows", () => {
    expect(run(tableOps.rowAbove, 2, 1)).toBe(
      "| Name        | Value |   Note |\n| ----------- | :---: | -----: |\n| alpha       |   1   |  first |\n|             |       |        |\n| beta longer |  22   | second |",
    );
    expect(run(tableOps.rowAbove, 0, 0)).toBe(
      "|             |       |        |\n| ----------- | :---: | -----: |\n| Name        | Value |   Note |\n| alpha       |   1   |  first |\n| beta longer |  22   | second |",
    );
    expect(run(tableOps.rowBelow, 2, 1)).toBe(`${PADDED}\n|             |       |        |`);
    expect(run(tableOps.moveRowUp, 1, 2)).toBe(
      "| alpha       |   1   |  first |\n| ----------- | :---: | -----: |\n| Name        | Value |   Note |\n| beta longer |  22   | second |",
    );
    expect(run(tableOps.moveRowUp, 0, 0)).toBeNull();
    expect(run(tableOps.moveRowDown, 2, 0)).toBeNull();
    expect(run(tableOps.duplicateRow, 1, 2)).toBe(
      "| Name        | Value |   Note |\n| ----------- | :---: | -----: |\n| alpha       |   1   |  first |\n| alpha       |   1   |  first |\n| beta longer |  22   | second |",
    );
    expect(run(tableOps.deleteRow, 0, 0)).toBe("| alpha       |   1   |  first |\n| ----------- | :---: | -----: |\n| beta longer |  22   | second |");
  });
  it("adds, moves, duplicates, aligns and deletes columns", () => {
    expect(run(tableOps.colLeft, 2, 1)).toBe(
      "| Name        |     | Value |   Note |\n| ----------- | :-: | :---: | -----: |\n| alpha       |     |   1   |  first |\n| beta longer |     |  22   | second |",
    );
    expect(run(tableOps.colRight, 1, 2)).toBe(
      "| Name        | Value |   Note |     |\n| ----------- | :---: | -----: | --: |\n| alpha       |   1   |  first |     |\n| beta longer |  22   | second |     |",
    );
    expect(run(tableOps.moveColLeft, 2, 1)).toBe(
      "| Value | Name        |   Note |\n| :---: | ----------- | -----: |\n|   1   | alpha       |  first |\n|  22   | beta longer | second |",
    );
    expect(run(tableOps.moveColLeft, 0, 0)).toBeNull();
    expect(run(tableOps.moveColRight, 1, 2)).toBeNull();
    expect(run(tableOps.duplicateCol, 2, 1)).toBe(
      "| Name        | Value | Value |   Note |\n| ----------- | :---: | :---: | -----: |\n| alpha       |   1   |   1   |  first |\n| beta longer |  22   |  22   | second |",
    );
    expect(run(tableOps.deleteCol, 1, 2)).toBe("| Name        | Value |\n| ----------- | :---: |\n| alpha       |   1   |\n| beta longer |  22   |");
    expect(run(tableOps.alignLeft, 2, 1)).toBe(
      "| Name        | Value |   Note |\n| ----------- | :---- | -----: |\n| alpha       | 1     |  first |\n| beta longer | 22    | second |",
    );
    expect(run(tableOps.alignCenter, 0, 0)).toBe(
      "|    Name     | Value |   Note |\n| :---------: | :---: | -----: |\n|    alpha    |   1   |  first |\n| beta longer |  22   | second |",
    );
    expect(run(tableOps.alignRight, 0, 0)).toBe(
      "|        Name | Value |   Note |\n| ----------: | :---: | -----: |\n|       alpha |   1   |  first |\n| beta longer |  22   | second |",
    );
  });
  it("steps through cells with Tab and Enter, adding a row after the last", () => {
    const to = (op: TableOp, row: number, col: number) => op(table, { row, col })?.to;
    expect([to(nextCell, 0, 2), to(nextCell, 1, 0), to(previousCell, 1, 0), to(previousCell, 0, 0), to(cellBelow, 0, 1)]).toEqual([
      { row: 1, col: 0 },
      { row: 1, col: 1 },
      { row: 0, col: 2 },
      { row: 0, col: 0 },
      { row: 1, col: 1 },
    ]);
    // Tab in the last cell, Enter in the last row (as Obsidian writes them).
    expect(run(nextCell, 2, 2)).toBe(`${PADDED}\n|             |       |        |`);
    expect(to(nextCell, 2, 2)).toEqual({ row: 3, col: 0 });
    expect(run(cellBelow, 2, 1)).toBe(`${PADDED}\n|             |       |        |`);
    expect(to(cellBelow, 2, 1)).toEqual({ row: 3, col: 1 });
  });
  it("sorts the body by a column", () => {
    expect(run(tableOps.sortAsc, 1, 0)).toBe(PADDED);
    expect(run(tableOps.sortDesc, 1, 0)).toBe(
      "| Name        | Value |   Note |\n| ----------- | :---: | -----: |\n| beta longer |  22   | second |\n| alpha       |   1   |  first |",
    );
  });
});

describe("table editing in the editor", () => {
  // A stand-in for the view: editTable only reads its state and dispatches.
  const editor = (doc: string, at: number) => {
    let state = EditorState.create({ doc, extensions: markdownSyntax, selection: { anchor: at } });
    ensureSyntaxTree(state, doc.length, 1000);
    const view = {
      get state() {
        return state;
      },
      dispatch(spec: Parameters<EditorState["update"]>[0]) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;
    return view;
  };
  const doc = `Before\n\n${SOURCE}\n\nAfter`;
  const at = (text: string) => doc.indexOf(text) + 1;

  it("finds the cell under the caret", () => {
    const state = editor(doc, 0).state;
    ensureSyntaxTree(state, doc.length, 1000);
    expect(tableAt(state, at("alpha"))?.cell).toEqual({ row: 1, col: 0 });
    expect(tableAt(state, at("22"))?.cell).toEqual({ row: 2, col: 1 });
    expect(tableAt(state, at("Note"))?.cell).toEqual({ row: 0, col: 2 });
    expect(tableAt(state, at("After"))).toBeNull();
  });
  it("rewrites only the table's lines, in one change, caret in the target cell", () => {
    const view = editor(doc, at("22"));
    editTable(view, tableOps.rowBelow);
    expect(view.state.doc.toString()).toBe(`Before\n\n${PADDED}\n|             |       |        |\n\nAfter`);
    const sel = view.state.selection.main;
    expect(view.state.doc.lineAt(sel.head).number).toBe(7);
  });
  it("keeps Tab, Shift+Tab and Enter in their target cells after editing", () => {
    const view = editor(doc, at("alpha"));
    for (const [op, cell] of [
      [nextCell, { row: 1, col: 1 }],
      [cellBelow, { row: 2, col: 1 }],
      [cellBelow, { row: 3, col: 1 }],
      [previousCell, { row: 3, col: 0 }],
    ] as const) {
      editTable(view, op, true);
      expect(tableAt(view.state, view.state.selection.main.head)?.cell).toEqual(cell);
    }
  });
  it("puts the caret just inside an empty cell, so typing goes inside it (Tab in the last cell)", () => {
    const view = editor(doc, at("second"));
    editTable(view, nextCell, true);
    view.dispatch(view.state.replaceSelection("new"));
    expect(view.state.doc.line(7).text).toBe("| new            |       |        |");
  });
});

describe("in-place cell input", () => {
  it("escapes pipes without doubling existing escapes, and keeps pasted lines in the cell", () => {
    const input = (doc: string, text: string) => {
      const state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: EditorState.transactionFilter.of(cellTransaction) });
      return state.update(state.replaceSelection(text)).state.doc.toString();
    };
    expect(input("", "a|b\nnext")).toBe("a\\|b<br>next");
    expect(input("", "a\\|b")).toBe("a\\|b");
    expect(input("\\", "|")).toBe("\\|");
    expect(input("\\\\", "|")).toBe("\\\\\\|");
    const state = EditorState.create({ doc: "a\\|b", extensions: EditorState.transactionFilter.of(cellTransaction) });
    expect(state.update({ changes: { from: 1, to: 2 } }).state.doc.toString()).toBe("a\\|b");
  });
  it("maps the caret after an escaped pipe and undoes/redoes through the note's history", () => {
    let state = EditorState.create({ doc: "alpha", selection: { anchor: 5 }, extensions: EditorState.transactionFilter.of(cellTransaction) });
    const tr = state.update({ ...state.replaceSelection(" | next"), userEvent: "input.type" });
    state = tr.state;
    expect(state.doc.toString()).toBe("alpha \\| next");
    expect(state.selection.main.head).toBe(state.doc.length);
    let note = EditorState.create({ doc: SOURCE, extensions: [markdownSyntax, history()], selection: { anchor: SOURCE.indexOf("alpha") + 5 } });
    const at = note.selection.main.head - tr.startState.doc.length;
    const view = {
      get state() { return note; },
      dispatch(spec: Parameters<EditorState["update"]>[0]) { note = note.update(spec).state; },
    } as unknown as EditorView;
    const changes: { from: number; to: number; insert: string }[] = [];
    tr.changes.iterChanges((f, t, _f, _t, text) => changes.push({ from: at + f, to: at + t, insert: text.toString() }));
    view.dispatch({ changes, selection: { anchor: at + tr.newSelection.main.head }, userEvent: "input.type" });
    expect(undo(view)).toBe(true);
    expect(note.doc.toString()).toBe(SOURCE);
    expect(tableAt(note, note.selection.main.head)?.cell).toEqual({ row: 1, col: 0 });
    expect(redo(view)).toBe(true);
    expect(note.sliceDoc(note.selection.main.head - 7, note.selection.main.head)).toBe("\\| next");
    expect(tableAt(note, note.selection.main.head)?.cell).toEqual({ row: 1, col: 0 });
  });
});


it("table source editing is explicit, survives edits, and ends outside that table", () => {
  let state = EditorState.create({ doc: `Before\n\n${SOURCE}\n\nAfter`, extensions: [markdownSyntax, tableSource] });
  const from = state.doc.toString().indexOf("| Name");
  state = state.update({ selection: { anchor: from + 2 } }).state;
  expect(state.field(tableSource)).toBeNull(); // clicking a cell keeps the table drawn
  state = state.update({ selection: { anchor: from }, effects: editTableSource.of(from) }).state;
  expect(state.field(tableSource)).toBe(from);
  state = state.update({ selection: { anchor: from + 3 }, changes: { from: from + 2, insert: "X" } }).state;
  expect(state.field(tableSource)).toBe(from);
  state = state.update({ changes: { from: 0, insert: "Prefix\n" } }).state;
  expect(state.field(tableSource)).toBe(from + 7);
  state = state.update({ selection: { anchor: 0 } }).state;
  expect(state.field(tableSource)).toBeNull();
});

describe("padChanges (S1208 SS: a cell left by Escape or a click re-pads the source)", () => {
  const typed = "| Task       | Owner |\n| ---------- | ----- |\n| Ship notes | Ada   |\n| Ops           |       |";
  const padded = formatTable(parseTable(typed));

  it("turns the table into its padded form by changing only the padding", () => {
    const changes = padChanges(10, typed, padded)!;
    expect(changes.length).toBeGreaterThan(0);
    const doc = EditorState.create({ doc: "x".repeat(10) + typed }).update({ changes }).state.doc.toString();
    expect(doc.slice(10)).toBe(padded);
    // Every change is spaces or dashes: the typed text is never rewritten.
    for (const c of changes) expect(/^[ -]*$/.test(c.insert) && /^[ -]*$/.test(("x".repeat(10) + typed).slice(c.from, c.to))).toBe(true);
  });

  // Review r2: the re-pad is an undo step of its own (as Tab's is). Kept out of the history, its insertions would
  // outlive an older edit undone around them: the paste that made the table left stray pipes and spaces behind.
  const steps = (state: EditorState) => {
    const run = (cmd: typeof undo) => { let next = state; cmd({ state, dispatch: (tr) => { next = tr.state; } }); state = next; return state.doc.toString(); };
    return { undo: () => run(undo), redo: () => run(redo) };
  };
  const pasteTypePad = (table: string, after: string, insert: string, outOfHistory = false) => {
    const note = "para\n";
    let state = EditorState.create({ doc: note, extensions: [history()] });
    state = state.update({ changes: { from: 0, insert: table + "\n\n" }, userEvent: "input.paste" }).state;
    const pasted = state.doc.toString();
    const at = pasted.indexOf(after) + after.length;
    state = state.update({ changes: { from: at, insert }, userEvent: "input.type", annotations: isolateHistory.of("full") }).state;
    const typed = state.doc.toString();
    const tableText = typed.slice(0, typed.indexOf("\n\n"));
    const changes = padChanges(0, tableText, formatTable(parseTable(tableText)))!;
    expect(changes?.length).toBeGreaterThan(0);
    state = state.update({ changes, annotations: outOfHistory ? Transaction.addToHistory.of(false) : isolateHistory.of("full") }).state;
    const padded = state.doc.toString();
    return { note, pasted, typed, padded, ...steps(state) };
  };

  it("undoes the re-pad, the typing and the paste that made the table back to the exact source, and redoes them", () => {
    for (const [table, after] of [["a | b\n--- | ---\nx | y", "x"], ["|a|b|\n|---|---|\n|x|y|", "|x"], ["| `a \\| b` | c |\n|---|---|\n| d | e |", "| d"]]) {
      const t = pasteTypePad(table, after, "Z");
      expect(t.padded.slice(0, t.padded.indexOf("\n\n"))).toBe(formatTable(parseTable(t.typed.slice(0, t.typed.indexOf("\n\n")))));
      expect(t.undo()).toBe(t.typed);
      expect(t.undo()).toBe(t.pasted);
      expect(t.undo()).toBe(t.note);
      expect(t.redo()).toBe(t.pasted);
      expect(t.redo()).toBe(t.typed);
      expect(t.redo()).toBe(t.padded);
    }
  });

  it("(why) kept out of the history, the re-pad would leave stray pipes and spaces once the paste is undone", () => {
    const t = pasteTypePad("a | b\n--- | ---\nx | y", "x", "Z", true);
    t.undo();
    expect(t.undo()).not.toBe(t.note);
  });

  // Review r1: from a compact or unevenly padded cell, the padding grows on both sides of the text. The
  // changes go around the text, never replace it; undo and redo give back each exact source (r2).
  const typeThenPad = (start: string, after: string, insert: string) => {
    let state = EditorState.create({ doc: start, extensions: [history()] });
    const at = start.indexOf(after) + after.length;
    state = state.update({ changes: { from: at, insert }, userEvent: "input.type" }).state;
    const typed = state.doc.toString();
    const changes = padChanges(0, typed, formatTable(parseTable(typed)))!;
    expect(changes).not.toBeNull();
    // No change reaches into a cell's text: what it removes and what it puts in is spaces, pipes or dashes.
    for (const c of changes) {
      expect(typed.slice(c.from, c.to)).toMatch(/^[ |:-]*$/);
      expect(c.insert).toMatch(/^[ |:-]*$/);
    }
    // ...nor overlaps the typed cell's text (a change may only touch it from outside, at its ends).
    const lineFrom = typed.lastIndexOf("\n", at - 1) + 1;
    const cell = splitRow(typed.slice(lineFrom, typed.indexOf("\n", at) < 0 ? typed.length : typed.indexOf("\n", at))).find((r) => lineFrom + r.from <= at && at <= lineFrom + r.to)!;
    for (const c of changes) expect(c.to <= lineFrom + cell.from || c.from >= lineFrom + cell.to).toBe(true);
    state = state.update({ changes, annotations: isolateHistory.of("full") }).state;
    const padded = state.doc.toString();
    expect(padded).toBe(formatTable(parseTable(typed)));
    const t = steps(state);
    expect(t.undo()).toBe(typed);
    expect(t.undo()).toBe(start);
    expect(t.redo()).toBe(typed);
    expect(t.redo()).toBe(padded);
  };

  it("pads a compact cell around its text; undo and redo give back each exact source", () => {
    typeThenPad("|a|b|\n|---|---|\n|x|y|", "|x", "Z");
  });

  it("pads an unevenly padded cell around its text; undo and redo give back each exact source", () => {
    typeThenPad("| a | b |\n|---|---|\n|  x| y |", "|  x", "Z");
    typeThenPad("| a | b |\n|---|---|\n| x |y|", "|y", "Z");
  });

  it("keeps escaped pipes in their cell (also in a code span), right-aligned columns and a table without outer pipes", () => {
    typeThenPad("| a \\| b | c |\n|---|---|\n| d | e |", "| d", "Z");
    typeThenPad("| `a \\| b` | c |\n|---|---|\n| d | e |", "| d", "Z");
    typeThenPad("| a | n |\n|---|--:|\n| x | 1 |", "| 1", "00");
    typeThenPad("a | b\n--- | ---\nx | y", "x", "Z");
  });

  it("refuses a change to a cell's text, or to a column's alignment", () => {
    expect(padChanges(0, "| a |\n| --- |\n| b |", "| a   |\n| --- |\n| c   |")).toBeNull();
    expect(padChanges(0, "| a |\n| --- |\n| b |", "| a   |\n| --: |\n| b   |")).toBeNull();
    expect(padChanges(0, "| a | b |\n| --- | --- |\n| x | y |", "| a | b |\n| --- | --- |\n| x   y |")).toBeNull();
  });

  it("does nothing for a table whose shape would change", () => {
    expect(padChanges(0, "| a |\n| --- |\n| b |", "| a | b |\n| --- | --- |\n| b |   |")).toBeNull();
    expect(padChanges(0, "| a |\n| --- |", "| a |\n| --- |\n| b |")).toBeNull();
    expect(padChanges(0, padded, padded)).toEqual([]);
  });

  // Review int3: a short row filled in, or a row Tab appends, must not rewrite the cells already there.
  const applied = (before: string, after: string, at = 0) => {
    const changes = padChanges(at, before, after);
    expect(changes).not.toBeNull();
    const doc = EditorState.create({ doc: "x".repeat(at) + before }).update({ changes: changes! }).state.doc.toString();
    expect(doc).toBe("x".repeat(at) + after);
    return changes!;
  };
  it("fills empty cells on a short row without touching the cells already written", () => {
    const before = "|name|qty|\n|---|---|\n|milk|100|\n|eggs|";
    const after = formatTable(parseTable(before));
    expect(after).toBe("| name | qty |\n| ---- | --- |\n| milk | 100 |\n| eggs |     |");
    const milk = before.indexOf("milk"), eggs = before.indexOf("eggs");
    for (const c of applied(before, after, 10)) {
      expect(c.to <= 10 + milk || c.from >= 10 + milk + 4).toBe(true);
      expect(c.to <= 10 + eggs || c.from >= 10 + eggs + 4).toBe(true);
    }
    const bare = "name|qty\n---|---\nmilk|100";
    expect(formatTable(parseTable(bare))).toBe("| name | qty |\n| ---- | --- |\n| milk | 100 |");
    applied(bare, formatTable(parseTable(bare)));
  });

  it("appends an empty row, and pads a typed short row, without moving the cells", () => {
    const before = "|name|qty|\n|---|---|\n|milk|100|";
    const parsed = parseTable(before);
    const after = formatTable({ ...parsed, rows: [...parsed.rows, parsed.cols.map(() => "")] });
    expect(after).toBe("| name | qty |\n| ---- | --- |\n| milk | 100 |\n|      |     |");
    const hundred = before.indexOf("100");
    for (const c of applied(before, after)) expect(c.to <= hundred || c.from >= hundred + 3).toBe(true);

    const typed = "| a | b | c |\n| --- | --- | --- |\n| one | two | q |";
    const rows = parseTable(typed);
    const withRow = formatTable({ ...rows, rows: [...rows.rows, rows.cols.map(() => "")] });
    expect(withRow).toBe("| a   | b   | c   |\n| --- | --- | --- |\n| one | two | q   |\n|     |     |     |");
    const qAt = typed.indexOf("q");
    for (const c of applied(typed, withRow)) expect(c.to <= qAt || c.from >= qAt + 1).toBe(true);
  });
});

// S1208 SY: typing a table by hand from the note. The key that makes the delimiter row valid drew the table and
// sent the caret into a header cell, so the rest of the row went into the header ("| a | b-- \| |"); the first "|"
// of a row typed under a table did the same. As long as the caret stays in it, a table typed into shows its source.
it("a table that typing creates or extends around the caret stays source while the caret is in it", () => {
  const type = (doc: string, insert: string, extra = "") => {
    let state = EditorState.create({ doc: doc + extra, selection: { anchor: doc.length }, extensions: [markdownSyntax, tableSource] });
    state = state.update({ changes: { from: doc.length, insert }, selection: { anchor: doc.length + insert.length }, userEvent: "input.type" }).state;
    ensureSyntaxTree(state, state.doc.length);
    return state;
  };
  // The first dash of the delimiter row's last cell makes the table.
  let state = type("Notes\n\n| a | b |\n| --- | ", "-");
  expect(tableAt(state, state.selection.main.head)).not.toBeNull();
  expect(state.field(tableSource)).toBe("Notes\n\n".length);
  // A row typed under a drawn table: its first "|" joins the table.
  state = type(`${SOURCE}\n`, "|");
  expect(state.field(tableSource)).toBe(0);
  // The caret was in the table already (typing in a cell or in shown source): unchanged.
  state = type(`${SOURCE.slice(0, 4)}`, "X", SOURCE.slice(4));
  expect(state.field(tableSource)).toBeNull();
  // Not typed (a paste, a template): the table draws as before.
  state = EditorState.create({ doc: `${SOURCE}\n`, selection: { anchor: SOURCE.length + 1 }, extensions: [markdownSyntax, tableSource] });
  state = state.update({ changes: { from: SOURCE.length + 1, insert: "| c | d | e |" }, selection: { anchor: SOURCE.length + 14 }, userEvent: "input.paste" }).state;
  expect(state.field(tableSource)).toBeNull();
  // Leaving the table ends it, and the table draws.
  state = type(`${SOURCE}\n`, "|");
  state = state.update({ changes: { from: state.doc.length, insert: "\n\nAfter" }, selection: { anchor: state.doc.length + 7 } }).state;
  expect(state.field(tableSource)).toBeNull();
});

// S1208 SY review r2: the rewrite reads whole lines, so a quoted table lost its "> " and gained a column.
it("never rewrites a table in a quote, a callout or a list", () => {
  for (const text of ["> [!note] T\n>\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |", "> | a | b |\n> |---|---|\n> | 1 | 2 |", "- | a | b |\n  |---|---|\n  | 1 | 2 |"]) {
    const state = EditorState.create({ doc: text, selection: { anchor: text.indexOf("2 |") }, extensions: [markdownSyntax, tableSource] });
    ensureSyntaxTree(state, text.length, 1000);
    expect(tableAt(state, text.indexOf("2 |"))?.top).toBe(false);
    let sent = 0;
    expect(editTable({ state, dispatch: () => { sent++; } } as unknown as EditorView, nextCell, true)).toBe(false);
    expect(sent).toBe(0);
  }
});

// S1208 TN (TH item E): typing right after a table command (within history's 500 ms group delay)
// must be its own undo step, and a table command right after typing must not merge with the typing.
it("isolates table commands from adjacent typing in undo history", () => {
  const start = "| A | B |\n| - | - |\n| 1 | 2 |\n";
  let state = EditorState.create({ doc: start, selection: { anchor: start.indexOf("1") + 1 }, extensions: [markdownSyntax, history()] });
  ensureSyntaxTree(state, state.doc.length, 1000);
  const view = {
    get state() { return state; },
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      state = state.update(spec).state;
      ensureSyntaxTree(state, state.doc.length, 1000);
    },
  } as unknown as EditorView;
  const type = (insert: string) => {
    const sel = state.selection.main;
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length }, userEvent: "input.type" });
  };
  const target = { get state() { return state; }, dispatch: (tr: Transaction) => { state = tr.state; } };

  // Add column, immediately type in the new cell: 1st undo removes only the typed text, 2nd removes the column.
  editTable(view, tableOps.colRight);
  const afterCol = state.doc.toString();
  type("xyz");
  expect(state.doc.toString()).toContain("xyz");
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(afterCol);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(start);
  expect(redo(target)).toBe(true);
  expect(state.doc.toString()).toBe(afterCol);
  expect(redo(target)).toBe(true);
  expect(state.doc.toString()).toContain("xyz");

  // Typing immediately before a table command stays its own undo step too.
  state = EditorState.create({ doc: start, selection: { anchor: start.indexOf("1") + 1 }, extensions: [markdownSyntax, history()] });
  ensureSyntaxTree(state, state.doc.length, 1000);
  type("9");
  const afterType = state.doc.toString();
  editTable(view, tableOps.rowBelow);
  expect(state.doc.toString()).not.toBe(afterType);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(afterType);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(start);

  // Tab adding a new row after the last cell stays separate from immediate typing.
  state = EditorState.create({ doc: start, selection: { anchor: start.indexOf("2") + 1 }, extensions: [markdownSyntax, history()] });
  ensureSyntaxTree(state, state.doc.length, 1000);
  editTable(view, nextCell, true);
  const afterNewRow = state.doc.toString();
  type("row3");
  expect(state.doc.toString()).toContain("row3");
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(afterNewRow);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(start);

  // Insert table + type A + Tab (pure navigation, no new row) + type B takes 3 undos (B, A, table) and 3 redos.
  state = EditorState.create({ doc: "", selection: { anchor: 0 }, extensions: [markdownSyntax, history()] });
  ensureSyntaxTree(state, 0, 1000);
  insertBlock(BLOCKS.table.text, BLOCKS.table.caret)(target);
  ensureSyntaxTree(state, state.doc.length, 1000);
  const emptyTable = state.doc.toString();
  type("A");
  const afterA = state.doc.toString();
  editTable(view, nextCell, true);
  type("B");
  const afterB = state.doc.toString();
  expect(afterB.startsWith("| A") && afterB.includes("B")).toBe(true);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(afterA);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(emptyTable);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe("");
  expect(redo(target)).toBe(true);
  expect(state.doc.toString()).toBe(emptyTable);
  expect(redo(target)).toBe(true);
  expect(state.doc.toString()).toBe(afterA);
  expect(redo(target)).toBe(true);
  expect(state.doc.toString()).toBe(afterB);

  // Insert callout + immediate typing stays separate in undo and redo.
  state = EditorState.create({ doc: "", selection: { anchor: 0 }, extensions: [markdownSyntax, history()] });
  insertBlock(BLOCKS.callout.text, BLOCKS.callout.caret)(target);
  const emptyCallout = state.doc.toString();
  type("note body");
  expect(state.doc.toString()).toBe(`${emptyCallout}note body`);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe(emptyCallout);
  expect(undo(target)).toBe(true);
  expect(state.doc.toString()).toBe("");
  expect(redo(target)).toBe(true);
  expect(state.doc.toString()).toBe(emptyCallout);
  expect(redo(target)).toBe(true);
  expect(state.doc.toString()).toBe(`${emptyCallout}note body`);
});
