// What the quick switcher lists for a query. Kept free of the DOM so it can
// be tested on its own.

import type { NoteRef } from "../editor/host";
import { parentDir } from "../paths";
import { fuzzyMatch, fuzzyRank, isStrongMatch } from "./fuzzy";

export interface SwitcherItem {
  /** null for the "create a note with this name" row. */
  path: string | null;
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

/**
 * Empty query: only recent notes, never the open note. Otherwise fuzzy
 * matches, best first: names, then aliases, then folder and name together,
 * then names that match only by scattered letters. Like Obsidian, a row
 * offering to create the note appears only when nothing matches well
 * (Shift+Enter creates anyway).
 */
export function switcherItems(query: string, notes: NoteRef[], recent: string[], activePath: string | null, aliases: readonly { path: string; alias: string }[] = []): SwitcherItem[] {
  const q = query.trim();
  if (!q) {
    const byPath = new Map(notes.filter(n => n.path !== activePath).map(n => [n.path, n]));
    return recentNotes(byPath, recent).slice(0, MAX_RESULTS).map(n => ({ path: n.path, name: n.name, indices: [] }));
  }
  const strong: SwitcherItem[] = [], weak: SwitcherItem[] = [], seen = new Set<string>();
  const exact = (name: string) => name.toLowerCase() === q.toLowerCase();
  for (const { item, indices } of fuzzyRank(q, notes, (n) => n.name)) {
    const good = isStrongMatch(item.name, indices) || exact(item.name);
    if (good) seen.add(item.path);
    (good ? strong : weak).push({ path: item.path, name: item.name, indices });
  }
  // An exact alias goes first: it is that note's name to whoever typed it.
  const named: SwitcherItem[] = [];
  const known = new Set(aliases.length ? notes.map((n) => n.path) : []);
  for (const { item, indices } of fuzzyRank(q, aliases, (a) => a.alias)) {
    if (!known.has(item.path) || seen.has(item.path) || !isStrongMatch(item.alias, indices)) continue;
    seen.add(item.path);
    named.push({ path: item.path, name: item.alias, indices, alias: true });
  }
  if (named.length && exact(named[0].name) && !(strong.length && exact(strong[0].name))) strong.unshift(named.shift()!);
  strong.push(...named, ...pathMatches(q, notes, seen).map((m) => { seen.add(m.item.path!); return m.item; }));
  const out = [...strong, ...weak.filter((w) => !seen.has(w.path!))].slice(0, MAX_RESULTS);
  if (!strong.length) out.push({ path: null, name: q, indices: [] });
  return out;
}
