// In a vault with an .obsidian folder, the settings Obsidian also has live in
// Obsidian's own files, so the two apps (and Obsidian Sync) always agree:
// Grove reads them from .obsidian every time the vault opens, and a change
// made in Grove is merged into that file, key by key, in Obsidian's format.
// Everything else in the file is kept as it was (keys Grove doesn't know,
// their order, Obsidian's two-space layout), and a file Grove didn't change is
// never written. Grove's own settings (web embeds, math shortcuts, the
// calendar's week start, zoom, the local graph, file-recovery timing) stay in
// .grove. Free of the DOM so it can be tested on its own.

import { CORE_PLUGINS, type FileName } from "./schema";

/** One of Grove's settings files that Obsidian has too (bookmarks.json, hotkeys.json and types.json included). */
export type SharedFile = Exclude<FileName, "file-recovery.json"> | "hotkeys.json" | "types.json" | "bookmarks.json";

/** The .obsidian files Grove reads and writes back (the backend's allowlist, fsutil::OBSIDIAN_FILES). */
export const OBSIDIAN_FILES: readonly SharedFile[] = [
  "app.json",
  "appearance.json",
  "backlink.json",
  "bookmarks.json",
  "canvas.json",
  "core-plugins.json",
  "daily-notes.json",
  "graph.json",
  "hotkeys.json",
  "note-composer.json",
  "templates.json",
  "types.json",
];

/** The backend's error for an obsidian/ name in a vault without an .obsidian folder. */
export const NO_OBSIDIAN = "no-obsidian-folder";

export const isSharedFile = (file: string): file is SharedFile => (OBSIDIAN_FILES as readonly string[]).includes(file);

/** Keys of a shared file that are Grove's own: they stay in .grove. */
const GROVE_ONLY: Partial<Record<SharedFile, readonly string[]>> = {
  "app.json": ["webEmbeds", "mathShortcuts"],
  "appearance.json": ["zoomLevel"],
  "daily-notes.json": ["weekStart"],
  // Obsidian keeps each local graph's settings in its workspace, not in graph.json.
  "graph.json": ["local"],
};

/** Grove's key → Obsidian's, where the two spell it differently. */
const RENAMED: Partial<Record<SharedFile, Record<string, string>>> = {
  "app.json": { autoConvertHTML: "autoConvertHtml" },
};

/** Grove's value → Obsidian's, where they differ. */
const THEMES: Record<string, string> = { dark: "obsidian", light: "moonstone", system: "system" };

/** True when `key` of `file` is Obsidian's setting (stored in .obsidian in an Obsidian vault). */
export function isSharedKey(file: string, key: string): boolean {
  return isSharedFile(file) && !(GROVE_ONLY[file] ?? []).includes(key);
}

/** The keys of `spec` that stay in .grove for an Obsidian vault. */
export function groveOnly<S extends Record<string, unknown>>(file: FileName, spec: S): S {
  if (!isSharedFile(file)) return spec;
  return Object.fromEntries(Object.entries(spec).filter(([key]) => !isSharedKey(file, key))) as S;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const obsidianKey = (file: SharedFile, key: string) => RENAMED[file]?.[key] ?? key;

/**
 * An Obsidian file's settings in Grove's names, ready for schema.sanitize:
 * only the keys Grove shares, Obsidian's values turned into Grove's. Null
 * when the file is missing or isn't the shape Obsidian writes (the defaults
 * apply, and the file is left alone).
 */
export function readObsidian(file: SharedFile, parsed: unknown, groveKeys: readonly string[]): Record<string, unknown> | null {
  if (file === "core-plugins.json" && Array.isArray(parsed)) {
    // Obsidian's older form: the list of enabled plugins. Anything not listed is off.
    const on = new Set(parsed.filter((id) => typeof id === "string"));
    return Object.fromEntries(Object.keys(CORE_PLUGINS).map((id) => [id, on.has(id)]));
  }
  if (!isObj(parsed)) return null;
  if (file === "hotkeys.json" || file === "types.json" || file === "bookmarks.json") return parsed;
  const out: Record<string, unknown> = {};
  for (const key of groveKeys) {
    if (!isSharedKey(file, key)) continue;
    const from = obsidianKey(file, key);
    if (!(from in parsed)) continue;
    let value = parsed[from];
    if (file === "appearance.json" && key === "theme") value = Object.keys(THEMES).find((k) => THEMES[k] === value) ?? value;
    out[key] = value;
  }
  return out;
}

/** One change to the bookmarks list, replayed onto whatever the file holds when it is written. */
export type BookmarkOp =
  | { op: "add"; item: { type: "file" | "folder"; ctime: number; path: string } }
  | { op: "remove"; path: string }
  | { op: "move"; from: string; to: string };

/** What Grove changed in one shared file since it was last written. */
export interface Changes {
  /** Grove key → its new Grove value; undefined removes the entry (a hotkey or a property type put back). */
  values: Map<string, unknown>;
  bookmarks: BookmarkOp[];
}

export type Merged = { text: string; changed: boolean } | { error: string };

/** One entry of Obsidian's bookmarks list: a file, folder, group (with `items`), search, heading, … */
type Item = Record<string, unknown>;

/** Apply bookmark changes to Obsidian's items list, groups included. */
export function applyBookmarkOps(items: unknown[], ops: readonly BookmarkOp[]): unknown[] {
  let list = items;
  const plain = (item: Item, path: string) => (item.type === "file" || item.type === "folder") && item.path === path && !item.subpath;
  const walk = (all: unknown[], fn: (item: Item) => Item | null): unknown[] =>
    all.flatMap((raw) => {
      if (!isObj(raw)) return [raw];
      const item = fn(raw);
      if (!item) return [];
      return [Array.isArray(item.items) ? { ...item, items: walk(item.items, fn) } : item];
    });
  for (const change of ops) {
    if (change.op === "add") {
      let found = false;
      walk(list, (item) => {
        if (plain(item, change.item.path)) found = true;
        return item;
      });
      if (!found) list = [...list, { ...change.item }];
    } else if (change.op === "remove") {
      list = walk(list, (item) => (plain(item, change.path) ? null : item));
    } else {
      // Exact paths: a folder's move is one op per bookmark inside it (bookmarks.ts).
      const { from, to } = change;
      list = walk(list, (item) => ((item.type === "file" || item.type === "folder") && item.path === from ? { ...item, path: to } : item));
    }
  }
  return list;
}

/**
 * Merge Grove's changes into the text of an Obsidian settings file, as it is
 * on disk now. Only the changed keys are touched; the rest of the file keeps
 * its keys and their order. Written the way Obsidian writes it (two-space
 * JSON), keeping whether it ended in a newline. `changed` is false when the
 * result is the same text, so nothing needs writing. A file that isn't the
 * shape Obsidian writes is an error, and nothing is written.
 */
export function mergeObsidian(file: SharedFile, base: string | null, changes: Changes): Merged {
  let data: unknown = {};
  if (base !== null && base.trim()) {
    try {
      data = JSON.parse(base);
    } catch {
      return { error: `.obsidian/${file} isn't valid JSON` };
    }
  }
  const original = data;
  const list = file === "core-plugins.json" && Array.isArray(data);
  if (!list && !isObj(data)) return { error: `.obsidian/${file} isn't a settings object` };
  if (list) {
    const ids = (data as unknown[]).slice();
    for (const [id, on] of changes.values) {
      const at = ids.indexOf(id);
      if (on === true && at < 0) ids.push(id);
      if (on === false && at >= 0) ids.splice(at, 1);
    }
    data = ids;
  } else {
    const obj = { ...(data as Record<string, unknown>) };
    if (file === "types.json") {
      const types = isObj(obj.types) ? { ...obj.types } : {};
      for (const [name, type] of changes.values) {
        if (type === undefined) delete types[name];
        else types[name] = type;
      }
      obj.types = types;
    } else if (file === "bookmarks.json") {
      obj.items = applyBookmarkOps(Array.isArray(obj.items) ? obj.items : [], changes.bookmarks);
    } else {
      for (const [key, value] of changes.values) {
        const to = obsidianKey(file, key);
        if (value === undefined) delete obj[to];
        else obj[to] = file === "appearance.json" && key === "theme" ? (THEMES[value as string] ?? value) : structuredClone(value);
      }
    }
    data = obj;
  }
  // The same settings as before (a value set to what the file already says): leave its bytes alone.
  if (base !== null && JSON.stringify(data) === JSON.stringify(original)) return { text: base, changed: false };
  if (base === null && JSON.stringify(data) === "{}") return { text: "", changed: false };
  const text = JSON.stringify(data, null, 2) + (base?.endsWith("\n") ? "\n" : "");
  return { text, changed: text !== base };
}
