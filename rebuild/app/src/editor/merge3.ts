// Three-way merge of an outside change into a note that holds unsaved typing (S1208 RA).
//
// Both sides are diffed against the text this page last knew on disk (the base). Each
// edit covers whole lines of the base. Edits whose lines touch are one hunk:
//   - only the outside side changed it: the outside edit is applied, mapped past the typing;
//   - both sides made it the same: it is already in the editor (a checkbox ticked on both
//     sides stays "[x]", not "[xx]");
//   - both sides made it differently: a conflict. The editor keeps its own lines and nothing
//     of the outside hunk is applied, so no line is ever a mix of the two ("Meet at 91").
//     The caller keeps the whole outside version somewhere the user can see it.

import { ChangeSet, Text } from "@codemirror/state";
import { minimalChanges, type TextEdit } from "./minimalChange";

export interface Merged {
  /** The outside edits to apply to the local text, in its coordinates. */
  changes: ChangeSet;
  /** Hunks both sides changed differently. The local text was kept for each. */
  conflicts: number;
  /** Includes equal hunks that could be independent peer insertions. */
  overlaps: boolean;
}

interface Edit extends TextEdit {
  mine: boolean;
  /** First and last base line (1-based) the edit touches. */
  first: number;
  last: number;
}

function linesOf(doc: Text, edit: TextEdit, mine: boolean): Edit {
  const first = doc.lineAt(edit.from).number;
  // A deletion that ends at a line start ("line\n") does not touch the line after it.
  const end = edit.to > edit.from && doc.sliceString(edit.to - 1, edit.to) === "\n" ? edit.to - 1 : edit.to;
  return { ...edit, mine, first, last: Math.max(first, doc.lineAt(end).number) };
}

/** `base.slice(from, to)` with `edits` (inside that range, in order) applied. */
function applied(base: string, from: number, to: number, edits: readonly TextEdit[]): string {
  let out = "", at = from;
  for (const edit of edits) {
    out += base.slice(at, edit.from) + edit.insert;
    at = edit.to;
  }
  return out + base.slice(at, to);
}

export function merge3(base: string, local: string, remote: string): Merged {
  const ours = minimalChanges(base, local), theirs = minimalChanges(base, remote);
  const doc = Text.of(base.split("\n"));
  const edits = [...ours.map((e) => linesOf(doc, e, true)), ...theirs.map((e) => linesOf(doc, e, false))]
    .sort((a, b) => a.from - b.from || a.to - b.to || Number(b.mine) - Number(a.mine));
  const take: TextEdit[] = [];
  let conflicts = 0, overlaps = false;
  for (let i = 0; i < edits.length;) {
    // One hunk: every edit whose lines touch the lines gathered so far.
    let last = edits[i].last, j = i + 1;
    while (j < edits.length && edits[j].first <= last) last = Math.max(last, edits[j++].last);
    const hunk = edits.slice(i, j);
    i = j;
    const mine = hunk.filter((e) => e.mine), outside = hunk.filter((e) => !e.mine);
    if (!outside.length) continue;
    if (!mine.length) {
      take.push(...outside);
      continue;
    }
    overlaps = true;
    const from = doc.line(hunk[0].first).from, to = doc.line(last).to;
    if (applied(base, from, to, mine) !== applied(base, from, to, outside)) conflicts++;
  }
  const typed = ChangeSet.of(ours, base.length);
  return { changes: ChangeSet.of(take, base.length).map(typed), conflicts, overlaps };
}

/**
 * The same for a version from another of Grove's own windows, typed there just before what was typed here: one
 * person's typing, one after the other. So both are kept also on one line, and at one place the other window's comes
 * first unless both already shared and their operation order says otherwise. Equal insertions are independent.
 * Null when one side changed what the other
 * replaced: then there is no telling (the disk's version settles it, by merge3).
 */
export function mergeTyped(base: string, local: string, remote: string, remoteFirst = true): ChangeSet | null {
  const ours = minimalChanges(base, local);
  const same = (a: TextEdit, b: TextEdit) => a.from !== a.to && a.from === b.from && a.to === b.to && a.insert === b.insert;
  const theirs = minimalChanges(base, remote).filter((edit) => !ours.some((own) => same(own, edit)));
  if (theirs.some((a) => ours.some((b) => a.from < b.to && b.from < a.to))) return null;
  return ChangeSet.of(theirs, base.length).map(ChangeSet.of(ours, base.length), remoteFirst);
}

/**
 * A peer message that arrives after `merge3` already folded `remote` into `localBefore`.
 * `current` is that merged note plus whatever was typed since. `merge3` has applied every
 * remote-only hunk once and kept a single copy of an equal insertion. Applying `mergeTyped`
 * to `current` would insert the remote-only text again, because a pure insertion (`from === to`)
 * is not treated as already present. Reconcile against `localBefore`, then replay the typing
 * that happened after the merge. Null when those two edits cannot be separated.
 */
export function mergeLate(base: string, localBefore: string, current: string, remote: string, remoteFirst = true): ChangeSet | null {
  const typed = mergeTyped(base, localBefore, remote, remoteFirst);
  if (!typed) return null;
  const before = Text.of(localBefore.split("\n"));
  const peerText = typed.apply(before).toString();
  const mergedText = merge3(base, localBefore, remote).changes.apply(before).toString();
  // Nothing merge3 collapsed: the note already has the peer text that can be separated.
  if (peerText === mergedText) return ChangeSet.empty(current.length);
  if (current === mergedText) return ChangeSet.of(minimalChanges(current, peerText), current.length);
  // Typing since the timeout is later than the insertion merge3 collapsed.
  const subsequent = ChangeSet.of(minimalChanges(mergedText, current), mergedText.length);
  const restored = ChangeSet.of(minimalChanges(mergedText, peerText), mergedText.length);
  const mergedDoc = Text.of(mergedText.split("\n"));
  const finalText = subsequent.map(restored).apply(restored.apply(mergedDoc)).toString();
  return ChangeSet.of(minimalChanges(current, finalText), current.length);
}

/**
 * Path without its extension for the copy that keeps an outside version:
 * "Notes/Compost (conflicted copy 2026-12-08 0915)". No colons: Obsidian and other systems refuse them.
 */
export function conflictCopyStem(path: string, at: Date): string {
  const slash = path.lastIndexOf("/"), dot = path.lastIndexOf(".");
  const stem = dot > slash ? path.slice(0, dot) : path;
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}${two(at.getMinutes())}`;
  return `${stem} (conflicted copy ${stamp})`;
}
