import { describe, expect, it } from "vitest";
import { elementFrame, resizeFrame } from "./geometry";
import { DrawingHistory } from "./history";
import { restacked, type Restack } from "./order";
import { type DrawingElement, findElement, parseScene, rewriteStoredText, serializeScene, type LinearElement, type Scene, type TextElement } from "./scene";
import { resizedPatch } from "./transform";

const stamp = () => {
  let t = 1000, r = 0;
  return { now: () => ++t, random: () => (r = (r * 9301 + 49297) % 233280) / 233280 };
};

const source = JSON.stringify({
  type: "excalidraw", version: 2, source: "cinder",
  elements: [
    { id: "a", type: "rectangle", x: 0, y: 0, width: 10, height: 10, version: 3, versionNonce: 7, updated: 5, customKey: { keep: true } },
    { id: "m", type: "math", x: 0, y: 0, latex: "x^2" },
    { id: "b", type: "ellipse", x: 50, y: 0, width: 10, height: 10, version: 1 },
  ],
  appState: { viewBackgroundColor: "#ffffff", theme: "light" },
  files: {},
  extraTopLevel: 1,
}, null, 2) + "\n";

function open(): Scene {
  const parsed = parseScene(source);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.scene;
}

describe("drawing history", () => {
  it("records one step per transaction and undoes back to the original bytes", () => {
    const scene = open();
    const history = new DrawingHistory(stamp());
    const tx = history.begin(scene, []);
    for (let i = 1; i <= 20; i++) tx.preview("a", { x: i, y: i * 2 });
    expect(findElement(scene, "a")!.version).toBe(3);
    expect(tx.commit(["a"])).toBe(true);
    const a = findElement(scene, "a")!;
    expect([a.x, a.y, a.version]).toEqual([20, 40, 4]);
    expect(a.raw.customKey).toEqual({ keep: true });
    expect(history.canUndo).toBe(true);

    const add = history.begin(scene, ["a"]);
    const c = add.add("diamond", { x: 5, y: 5, width: 30, height: 30 });
    add.preview(c.id, { width: 40 });
    add.commit([c.id]);
    expect(scene.elements.map((e) => e.id)).toEqual(["a", "m", "b", c.id]);

    expect(history.undo(scene)).toEqual(["a"]);
    expect(scene.elements.map((e) => e.id)).toEqual(["a", "m", "b"]);
    expect(history.undo(scene)).toEqual([]);
    expect(scene.dirty).toBe(false);
    expect(serializeScene(scene)).toBe(source);
    expect(history.undo(scene)).toBeNull();

    expect(history.redo(scene)).toEqual(["a"]);
    expect(findElement(scene, "a")!.x).toBe(20);
    expect(history.redo(scene)).toEqual([c.id]);
    expect(findElement(scene, c.id)!.width).toBe(40);
    expect(scene.dirty).toBe(true);
    const saved = JSON.parse(serializeScene(scene));
    expect(saved.extraTopLevel).toBe(1);
    expect(saved.appState.theme).toBe("light");
    expect(saved.elements[1]).toEqual({ id: "m", type: "math", x: 0, y: 0, latex: "x^2" });
  });

  it("a new transaction clears redo", () => {
    const scene = open();
    const history = new DrawingHistory(stamp());
    const tx = history.begin(scene, []);
    tx.update("a", { x: 1 });
    tx.commit([]);
    history.undo(scene);
    expect(history.canRedo).toBe(true);
    const next = history.begin(scene, []);
    next.update("b", { x: 99 });
    next.commit([]);
    expect(history.canRedo).toBe(false);
  });

  it("cancel puts records back and drops additions", () => {
    const scene = open();
    const history = new DrawingHistory(stamp());
    const tx = history.begin(scene, []);
    tx.preview("a", { x: 500 });
    tx.update("b", { strokeColor: "#ff0000" });
    tx.add("rectangle", { x: 1, y: 1 });
    tx.cancel();
    expect(scene.elements.map((e) => e.id)).toEqual(["a", "m", "b"]);
    expect(findElement(scene, "a")!.x).toBe(0);
    expect(scene.dirty).toBe(false);
    expect(serializeScene(scene)).toBe(source);
    expect(history.canUndo).toBe(false);
  });

  it("a transaction that changes nothing records nothing", () => {
    const scene = open();
    const history = new DrawingHistory(stamp());
    const tx = history.begin(scene, []);
    tx.preview("a", { x: 5 });
    tx.preview("a", { x: 0 });
    expect(tx.commit([])).toBe(false);
    expect(history.canUndo).toBe(false);
    expect(scene.dirty).toBe(false);
    expect(serializeScene(scene)).toBe(source);
  });

  it("a later resize frame is taken from the original line", () => {
    const parsed = parseScene(JSON.stringify({
      type: "excalidraw", version: 2,
      elements: [{ id: "l", type: "line", x: 10, y: 10, points: [[0, 0], [100, 0]], version: 1 }],
    }));
    if (!parsed.ok) throw new Error(parsed.error);
    const scene = parsed.scene;
    const history = new DrawingHistory(stamp());
    const el = findElement(scene, "l")!;
    const from = elementFrame(el);
    const tx = history.begin(scene, ["l"]);
    const at = (extra: number) => resizeFrame(from, "e", [from.x + from.width + extra, from.y]);
    tx.preview("l", resizedPatch(el, from, at(40)));
    tx.preview("l", resizedPatch(el, from, at(80)));
    expect(tx.commit(["l"])).toBe(true);
    const line = findElement(scene, "l") as LinearElement;
    expect(line.points).toEqual([[0, 0], [180, 0]]);
    expect(line.x).toBe(10);
    expect(line.version).toBe(2);
  });

  it("absorb folds into the live change and stamps once at commit", () => {
    const scene = open();
    const history = new DrawingHistory(stamp());
    const tx = history.begin(scene, []);
    tx.preview("a", { x: 5, strokeColor: "#ff0000" });
    tx.absorb("a", { x: 8 });
    tx.absorb("b", { x: 3 });
    expect(findElement(scene, "a")!.version).toBe(3);
    expect(findElement(scene, "b")!.version).toBe(1);
    expect(tx.commit([])).toBe(true);
    const a = findElement(scene, "a")!;
    expect([a.x, a.strokeColor, a.version]).toEqual([8, "#ff0000", 4]);
    const b = findElement(scene, "b")!;
    expect([b.x, b.version]).toEqual([3, 2]);
  });

  it("a later live frame drops fields an earlier one set", () => {
    const scene = open();
    const history = new DrawingHistory(stamp());
    const tx = history.begin(scene, []);
    tx.preview("a", { x: 5, angle: 1 });
    tx.preview("a", { x: 6 });
    tx.commit([]);
    const a = findElement(scene, "a")!;
    expect([a.x, a.angle, a.version]).toEqual([6, 0, 4]);
  });

  // ----- image files (S1208 TB review r1) -----
  const shot = { id: "shot", mimeType: "image/png", dataURL: "data:image/png;base64,U0VDUkVU", created: 1 };
  const saved = (scene: Scene) => JSON.parse(serializeScene(scene));
  const pasteImage = (scene: Scene, history: DrawingHistory, files: Record<string, typeof shot>) => {
    const tx = history.begin(scene, []);
    tx.add("image", { fileId: Object.keys(files)[0], status: "saved" });
    tx.addFiles(files);
    expect(tx.commit([])).toBe(true);
  };

  it("undo takes a pasted picture's bytes out of the file, and redo puts them back", () => {
    const scene = open(), history = new DrawingHistory(stamp());
    const first = history.begin(scene, []);
    first.add("rectangle", { width: 5, height: 5 });
    first.commit([]);
    pasteImage(scene, history, { shot });
    expect(saved(scene).files).toEqual({ shot });
    history.undo(scene);
    expect(serializeScene(scene)).not.toContain("U0VDUkVU");
    expect(saved(scene).files).toEqual({});
    expect(scene.files.size).toBe(0);
    history.redo(scene);
    expect(saved(scene).files).toEqual({ shot });
    expect(scene.files.get("shot")?.dataURL).toBe(shot.dataURL);
    history.undo(scene);
    // Another edit drops the redo; the picture is in no later save.
    const next = history.begin(scene, []);
    next.update("a", { x: 7 });
    next.commit([]);
    expect(history.canRedo).toBe(false);
    expect(serializeScene(scene)).not.toContain("U0VDUkVU");
    expect(scene.files.size).toBe(0);
  });

  it("undo leaves a picture the drawing already had, and a second paste of one leaves the first's", () => {
    const parsed = parseScene(source.replace('"files": {}', '"files": { "own": { "id": "own", "mimeType": "image/png", "dataURL": "data:,own", "created": 3, "extra": true } }'));
    if (!parsed.ok) throw new Error(parsed.error);
    const scene = parsed.scene, history = new DrawingHistory(stamp());
    const own = structuredClone((scene.data.files as Record<string, unknown>).own);
    pasteImage(scene, history, { own: { ...shot, id: "own" } });
    pasteImage(scene, history, { shot });
    pasteImage(scene, history, { shot });
    expect(saved(scene).files).toEqual({ own, shot });
    history.undo(scene);
    expect(saved(scene).files).toEqual({ own, shot });
    history.undo(scene);
    expect(saved(scene).files).toEqual({ own });
    history.undo(scene);
    expect(serializeScene(scene)).toBe(scene.source);
    expect(scene.data.files).toEqual({ own });
  });

  it("a cancelled paste, and an undo in a drawing with no list of files, leave none behind", () => {
    const parsed = parseScene(JSON.stringify({ type: "excalidraw", version: 2, elements: [{ id: "a", type: "rectangle", x: 0, y: 0, width: 1, height: 1 }] }));
    if (!parsed.ok) throw new Error(parsed.error);
    const scene = parsed.scene, history = new DrawingHistory(stamp());
    const tx = history.begin(scene, []);
    tx.add("image", { fileId: "shot" });
    tx.addFiles({ shot });
    tx.cancel();
    expect("files" in scene.data).toBe(false);
    pasteImage(scene, history, { shot });
    history.undo(scene);
    expect("files" in scene.data).toBe(false);
    expect(scene.files.size).toBe(0);
  });
});

describe("stacking order (S1208 TF)", () => {
  const list = (ids: string) => ids.split(" ").map((id) => ({ id: id.replace(/[-<].*/, ""), isDeleted: id.endsWith("-"), containerId: id.split("<")[1] ?? null })) as never as DrawingElement[];
  const owner = (e: DrawingElement) => (e as TextElement).containerId;
  const ids = (next: DrawingElement[] | null) => next && next.map((e) => e.id).join(" ");
  const move = (all: string, ids_: string, to: Restack) => ids(restacked(list(all), new Set(ids_.split(" ")), to, owner));

  it("moves to the ends and by one, past labels and deleted elements, or says nothing changes", () => {
    expect(move("a b c d", "b", "front")).toBe("a c d b");
    expect(move("a b c d", "d b", "back")).toBe("b d a c");
    expect(move("a b c d", "b", "forward")).toBe("a c b d");
    expect(move("a b c d", "c", "backward")).toBe("a c b d");
    // A shape's label sits right after it: both are passed, or neither.
    expect(move("a b t<b d", "a", "forward")).toBe("b t a d");
    expect(move("b t<b a d", "a", "backward")).toBe("a b t d");
    expect(move("a x- b c", "a", "forward")).toBe("x b a c");
    // Two that are apart come together where the farther one goes.
    expect(move("a b c d", "a c", "forward")).toBe("b d a c");
    for (const [all, id, to] of [["a b", "b", "front"], ["a b", "b", "forward"], ["a b", "a", "back"], ["a b", "a", "backward"], ["a x-", "a", "forward"], ["a", "z", "front"]] as const) expect(move(all, id, to)).toBeNull();
  });

  it("is one step that undo and redo put back, leaving every other record alone", () => {
    const scene = open();
    const history = new DrawingHistory(stamp());
    const order = () => (scene.data.elements as { id: string }[]).map((e) => e.id).join(" ");
    const tx = history.begin(scene, ["a"]);
    tx.reorder(restacked(scene.elements, new Set(["a"]), "front", owner)!);
    expect(tx.commit(["a"])).toBe(true);
    expect(order()).toBe("m b a");
    expect(scene.elements.map((e) => [e.id, e.slot])).toEqual([["m", 0], ["b", 1], ["a", 2]]);
    expect(history.peek(false)!.order).toBe(true);
    history.undo(scene);
    expect(serializeScene(scene)).toBe(source);
    history.redo(scene);
    expect(order()).toBe("m b a");
    expect(findElement(scene, "a")!.raw.customKey).toEqual({ keep: true });
    const cancelled = history.begin(scene, []);
    cancelled.reorder(restacked(scene.elements, new Set(["a"]), "back", owner)!);
    cancelled.cancel();
    expect(order()).toBe("m b a");
  });

  it("a link rewrite stays in undo and in a gesture still open (S1208 TL)", () => {
    const parsed = parseScene(JSON.stringify({
      type: "excalidraw", version: 2,
      elements: [
        { id: "t", type: "text", text: "[[Old]]", originalText: "[[Old]]", x: 0, y: 0 },
        { id: "r", type: "rectangle", text: "[[Old]]", x: 0, y: 0 },
      ],
    }));
    if (!parsed.ok) throw new Error(parsed.error);
    const scene = parsed.scene;
    const history = new DrawingHistory(stamp());
    const apply = (text: string) => text.replaceAll("[[Old]]", "[[New]]");
    const rect = findElement(scene, "r")!;
    expect(rewriteStoredText(rect.raw, apply)).toBe(false);
    expect(rect.raw.text).toBe("[[Old]]");
    const tx = history.begin(scene, ["t"]);
    tx.preview("t", { x: 5 });
    expect(tx.commit(["t"])).toBe(true);
    history.rewriteText(apply);
    expect((findElement(scene, "t") as TextElement).text).toBe("[[Old]]");
    history.undo(scene);
    expect((findElement(scene, "t") as TextElement).text).toBe("[[New]]");
    expect((findElement(scene, "t") as TextElement).originalText).toBe("[[New]]");
    expect(findElement(scene, "t")!.x).toBe(0);
    history.redo(scene);
    expect((findElement(scene, "t") as TextElement).text).toBe("[[New]]");
    expect(findElement(scene, "t")!.x).toBe(5);
    const live = history.begin(scene, []);
    live.preview("t", { text: "[[Old]] typed", originalText: "[[Old]] typed" });
    history.rewriteText(apply);
    expect(live.commit(["t"])).toBe(true);
    expect((findElement(scene, "t") as TextElement).text).toBe("[[New]] typed");
    history.undo(scene);
    expect((findElement(scene, "t") as TextElement).originalText).toBe("[[New]]");
  });
});
