// Every note's properties across the vault, for the All properties view,
// the Properties block's suggestions and search's [property] terms. Built
// the first time one of them asks, from the backend's `properties`
// command (parsed properties and their frontmatter lines, never a note's body), and kept per
// note while its modified time stays the same: after a save, or a
// vault-changed from outside (both mark the file modified), only that note
// is read again. Notes open in an editor are read from it, so unsaved
// edits count. Excluded files (Settings → Files and links) are left out.

import { api, type NoteProperties } from "../api";
import { fixedType, type PropertyType, readFrontmatter, STORED_TYPES } from "../editor/frontmatter";
import type { PropertyHost } from "../editor/host";
import { compareNames, noteName } from "../paths";
import { settings } from "../settings/store";
import { kept, perWorkspace } from "../memo";
import type { Workspace } from "../workspace";
import { vaultTags } from "./vaultTags";

export type { NoteProperties } from "../api";

export interface PropertyName {
  key: string;
  /** Its type: the one chosen for it, else `inferred`. */
  type: PropertyType;
  /** The type most of its values have. */
  inferred: PropertyType;
  /** How many notes have it. */
  count: number;
}

const BY_STORED = Object.fromEntries(Object.entries(STORED_TYPES).map(([type, stored]) => [stored, type as PropertyType]));

/** The type chosen for a property name in this vault (types.json), or null: automatic, from its value. */
const chosenType = (key: string): PropertyType | null => fixedType(key) ?? BY_STORED[settings.propertyTypes[key]] ?? null;

/**
 * Counts the Bases cell writes this window has landed. A note's properties are read at a count (`readAt`),
 * so whether a write landed before or after a row was read is known, which its values can't tell
 * (S1208 RY integration review int6).
 */
let landings = 0;
export const landingCount = () => landings;
export const countLanding = () => ++landings;

/** The workspace's properties index (one for every view that needs it). */
export const propertyIndex = perWorkspace((ws: Workspace) => {
  const cache = new Map<string, { mtime: number; entry: NoteProperties | null; at: number }>();
  /** For each result of `notes`: the landing count each note's properties were read at. */
  const counts = new WeakMap<ReadonlyMap<string, NoteProperties>, Map<string, number>>();
  let reading: Promise<Map<string, NoteProperties>> | null = null;

  async function read(): Promise<Map<string, NoteProperties>> {
    const notes = ws.vault.includedNotes();
    const mtimes = new Map(ws.vault.files.map((f) => [f.path, f.mtime_ms]));
    const stale = notes.map((n) => n.path).filter((p) => !ws.editors.isLoaded(p) && cache.get(p)?.mtime !== mtimes.get(p));
    if (stale.length) {
      // Most of the vault (the first read): ask for everything in one go. A write landing meanwhile may be missed.
      const at = landings;
      const blocks = await api.properties(stale.length > notes.length / 2 ? undefined : stale);
      for (const path of stale) {
        cache.set(path, { mtime: mtimes.get(path) ?? 0, entry: blocks[path] ?? null, at });
      }
    }
    const known = new Set(notes.map((n) => n.path));
    for (const path of cache.keys()) if (!known.has(path)) cache.delete(path);
    const out = new Map<string, NoteProperties>(), readAt = new Map<string, number>();
    for (const { path } of notes) {
      const doc = ws.editors.isLoaded(path) ? ws.editors.doc(path) : undefined;
      const fm = doc && readFrontmatter(doc);
      const entry = doc ? fm?.props && { props: fm.props, lines: fm.lines } : cache.get(path)?.entry;
      if (entry) out.set(path, entry);
      readAt.set(path, doc ? landings : cache.get(path)?.at ?? landings);
    }
    counts.set(out, readAt);
    return out;
  }

  /** Every note's properties (one read at a time; a call meanwhile shares it). */
  function notes(): Promise<Map<string, NoteProperties>> {
    reading ??= read().finally(() => (reading = null));
    return reading;
  }

  /** The landing count (landingCount) at which `path`'s properties in `read`, a result of `notes`, were read. */
  const readAt = (read: ReadonlyMap<string, NoteProperties>, path: string) => counts.get(read)?.get(path) ?? landings;

  /** Property names in the vault with how many notes have each, and its type (chosen, else the most common). */
  async function names(): Promise<PropertyName[]> {
    const found = new Map<string, { count: number; types: Map<PropertyType, number> }>();
    for (const { props } of (await notes()).values()) {
      for (const p of props) {
        const n = kept(found, p.key, () => ({ count: 0, types: new Map<PropertyType, number>() }));
        n.count++;
        if (p.type !== "unknown") n.types.set(p.type, (n.types.get(p.type) ?? 0) + 1);
      }
    }
    return [...found].map(([key, n]) => {
      const inferred = [...n.types].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "text";
      return { key, count: n.count, type: chosenType(key) ?? inferred, inferred };
    });
  }

  /** The values a property name has across the vault, sorted (for tags: every tag in the vault). */
  async function values(key: string): Promise<string[]> {
    if (key.toLowerCase() === "tags") {
      const byNote = await vaultTags(ws).read().catch(() => new Map<string, string[]>());
      return dedupe([...byNote.values()].flat());
    }
    const out: string[] = [];
    for (const { props } of (await notes()).values()) {
      for (const p of props) {
        if (p.key !== key || p.type === "unknown") continue;
        if (Array.isArray(p.value)) out.push(...p.value);
        else if (typeof p.value === "string" && p.value) out.push(p.value);
      }
    }
    return dedupe(out);
  }

  /** Every note's frontmatter aliases that a link can show ([[ suggestions, the quick switcher). */
  async function aliases(): Promise<{ path: string; name: string; alias: string }[]> {
    const out: { path: string; name: string; alias: string }[] = [];
    for (const [path, note] of await index.notes()) {
      for (const prop of note.props) {
        if (prop.type !== "aliases" && prop.key !== "aliases") continue;
        const values = Array.isArray(prop.value) ? prop.value : typeof prop.value === "string" ? [prop.value] : [];
        for (const alias of values) {
          const text = alias.trim();
          if (text && !/[\n|\]]/.test(text)) out.push({ path, name: noteName(path), alias: text });
        }
      }
    }
    return out;
  }

  /** What the Properties block asks of the vault. */
  const host: PropertyHost = {
    typeOf: chosenType,
    setType: (key, type) => settings.setPropertyType(key, type && STORED_TYPES[type]),
    names: async () => (await names()).sort((a, b) => b.count - a.count || compareNames(a.key, b.key)),
    values,
  };

  const index = { notes, readAt, names, values, aliases, host };
  return index;
});


/** Case-insensitively unique (the first spelling kept), sorted by name. */
function dedupe(list: string[]): string[] {
  const seen = new Map<string, string>();
  for (const v of list) if (!seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  return [...seen.values()].sort(compareNames);
}
