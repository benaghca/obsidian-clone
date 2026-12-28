// S1208 SK review r3: a canvas save replaces only the board it was based on. A board on disk that
// only moved file cards (a rename's update, from any window) is merged into the unsaved text; any
// other change keeps the unsaved text as a conflicted copy and the views show the disk. No window.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { resetHandoffForTests } from "../vaultWrite";
import { retargetFileCards } from "./document";
import { attachCanvas, boardChanged, checkBoard, discardCanvases, readBoard, moveOpenCanvases, snapshotCanvases, stageCanvasLinks, trackCanvas, useCanvasCopies } from "./pending";

vi.mock("../api", () => ({ isTauri: false, api: { readNote: vi.fn(), writeNote: vi.fn() } }));
vi.mock("../vaultRoot", async (load) => ({ ...(await load<object>()), pageOwnsDisk: () => true }));

const disk = new Map<string, string>();
const plain = (text: string) => text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
const board = (...texts: string[]) => JSON.stringify({ nodes: [{ id: "f", type: "file", file: "Old.md" }, ...texts.map((text, i) => ({ id: `t${i}`, type: "text", text }))], edges: [] }, null, "\t");
const moved = (text: string) => retargetFileCards(text, "Old.md", "New.md") ?? text;
let copies: [string, string][] = [];
let untrack = () => {};

beforeEach(() => {
  disk.clear();
  copies = [];
  useCanvasCopies((path, text) => { copies.push([path, text]); return true; });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
    key: (index: number) => [...stored.keys()][index] ?? null,
    get length() { return stored.size; },
    clear: () => { stored.clear(); },
  });
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number, ...rest: unknown[]) => globalThis.setTimeout(fn, ms, ...rest),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  // As write_note with a base: refused when the file holds other text (compared in editor form).
  vi.mocked(api.writeNote).mockImplementation(async (path: string, text: string, ...rest: unknown[]) => {
    const base = rest[3] as string | undefined;
    const now = disk.get(path);
    if (base !== undefined && now !== undefined && plain(now) !== plain(base)) throw new Error(`note-changed-since-read\n${plain(now)}`);
    disk.set(path, text);
  });
});

afterEach(() => {
  untrack();
  discardCanvases(() => true);
  resetHandoffForTests();
});

function open(path: string) {
  const view = { path, save: async () => {}, move: vi.fn(), replace: vi.fn() };
  untrack = trackCanvas(view);
  const owned = attachCanvas(path);
  owned.setBase(disk.get(path)!);
  return { view, owned };
}

test("a save made on an older board than the one on disk is kept as a copy, not written over it", async () => {
  disk.set("A.canvas", board("first"));
  const { view, owned } = open("A.canvas");
  disk.set("A.canvas", board("first", "saved elsewhere"));
  owned.setText(board("first", "mine"));
  owned.touch();
  await owned.flush();
  expect(disk.get("A.canvas")).toBe(board("first", "saved elsewhere"));
  expect(copies).toEqual([["A.canvas", board("first", "mine")]]);
  expect(owned.dirty).toBe(false);
  expect(view.replace).toHaveBeenCalledWith(board("first", "saved elsewhere"), board("first"));
});

test("a board on disk that only moved file cards keeps the unsaved edit and saves it over that board", async () => {
  disk.set("B.canvas", board("first"));
  const { view, owned } = open("B.canvas");
  // Another window pointed the board at the moved note before this one heard of the move.
  disk.set("B.canvas", moved(board("first")));
  owned.setText(board("first", "mine"));
  owned.touch();
  await owned.flush();
  expect(disk.get("B.canvas")).toBe(moved(board("first", "mine")));
  expect(copies).toEqual([]);
  expect(view.move).toHaveBeenCalledTimes(1);
});

test("typing after a conflict goes on the board on disk, and a close leaves no older snapshot queued", async () => {
  disk.set("C.canvas", board("first"));
  const { owned } = open("C.canvas");
  owned.setText(board("first", "typed"));
  owned.touch();
  // A change event shows another program's save while the edit is still unsaved.
  disk.set("C.canvas", board("other"));
  expect(boardChanged("C.canvas", board("other"))).toBe(false);
  // Kept at once, in the same turn as the change: not after an await a keystroke could pass.
  expect(copies).toEqual([["C.canvas", board("first", "typed")]]);
  expect(owned.dirty).toBe(false);
  owned.setText(board("other", "typed more"));
  owned.touch();
  owned.detach();
  await owned.flush();
  expect(disk.get("C.canvas")).toBe(board("other", "typed more"));
  expect(copies).toHaveLength(1);
});

test("a move changes unsaved text and every open view in one turn", () => {
  disk.set("D.canvas", board("first"));
  const { view, owned } = open("D.canvas");
  owned.setText(board("first", "mine"));
  owned.touch();
  moveOpenCanvases((text) => retargetFileCards(text, "Old.md", "New.md"));
  expect(owned.text()).toBe(moved(board("first", "mine")));
  expect(view.move).toHaveBeenCalledTimes(1);
});

test("unsaved text is not dropped, nor its base moved, until its conflicted copy is kept (review r4)", async () => {
  disk.set("E.canvas", board("first"));
  vi.mocked(api.readNote).mockImplementation(async (path: string) => disk.get(path)!);
  const { view, owned } = open("E.canvas");
  // Storage refuses the copy's record: the copy is kept only once its create lands.
  let land = (_ok: boolean) => {};
  useCanvasCopies((path, text) => { copies.push([path, text]); return new Promise<boolean>((resolve) => { land = resolve; }); });
  owned.setText(board("first", "mine"));
  owned.touch();
  disk.set("E.canvas", board("other"));
  expect(() => boardChanged("E.canvas", board("other"))).toThrow(/not kept yet/);
  expect(owned.dirty).toBe(true);
  expect(owned.text()).toBe(board("first", "mine"));
  expect(view.replace).not.toHaveBeenCalled();
  // A save meanwhile is refused (its base is still the first board) and stays unsaved.
  await owned.flush().catch(() => {});
  expect(disk.get("E.canvas")).toBe(board("other"));
  expect(owned.dirty).toBe(true);
  expect(copies).toHaveLength(1);
  land(true);
  await vi.waitFor(() => expect(owned.dirty).toBe(false));
  expect(view.replace).toHaveBeenCalledWith(board("other"), board("first"));
  expect(copies).toHaveLength(1);
});

test("the read after a kept copy is not taken once a newer read of the board overtook it (review r5)", async () => {
  disk.set("H.canvas", board("first"));
  const { view, owned } = open("H.canvas");
  let land = (_ok: boolean) => {};
  useCanvasCopies((path, text) => { copies.push([path, text]); return new Promise<boolean>((resolve) => { land = resolve; }); });
  owned.setText(board("first", "mine"));
  owned.touch();
  expect(() => boardChanged("H.canvas", board("other"))).toThrow(/not kept yet/);
  // The read the kept copy starts is slow, and answers with the board as it was then.
  let answer = (_text: string) => {}, asked = false;
  vi.mocked(api.readNote).mockImplementationOnce(() => { asked = true; return new Promise<string>((resolve) => { answer = resolve; }); });
  land(true);
  await vi.waitFor(() => expect(asked).toBe(true));
  // Another change event, read at once, shows a newer board first.
  disk.set("H.canvas", board("third"));
  vi.mocked(api.readNote).mockImplementation(async (path: string) => disk.get(path)!);
  if (checkBoard) checkBoard("H.canvas");
  else boardChanged("H.canvas", board("third"));
  await vi.waitFor(() => expect(view.replace).toHaveBeenCalledWith(board("third"), board("first")));
  answer(board("other"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(view.replace).toHaveBeenCalledTimes(1);
  expect(owned.dirty).toBe(false);
  expect(copies).toHaveLength(1);
});

test("a change event that shows this page's own write in flight is not a change (review r4)", async () => {
  disk.set("F.canvas", board("first"));
  const { view, owned } = open("F.canvas");
  let landed = () => {};
  vi.mocked(api.writeNote).mockImplementationOnce((path: string, text: string) => new Promise<void>((resolve) => { disk.set(path, text); landed = resolve; }));
  owned.setText(board("first", "mine"));
  owned.touch();
  void owned.flush();
  await vi.waitFor(() => expect(disk.get("F.canvas")).toBe(board("first", "mine")));
  owned.setText(board("first", "mine", "more"));
  owned.touch();
  expect(boardChanged("F.canvas", board("first", "mine"))).toBe(true);
  expect(copies).toEqual([]);
  expect(view.replace).not.toHaveBeenCalled();
  landed();
});

test("a board handed off at a quit or a vault switch carries its base (review r4)", () => {
  disk.set("G.canvas", board("first"));
  const { owned } = open("G.canvas");
  owned.setText(board("first", "mine"));
  owned.touch();
  expect(snapshotCanvases()).toEqual([expect.objectContaining({ path: "G.canvas", text: board("first", "mine"), base: board("first") })]);
});

test("a board read from before this page's save landed is read again, and the callers of one a newer read overtook get that read's reply (review r6, r7)", async () => {
  disk.set("I.canvas", board("first"));
  const { owned } = open("I.canvas");
  const took: string[] = [];
  let answer = (_text: string) => {};
  vi.mocked(api.readNote).mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve; }));
  readBoard("I.canvas", (text) => took.push(text));
  // This page saves while that read is out, and the read answers with the board from before.
  owned.setText(board("first", "mine"));
  owned.touch();
  await owned.flush();
  vi.mocked(api.readNote).mockImplementation(async (path: string) => disk.get(path)!);
  answer(board("first"));
  await vi.waitFor(() => expect(took).toEqual([board("first", "mine")]));
  // A newer read overtakes a slow one: the slow reply is not taken, and its caller gets the newer one.
  let late = (_text: string) => {};
  vi.mocked(api.readNote).mockImplementationOnce(() => new Promise<string>((resolve) => { late = resolve; }));
  readBoard("I.canvas", (text) => took.push(`slow ${text}`));
  readBoard("I.canvas", (text) => took.push(text));
  await vi.waitFor(() => expect(took).toHaveLength(3));
  late(board("first"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(took).toEqual([board("first", "mine"), `slow ${board("first", "mine")}`, board("first", "mine")]);
});

test("two splits' first reads of one board, answered in the order they were sent, both get the board (review r7)", async () => {
  disk.set("Q.canvas", board("first"));
  let reads = 0;
  // The backend answers reads in order, each a moment after it was sent.
  vi.mocked(api.readNote).mockImplementation((path: string) => new Promise<string>((resolve, reject) => {
    if (++reads > 40) { reject(new Error("too many reads")); return; }
    setTimeout(() => resolve(disk.get(path)!), 1);
  }));
  // As a view's first read did in review r6: an overtaken read reads again.
  const shown: string[][] = [[], []];
  const load = (split: number) => readBoard("Q.canvas", (text) => shown[split].push(text), () => load(split));
  load(0);
  load(1);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(shown).toEqual([[board("first")], [board("first")]]);
  expect(reads).toBeLessThanOrEqual(2);
});

test("a rename retries from the reconciled disk and an older split read cannot undo it", async () => {
  const path = "Links.canvas";
  vi.mocked(api.writeNote).mockClear();
  const initial = board("[[Old]]"), outside = board("[[Old]]", "outside");
  const change = (text: string) => text.replace("[[Old]]", "[[New]]");
  disk.set(path, initial);
  const { view, owned } = open(path);
  let late = (_text: string) => {};
  const took = vi.fn();
  vi.mocked(api.readNote).mockImplementationOnce(() => new Promise<string>(resolve => { late = resolve; }));
  readBoard(path, took);
  const failed = stageCanvasLinks(path, outside, change(outside), change);
  expect(view.replace).toHaveBeenCalledWith(outside, initial);
  owned.setText(board("[[Old]]", "outside", "typed"));
  owned.touch();
  expect(snapshotCanvases()[0].base).toBe(outside);
  expect(await owned.flush()).toBe(false);
  expect(api.writeNote).not.toHaveBeenCalled();
  vi.mocked(api.readNote).mockImplementation(async () => disk.get(path)!);
  failed?.(false);
  expect(view.move).not.toHaveBeenCalled();
  const success = stageCanvasLinks(path, outside, change(outside), change);
  disk.set(path, change(outside));
  success?.(true);
  late(initial);
  await vi.waitFor(() => expect(took).toHaveBeenCalledWith(change(outside)));
  expect(took).toHaveBeenCalledTimes(1);
  expect(view.move).toHaveBeenCalledOnce();
  expect(snapshotCanvases()[0].base).toBe(change(outside));
  expect(await owned.flush()).toBe(true);
  expect(disk.get(path)).toBe(board("[[New]]", "outside", "typed"));
});
