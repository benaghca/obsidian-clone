// Which parts of each note are folded, remembered on this machine per vault, as
// Obsidian does: a note opens after a restart folded as it was left. Kept as
// places in the text, with the text's length: a note changed elsewhere while
// it was closed opens unfolded rather than folded in the wrong place.

import { foldedRanges, foldEffect } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { readStored, store } from "../storage";

/** Notes remembered per vault, the latest folded last. */
const KEEP = 500;
type Folds = [length: number, ...places: number[]];
const key = (vault: string) => `grove.folds:${vault}`;

function read(vault: string): Map<string, Folds> {
  const saved = readStored(key(vault), []);
  return new Map(Array.isArray(saved) ? (saved as [string, Folds][]).filter((e) => Array.isArray(e) && typeof e[0] === "string" && Array.isArray(e[1])) : []);
}

const write = (vault: string, folds: Map<string, Folds>) => store(key(vault), [...folds].slice(-KEEP));

/** Remember what is folded in `state`, the note at `path`. */
export function rememberFolds(vault: string, path: string, state: EditorState) {
  const now: Folds = [state.doc.length];
  foldedRanges(state).between(0, state.doc.length, (from, to) => void now.push(from, to));
  const folds = read(vault);
  const was = folds.get(path);
  if (now.length === 1 ? !was : JSON.stringify(now) === JSON.stringify(was)) return;
  folds.delete(path);
  if (now.length > 1) folds.set(path, now);
  write(vault, folds);
}

/** `state` folded as the note at `path` was left. */
export function withFolds(vault: string, path: string, state: EditorState): EditorState {
  const [length, ...places] = read(vault).get(path) ?? [-1];
  if (length !== state.doc.length) return state;
  const ranges: { from: number; to: number }[] = [];
  for (let i = 0; i + 1 < places.length; i += 2) {
    const [from, to] = [places[i], places[i + 1]];
    // From the end of a line, as every fold is. Whatever else is stored must not keep the note from opening.
    if (Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from < to && to <= length && state.doc.lineAt(from).to === from) ranges.push({ from, to });
  }
  // CodeMirror takes them in order, and gives folds inside folds in none.
  ranges.sort((a, b) => a.from - b.from);
  return ranges.length ? state.update({ effects: ranges.map((r) => foldEffect.of(r)) }).state : state;
}

/** Notes moved (`swap` gives the new path) or were deleted (null). */
export function moveFolds(vault: string, swap: (path: string) => string | null) {
  const folds = read(vault);
  let changed = false;
  const next = new Map<string, Folds>();
  for (const [path, value] of folds) {
    const to = swap(path);
    changed ||= to !== path;
    if (to !== null) next.set(to, value);
  }
  if (changed) write(vault, next);
}
