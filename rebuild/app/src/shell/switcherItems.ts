// What the quick switcher lists for a query. Kept free of the DOM so it can
// be tested on its own.

import type { NoteRef } from "../editor/host";
import { parentDir } from "../paths";
import { fuzzyMatch, fuzzyRank, isStrongMatch } from "./fuzzy";

export interface SwitcherItem {
  /** null for the "create a note with this name" row, and for a note only linked to so far (`missing`). */
  path: string | null;
  /** Notes link to this name and no file has it: choosing it makes the note. */
  missing?: boolean;
  name: string;
  indices: number[];
  /** Matched letters in the folder, when the query named it ("meetings launch", "Notes/Edges"). */
  folderIndices?: number[];
  /** `name` is one of the note's aliases. */
  alias?: boolean;
}

const MAX_RESULTS = 50;

/** Take recents once in their given order, leaving the other candidates in the map. */
export function recentNotes(notes: Map<string, NoteRef>, recent: string[]): NoteRef[] {
  return recent.flatMap(path => {
    const note = notes.get(path);
    notes.delete(path);
    return note ? [note] : [];
  });
}

/**
 * Notes whose folder and name together match: "meetings launch", "daily 12-22", "Notes/Edges". The
 * match has to be a strong one and reach the name, unless the query has a slash ("Daily/" lists the
 * folder), so naming a new note after a folder doesn't bring up everything in it.
 */
function pathMatches(q: string, notes: readonly NoteRef[], seen: ReadonlySet<string>): { item: SwitcherItem; score: number }[] {
  const out: { item: SwitcherItem; score: number }[] = [];
  for (const note of notes) {
    const folder = parentDir(note.path);
    if (!folder || seen.has(note.path)) continue;
    const text = `${folder}/${note.name}`;
    const m = fuzzyMatch(q, text);
    if (!m || !isStrongMatch(text, m.indices)) continue;
    const start = folder.length + 1;
    const indices = m.indices.filter((i) => i >= start).map((i) => i - start);
    if (!indices.length && !q.includes("/")) continue;
    out.push({ item: { path: note.path, name: note.name, indices, folderIndices: m.indices.filter((i) => i < folder.length) }, score: m.score });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** The words of a query, each in the folder or the name at the start of a word, in any order: "budget q4" for "Q4/Budget". */
function wordMatches(q: string, notes: readonly NoteRef[], seen: ReadonlySet<string>): SwitcherItem[] {
  const words = [...new Set(q.toLowerCase().split(/\s+/))];
  if (words.length < 2) return [];
  const starts = words.map((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "iu"));
  const out: SwitcherItem[] = [];
  for (const note of notes) {
    if (seen.has(note.path)) continue;
    const folder = parentDir(note.path), indices = new Set<number>(), folderIndices = new Set<number>();
    const all = starts.every((word) => {
      const m = word.exec(note.name) ?? word.exec(folder);
      const into = m?.input === note.name ? indices : folderIndices;
      for (let i = 0; m && i < m[0].length; i++) into.add(m.index + i);
      return !!m;
    });
    if (all && indices.size) out.push({ path: note.path, name: note.name, indices: [...indices].sort((a, b) => a - b), folderIndices: [...folderIndices].sort((a, b) => a - b) });
  }
  return out.sort((a, b) => a.name.length - b.name.length);
}

/**
 * Empty query: only recent notes, never the open note. Otherwise fuzzy
 * matches, best first: names, then aliases, then folder and name together,
 * then the query's words in any order, then `missing` notes (linked to, not
 * made yet), then names that match only by scattered letters. Like Obsidian,
 * a row offering to create the note appears only when nothing matches well
 * (Shift+Enter creates anyway).
 */
export function switcherItems(query: string, notes: NoteRef[], recent: string[], activePath: string | null, aliases: readonly { path: string; alias: string }[] = [], missing: readonly string[] = []): SwitcherItem[] {
  const q = query.trim();
  if (!q) {
    const byPath = new Map(notes.filter(n => n.path !== activePath).map(n => [n.path, n]));
    return recentNotes(byPath, recent).slice(0, MAX_RESULTS).map(n => ({ path: n.path, name: n.name, indices: [] }));
  }
  const strong: SwitcherItem[] = [], weak: SwitcherItem[] = [], seen = new Set<string>();
  const exact = (name: string) => name.toLowerCase() === q.toLowerCase();
  const known = new Set(aliases.length ? notes.map((n) => n.path) : []);
  const byAlias = aliases.length ? fuzzyRank(q, aliases, (a) => a.alias).filter(({ item }) => known.has(item.path)) : [];
  // A name typed whole goes first, then an alias typed whole: it is that note's name to whoever
  // typed it, also when the note's own name matches in part. Both come before every partial match.
  const whole = new Set(notes.filter((n) => exact(n.name)).map((n) => n.path)), called: SwitcherItem[] = [];
  for (const { item, indices } of byAlias) {
    if (!exact(item.alias) || whole.has(item.path) || seen.has(item.path)) continue;
    seen.add(item.path);
    called.push({ path: item.path, name: item.alias, indices, alias: true });
  }
  for (const { item, indices } of fuzzyRank(q, notes, (n) => n.name)) {
    if (seen.has(item.path)) continue;
    const good = isStrongMatch(item.name, indices) || exact(item.name);
    if (good) seen.add(item.path);
    (good ? strong : weak).push({ path: item.path, name: item.name, indices });
  }
  const named: SwitcherItem[] = [];
  for (const { item, indices } of byAlias) {
    if (seen.has(item.path) || !isStrongMatch(item.alias, indices)) continue;
    seen.add(item.path);
    named.push({ path: item.path, name: item.alias, indices, alias: true });
  }
  strong.push(...named, ...pathMatches(q, notes, seen).map((m) => { seen.add(m.item.path!); return m.item; }));
  strong.push(...wordMatches(q, notes, seen).map((item) => { seen.add(item.path!); return item; }));
  for (const { item, indices } of fuzzyRank(q, missing, (name) => name)) {
    if (isStrongMatch(item, indices) || exact(item)) strong.push({ path: null, name: item, indices, missing: true });
  }
  const first = strong.filter((i) => whole.has(i.path!)), rest = strong.filter((i) => !whole.has(i.path!));
  const out = [...first, ...called, ...rest, ...weak.filter((w) => !seen.has(w.path!))].slice(0, MAX_RESULTS);
  if (!strong.length && !called.length) out.push({ path: null, name: q, indices: [] });
  return out;
}
