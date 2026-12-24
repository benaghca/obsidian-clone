import { replaceAll, search, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { expect, test } from "vitest";
import { literalSearch, searchMatches, searchMatchAtOrAfter, searchMatchIndex } from "./editor";

test("find counts use the same query options as next/previous match", () => {
  let state = EditorState.create({ doc: "one One alone\none", extensions: search() });
  const matches = (query: SearchQuery) => {
    state = state.update({ effects: setSearchQuery.of(query) }).state;
    return searchMatches(state).map(({ from, to }) => state.sliceDoc(from, to));
  };
  expect(matches(new SearchQuery({ search: "one" }))).toEqual(["one", "One", "one", "one"]);
  expect(matches(new SearchQuery({ search: "one", caseSensitive: true, wholeWord: true }))).toEqual(["one", "one"]);
  expect(matches(new SearchQuery({ search: "o.e", regexp: true }))).toHaveLength(4);
  expect(matches(new SearchQuery({ search: "[", regexp: true }))).toEqual([]);
  expect(matches(new SearchQuery({ search: "" }))).toEqual([]);
});

test("typing a find query selects at or after the selection start and wraps", () => {
  let state = EditorState.create({ doc: "alpha beta alpha", selection: { anchor: 10 }, extensions: search() });
  for (const search of ["a", "al", "alp", "alph", "alpha"]) {
    state = state.update({ effects: setSearchQuery.of(new SearchQuery({ search })) }).state;
    const match = searchMatchAtOrAfter(searchMatches(state), state.selection.main.from)!;
    state = state.update({ selection: { anchor: match.from, head: match.to } }).state;
    expect(state.selection.main.from).toBe(11);
    expect(state.sliceDoc(match.from, match.to)).toBe(search);
  }
  const matches = searchMatches(state);
  expect(searchMatchAtOrAfter(matches, state.doc.length)).toEqual(matches[0]);
  expect(searchMatchAtOrAfter([], 0)).toBeUndefined();
});

test("the find index counts an exact selection or a caret inside a match", () => {
  const matches = [{ from: 2, to: 7 }, { from: 7, to: 12 }, { from: 14, to: 14 }];
  const index = (from: number, to = from) => searchMatchIndex(matches, { from, to });
  expect(index(2, 7)).toBe(0);
  expect(index(2)).toBe(0);
  expect(index(5)).toBe(0);
  expect(index(7)).toBe(1);
  expect(index(12)).toBe(-1);
  expect(index(14)).toBe(2);
  expect(index(0)).toBe(-1);
  expect(index(3, 6)).toBe(-1);
  expect(searchMatchIndex([], { from: 0, to: 0 })).toBe(-1);
});

test("a plain search and its replacement are the text as typed, backslashes too (S1208 TI)", () => {
  const view = {
    state: EditorState.create({ doc: "$\\theta$ C:\\new\\\\x Greek\nend\ttab", extensions: [search(), literalSearch] }),
    dispatch(tr: Transaction | TransactionSpec) { this.state = ("state" in tr ? (tr as Transaction) : this.state.update(tr as TransactionSpec)).state; },
  };
  const find = (spec: ConstructorParameters<typeof SearchQuery>[0]) => {
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery(spec)) });
    return searchMatches(view.state).map(({ from, to }) => view.state.sliceDoc(from, to));
  };
  expect(find({ search: "\\theta" })).toEqual(["\\theta"]);
  expect(find({ search: "C:\\new" })).toEqual(["C:\\new"]);
  expect(find({ search: "\\\\x" })).toEqual(["\\\\x"]);
  find({ search: "Greek", replace: "\\nabla" });
  replaceAll(view as unknown as EditorView);
  expect(view.state.doc.toString()).toBe("$\\theta$ C:\\new\\\\x \\nabla\nend\ttab");
  // A regular expression keeps its escapes, and so do the line breaks of a selection of several lines.
  expect(find({ search: "\\tt", regexp: true })).toEqual(["\tt"]);
  const at = view.state.doc.toString().indexOf("nabla");
  view.dispatch({ selection: { anchor: at, head: at + 9 } });
  expect(find({ search: "nabla\\nend" })).toEqual(["nabla\nend"]);
});
