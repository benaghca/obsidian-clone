// The vault's bookmarks, in its bookmarks.json as Obsidian writes it:
// .obsidian/bookmarks.json in an Obsidian vault, so both apps show the same
// bookmarks, and .grove's otherwise (settings/store.ts picks). Files,
// headings, blocks, folders, searches, graphs, web pages and groups are
// listed (shell/bookmarksView.ts); an entry of another kind is kept as it is.
// A rename or move of a file carries every bookmark to it along.

import { isBlockTarget } from "./editor/headings";
import { listeners } from "./listeners";
import { fileName, noteName } from "./paths";
import { type BookmarkRef, countBookmarks, type Item, walkBookmarks } from "./settings/bookmarkTree";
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

export type BookmarkKind = "file" | "heading" | "block" | "folder" | "search" | "graph" | "url" | "group";

/** One row of the Bookmarks view. */
export interface BookmarkNode {
  ref: BookmarkRef;
  kind: BookmarkKind;
  /** Its title, or the name its target has. */
  label: string;
  /** Its own name, shown when it has no title. */
  name: string;
  /** A file's or folder's path; the "#…" of a heading or a block in it. */
  path?: string;
  subpath?: string;
  query?: string;
  url?: string;
  children?: BookmarkNode[];
  /** How many entries a group holds in the file, those not shown (a file that is gone, a kind Grove does not know) included. */
  holds?: number;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** What a bookmark is called without a title, as Obsidian names it, or null for a kind Grove does not know. */
function describe(item: Item): Omit<BookmarkNode, "ref" | "label"> | null {
  const path = text(item.path), subpath = text(item.subpath);
  switch (item.type) {
    case "file": {
      if (!path) return null;
      const kind = !subpath ? "file" : isBlockTarget(subpath) ? "block" : "heading";
      return { kind, name: noteName(path) + subpath, path, subpath: subpath || undefined };
    }
    case "folder": return path ? { kind: "folder", name: fileName(path), path } : null;
    case "search": return { kind: "search", name: text(item.query), query: text(item.query) };
    case "graph": return { kind: "graph", name: "Graph" };
    case "url": return { kind: "url", name: text(item.url), url: text(item.url) };
    case "group": return { kind: "group", name: "Untitled group", children: [] };
    default: return null;
  }
}

export class Bookmarks {
  private paths: string[] = [];
  private changes = listeners();
  /** Called after bookmarks are added, removed, moved or loaded. */
  readonly onChange = this.changes.on;

  constructor(private ws: Workspace) {
    ws.onMove((swap) => {
      const ops: BookmarkOp[] = [];
      // Headings and blocks too: a note may be bookmarked only by one of them.
      const paths = new Set<string>();
      walkBookmarks(settings.bookmarks, (item) => { if (item.type === "file" || item.type === "folder") paths.add(text(item.path)); });
      for (const from of paths) {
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

  /** The bookmarks as the view shows them. One whose file is gone is left out, and kept in the file, as in Obsidian. */
  tree(): BookmarkNode[] {
    const top: BookmarkNode[] = [];
    const groups = new Map<Item, BookmarkNode>();
    walkBookmarks(settings.bookmarks, (item, ref, parent) => {
      const about = describe(item);
      if (!about || (about.path && !this.ws.vault.entry(about.path))) return;
      const siblings = parent ? groups.get(parent)?.children : top;
      if (!siblings) return;
      const node: BookmarkNode = { ...about, ref, label: text(item.title) || about.name };
      siblings.push(node);
      if (item.type !== "group") return;
      node.holds = countBookmarks(item);
      groups.set(item, node);
    });
    return top;
  }

  /** False when the list had changed so that nothing could be done. */
  edit(op: BookmarkOp): boolean {
    const was = settings.bookmarks;
    settings.editBookmarks([op]);
    return settings.bookmarks !== was;
  }

  /** Bookmark a heading or a search, or make a group, at the end of `into`. */
  add(item: Item, into: BookmarkRef | null = null) {
    // When it was made is what tells a group from the others (bookmarkTree.ts): no two have the same.
    const taken = new Set<unknown>();
    walkBookmarks(settings.bookmarks, (it) => taken.add(it.ctime));
    let ctime = Date.now();
    while (taken.has(ctime)) ctime++;
    // The time first, as Obsidian writes it.
    const { type, ...rest } = item;
    this.edit({ op: "insert", item: { type, ctime, ...rest }, into });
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
