import { expect, test } from "vitest";
import { clipFor, copyCards, placeClip } from "./clip";
import type { CanvasNode } from "./model";

const board = JSON.stringify({
  nodes: [
    { id: "g", type: "group", x: -20, y: -20, width: 700, height: 300, label: "Plan" },
    { id: "a", type: "text", x: 0, y: 0, width: 250, height: 60, text: "First", color: "4", custom: 7 },
    { id: "b", type: "file", x: 400, y: 0, width: 200, height: 200, file: "Notes/B.md" },
    { id: "c", type: "text", x: 900, y: 0, width: 250, height: 60, text: "Elsewhere" },
  ],
  edges: [
    { id: "e", fromNode: "a", fromSide: "right", toNode: "b", toSide: "left", label: "then" },
    { id: "f", fromNode: "b", toNode: "c" },
  ],
});

test("copied cards come back with new ids, their own fields and the edges between them (S1208 TB)", () => {
  const text = copyCards(board, new Set(["a", "b"]))!.text;
  expect(text).toBe("First\n\n![[Notes/B.md]]");
  const { nodes, edges } = placeClip(clipFor(text)!, { x: 1000, y: 1000 }, []);
  expect(nodes.map(({ id: _, ...n }) => n)).toEqual([
    { type: "text", x: 700, y: 900, width: 250, height: 60, text: "First", color: "4", custom: 7 },
    { type: "file", x: 1100, y: 900, width: 200, height: 200, file: "Notes/B.md" },
  ]);
  expect(nodes.every((n) => !["a", "b"].includes(n.id))).toBe(true);
  expect(edges).toEqual([{ id: expect.any(String), fromNode: nodes[0].id, fromSide: "right", toNode: nodes[1].id, toSide: "left", label: "then" }]);
  expect(edges[0].id).not.toBe("e");
});

test("a clipboard that holds something else since is not the copied cards", () => {
  const text = copyCards(board, new Set(["a"]))!.text;
  expect(clipFor(text)).not.toBeNull();
  expect(clipFor("First\r\n")).not.toBeNull();
  expect(clipFor("Other text")).toBeNull();
  expect(copyCards(board, new Set(["gone"]))).toBeNull();
});

test("a second paste in the same place moves down and right", () => {
  const clip = clipFor(copyCards(board, new Set(["a"]))!.text)!;
  const first = placeClip(clip, { x: 125, y: 30 }, [{ x: 0, y: 0 }]).nodes;
  expect([first[0].x, first[0].y]).toEqual([20, 20]);
  const second = placeClip(clip, { x: 125, y: 30 }, [{ x: 0, y: 0 }, ...first as CanvasNode[]]).nodes;
  expect([second[0].x, second[0].y]).toEqual([40, 40]);
});

test("a copy the clipboard did not take leaves the cards copied before it (S1208 TB review r1)", () => {
  const first = copyCards(board, new Set(["a"]))!, second = copyCards(board, new Set(["c"]))!;
  second.forget();
  expect(clipFor(second.text)).toBeNull();
  expect(clipFor(first.text)!.nodes.map((n) => n.id)).toEqual(["a"]);
  // Only its own: a later copy stays.
  const late = copyCards(board, new Set(["b"]))!;
  first.forget();
  expect(clipFor(late.text)).not.toBeNull();
});
