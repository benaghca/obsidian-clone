// Bookmarked notes and folders, in the vault's bookmarks.json as Obsidian
// writes it: .obsidian/bookmarks.json in an Obsidian vault, so both apps show
// the same bookmarks, and .grove's otherwise (settings/store.ts picks).
// Grove lists the files and folders, those in groups included; groups,
// searches and heading bookmarks made in Obsidian are kept as they are. A
// rename or move carries its bookmark along.

import { listeners } from "./listeners";
import type { BookmarkOp } from "./settings/obsidian";
import { settings } from "./settings/store";
import { readStored } from "./storage";
import type { Workspace } from "./workspace";

/** Where Grove kept a vault's bookmarks before they went into the vault (the webview's storage). */
const legacyKey = (vaultPath: string) => `grove.bookmarks:${vaultPath}`;

/** The plain file and folder paths in Obsidian's bookmarks list, groups included, in order. */
export function bookmarkedPaths(items: readonly unknown[]): string[] {
  const out: string[] = [];
  const walk = (list: readonly unknown[]) => {
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as { type?: unknown; path?: unknown; subpath?: unknown; items?: unknown };
      if ((item.type === "file" || item.type === "folder") && typeof item.path === "string" && !item.subpath && !out.includes(item.path)) out.push(item.path);
      if (item.type === "group" && Array.isArray(item.items)) walk(item.items);
    }
  };
  walk(items);
  return out;
}

export class Bookmarks {
  private paths: string[] = [];
  private changes = listeners();
  /** Called after bookmarks are added, removed, moved or loaded. */
  readonly onChange = this.changes.on;

  constructor(private ws: Workspace) {
    ws.onMove((swap) => {
      const ops: BookmarkOp[] = [];
      for (const from of this.paths) {
        const to = swap(from);
        if (to !== from) ops.push({ op: "move", from, to });
      }
      settings.editBookmarks(ops);
    });
    settings.on((file) => {
      if (file === null || file === "bookmarks.json") this.refresh();
    });
  }

  /**
   * After the vault's settings are loaded: carry over bookmarks Grove kept in the webview's
   * storage. The old list is deleted only once the file on disk holds every one of them, so a
   * refused or interrupted save (or one only handed off to another window) loses nothing.
   */
  load() {
    const key = legacyKey(this.ws.vault.path);
    const saved = readStored(key, []);
    const legacy = Array.isArray(saved) ? saved.filter((p): p is string => typeof p === "string") : [];
    if (Array.isArray(saved) && saved.length) {
      const onDisk = new Set(bookmarkedPaths(settings.bookmarksOnDisk));
      const missing = legacy.filter((path) => !onDisk.has(path));
      const forget = () => {
        try {
          localStorage.removeItem(key);
        } catch {
          // storage disabled: nothing was there to carry over
        }
      };
      if (!missing.length) forget();
      else {
        const now = Date.now();
        settings.editBookmarks(missing.map((path) => ({ op: "add", item: { type: this.ws.vault.entry(path)?.is_dir ? "folder" : "file", ctime: now, path } })));
        void settings.whenSaved("bookmarks.json").then(forget);
      }
    }
    this.refresh();
  }

  private refresh() {
    this.paths = bookmarkedPaths(settings.bookmarks);
    this.changes.emit();
  }

  /** Bookmarked paths that still exist, in the file's order. */
  list(): string[] {
    const existing = new Set(this.ws.vault.files.map((f) => f.path));
    return this.paths.filter((p) => existing.has(p));
  }

  has(path: string | null): boolean {
    return !!path && this.paths.includes(path);
  }

  toggle(path: string) {
    settings.editBookmarks([
      this.has(path)
        ? { op: "remove", path }
        : { op: "add", item: { type: this.ws.vault.entry(path)?.is_dir ? "folder" : "file", ctime: Date.now(), path } },
    ]);
  }
}
