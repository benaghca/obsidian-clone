import { expect, test } from "vitest";
import { clipCentre, clipText, parseClip, placeClip } from "./clip";
import { DrawingHistory } from "./history";
import { parseScene, serializeScene, type JsonObject, type Scene } from "./scene";

const base = (id: string, type: string, x: number, y: number, extra: JsonObject = {}): JsonObject => ({ id, type, x, y, width: 100, height: 50, angle: 0, groupIds: [], frameId: null, boundElements: null, seed: 5, version: 9, versionNonce: 3, updated: 1, isDeleted: false, index: "a1", ...extra });
const scene = (elements: JsonObject[], files: JsonObject = {}): Scene => {
  const parsed = parseScene(JSON.stringify({ type: "excalidraw", version: 2, elements, appState: {}, files }));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.scene;
};

const drawing = scene([
  base("box", "rectangle", 0, 0, { groupIds: ["g"], boundElements: [{ id: "label", type: "text" }, { id: "arrow", type: "arrow" }, { id: "other", type: "arrow" }] }),
  base("label", "text", 10, 10, { containerId: "box", text: "Hi", groupIds: ["g"] }),
  base("arrow", "arrow", 100, 25, { points: [[0, 0], [60, -40]], startBinding: { elementId: "box", focus: 0, gap: 4 }, endBinding: { elementId: "far", focus: 0, gap: 4 } }),
  base("far", "ellipse", 300, 0),
  base("pic", "image", 500, 0, { fileId: "f1" }),
], { f1: { id: "f1", mimeType: "image/png", dataURL: "data:image/png;base64,AA==", created: 1 }, f2: { id: "f2", mimeType: "image/png", dataURL: "data:,", created: 1 } });
const pick = (...ids: string[]) => drawing.elements.filter((e) => ids.includes(e.id));

test("a copy is Excalidraw's own clipboard text, with only the image files it uses (S1208 TB)", () => {
  const data = JSON.parse(clipText(drawing, pick("box", "pic")));
  expect(data.type).toBe("excalidraw/clipboard");
  expect(data.elements.map((e: JsonObject) => e.id)).toEqual(["box", "pic"]);
  expect(Object.keys(data.files)).toEqual(["f1"]);
});

test("pasted elements get new ids that point at each other, and drop ties to what wasn't copied", () => {
  const clip = parseClip(clipText(drawing, pick("box", "label", "arrow")))!;
  const [box, label, arrow] = placeClip(clip, 10, 20);
  expect(new Set([box.id, label.id, arrow.id, "box", "label", "arrow"]).size).toBe(6);
  expect([box.x, box.y, label.x, label.y]).toEqual([10, 20, 20, 30]);
  expect(label.containerId).toBe(box.id);
  expect(box.boundElements).toEqual([{ id: label.id, type: "text" }, { id: arrow.id, type: "arrow" }]);
  expect(arrow.startBinding).toEqual({ elementId: box.id, focus: 0, gap: 4 });
  expect(arrow.endBinding).toBeNull();
  expect(box.groupIds).toEqual(label.groupIds);
  expect(box.groupIds).not.toEqual(["g"]);
  expect(box.version).toBe(1);
  expect("index" in box).toBe(false);
  // The clip is left as it was: a second paste makes other elements.
  expect(placeClip(clip, 0, 0)[0].id).not.toBe(box.id);
});

test("the middle of a copy counts lines that reach left of and above their start", () => {
  expect(clipCentre({ elements: [base("a", "arrow", 100, 100, { points: [[0, 0], [-100, -60]] })], files: {} })).toEqual([50, 70]);
});

test("only a drawing's copy is read as one", () => {
  expect(parseClip("Plain { text }")).toBeNull();
  expect(parseClip('{"type":"other","elements":[]}')).toBeNull();
  expect(parseClip('{"type":"excalidraw"')).toBeNull();
  expect(parseClip(JSON.stringify({ type: "excalidraw", elements: [base("a", "rectangle", 0, 0), base("b", "rectangle", 0, 0, { isDeleted: true })] }))!.elements).toHaveLength(1);
});

test("a drawing with nothing live in it is an empty copy, not text to paste (S1208 TB review r3)", () => {
  const files = { DELETED: { id: "DELETED", mimeType: "image/png", dataURL: "data:image/png;base64,DELETED", created: 1 } };
  const empty = { elements: [], files: {} };
  for (const type of ["excalidraw", "excalidraw/clipboard"]) {
    expect(parseClip(JSON.stringify({ type, elements: [base("gone", "image", 0, 0, { fileId: "DELETED", isDeleted: true })], files }))).toEqual(empty);
    expect(parseClip(JSON.stringify({ type, elements: [], files }))).toEqual(empty);
    // Records that can't be read, or no list of them.
    expect(parseClip(JSON.stringify({ type, elements: [{ id: 1 }, null], files }))).toEqual(empty);
    expect(parseClip(JSON.stringify({ type, files }))).toEqual(empty);
  }
});

test("a pasted drawing brings only the files its live elements use, after undo and redo too (S1208 TB review r2)", () => {
  const file = (id: string) => ({ id, mimeType: "image/png", dataURL: `data:image/png;base64,${id}`, created: 1 });
  const whole = JSON.stringify({ type: "excalidraw", version: 2, elements: [
    base("box", "rectangle", 0, 0),
    base("live", "image", 200, 0, { fileId: "LIVE" }),
    base("gone", "image", 400, 0, { fileId: "DELETED", isDeleted: true }),
  ], files: { LIVE: file("LIVE"), DELETED: file("DELETED"), UNUSED: file("UNUSED") } });
  const clip = parseClip(whole)!;
  expect(Object.keys(clip.files)).toEqual(["LIVE"]);

  const target = scene([base("own", "rectangle", 0, 0)]), history = new DrawingHistory();
  const tx = history.begin(target, []);
  for (const raw of placeClip(clip, 0, 0)) tx.add(String(raw.type), raw);
  tx.addFiles(clip.files);
  expect(tx.commit([])).toBe(true);
  const check = () => {
    const text = serializeScene(target);
    expect(JSON.parse(text).files).toEqual({ LIVE: file("LIVE") });
    expect(text).not.toMatch(/DELETED|UNUSED/);
    expect([...target.files.keys()]).toEqual(["LIVE"]);
  };
  check();
  history.undo(target);
  expect(serializeScene(target)).not.toMatch(/LIVE|DELETED|UNUSED/);
  history.redo(target);
  check();

  // A copy that has no picture brings no files at all.
  expect(parseClip(JSON.stringify({ type: "excalidraw", elements: [base("a", "rectangle", 0, 0)], files: { UNUSED: file("UNUSED") } }))!.files).toEqual({});
});
