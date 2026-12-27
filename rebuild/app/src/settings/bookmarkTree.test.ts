import { expect, test } from "vitest";
import { applyTreeOp, type BookmarkRef, type BookmarkTreeOp, type Item, walkBookmarks } from "./bookmarkTree";
import { applyBookmarkOps } from "./obsidian";
import { bookmarkDrop, foldIds } from "../shell/bookmarksView";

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

test("a move or an insert into a group whose list is missing makes the list; into one that is not a list it takes nothing away (S1208 TG r1)", () => {
  const packed = group("Full", 5, [file("D.md", 6), { type: "plugin-thing", ctime: 9 }]);
  const target = (more: Item): Item => ({ type: "group", title: "Work", ctime: 2, ...more });
  const into = refOf([target({})], "Work");
  const move = (items: unknown[], name: string): BookmarkTreeOp => ({ op: "place", item: refOf(items, name), into, before: null });
  for (const bare of [target({}), target({ items: null })]) {
    const items = [file("A.md"), packed, bare];
    expect(applyTreeOp(items, move(items, "Full"))).toEqual([file("A.md"), { ...bare, items: [packed] }]);
    expect(applyTreeOp(items, move(items, "A.md"))).toEqual([packed, { ...bare, items: [file("A.md")] }]);
    expect(applyTreeOp(items, { op: "insert", item: file("N.md", 9), into })).toEqual([file("A.md"), packed, { ...bare, items: [file("N.md", 9)] }]);
  }
  for (const junk of ["text", 7, { 0: file("Z.md") }, true]) {
    const items = [file("A.md"), packed, target({ items: junk })];
    expect(applyTreeOp(items, move(items, "Full")), String(junk)).toBe(items);
    expect(applyTreeOp(items, move(items, "A.md")), String(junk)).toBe(items);
    // A new entry goes in at the end of the list, as when the group is gone.
    expect(applyTreeOp(items, { op: "insert", item: file("N.md", 9), into }), String(junk)).toEqual([...items, file("N.md", 9)]);
  }
});

test("a move replayed after its group lost its list, or became something else, loses nothing", () => {
  const seen = [file("A.md"), group("Work", 2, [file("B.md", 3)])];
  const op: BookmarkTreeOp = { op: "place", item: refOf(seen, "A.md"), into: refOf(seen, "Work"), before: refOf(seen, "B.md") };
  expect(applyTreeOp([file("A.md"), { type: "group", ctime: 2, title: "Work" }], op)).toEqual([group("Work", 2, [file("A.md")])]);
  for (const now of [{ type: "group", ctime: 2, title: "Work", items: "?" }, { type: "plugin-thing", ctime: 2, title: "Work", items: [] }]) {
    const disk = [file("A.md"), now];
    expect(applyTreeOp(disk, op)).toBe(disk);
  }
});

test("a group is removed only with what it held when that was asked", () => {
  const seen = [file("A.md"), group("Work", 2, [])];
  const op: BookmarkTreeOp = { op: "drop", item: refOf(seen, "Work") };
  expect(applyTreeOp(seen, op)).toEqual([file("A.md")]);
  for (const items of [[file("New.md", 9)], [{ type: "plugin-thing" }], "text"]) {
    const disk = [file("A.md"), { ...group("Work", 2, []), items }];
    expect(applyTreeOp(disk, op)).toBe(disk);
  }
  // One deeper down, and one entry put in for another.
  const deep = (inner: Item) => [group("Work", 2, [group("In", 3, [inner])])];
  const drop: BookmarkTreeOp = { op: "drop", item: refOf(deep(file("B.md", 4)), "Work") };
  expect(applyTreeOp(deep(file("B.md", 4)), drop)).toEqual([]);
  const other = deep(file("C.md", 4));
  expect(applyTreeOp(other, drop)).toBe(other);
  // A rename or a move of the group takes what came in along.
  const title = applyTreeOp([group("Work", 2, [file("New.md", 9)])], { op: "title", item: refOf(seen, "Work"), title: "Job" });
  expect(title).toEqual([{ type: "group", ctime: 2, items: [file("New.md", 9)], title: "Job" }]);
});

test("an edit of one of two entries that say the same is never replayed on the other", () => {
  const twice = [file("A.md"), group("G", 2, [file("A.md")])];
  const twin = (): Item[] => [group("G", 2, [file("A.md")]), group("G", 2, [file("B.md")])];
  for (const [items, ops] of [
    [twice, [{ op: "drop", item: refOf(twice, "A.md", 1) }]],
    [twice, [{ op: "drop", item: refOf(twice, "A.md", 0) }]],
    [twice, [{ op: "title", item: refOf(twice, "A.md", 0), title: "T" }]],
    [twice, [{ op: "title", item: refOf(twice, "A.md", 1), title: "T" }]],
    [twice, [{ op: "place", item: refOf(twice, "A.md", 1), into: null, before: null }]],
    [twice, [{ op: "place", item: refOf(twice, "A.md", 0), into: refOf(twice, "G"), before: null }]],
    [twin(), [{ op: "drop", item: refOf(twin(), "G", 1) }]],
    [twin(), [{ op: "place", item: refOf(twin(), "G", 0), into: null, before: null }]],
    [[file("A.md"), file("A.md")], [{ op: "drop", item: refOf([file("A.md"), file("A.md")], "A.md", 1) }]],
  ] as [Item[], BookmarkTreeOp[]][]) {
    const once = applyBookmarkOps(items, ops);
    expect(once, JSON.stringify(ops)).not.toEqual(items);
    expect(applyBookmarkOps(once, ops), JSON.stringify(ops)).toEqual(once);
  }
  // The list changed meanwhile: which one was meant can't be told for certain, so neither is changed.
  const inG: BookmarkTreeOp = { op: "drop", item: refOf(twice, "A.md", 1) };
  for (const disk of [[file("A.md"), group("G", 2, [])], [file("A.md"), file("A.md"), group("G", 2, [])], [file("A.md"), group("G", 2, [file("A.md"), file("A.md")])], [twice[1], twice[0]]]) {
    expect(applyTreeOp(disk, inG), JSON.stringify(disk)).toBe(disk);
  }
  // An entry there is one of is found wherever it was put.
  expect(applyTreeOp([group("H", 3, [file("A.md")])], { op: "title", item: refOf([file("A.md")], "A.md"), title: "T" })).toEqual([group("H", 3, [file("A.md", 1, { title: "T" })])]);
});

test("a move among alike siblings, replayed, moves no other (S1208 TG r2)", () => {
  const a = () => file("A.md"), b = file("B.md", 2), c = file("C.md", 3);
  const items = [a(), b, a(), c];
  const op: BookmarkTreeOp = { op: "place", item: refOf(items, "A.md", 0), into: null, before: null };
  const once = applyBookmarkOps(items, [op]);
  expect(shape(once)).toEqual(["B.md", "A.md", "C.md", "A.md"]);
  expect(applyBookmarkOps(once, [op])).toEqual(once);
  // The second one is moved when that is the one meant.
  expect(shape(applyTreeOp(items, { op: "place", item: refOf(items, "A.md", 1), into: null, before: refOf(items, "B.md") }))).toEqual(["A.md", "A.md", "B.md", "C.md"]);
});

test("groups that are alike but for what they hold, swapped before the save: nothing goes from the other one", () => {
  const twin = (...names: string[]) => group("G", 2, names.map((n) => file(n)));
  const seen = [twin("A.md", "B.md"), twin("A.md", "C.md")];
  const op: BookmarkTreeOp = { op: "drop", item: refOf(seen, "A.md", 0) };
  expect(shape(applyTreeOp(seen, op))).toEqual([{ G: ["B.md"] }, { G: ["A.md", "C.md"] }]);
  const swapped = [...seen].reverse();
  expect(applyTreeOp(swapped, op)).toBe(swapped);
  // Alike all through: only the one meant, and once.
  const same = [twin("A.md"), twin("A.md")];
  const move: BookmarkTreeOp = { op: "place", item: refOf(same, "A.md", 0), into: null, before: null };
  const once = applyTreeOp(same, move);
  expect(shape(once)).toEqual([{ G: [] }, { G: ["A.md"] }, "A.md"]);
  expect(applyTreeOp(once, move)).toBe(once);
});

test("two entries that differ in their title only are not taken for each other after a rename", () => {
  const items = [file("P.md", 1, { title: "one" }), file("P.md", 1, { title: "two" })];
  const first: BookmarkTreeOp = { op: "title", item: refOf(items, "two"), title: "three" };
  const then: BookmarkTreeOp = { op: "title", item: refOf(applyTreeOp(items, first), "one"), title: "two" };
  const once = applyBookmarkOps(items, [first, then]);
  expect(shape(once)).toEqual(["two", "three"]);
  expect(applyBookmarkOps(once, [first, then])).toEqual(once);
});

test("every move, removal and rename in lists full of alike entries: replaying it changes nothing more, and no move loses an entry", () => {
  const a = () => file("A.md"), b = file("B.md", 2);
  const lists: Item[][] = [
    [a(), b, a(), file("C.md", 3)],
    [a(), a(), a()],
    [group("G", 2, [a(), b]), group("G", 2, [a(), file("C.md", 3)]), a()],
    [group("G", 2, [a()]), group("G", 2, [a()]), group("H", 3, [group("G", 2, [a()])])],
    LIST,
  ];
  let done = 0;
  for (const items of lists) {
    const refs: BookmarkRef[] = [];
    walkBookmarks(items, (_, ref) => refs.push(ref));
    const size = (list: unknown[]) => { let n = 0; walkBookmarks(list, () => n++); return n; };
    const ops: BookmarkTreeOp[] = refs.flatMap((item) => [
      { op: "drop", item }, { op: "title", item, title: "T" },
      ...[null, ...refs].flatMap((into) => [null, ...refs].map((before) => ({ op: "place", item, into, before }) as BookmarkTreeOp)),
    ] as BookmarkTreeOp[]);
    for (const op of ops) {
      const once = applyTreeOp(items, op);
      if (once !== items) done++;
      if (op.op !== "drop") expect(size(once)).toBe(size(items));
      // As it is in the file: read back, not the same objects.
      const disk = JSON.parse(JSON.stringify(once)) as unknown[];
      expect(applyTreeOp(disk, op), `${JSON.stringify(items)} ${JSON.stringify(op)}`).toEqual(disk);
    }
  }
  expect(done).toBeGreaterThan(200);
});

test("a placement made before a rename still finds that bookmark", () => {
  const items = [file("X.md", 1), group("G", 10, [])];
  const place: BookmarkTreeOp = { op: "place", item: refOf(items, "X.md"), into: refOf(items, "G"), before: null };
  const titled = [file("X.md", 1, { title: "New" }), group("G", 10, []), file("E.md", 2)];
  expect(shape(applyTreeOp(titled, place))).toEqual([{ G: ["New"] }, "E.md"]);
  // One of two alike entries is not guessed after its signature no longer matches.
  const twins = [file("X.md", 1, { title: "New" }), file("X.md", 1), group("G", 10, [])];
  expect(applyTreeOp(twins, place)).toBe(twins);
});

test("a placement finds a renamed group and a renamed anchor, and a title does not", () => {
  const items = [file("X.md", 1), group("G", 10, [file("Y.md", 2)])];
  const place: BookmarkTreeOp = {
    op: "place",
    item: refOf(items, "X.md"),
    into: refOf(items, "G"),
    before: refOf(items, "Y.md"),
  };
  const later = [file("X.md", 1, { title: "Ex" }), group("H", 10, [file("Y.md", 2, { title: "Why" })])];
  expect(applyTreeOp(later, place)).toEqual([
    group("H", 10, [file("X.md", 1, { title: "Ex" }), file("Y.md", 2, { title: "Why" })]),
  ]);
  // A title keeps the strict signature: H is not renamed again, and neither is the anchor.
  expect(applyTreeOp(later, { op: "title", item: refOf(items, "G"), title: "Other" })).toBe(later);
  expect(applyTreeOp(later, { op: "title", item: refOf(items, "Y.md"), title: "Other" })).toBe(later);
  // Two groups made at that moment: the destination is not guessed.
  const twins = [file("X.md", 1, { title: "Ex" }), group("H", 10, [file("Y.md", 2, { title: "Why" })]), group("G", 10, [])];
  expect(applyTreeOp(twins, place)).toBe(twins);
  // Two anchors with one path and creation time: neither is chosen. X is not already in the group, so it goes last.
  const twoY = [file("X.md", 1, { title: "Ex" }), group("H", 10, [file("Y.md", 2, { title: "Why" }), file("Y.md", 2)])];
  expect(applyTreeOp(twoY, place)).toEqual([
    group("H", 10, [file("Y.md", 2, { title: "Why" }), file("Y.md", 2), file("X.md", 1, { title: "Ex" })]),
  ]);
  // Already in the group: an ambiguous anchor leaves it where it is.
  const already = [group("H", 10, [file("X.md", 1, { title: "Ex" }), file("Y.md", 2, { title: "Why" }), file("Y.md", 2)])];
  expect(applyTreeOp(already, place)).toBe(already);
});

test("a placement does not move a replacement, and a duplicate path moves only its own creation time", () => {
  const items = [file("X.md", 1), group("G", 10, [])];
  const place: BookmarkTreeOp = { op: "place", item: refOf(items, "X.md"), into: refOf(items, "G"), before: null };
  const replaced = [file("X.md", 4), group("G", 10, [])];
  expect(applyTreeOp(replaced, place)).toBe(replaced);
  // Renaming the group does not make the replacement the old bookmark.
  const replacedRenamed = [file("X.md", 4), group("H", 10, [])];
  expect(applyTreeOp(replacedRenamed, place)).toBe(replacedRenamed);
  // The original, renamed, still moves. The other file with the same path stays where it is.
  expect(applyTreeOp([file("X.md", 4), file("X.md", 1, { title: "Old" }), group("H", 10, [])], place)).toEqual([
    file("X.md", 4),
    group("H", 10, [file("X.md", 1, { title: "Old" })]),
  ]);
  // The same path and creation time with another subpath is a different bookmark.
  const heading = [file("X.md", 1, { subpath: "#h" }), group("G", 10, [])];
  expect(applyTreeOp(heading, place)).toBe(heading);
  expect(applyTreeOp([file("X.md", 1, { subpath: "#h" }), file("X.md", 1), group("G", 10, [])], place)).toEqual([
    file("X.md", 1, { subpath: "#h" }),
    group("G", 10, [file("X.md", 1)]),
  ]);
});

test("a move before an entry that went, or went elsewhere: what is in the group already stays where it is", () => {
  const seen = [file("A.md"), file("B.md", 2), file("C.md", 3), group("G", 4, [])];
  const first: BookmarkTreeOp = { op: "place", item: refOf(seen, "C.md"), into: null, before: refOf(seen, "B.md") };
  const moved = applyTreeOp(seen, first);
  expect(shape(moved)).toEqual(["A.md", "C.md", "B.md", { G: [] }]);
  for (const then of [{ op: "drop", item: refOf(moved, "B.md") }, { op: "place", item: refOf(moved, "B.md"), into: refOf(moved, "G"), before: null }] as BookmarkTreeOp[]) {
    const once = applyBookmarkOps(seen, [first, then]);
    expect(applyBookmarkOps(once, [first, then])).toEqual(once);
  }
  // Into another group it still goes, at the end.
  const into: BookmarkTreeOp = { op: "place", item: refOf(LIST, "A.md"), into: refOf(LIST, "Work"), before: refOf(LIST, "B.md") };
  expect(shape(applyTreeOp([LIST[0], group("Work", 2, [file("Z.md", 30)])], into))).toEqual([{ Work: ["Z.md", "A.md"] }]);
});

test("a new group, named at once, is made once however often that is replayed (S1208 TG r2)", () => {
  const make: BookmarkTreeOp = { op: "insert", item: { type: "group", ctime: 50, items: [], title: "New group" }, into: null };
  const made = applyTreeOp(LIST, make);
  const name: BookmarkTreeOp = { op: "title", item: refOf(made, "New group"), title: "Reading" };
  const named = applyTreeOp(made, name);
  const fill: BookmarkTreeOp = { op: "place", item: refOf(named, "A.md"), into: refOf(named, "Reading"), before: null };
  for (const ops of [[make, name], [make, name, fill]]) {
    const once = applyBookmarkOps(LIST, ops);
    expect(applyBookmarkOps(once, ops)).toEqual(once);
  }
  // Filled, renamed and moved into another group by then: still that group.
  const full = [group("Work", 2, [group("Reading list", 50, [file("X.md", 60), { type: "plugin-thing" }])])];
  expect(applyBookmarkOps(full, [make, name])).toEqual(full);
  // Made in a group, and renamed on its own.
  const within: BookmarkTreeOp = { ...make, into: refOf(LIST, "Work") };
  const inWork = applyTreeOp(LIST, within);
  const both = [within, { op: "title", item: refOf(inWork, "New group"), title: "Reading" } as BookmarkTreeOp];
  const once = applyBookmarkOps(LIST, both);
  expect(shape(once)).toEqual(["A.md", { Work: ["B.md", "C.md#Tasks", { Deep: ["D.md"] }, { Reading: [] }] }, "tag:#x"]);
  expect(applyBookmarkOps(once, both)).toEqual(once);
  // Another group, called the same, is another group.
  expect(applyTreeOp([group("New group", 49, [])], make)).toHaveLength(2);
});

test("groups made at the same moment each have their own fold, and one made alone keeps its own when it is renamed (S1208 TG r3)", () => {
  const node = (item: Item, children: unknown[] = []) => { const found: BookmarkRef[] = []; walkBookmarks([item], (_, ref) => found.push(ref)); return { ref: found[0], kind: "group", label: "", name: "", children } as never; };
  const inner = node(group("In", 2, []));
  const tree = [node(group("G", 2, [file("A.md")]), [inner]), node(group("G", 2, [file("B.md")])), node(group("Odd", 2, [])), node(group("H", 3, []))];
  const ids = [...foldIds(tree).values()];
  expect(new Set(ids).size).toBe(5);
  expect([...foldIds([node(group("Renamed", 3, []))]).values()]).toEqual([ids[4]]);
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
