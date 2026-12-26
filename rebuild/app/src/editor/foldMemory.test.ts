import { codeFolding, foldedRanges, foldEffect } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { beforeEach, expect, test, vi } from "vitest";
import { moveFolds, rememberFolds, withFolds } from "./foldMemory";

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
});
const DOC = "# A\n\n## B\n\ntext\n\n## C\n\nmore";
const open = (doc = DOC) => EditorState.create({ doc, extensions: codeFolding() });
const folds = (state: EditorState) => {
  const out: [number, number][] = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => void out.push([from, to]));
  return out.sort((a, b) => a[0] - b[0]);
};
const fold = (state: EditorState, ...ranges: [number, number][]) => state.update({ effects: ranges.map(([from, to]) => foldEffect.of({ from, to })) }).state;

test("a note opens folded as it was left, folds inside folds too, for that vault only (S1208 TG)", () => {
  const nested: [number, number][] = [[3, DOC.length], [9, 15], [21, DOC.length]];
  rememberFolds("/v", "A.md", fold(open(), ...nested));
  expect(folds(withFolds("/v", "A.md", open()))).toEqual(nested);
  expect(folds(withFolds("/other", "A.md", open()))).toEqual([]);
  expect(folds(withFolds("/v", "B.md", open()))).toEqual([]);
  rememberFolds("/v", "A.md", open());
  expect(folds(withFolds("/v", "A.md", open()))).toEqual([]);
});

test("a note changed while it was closed, and anything unreadable in storage, opens unfolded", () => {
  rememberFolds("/v", "A.md", fold(open(), [9, 15]));
  expect(folds(withFolds("/v", "A.md", open(`${DOC}!`)))).toEqual([]);
  const n = JSON.stringify(JSON.parse(kept.get("grove.folds:/v")!)[0][1][0]);
  for (const junk of ["{", "7", '[["A.md",7]]', `[["A.md",[${n},"x",9]]]`, `[["A.md",[${n},9,4]]]`, `[["A.md",[${n},-1,5]]]`, `[["A.md",[${n},9,9999]]]`, `[["A.md",[${n},11,15]]]`, `[["A.md",[${n},9]]]`]) {
    kept.set("grove.folds:/v", junk);
    expect(folds(withFolds("/v", "A.md", open())), junk).toEqual([]);
  }
});

test("a note replaced by a text as long, with the same line breaks, opens unfolded (S1208 TG r1)", () => {
  const was = "# A\nbody";
  rememberFolds("/v", "A.md", fold(open(was), [3, 8]));
  expect(folds(withFolds("/v", "A.md", open(was)))).toEqual([[3, 8]]);
  expect(folds(withFolds("/v", "A.md", open("abc\ntext")))).toEqual([]);
  expect(folds(withFolds("/v", "A.md", open("# A\nbodY")))).toEqual([]);
});

test("folds follow a renamed note and go with a deleted one", () => {
  rememberFolds("/v", "Old/A.md", fold(open(), [9, 15]));
  moveFolds("/v", (path) => path.replace("Old/", "New/"));
  expect(folds(withFolds("/v", "New/A.md", open()))).toEqual([[9, 15]]);
  expect(folds(withFolds("/v", "Old/A.md", open()))).toEqual([]);
  moveFolds("/v", () => null);
  expect(folds(withFolds("/v", "New/A.md", open()))).toEqual([]);
});
