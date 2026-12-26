// Obsidian's bookmarks list as a tree: groups hold files, headings, folders,
// searches, graphs and web pages, and other groups. The Bookmarks view
// (shell/bookmarksView.ts) names one entry with a `BookmarkRef`, and its changes
// are replayed onto whatever bookmarks.json holds when they are written, so an
// entry another window or Obsidian took away meanwhile is simply not changed.
// An edit that can't tell which of two alike entries was meant, or would take
// away more than was on screen when it was asked for, changes nothing either.
// Free of the DOM and of I/O.

import { fingerprint } from "../fingerprint";

export type Item = Record<string, unknown>;

/** One entry, told from every other. */
export interface BookmarkRef {
  /** Everything it says but a group's contents. */
  sig: string;
  /** A fingerprint of what a group holds. */
  holds: string;
  /**
   * "" for the only one of its kind (`kindOf`): it is found wherever it is by then. For one of several, a
   * fingerprint of the whole list, and its place among them. No less will do: after a move among its siblings,
   * or once two groups like its own changed places, the one that is now where it was is another.
   */
  whole: string;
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
/** What a group holds, or null when nothing can go in: another kind of entry, or a list Grove can't read. A missing list is an empty one. */
const roomIn = (item: Item): unknown[] | null => (item.type !== "group" ? null : item.items == null ? [] : childrenOf(item));

export const isTreeOp = (op: { op: string }): op is BookmarkTreeOp => ["insert", "place", "title", "drop"].includes(op.op);

const signature = (item: Item) => JSON.stringify(Object.keys(item).filter((k) => k !== "items").sort().map((k) => [k, item[k]]));

const holdsOf = (item: Item) => (item.items == null ? "" : fingerprint(JSON.stringify(item.items)));

/** What an entry is, whatever it is called now: two that differ in their title alone may each have been the other. */
const kindOf = (item: Item) => signature({ ...item, title: null });

/** Every entry, groups included, in the list's order, with its ref. */
export function walkBookmarks(items: readonly unknown[], visit: (item: Item, ref: BookmarkRef, parent: Item | null) => void) {
  const found: { item: Item; kind: string; nth: number; parent: Item | null }[] = [];
  const counts = new Map<string, number>();
  const walk = (list: readonly unknown[], parent: Item | null) => {
    for (const item of list) {
      if (!isItem(item)) continue;
      const kind = kindOf(item), nth = counts.get(kind) ?? 0;
      counts.set(kind, nth + 1);
      found.push({ item, kind, nth, parent });
      walk(childrenOf(item) ?? [], item);
    }
  };
  walk(items, null);
  let all: string | null = null;
  for (const { item, kind, nth, parent } of found) {
    const whole = counts.get(kind) === 1 ? "" : (all ??= fingerprint(JSON.stringify(items)));
    visit(item, { sig: signature(item), holds: holdsOf(item), whole, nth }, parent);
  }
}

/**
 * What makes two entries the same bookmark for an insert. A group is when it was made. Anything else is the
 * path, heading, search or address it names, whatever it is titled and whenever the file was created. A
 * placement does not use this: it keeps every field but the title, creation time included.
 */
const same = (a: Item, b: Item) =>
  a.type === b.type && (a.type === "group" ? a.ctime != null && a.ctime === b.ctime : (["path", "subpath", "query", "url"] as const).every((k) => (a[k] ?? "") === (b[k] ?? "")));

/** Fields of a ref's signature, as `signature` writes them. */
function itemFromSignature(sig: string): Item | null {
  try {
    const fields = JSON.parse(sig) as unknown;
    if (!Array.isArray(fields)) return null;
    const item: Item = {};
    for (const field of fields) if (Array.isArray(field) && typeof field[0] === "string") item[field[0]] = field[1];
    return item;
  } catch {
    return null;
  }
}

/**
 * The entry `ref` names, or null when it is gone or can't be told from another.
 * `loose` is for a placement: the entry being moved, the group it goes into, and the entry it goes before.
 * A title rewrites the signature. When the entry was the only one of its kind, it is found by every field
 * but that title, creation time included, so a file added again is not this one. Two that still match are
 * left alone. A title keeps the strict signature, so a stale title does not replace a later one.
 */
function find(items: readonly unknown[], ref: BookmarkRef | null, loose = false): Item | null {
  if (!ref) return null;
  let found: Item | null = null;
  walkBookmarks(items, (item, own) => { if (own.sig === ref.sig && own.whole === ref.whole && own.nth === ref.nth) found = item; });
  if (found || !loose || ref.whole !== "") return found;
  const identity = itemFromSignature(ref.sig);
  if (!identity) return null;
  const matches: Item[] = [];
  walkBookmarks(items, (item) => { if (kindOf(item) === kindOf(identity)) matches.push(item); });
  return matches.length === 1 ? matches[0] : null;
}

/** How many entries a group holds, in groups inside it too. A list Grove can't read counts as one. */
export function countBookmarks(item: Item): number {
  const inner = childrenOf(item);
  return inner ? inner.reduce<number>((n, it) => n + 1 + (isItem(it) ? countBookmarks(it) : 0), 0) : item.items == null ? 0 : 1;
}

export function applyTreeOp(items: unknown[], op: BookmarkTreeOp): unknown[] {
  const placing = op.op === "place";
  const item = op.op === "insert" ? null : find(items, op.item, placing);
  if (op.op !== "insert" && !item) return items;
  const replace = (list: unknown[], fn: (item: Item) => Item | null): unknown[] =>
    list.flatMap((raw) => {
      if (!isItem(raw)) return [raw];
      const next = fn(raw);
      if (!next) return [];
      const inner = childrenOf(next);
      return [inner ? { ...next, items: replace(inner, fn) } : next];
    });
  // A group goes with what it held when that was asked, and nothing that came in since.
  if (op.op === "drop") return holdsOf(item!) === op.item.holds ? replace(items, (it) => (it === item ? null : it)) : items;
  if (op.op === "title") {
    const title = op.title.trim();
    if (!title && item!.type === "group") return items;
    return replace(items, (it) => {
      if (it !== item) return it;
      const { title: _old, ...rest } = it;
      return title ? { ...rest, title } : rest;
    });
  }
  const group = find(items, op.into, placing);
  const into = group && roomIn(group) ? group : null;
  // The group went meanwhile, or nothing can go in it: a new entry still goes in, at the end; one being moved stays where it is.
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
    before = find(items, op.before, placing);
    if (before === item) return items;
    // What it should go before is not there (any more): in another group it goes to the end, but one that is in this group already has its place.
    const list = into ? roomIn(into)! : items;
    if (op.before && !(before && list.includes(before))) {
      if (list.includes(item)) return items;
      before = null;
    }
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
      const inner = isItem(raw) ? (raw === into ? roomIn(raw) : childrenOf(raw)) : null;
      out.push(inner ? { ...(raw as Item), items: build(inner, raw as Item) } : raw);
    }
    if (!placed) out.push(moved);
    return out;
  };
  return build(items, null);
}
