import { expect, test } from "vitest";
import { applyFileMoves, editCanvas, filePathMoves, rebaseCanvas, retargetFileCards } from "./document";
import { readCanvas } from "./model";

test("color edits preserve record order and unknown fields; default removes only color", () => {
  const source = '{"future":42,"nodes":[{"id":"a","type":"text","color":"1","x":0,"y":0,"width":100,"height":80,"future":{"keep":true}}],"edges":[]}';
  const node = readCanvas(source).nodes[0];
  node.color = "#123abc";
  const changed = editCanvas(source, [node]);
  expect(JSON.parse(changed).nodes[0]).toEqual({ ...JSON.parse(source).nodes[0], color: "#123abc" });
  expect(Object.keys(JSON.parse(changed))).toEqual(["future", "nodes", "edges"]);
  node.color = undefined;
  expect(JSON.parse(editCanvas(changed, [node])).nodes[0]).not.toHaveProperty("color");
});

test("moving a card preserves a future color value the rendering projection cannot read", () => {
  const source = '{"nodes":[{"id":"a","type":"text","color":{"future":true},"x":0,"y":0,"width":100,"height":80}],"edges":[]}';
  const node = readCanvas(source).nodes[0]; node.x = 20;
  expect(JSON.parse(editCanvas(source, [node])).nodes[0].color).toEqual({ future: true });
});

test("group backgrounds patch native keys while retaining unknown values and old order", () => {
  const source = '{"nodes":[{"future":29,"id":"g","type":"group","background":{"future":true},"x":0,"y":0,"width":100,"height":80,"tail":true}],"edges":[]}';
  const node = readCanvas(source).nodes[0]; node.x = 10;
  expect(JSON.parse(editCanvas(source, [node])).nodes[0].background).toEqual({ future: true });
  node.background = "Backdrop.svg"; node.backgroundStyle = "repeat";
  const changed = JSON.parse(editCanvas(source, [node])).nodes[0];
  expect(changed.background).toBe("Backdrop.svg");
  expect(changed.backgroundStyle).toBe("repeat");
  expect(Object.keys(changed).slice(0, -1)).toEqual(Object.keys(JSON.parse(source).nodes[0]));
  node.background = node.backgroundStyle = undefined;
  const removed = JSON.parse(editCanvas(JSON.stringify({ nodes: [changed] }), [node])).nodes[0];
  expect(removed).not.toHaveProperty("background");
  expect(removed).not.toHaveProperty("backgroundStyle");
  expect(removed.future).toBe(29);
});

test("new edges use native key order and implicit default arrowheads", () => {
  const edge = { id: "0123456789abcdef", fromNode: "a", fromSide: "right", toNode: "b", toSide: "top" } as const;
  const text = editCanvas('{"nodes":[{"id":"a"},{"id":"b"}],"edges":[],"future":[1,2]}', [], undefined, [], [edge]);
  expect(text).toContain('\t\t{"id":"0123456789abcdef","fromNode":"a","fromSide":"right","toNode":"b","toSide":"top"}');
  expect(text.endsWith("\n")).toBe(false);
  expect(JSON.parse(text).future).toEqual([1, 2]);
});

test("reconnecting patches only endpoints, preserving metadata and key order", () => {
  const source = '{"nodes":[{"id":"a"},{"id":"b"},{"id":"c"}],"edges":[{"future":{"keep":true},"id":"e","fromNode":"a","fromSide":"right","toNode":"b","toSide":"left","fromEnd":"arrow","toEnd":"none","label":"Keep","color":"#123abc"},null,{"id":"future","kind":"unknown"}]}';
  const original = JSON.parse(source);
  const edge = { ...original.edges[0], toNode: "c", toSide: "bottom" };
  const result = JSON.parse(editCanvas(source, [], undefined, [], [edge]));
  expect(result.edges).toEqual([edge, null, original.edges[2]]);
  expect(Object.keys(result.edges[0])).toEqual(Object.keys(original.edges[0]));
});

test("deleting selected edges and cards retains unrelated and unknown records", () => {
  const source = '{"nodes":[{"id":"a"},{"id":"b"},null],"edges":[{"id":"e","fromNode":"a","toNode":"b"},{"id":"keep","fromNode":"a","toNode":"b","future":true},null]}';
  expect(JSON.parse(editCanvas(source, [], undefined, [], [], new Set(["e"]))).edges).toEqual([{ id: "keep", fromNode: "a", toNode: "b", future: true }, null]);
  const mixed = JSON.parse(editCanvas(source, [], new Set(["b"]), [], [], new Set(["e"])));
  expect(mixed.nodes).toEqual([{ id: "a" }, null]);
  expect(mixed.edges).toEqual([null]);
});

test("card and edge IDs have independent deletion namespaces", () => {
  const source = '{"nodes":[{"id":"same"},{"id":"b"},{"id":"c"}],"edges":[{"id":"same","fromNode":"b","toNode":"c"}]}';
  expect(JSON.parse(editCanvas(source, [], new Set(["same"]))).edges).toHaveLength(1);
  expect(JSON.parse(editCanvas(source, [], undefined, [], [], new Set(["same"]))).nodes).toHaveLength(3);
});

test("group labels preserve unknown metadata/order and an empty label removes its key", () => {
  const source = '{"future":42,"nodes":[{"future":{"keep":true},"id":"g","type":"group","label":"Old","x":0,"y":0,"width":400,"height":300,"tail":true}],"edges":[]}';
  const node = readCanvas(source).nodes[0]; node.label = "New";
  const changed = JSON.parse(editCanvas(source, [node])).nodes[0];
  expect(changed).toEqual({ ...JSON.parse(source).nodes[0], label: "New" });
  expect(Object.keys(changed)).toEqual(Object.keys(JSON.parse(source).nodes[0]));
  node.label = "";
  expect(JSON.parse(editCanvas(source, [node])).nodes[0]).not.toHaveProperty("label");
});

test("new groups precede existing cards without changing their raw fields or unknown labels", () => {
  const source = '{"nodes":[{"id":"a","type":"text","future":42},{"id":"g","type":"group","label":{"future":true},"x":0,"y":0,"width":100,"height":80}],"edges":[],"tail":true}';
  const group = { id: "new", x: -20, y: -20, width: 140, height: 120, type: "group" as const, label: "Untitled group" };
  const moved = readCanvas(source).nodes.find(n => n.id === "g")!; moved.x = 20;
  const result = JSON.parse(editCanvas(source, [moved], undefined, [group]));
  expect(result.nodes[0]).toEqual(group);
  expect(result.nodes[1]).toEqual(JSON.parse(source).nodes[0]);
  expect(result.nodes[2].label).toEqual({ future: true });
  expect(Object.keys(result)).toEqual(["nodes", "edges", "tail"]);
});

test("edge metadata inserts native keys without moving unknown fields, and removes defaults", () => {
  const source = '{"nodes":[],"edges":[{"future":42,"id":"e","fromNode":"a","toNode":"b","label":"Old","tail":true}]}';
  const edge = { ...JSON.parse(source).edges[0], fromEnd: "arrow", color: "#123abc", label: "New" };
  const changed = JSON.parse(editCanvas(source, [], undefined, [], [edge])).edges[0];
  expect(Object.keys(changed)).toEqual(["future", "id", "fromNode", "toNode", "fromEnd", "color", "label", "tail"]);
  expect(changed).toEqual({ ...edge });
  const cleared = JSON.parse(editCanvas(JSON.stringify({ edges: [changed] }), [], undefined, [], [{ ...edge, fromEnd: undefined, toEnd: "none", color: undefined, label: "" }])).edges[0];
  expect(cleared).toEqual({ future: 42, id: "e", fromNode: "a", toNode: "b", toEnd: "none", tail: true });
});

test("a moved file's cards follow it; every other byte of the board stays (S1208 SK)", () => {
  // Unknown numbers past 2^53, integer-like keys, odd spacing and escapes: a parse and format
  // would round, reorder or respace them.
  const source = String.raw`{"9":1,"nodes":[
  {"id":"a","type":"file","file":"People/Ada.md","subpath":"#Bio","x":0,"y":0,"width":10,"height":10,"big":9007199254740993},
  { "id" : "b", "type":"file", "file":"People/Ada.md.png","x":0,"y":0,"width":10,"height":10},
  {"id":"c","type":"text","text":"[[People/Ada]] \"People/Ada.md\"","file":"People/Ada.md","x":0,"y":0,"width":10,"height":10},
  {"id":"d","type":"file","file":"Peoplex/Ada.md","x":0,"y":0,"width":10,"height":10},
  {"id":"e","type":"file","file":"People\/Ada.md","x":0,"y":0,"width":10,"height":10,"2":"two","1":"one"}
 ],"edges":[{"id":"e1","fromNode":"a","toNode":"c","label":"People/Ada.md"}],"future":1.50}`;
  const next = retargetFileCards(source, "People/Ada.md", "Team/Ada.md")!;
  expect(next).toBe(source.replace('"file":"People/Ada.md","subpath"', '"file":"Team/Ada.md","subpath"').replace('"file":"People\\/Ada.md"', '"file":"Team/Ada.md"'));
  // A folder moves every card under it, and only those.
  const folder = JSON.parse(retargetFileCards(source, "People", "Team")!);
  expect(folder.nodes.map((n: { file?: string }) => n.file)).toEqual(["Team/Ada.md", "Team/Ada.md.png", "People/Ada.md", "Peoplex/Ada.md", "Team/Ada.md"]);
  expect(retargetFileCards(source, "Nobody.md", "Somebody.md")).toBeNull();
  expect(retargetFileCards('{"nodes":[{"type":"file","file":"People/Ada.md"}', "People/Ada.md", "X.md")).toBeNull();
  expect(retargetFileCards('["People/Ada.md"]', "People/Ada.md", "X.md")).toBeNull();
  expect(retargetFileCards('{"other":[{"type":"file","file":"People/Ada.md"}]}', "People/Ada.md", "X.md")).toBeNull();
});

test("a change that only moves file cards is told apart from any other change (S1208 SK review r3)", () => {
  const before = '{"nodes":[{"id":"a","type":"file","file":"Old.md","x":0},{"id":"b","type":"file","file":"Pic.png"},{"id":"c","type":"file","file":"Old.md"}],"edges":[]}';
  const moved = before.replaceAll('"Old.md"', '"New.md"');
  expect([...filePathMoves(before, moved)!.paths]).toEqual([["Old.md", "New.md"]]);
  expect([...filePathMoves(before, moved)!.cards]).toEqual(["a", "c"]);
  expect(filePathMoves(before, before)!.paths.size).toBe(0);
  // Any other byte, an added card, one path going two ways, or a chain is not only a move.
  expect(filePathMoves(before, moved.replace('"x":0', '"x":5'))).toBeNull();
  expect(filePathMoves(before, moved.replace('"edges":[]', '"edges":[{"id":"e"}]'))).toBeNull();
  expect(filePathMoves(before, before.replace('"file":"Old.md","x"', '"file":"A.md","x"').replace('"file":"Old.md"}', '"file":"B.md"}'))).toBeNull();
  expect(filePathMoves(before, before.replace('"Old.md"', '"Pic.png"').replace('"Pic.png"}', '"Other.png"}'))).toBeNull();
  expect(filePathMoves(before, "not a board")).toBeNull();
  // Review r4: one card of two on a path changed, the other left: a change to that card, not a move.
  expect(filePathMoves(before, before.replace('"file":"Old.md","x"', '"file":"New.md","x"'))).toBeNull();
  // Review r5: the moves are applied to other text by card: a card the user added on the old path
  // since keeps it, as the file they chose. A card with no id is not read as a move.
  const mine = before.replace('"edges":[]', '"edges":[],"x":1').replace(']', ',{"id":"d","type":"file","file":"Old.md"}]');
  const moves = filePathMoves(before, moved)!;
  expect(JSON.parse(applyFileMoves(mine, moves)!).nodes.map((n: { file: string }) => n.file)).toEqual(["New.md", "Pic.png", "New.md", "Old.md"]);
  expect(applyFileMoves(moved, moves)).toBeNull();
  const one = '{"nodes":[{"id":"a","type":"file","file":"A.md"}],"edges":[]}';
  const theirs = filePathMoves(one, one.replace('"A.md"', '"B.md"'))!;
  const added = one.replace(']', ',{"id":"n","type":"file","file":"A.md"}]');
  expect(JSON.parse(applyFileMoves(added, theirs)!).nodes.map((n: { file: string }) => n.file)).toEqual(["B.md", "A.md"]);
  expect(filePathMoves('{"nodes":[{"type":"file","file":"A.md"}]}', '{"nodes":[{"type":"file","file":"B.md"}]}')).toBeNull();
});

test("a partial change patches only the fields it names (S1208 SK review r3)", () => {
  const source = JSON.stringify({ nodes: [{ id: "t", type: "text", text: "old", x: 1, y: 2, width: 500, height: 90, color: "3" }], edges: [{ id: "e", fromNode: "t", toNode: "t", label: "keep" }] });
  const next = JSON.parse(editCanvas(source, [{ id: "t", text: "new" } as never], undefined, [], [{ id: "e", label: "edited" } as never, { id: "gone", label: "x" } as never]));
  expect(next.nodes[0]).toEqual({ id: "t", type: "text", text: "new", x: 1, y: 2, width: 500, height: 90, color: "3" });
  expect(next.edges).toEqual([{ id: "e", fromNode: "t", toNode: "t", label: "edited" }]);
});

test("a new edge, a drag-to-create's edge or a reconnect to a card deleted meanwhile is not saved (S1208 SK review r4, r5)", () => {
  const source = JSON.stringify({ nodes: [{ id: "a", type: "text", text: "" }, { id: "b", type: "text", text: "" }], edges: [{ id: "e", fromNode: "a", toNode: "b" }, { id: "f", fromNode: "a", toNode: "b" }] });
  const next = JSON.parse(editCanvas(source, [], undefined, [{ id: "c", type: "text", text: "" } as never], [
    { id: "new", fromNode: "a", toNode: "gone" } as never,
    { id: "e", toNode: "gone" } as never,
    { id: "ok", fromNode: "b", toNode: "a" } as never,
    { id: "f", label: "x" } as never,
    { id: "toAdded", fromNode: "a", toNode: "c" } as never,
    { id: "fromGone", fromNode: "gone", toNode: "c" } as never,
  ]));
  expect(next.edges).toEqual([
    { id: "e", fromNode: "a", toNode: "b" },
    { id: "f", fromNode: "a", toNode: "b", label: "x" },
    { id: "ok", fromNode: "b", toNode: "a" },
    { id: "toAdded", fromNode: "a", toNode: "c" },
  ]);
  // A reconnect of one end is checked with the other end as the board has it: gone here.
  const broken = JSON.stringify({ nodes: [{ id: "b", type: "text", text: "" }, { id: "c", type: "text", text: "" }], edges: [{ id: "e", fromNode: "a", toNode: "b" }] });
  expect(JSON.parse(editCanvas(broken, [], undefined, [], [{ id: "e", toNode: "c" } as never])).edges).toEqual([{ id: "e", fromNode: "a", toNode: "b" }]);
});

test("one split's edit goes on the board another split changed since, field by field (S1208 SK review r5)", () => {
  const base = { nodes: [{ id: "l", type: "text", text: "left", x: 0, y: 0 }, { id: "r", type: "text", text: "right", x: 0, y: 0 }, { id: "g", type: "text", text: "gone" }], edges: [{ id: "e", fromNode: "l", toNode: "r" }] };
  const before = JSON.stringify(base);
  // The right split's unsaved edit: its card's text, a new card, and a card and its edge removed.
  const shared = JSON.stringify({ nodes: [{ id: "l", type: "text", text: "left", x: 0, y: 0 }, { id: "r", type: "text", text: "right edited", x: 0, y: 0 }, { id: "n", type: "text", text: "new" }], edges: [] });
  // The left split, drawn from `before`: types in its card, moves it, and connects to the removed one.
  const after = JSON.stringify({ ...base, nodes: [{ ...base.nodes[0], text: "left typed", x: 40 }, base.nodes[1], base.nodes[2]], edges: [...base.edges, { id: "e2", fromNode: "l", toNode: "g" }] });
  const out = JSON.parse(rebaseCanvas(before, after, shared));
  expect(out.nodes).toEqual([{ id: "l", type: "text", text: "left typed", x: 40, y: 0 }, { id: "r", type: "text", text: "right edited", x: 0, y: 0 }, { id: "n", type: "text", text: "new" }]);
  expect(out.edges).toEqual([]);
  // A card added and one removed by the left split; a z-order change reorders only what it moved.
  const added = JSON.stringify({ ...base, nodes: [base.nodes[2], base.nodes[1], base.nodes[0], { id: "m", type: "text", text: "mine" }] });
  expect(JSON.parse(rebaseCanvas(before, added, shared)).nodes.map((n: { id: string }) => n.id)).toEqual(["r", "l", "m", "n"]);
  const removed = JSON.stringify({ ...base, nodes: [base.nodes[1], base.nodes[2]], edges: [] });
  expect(JSON.parse(rebaseCanvas(before, removed, shared)).nodes.map((n: { id: string }) => n.id)).toEqual(["r", "n"]);
});

test("a split's reconnect to a card another split removed keeps the edge as it was (S1208 SK review r6)", () => {
  const edge = { id: "e", fromNode: "a", toNode: "b", label: "Keep", future: 1 };
  const before = JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [edge] });
  const shared = JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }], edges: [edge] });
  const after = editCanvas(before, [], undefined, [], [{ id: "e", toNode: "c" } as never]);
  expect(JSON.parse(after).edges[0].toNode).toBe("c");
  expect(JSON.parse(rebaseCanvas(before, after, shared)).edges).toEqual([edge]);
});

test("a stale split's removal of a card keeps the edge another split reconnected away from it, and an explicit edge removal still removes it (S1208 SK review r7)", () => {
  const edge = { id: "e", fromNode: "a", toNode: "b", label: "Keep" };
  const before = JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [edge] });
  const shared = JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [{ ...edge, toNode: "c" }] });
  const removeB = editCanvas(before, [], new Set(["b"]));
  expect(JSON.parse(removeB).edges).toEqual([]);
  const out = JSON.parse(rebaseCanvas(before, removeB, shared));
  expect(out.nodes.map((n: { id: string }) => n.id)).toEqual(["a", "c"]);
  expect(out.edges).toEqual([{ ...edge, toNode: "c" }]);
  // On a board where the edge still ends on that card, it goes with the card.
  expect(JSON.parse(rebaseCanvas(before, removeB, before)).edges).toEqual([]);
  // An edge the split removed itself goes, wherever it ends now.
  const removeE = editCanvas(before, [], undefined, [], [], new Set(["e"]));
  expect(JSON.parse(rebaseCanvas(before, removeE, shared)).edges).toEqual([]);
});

test("a stale split's removal of a card and, in the same selection, the edge another split reconnected away from it removes that edge (S1208 SK review r8)", () => {
  const edge = { id: "e", fromNode: "a", toNode: "b", label: "Gone" };
  const before = JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [edge] });
  const shared = JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [{ ...edge, toNode: "c" }] });
  const removed = editCanvas(before, [], new Set(["b"]), [], [], new Set(["e"]));
  const out = JSON.parse(rebaseCanvas(before, removed, shared, new Set(["e"])));
  expect(out.nodes.map((n: { id: string }) => n.id)).toEqual(["a", "c"]);
  expect(out.edges).toEqual([]);
});

test("file cards are found past a UTF-8 BOM, and a move keeps it (S1208 SK review r8)", () => {
  const body = '{"nodes":[{"id":"a","type":"file","file":"Old.md"}],"edges":[]}';
  expect(retargetFileCards(`\uFEFF${body}`, "Old.md", "New.md")).toBe(`\uFEFF${body.replace("Old.md", "New.md")}`);
  const moves = filePathMoves(`\uFEFF${body}`, `\uFEFF${body.replace("Old.md", "New.md")}`);
  expect(moves && [...moves.paths]).toEqual([["Old.md", "New.md"]]);
  expect(applyFileMoves(`\uFEFF${body}`, moves!)).toBe(`\uFEFF${body.replace("Old.md", "New.md")}`);
});

test("a text card made into its note's card keeps its place, its edges and its unknown fields (S1208 TF)", () => {
  const source = '{"nodes":[{"id":"a","type":"text","text":"# One","color":"2","x":1,"y":2,"width":100,"height":80,"future":1}],"edges":[{"id":"e","fromNode":"a","toNode":"a"}]}';
  const next = JSON.parse(editCanvas(source, [{ id: "a", type: "file", file: "Notes/One.md" } as never]));
  expect(next.nodes).toEqual([{ id: "a", type: "file", file: "Notes/One.md", color: "2", x: 1, y: 2, width: 100, height: 80, future: 1 }]);
  expect(next.edges).toHaveLength(1);
  // On a board another pane changed meanwhile, that change stays.
  const shared = source.replace('"x":1', '"x":50');
  expect(JSON.parse(rebaseCanvas(source, JSON.stringify(next), shared)).nodes[0]).toMatchObject({ type: "file", file: "Notes/One.md", x: 50 });
  expect(JSON.parse(rebaseCanvas(source, JSON.stringify(next), shared)).nodes[0]).not.toHaveProperty("text");
});
