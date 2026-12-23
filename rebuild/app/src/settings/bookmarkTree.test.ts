import { expect, test } from "vitest";
import { applyTreeOp, type BookmarkRef, type BookmarkTreeOp, type Item, walkBookmarks } from "./bookmarkTree";
import { applyBookmarkOps } from "./obsidian";
import { bookmarkDrop } from "../shell/bookmarksView";

const file = (path: string, ctime = 1, more: Item = {}): Item => ({ type: "file", ctime, path, ...more });
const group = (title: string, ctime: number, items: unknown[]): Item => ({ type: "group", ctime, title, items });
const LIST = [file("A.md"), group("Work", 2, [file("B.md", 3), file("C.md", 4, { subpath: "#Tasks" }), group("Deep", 5, [file("D.md", 6)])]), { type: "search", ctime: 7, query: "tag:#x" }];

/** The list as nested names: what is where. */
const shape = (items: readonly unknown[]): unknown[] =>
  items.map((it) => { const i = it as Item; return Array.isArray(i.items) ? { [String(i.title)]: shape(i.items) } : `${i.title ?? i.path ?? i.query ?? JSON.stringify(i)}${i.subpath ?? ""}`; });
function refOf(items: readonly unknown[], name: string, at = 0): BookmarkRef {
  const found: BookmarkRef[] = [];
  walkBookmarks(items, (item, ref) => { if ([item.title, item.path, item.query].includes(name)) found.push(ref); });
  return found[at];
}

test("an entry moves within a group, into one, out of one, and to an end", () => {
  const place = (name: string, into: string | null, before: string | null) =>
    shape(applyTreeOp(LIST, { op: "place", item: refOf(LIST, name), into: into ? refOf(LIST, into) : null, before: before ? refOf(LIST, before) : null }));
  expect(place("C.md", "Work", "B.md")).toEqual(["A.md", { Work: ["C.md#Tasks", "B.md", { Deep: ["D.md"] }] }, "tag:#x"]);
  expect(place("A.md", "Deep", null)).toEqual([{ Work: ["B.md", "C.md#Tasks", { Deep: ["D.md", "A.md"] }] }, "tag:#x"]);
  expect(place("D.md", null, "A.md")).toEqual(["D.md", "A.md", { Work: ["B.md", "C.md#Tasks", { Deep: [] }] }, "tag:#x"]);
  expect(place("Work", null, null)).toEqual(["A.md", "tag:#x", { Work: ["B.md", "C.md#Tasks", { Deep: ["D.md"] }] }]);
  // Before itself, and a group into itself or a group inside it, change nothing.
  expect(place("A.md", null, "A.md")).toEqual(shape(LIST));
  expect(place("Work", "Work", null)).toEqual(shape(LIST));
  expect(place("Work", "Deep", "D.md")).toEqual(shape(LIST));
});

test("rename, remove and add touch one entry and keep what they do not know", () => {
  const odd = [null, "text", { type: "plugin-thing", ctime: 9, data: { deep: [1] } }, ...LIST];
  const titled = applyTreeOp(odd, { op: "title", item: refOf(odd, "B.md"), title: " Bee " });
  expect(shape(titled.slice(3))).toEqual(["A.md", { Work: ["Bee", "C.md#Tasks", { Deep: ["D.md"] }] }, "tag:#x"]);
  expect(titled.slice(0, 3)).toEqual(odd.slice(0, 3));
  expect(applyTreeOp(titled, { op: "title", item: refOf(titled, "Bee"), title: "" })).toEqual(odd);
  expect(applyTreeOp(odd, { op: "title", item: refOf(odd, "Work"), title: "" })).toBe(odd);
  expect(shape(applyTreeOp(LIST, { op: "drop", item: refOf(LIST, "Deep") }))).toEqual(["A.md", { Work: ["B.md", "C.md#Tasks"] }, "tag:#x"]);
  const add = (item: Item, into: string | null = null): BookmarkTreeOp => ({ op: "insert", item, into: into ? refOf(odd, into) : null });
  expect(shape(applyTreeOp(odd, add(file("C.md", 8, { subpath: "#Plan" }), "Work")).slice(3))).toEqual(["A.md", { Work: ["B.md", "C.md#Tasks", { Deep: ["D.md"] }, "C.md#Plan"] }, "tag:#x"]);
  expect(applyTreeOp(odd, add(file("X.md")))).toHaveLength(odd.length + 1);
  // The same heading or search is one bookmark, whatever it is called.
  expect(applyTreeOp(odd, add(file("C.md", 8, { subpath: "#Tasks", title: "again" })))).toBe(odd);
  expect(applyTreeOp(odd, add({ type: "search", ctime: 8, query: "tag:#x" }))).toBe(odd);
});

test("of two entries that say the same, the one meant is changed", () => {
  const twice = [file("A.md"), group("G", 2, [file("A.md")])];
  expect(shape(applyTreeOp(twice, { op: "drop", item: refOf(twice, "A.md", 1) }))).toEqual(["A.md", { G: [] }]);
  expect(shape(applyTreeOp(twice, { op: "drop", item: refOf(twice, "A.md", 0) }))).toEqual([{ G: ["A.md"] }]);
});

test("an edit replayed on a file that changed meanwhile does nothing it cannot do, and nothing twice", () => {
  const ops: BookmarkTreeOp[] = [
    { op: "title", item: refOf(LIST, "B.md"), title: "Bee" },
    { op: "place", item: refOf(LIST, "A.md"), into: refOf(LIST, "Work"), before: null },
    { op: "insert", item: group("New", 20, []), into: null },
  ];
  const once = applyBookmarkOps(LIST, ops);
  expect(applyBookmarkOps(once, ops)).toEqual(once);
  const gone = [file("Z.md", 30)];
  expect(shape(applyBookmarkOps(gone, ops))).toEqual(["Z.md", { New: [] }]);
  // The group it should go into went: the entry stays where it is.
  const noGroup = [LIST[0], LIST[2]];
  expect(applyBookmarkOps(noGroup, [ops[1]])).toEqual(noGroup);
});

test("where a drop on a row goes", () => {
  const node = (name: string, children?: unknown[]) => ({ ref: { sig: name, nth: 0 }, kind: children ? "group" : "file", label: name, name, children }) as never;
  const child = node("child"), g = node("g", [child]), a = node("a"), top = [a, g];
  const row = (n: never, at: number, parent: never | null = null, siblings: never[] = top) => ({ node: n, at, parent, siblings }) as never;
  const drop = (r: never, part: number, open = true) => { const d = bookmarkDrop(r, part, open); return [d.into?.sig ?? null, d.before?.sig ?? null]; };
  expect(drop(row(a, 0), 0.2)).toEqual([null, "a"]);
  expect(drop(row(a, 0), 0.8)).toEqual([null, "g"]);
  expect(drop(row(g, 1), 0.1)).toEqual([null, "g"]);
  expect(drop(row(g, 1), 0.5)).toEqual(["g", null]);
  expect(drop(row(g, 1), 0.9)).toEqual(["g", "child"]);
  expect(drop(row(g, 1), 0.9, false)).toEqual([null, null]);
  expect(drop(row(child, 0, g, [child]), 0.9)).toEqual(["g", null]);
});
