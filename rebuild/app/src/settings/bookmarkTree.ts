// Obsidian's bookmarks list as a tree: groups hold files, headings, folders,
// searches, graphs and web pages, and other groups. The Bookmarks view
// (shell/bookmarksView.ts) names one entry with a `BookmarkRef`, and its changes
// are replayed onto whatever bookmarks.json holds when they are written, so an
// entry another window or Obsidian took away meanwhile is simply not changed.
// Free of the DOM and of I/O.

export type Item = Record<string, unknown>;

/** One entry: everything it says but a group's contents, and which one it is among entries that say the same. */
export interface BookmarkRef {
  sig: string;
  nth: number;
}

export type BookmarkTreeOp =
  /** A new entry at the end of a group (`into`) or of the whole list. */
  | { op: "insert"; item: Item; into: BookmarkRef | null }
  /** Move an entry into a group (null: the top level), before one of its entries or (null) at its end. */
  | { op: "place"; item: BookmarkRef; into: BookmarkRef | null; before: BookmarkRef | null }
  /** Rename; an empty title goes back to the entry's own name. */
  | { op: "title"; item: BookmarkRef; title: string }
  | { op: "drop"; item: BookmarkRef };

const isItem = (v: unknown): v is Item => !!v && typeof v === "object" && !Array.isArray(v);
const childrenOf = (item: Item): unknown[] | null => (Array.isArray(item.items) ? item.items : null);

export const isTreeOp = (op: { op: string }): op is BookmarkTreeOp => ["insert", "place", "title", "drop"].includes(op.op);

const signature = (item: Item) => JSON.stringify(Object.keys(item).filter((k) => k !== "items").sort().map((k) => [k, item[k]]));

/** Every entry, groups included, in the list's order, with its ref. */
export function walkBookmarks(items: readonly unknown[], visit: (item: Item, ref: BookmarkRef, parent: Item | null) => void) {
  const seen = new Map<string, number>();
  const walk = (list: readonly unknown[], parent: Item | null) => {
    for (const item of list) {
      if (!isItem(item)) continue;
      const sig = signature(item);
      const nth = seen.get(sig) ?? 0;
      seen.set(sig, nth + 1);
      visit(item, { sig, nth }, parent);
      const inner = childrenOf(item);
      if (inner) walk(inner, item);
    }
  };
  walk(items, null);
}

function find(items: readonly unknown[], ref: BookmarkRef | null): Item | null {
  let found: Item | null = null;
  if (ref) walkBookmarks(items, (item, own) => { if (own.sig === ref.sig && own.nth <= ref.nth) found = item; });
  return found;
}

/** What makes two entries the same bookmark, whatever they are titled. */
const same = (a: Item, b: Item) => a.type !== "group" && (["type", "path", "subpath", "query", "url"] as const).every((k) => (a[k] ?? "") === (b[k] ?? ""));

export function applyTreeOp(items: unknown[], op: BookmarkTreeOp): unknown[] {
  const item = op.op === "insert" ? null : find(items, op.item);
  if (op.op !== "insert" && !item) return items;
  const replace = (list: unknown[], fn: (item: Item) => Item | null): unknown[] =>
    list.flatMap((raw) => {
      if (!isItem(raw)) return [raw];
      const next = fn(raw);
      if (!next) return [];
      const inner = childrenOf(next);
      return [inner ? { ...next, items: replace(inner, fn) } : next];
    });
  if (op.op === "drop") return replace(items, (it) => (it === item ? null : it));
  if (op.op === "title") {
    const title = op.title.trim();
    if (!title && item!.type === "group") return items;
    return replace(items, (it) => {
      if (it !== item) return it;
      const { title: _old, ...rest } = it;
      return title ? { ...rest, title } : rest;
    });
  }
  const into = find(items, op.into);
  // The group went meanwhile: a new entry still goes in, at the end; one being moved stays where it is.
  if (op.into && !into && op.op === "place") return items;
  let before: Item | null = null;
  let moved: Item;
  if (op.op === "insert") {
    let there = false;
    walkBookmarks(items, (it, ref) => { if (same(it, op.item) || ref.sig === signature(op.item)) there = true; });
    if (there) return items;
    moved = { ...op.item };
  } else {
    moved = item!;
    before = find(items, op.before);
    if (before === item) return items;
    let inside = into === item;
    walkBookmarks(childrenOf(item!) ?? [], (it) => { if (it === into) inside = true; });
    if (inside) return items;
  }
  const build = (list: unknown[], parent: Item | null): unknown[] => {
    const out: unknown[] = [];
    let placed = parent !== into;
    for (const raw of list) {
      if (item && raw === item) continue;
      if (!placed && before && raw === before) {
        out.push(moved);
        placed = true;
      }
      const inner = isItem(raw) ? childrenOf(raw) : null;
      out.push(inner ? { ...(raw as Item), items: build(inner, raw as Item) } : raw);
    }
    if (!placed) out.push(moved);
    return out;
  };
  return build(items, null);
}
