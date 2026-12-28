// S1208 RA review r2: writers with no editor open on the note write only over the text they
// last saw, as an editor save does. A save queued during a vault switch keeps its base through
// the queue (and a page reload), and a link update keeps the text it was computed from. A newer
// version from another writer is merged by lines; where both changed the same lines the queued
// lines are kept and the other version is kept as a conflicted copy.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type FileEntry } from "./api";
import { updateNoteText } from "./fileOps";
import { NoteEditors } from "./noteEditors";
import { createOwnedSaves } from "./ownedSave";
import { sealWrites, unsealWrites } from "./saveSeal";
import { bumpPathGen, resetBackendRootForTests, setBackendRoot, setPageVault } from "./vaultRoot";
import { flushHandoff, preserveAccepted, resetHandoffForTests, setBoardCopier, setDirtyCapture, writeVaultNote } from "./vaultWrite";
import type { Workspace } from "./workspace";

vi.mock("./api", () => ({
  isTauri: false,
  api: { readNote: vi.fn(), writeNote: vi.fn(), createNote: vi.fn() },
}));

type VaultModule = typeof import("./vaultWrite");
const store = new Map<string, string>();
/** Keys whose removal storage refuses, for a test. */
let refuseRemove: (key: string) => boolean = () => false;
/** Writes storage refuses, for a test. */
let refuseSet: (key: string, value: string) => boolean = () => false;
let disk: Map<string, string>;
const entry = (path: string): FileEntry => ({ path, name: path, is_dir: false, mtime_ms: 0, ctime_ms: 0, size: 1 });
const copies = () => [...disk.keys()].filter((path) => path.includes("(conflicted copy"));
const editorForm = (text: string) => text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  refuseRemove = () => false;
  refuseSet = () => false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { if (refuseSet(key, value)) throw new Error("full"); store.set(key, value); },
    removeItem: (key: string) => { if (refuseRemove(key)) throw new Error("refused"); store.delete(key); },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() { return store.size; },
    clear: () => { store.clear(); },
  });
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number, ...rest: unknown[]) => globalThis.setTimeout(fn, ms, ...rest),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  disk = new Map();
  vi.mocked(api.readNote).mockImplementation(async (path: string) => {
    const text = disk.get(path);
    if (text === undefined) throw new Error(`not found: ${path}`);
    return text;
  });
  // As the backend: with a base, the note is replaced only while it holds that text.
  vi.mocked(api.writeNote).mockImplementation(async (path, content, _expected, _vault, _approved, base) => {
    const now = disk.get(path);
    if (base !== undefined && now !== undefined && editorForm(now) !== editorForm(base)) throw new Error(`note-changed-since-read\n${editorForm(now)}`);
    disk.set(path, content);
  });
  vi.mocked(api.createNote).mockImplementation(async (path, content) => {
    if (disk.has(path)) throw new Error(`already exists: ${path}`);
    disk.set(path, content);
    return entry(path);
  });
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
});

afterEach(() => {
  unsealWrites();
  resetHandoffForTests();
  resetBackendRootForTests();
  setDirtyCapture(() => []);
  setBoardCopier(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a save queued during a vault switch keeps its base: an outside edit before the replay is merged", async () => {
  disk.set("A.md", "a\nb\nc synced");
  sealWrites();
  // The editor's snapshot, taken while writes wait for the switch. It was typed over "a\nb\nc".
  expect(await writeVaultNote("A.md", "a typed\nb\nc", undefined, undefined, "/vault-a", undefined, undefined, undefined, "a\nb\nc")).toBe("queued");
  unsealWrites();
  expect(await flushHandoff()).toBe(true);
  expect(disk.get("A.md")).toBe("a typed\nb\nc synced");
  expect(copies()).toEqual([]);
});

test("a replay whose lines the outside edit also changed keeps the queued lines and the other version as a copy", async () => {
  disk.set("Plan.md", "Meet at 9\n\n## Notes\nfrom phone\n");
  sealWrites();
  await writeVaultNote("Plan.md", "Meet at 11\n\n## Notes\n", undefined, undefined, "/vault-a", undefined, undefined, undefined, "Meet at 10\n\n## Notes\n");
  unsealWrites();
  expect(await flushHandoff()).toBe(true);
  expect(disk.get("Plan.md")).toBe("Meet at 11\n\n## Notes\nfrom phone\n");
  expect(copies()).toEqual([expect.stringMatching(/^Plan \(conflicted copy \d{4}-\d\d-\d\d \d{4}\)\.md$/)]);
  expect(disk.get(copies()[0])).toBe("Meet at 9\n\n## Notes\nfrom phone\n");
});

test("the base survives the switch's page reload: the new page's replay merges too", async () => {
  vi.useFakeTimers(); // the editor's own save timer never runs here: the queue is what is tested
  // The editor's dirty snapshot, captured when the switch hands the page off.
  const notes = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved: vi.fn() });
  disk.set("A.md", "a\nb\nc");
  await notes.load("A.md");
  sealWrites();
  notes.change("A.md", { changes: { from: 1, insert: " typed" }, userEvent: "input.type" });
  expect(notes.snapshot()).toEqual([expect.objectContaining({ path: "A.md", text: "a typed\nb\nc", base: "a\nb\nc" })]);
  setDirtyCapture(() => notes.snapshot());
  expect(preserveAccepted("/vault-a")).toBe(true);
  // A sync client writes while Grove is away from the vault.
  disk.set("A.md", "a\nb\nc synced");
  unsealWrites();
  // @ts-expect-error Vite query instance: a new page reading the stored queue
  const next = (await import("./vaultWrite.ts?window=replay-base")) as VaultModule;
  expect(next.queuedNote("/vault-a", "A.md")).toBe("a typed\nb\nc");
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("A.md")).toBe("a typed\nb\nc synced");
});

test("a link update on a note that is not open merges an outside edit made after it read the note", async () => {
  const ws = { editors: { doc: () => undefined }, vault: { written: vi.fn() } } as unknown as Workspace;
  const read = "See [[Old]]\n\nnotes";
  disk.set("Ref.md", "See [[Old]]\n\nnotes\nfrom phone");
  await updateNoteText(ws, "Ref.md", "See [[New]]\n\nnotes", read);
  expect(disk.get("Ref.md")).toBe("See [[New]]\n\nnotes\nfrom phone");
  expect(copies()).toEqual([]);
  // The same line changed outside too: the rewritten line is kept, the other version is a copy.
  disk.set("Ref.md", "See [[Old]] today\n\nnotes\nfrom phone");
  await updateNoteText(ws, "Ref.md", "See [[Newer]]\n\nnotes\nfrom phone", "See [[New]]\n\nnotes\nfrom phone");
  expect(disk.get("Ref.md")).toBe("See [[Newer]]\n\nnotes\nfrom phone");
  expect(disk.get(copies()[0])).toBe("See [[Old]] today\n\nnotes\nfrom phone");
});

test("a replay the backend wrote beside another writer's copy is acknowledged, not retried", async () => {
  // S1208 RA review r3: the save is written and the other version kept as a copy.
  disk.set("A.md", "a\nb\nc");
  sealWrites();
  await writeVaultNote("A.md", "a typed\nb\nc", undefined, undefined, "/vault-a", undefined, undefined, undefined, "a\nb\nc");
  unsealWrites();
  vi.mocked(api.writeNote).mockImplementationOnce(async (path, content) => {
    disk.set(path, content);
    throw new Error("note-saved-other-kept\nA (conflicted copy 2026-12-08 1500).md");
  });
  expect(await flushHandoff()).toBe(true);
  expect(disk.get("A.md")).toBe("a typed\nb\nc");
  expect(vi.mocked(api.writeNote)).toHaveBeenCalledTimes(1);
});

// S1208 SK review r4: a board handed off at a quit or a vault switch is replayed as a board.
const board = (file: string, ...texts: string[]) => JSON.stringify({ nodes: [{ id: "f", type: "file", file }, ...texts.map((text, i) => ({ id: `t${i}`, type: "text", text }))], edges: [] }, null, "\t");

test("a board handed off with its base is kept as a copy, not written over a newer board (S1208 SK review r4)", async () => {
  disk.set("B.canvas", board("A.md", "first"));
  setDirtyCapture(() => [{ path: "B.canvas", text: board("A.md", "first", "mine"), gen: 1, base: board("A.md", "first") }]);
  sealWrites();
  expect(preserveAccepted("/vault-a")).toBe(true);
  // Another window saves the board while this one is away.
  disk.set("B.canvas", board("A.md", "first", "theirs"));
  unsealWrites();
  // @ts-expect-error Vite query instance: a new page reading the stored queue
  const next = (await import("./vaultWrite.ts?window=replay-board")) as VaultModule;
  const kept: [string, string][] = [];
  next.setBoardCopier?.((path, text) => { kept.push([path, text]); return true; });
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("B.canvas")).toBe(board("A.md", "first", "theirs"));
  expect(kept).toEqual([["B.canvas", board("A.md", "first", "mine")]]);
});

test("a handed-off board meets a board that only moved file cards: it is written on the new paths (S1208 SK review r4)", async () => {
  disk.set("C.canvas", board("A.md", "first"));
  setDirtyCapture(() => [{ path: "C.canvas", text: board("A.md", "first", "mine"), gen: 1, base: board("A.md", "first") }]);
  sealWrites();
  expect(preserveAccepted("/vault-a")).toBe(true);
  disk.set("C.canvas", board("B.md", "first"));
  unsealWrites();
  // @ts-expect-error Vite query instance: a new page reading the stored queue
  const next = (await import("./vaultWrite.ts?window=replay-board-moved")) as VaultModule;
  const kept: string[] = [];
  next.setBoardCopier?.((path) => { kept.push(path); return true; });
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("C.canvas")).toBe(board("B.md", "first", "mine"));
  expect(kept).toEqual([]);
});

// S1208 SK review r5: two windows hand off independent edits of one board. A record's generation
// is its own page's count, so neither may retire the other; the startup replay writes one over
// its base and keeps the other as a conflicted copy.
async function twoWindows(load: { second: () => Promise<unknown>; next: () => Promise<unknown> }, genFirst: number, genSecond: number) {
  disk.set("D.canvas", board("A.md", "first"));
  sealWrites();
  setDirtyCapture(() => [{ path: "D.canvas", text: board("A.md", "first", "left"), gen: genFirst, base: board("A.md", "first") }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  const second = (await load.second()) as VaultModule;
  second.setDirtyCapture(() => [{ path: "D.canvas", text: board("A.md", "first", "right"), gen: genSecond, base: board("A.md", "first") }]);
  expect(second.preserveAccepted("/vault-a")).toBe(true);
  unsealWrites();
  const next = (await load.next()) as VaultModule;
  next.setBoardCopier?.(async () => false);
  expect(await next.flushHandoff()).toBe(true);
  const texts = [disk.get("D.canvas"), ...copies().map((path) => disk.get(path))].sort();
  expect(texts).toEqual([board("A.md", "first", "left"), board("A.md", "first", "right")]);
  expect(copies()).toHaveLength(1);
  expect(await next.flushHandoff()).toBe(true);
  expect(copies()).toHaveLength(1);
}

test("two windows hand off independent edits of one board: the later one does not retire the other (S1208 SK review r5)", async () => {
  await twoWindows({
    // @ts-expect-error Vite query instance: the second window
    second: () => import("./vaultWrite.ts?window=independent-equal-second"),
    // @ts-expect-error Vite query instance: the next start
    next: () => import("./vaultWrite.ts?window=independent-equal-next"),
  }, 1, 1);
});

test("two independent handoff records of one board both reach the next start: one is written, the other kept as a copy (S1208 SK review r5)", async () => {
  await twoWindows({
    // @ts-expect-error Vite query instance: the second window
    second: () => import("./vaultWrite.ts?window=independent-older-second"),
    // @ts-expect-error Vite query instance: the next start
    next: () => import("./vaultWrite.ts?window=independent-older-next"),
  }, 3, 1);
});

test("one window's later record of a board it wrote over still replaces its earlier one", async () => {
  disk.set("E.canvas", board("A.md", "first"));
  sealWrites();
  setDirtyCapture(() => [{ path: "E.canvas", text: board("A.md", "first", "one"), gen: 1, base: board("A.md", "first") }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  // @ts-expect-error Vite query instance: a second window that saw the first window's text
  const second = (await import("./vaultWrite.ts?window=follow-second")) as VaultModule;
  second.setDirtyCapture(() => [{ path: "E.canvas", text: board("A.md", "first", "one two"), gen: 2, base: board("A.md", "first", "one") }]);
  expect(second.preserveAccepted("/vault-a")).toBe(true);
  unsealWrites();
  disk.set("E.canvas", board("A.md", "first", "one"));
  // @ts-expect-error Vite query instance: the next start
  const next = (await import("./vaultWrite.ts?window=follow-next")) as VaultModule;
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("E.canvas")).toBe(board("A.md", "first", "one two"));
  expect(copies()).toEqual([]);
});

// S1208 SK review r6: between two windows the base, not the generation, says which record follows.
test("a later window's record written over a board an earlier record left is not retired by that record's higher generation (S1208 SK review r6)", async () => {
  disk.set("G.canvas", board("A.md", "first"));
  sealWrites();
  setDirtyCapture(() => [{ path: "G.canvas", text: board("A.md", "first", "A"), gen: 20, base: board("A.md", "first") }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  unsealWrites();
  // That text lands, but its record stays; a fresh window edits the board and hands it off.
  disk.set("G.canvas", board("A.md", "first", "A"));
  // @ts-expect-error Vite query instance: the second window, which loads the first one's record
  const second = (await import("./vaultWrite.ts?window=ancestry-second")) as VaultModule;
  second.setDirtyCapture(() => [{ path: "G.canvas", text: board("A.md", "first", "A", "B"), gen: 2, base: board("A.md", "first", "A") }]);
  sealWrites();
  expect(second.preserveAccepted("/vault-a")).toBe(true);
  unsealWrites();
  // @ts-expect-error Vite query instance: the next start
  const next = (await import("./vaultWrite.ts?window=ancestry-next")) as VaultModule;
  next.setBoardCopier?.(async () => false);
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("G.canvas")).toBe(board("A.md", "first", "A", "B"));
  expect(copies()).toEqual([]);
});

test("another window's record whose write failed is not retired by this page's path generation (S1208 SK review r6)", async () => {
  disk.set("H.canvas", board("A.md", "first"));
  sealWrites();
  setDirtyCapture(() => [{ path: "H.canvas", text: board("A.md", "first", "mine"), gen: 1, base: board("A.md", "first") }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  unsealWrites();
  // @ts-expect-error Vite query instance: the next start
  const next = (await import("./vaultWrite.ts?window=pathgen-next")) as VaultModule;
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("disk busy"));
  expect(await next.flushHandoff()).toBe(false);
  // A board scan or a move in this page counts the path on.
  for (let i = 0; i < 3; i++) bumpPathGen("H.canvas");
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("H.canvas")).toBe(board("A.md", "first", "mine"));
});

test("a board handed off with no base is kept as a copy beside a board that changed, and created where none is (S1208 SK review r6)", async () => {
  disk.set("J.canvas", board("A.md", "first"));
  sealWrites();
  // As a page from before S1208 SK records a board: no base.
  setDirtyCapture(() => [{ path: "J.canvas", text: board("A.md", "first", "old page"), gen: 1 }, { path: "K.canvas", text: board("A.md", "new"), gen: 1 }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  disk.set("J.canvas", board("A.md", "first", "edited elsewhere"));
  unsealWrites();
  // @ts-expect-error Vite query instance: the next start
  const next = (await import("./vaultWrite.ts?window=unbased-next")) as VaultModule;
  const kept: [string, string][] = [];
  next.setBoardCopier?.((path, text) => { kept.push([path, text]); return true; });
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("J.canvas")).toBe(board("A.md", "first", "edited elsewhere"));
  expect(kept).toEqual([["J.canvas", board("A.md", "first", "old page")]]);
  expect(disk.get("K.canvas")).toBe(board("A.md", "new"));
});

test("a copy kept for another window's record, landed while that record can't be removed, leaves a marker: no restart copies it again (S1208 SK review r6)", async () => {
  disk.set("L.canvas", board("A.md", "first"));
  sealWrites();
  // The second window hands off first, so neither window sees the other's record: both reach the
  // next start, and that start keeps one aside.
  // @ts-expect-error Vite query instance: the second window
  const second = (await import("./vaultWrite.ts?window=retire-second")) as VaultModule;
  second.setDirtyCapture(() => [{ path: "L.canvas", text: board("A.md", "first", "right"), gen: 2, base: board("A.md", "first") }]);
  expect(second.preserveAccepted("/vault-a")).toBe(true);
  const secondKeys = new Set(store.keys());
  setDirtyCapture(() => [{ path: "L.canvas", text: board("A.md", "first", "left"), gen: 1, base: board("A.md", "first") }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  const firstKeys = [...store.keys()].filter((key) => !secondKeys.has(key));
  expect(firstKeys.length).toBeGreaterThan(0);
  unsealWrites();
  // The first window's record (the lower generation) is the one kept as a copy. Storage refuses to
  // remove it, and to store the copy's own record: the copy lands before its record is stored.
  refuseRemove = (key) => firstKeys.includes(key);
  refuseSet = (_key, value) => value.includes('"content"');
  // @ts-expect-error Vite query instance: the next start
  const next = (await import("./vaultWrite.ts?window=retire-next")) as VaultModule;
  next.setBoardCopier?.(async () => false);
  await next.flushHandoff();
  expect(disk.get("L.canvas")).toBe(board("A.md", "first", "right"));
  expect(copies().map((path) => disk.get(path))).toEqual([board("A.md", "first", "left")]);
  // @ts-expect-error Vite query instance: a restart while that record is still there
  const again = (await import("./vaultWrite.ts?window=retire-again")) as VaultModule;
  again.setBoardCopier?.(async () => false);
  expect(await again.flushHandoff()).toBe(true);
  expect(copies()).toHaveLength(1);
  expect(disk.get("L.canvas")).toBe(board("A.md", "first", "right"));
});

/** A board's owner in this page whose first save failed, handed off as a vault switch does. */
async function handedOffBoard(path: string) {
  disk.set(path, board("A.md", "first"));
  const saves = createOwnedSaves(0, { conflict: () => null });
  const view = saves.attach(path);
  view.setBase(board("A.md", "first"));
  view.setText(board("A.md", "first", "mine"));
  view.touch();
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("disk busy"));
  expect(await view.flush()).toBe(false);
  setDirtyCapture(() => saves.snapshot());
  sealWrites();
  expect(preserveAccepted("/vault-a")).toBe(true);
  unsealWrites();
  setDirtyCapture(() => []);
  return { saves, view };
}

test("a board's record is not retired in the page that handed it off by a path count no save of its edit reached (S1208 SK review r7)", async () => {
  const { saves } = await handedOffBoard("M.canvas");
  // The page's own copy of the edit goes (its tab is closed and discarded): the record is the
  // only one. A file-card scan of the board, which carries only the board on disk, counts on.
  saves.discard(() => true);
  for (let i = 0; i < 3; i++) bumpPathGen("M.canvas");
  expect(await flushHandoff()).toBe(true);
  expect(disk.get("M.canvas")).toBe(board("A.md", "first", "mine"));
});

test("a board's record is retired by a later save of the page that holds its edit, and not by one after the edit was dropped (S1208 SK review r7)", async () => {
  const { view } = await handedOffBoard("N.canvas");
  view.setText(board("A.md", "first", "mine", "more"));
  view.touch();
  expect(await view.flush()).toBe(true);
  // That save holds the record's edit: the record goes, with nothing written and no copy.
  const kept: string[] = [];
  setBoardCopier(async (_path, text) => { kept.push(text); return true; });
  expect(await flushHandoff()).toBe(true);
  expect(disk.get("N.canvas")).toBe(board("A.md", "first", "mine", "more"));
  expect(kept).toEqual([]);
  // The edit is dropped (another writer replaced the board) before a later save lands: that save
  // does not hold it, so its record is checked against the board and kept as a copy.
  const second = await handedOffBoard("O.canvas");
  second.view.drop();
  disk.set("O.canvas", board("A.md", "outside"));
  second.view.setBase(board("A.md", "outside"));
  second.view.setText(board("A.md", "outside", "later"));
  second.view.touch();
  expect(await second.view.flush()).toBe(true);
  expect(await flushHandoff()).toBe(true);
  expect(disk.get("O.canvas")).toBe(board("A.md", "outside", "later"));
  expect(kept).toEqual([board("A.md", "first", "mine")]);
});

test("a checked drawing handed off before a rename keeps both JSON documents intact on conflict", async () => {
  const path = "Sketch.excalidraw", base = '{"elements":[]}';
  const mine = '{"elements":[{"text":"[[Old]]"}]}', outside = '{"elements":[{"text":"outside [[New]]"}]}';
  disk.set(path, base);
  sealWrites();
  setDirtyCapture(() => [{ path, text: mine, gen: 1, base }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  setDirtyCapture(() => []);
  disk.set(path, outside);
  unsealWrites();
  const kept: string[] = [];
  setBoardCopier((_path, text) => { kept.push(text); return true; });
  expect(await flushHandoff()).toBe(true);
  expect(disk.get(path)).toBe(outside);
  expect(kept).toEqual([mine]);
});

test("a drawing handed off with no base is kept as a copy beside a drawing changed elsewhere, not written over it (S1208 SK review r8)", async () => {
  disk.set("D.excalidraw", "drawing first");
  sealWrites();
  // A drawing record from before checked saves.
  setDirtyCapture(() => [{ path: "D.excalidraw", text: "drawing mine", gen: 1 }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  setDirtyCapture(() => []);
  disk.set("D.excalidraw", "drawing saved elsewhere");
  unsealWrites();
  // @ts-expect-error Vite query instance: the next start
  const next = (await import("./vaultWrite.ts?window=drawing-next")) as VaultModule;
  const kept: [string, string][] = [];
  next.setBoardCopier?.((path, text) => { kept.push([path, text]); return true; });
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("D.excalidraw")).toBe("drawing saved elsewhere");
  expect(kept).toEqual([["D.excalidraw", "drawing mine"]]);
});

test("a drawing's record whose edit was dropped before a later save is kept as a copy, not written over that save (S1208 SK review r8)", async () => {
  disk.set("E.excalidraw", "drawing first");
  const saves = createOwnedSaves(0);
  const view = saves.attach("E.excalidraw");
  view.setText("drawing mine");
  view.touch();
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("disk busy"));
  expect(await view.flush()).toBe(false);
  setDirtyCapture(() => saves.snapshot());
  sealWrites();
  expect(preserveAccepted("/vault-a")).toBe(true);
  unsealWrites();
  setDirtyCapture(() => []);
  // Another program replaced the drawing; the page drops its edit and saves a later one.
  view.drop();
  disk.set("E.excalidraw", "drawing outside");
  view.setText("drawing later");
  view.touch();
  expect(await view.flush()).toBe(true);
  const kept: string[] = [];
  setBoardCopier(async (_path, text) => { kept.push(text); return true; });
  expect(await flushHandoff()).toBe(true);
  expect(disk.get("E.excalidraw")).toBe("drawing later");
  expect(kept).toEqual(["drawing mine"]);
});

// S1208 SK review r9: two windows hand off different edits of one drawing (no base) while a third
// program saved a newer one. Neither window's record may retire the other's by its generation,
// whether the later one is stored with the earlier one there or both reach the next start.
async function twoDrawings(load: { second: () => Promise<unknown>; next: () => Promise<unknown> }, genFirst: number, genSecond: number) {
  disk.set("F.excalidraw", "drawing first");
  sealWrites();
  setDirtyCapture(() => [{ path: "F.excalidraw", text: "drawing left", gen: genFirst }]);
  expect(preserveAccepted("/vault-a")).toBe(true);
  setDirtyCapture(() => []);
  const second = (await load.second()) as VaultModule;
  second.setDirtyCapture(() => [{ path: "F.excalidraw", text: "drawing right", gen: genSecond }]);
  expect(second.preserveAccepted("/vault-a")).toBe(true);
  disk.set("F.excalidraw", "drawing newer");
  unsealWrites();
  const next = (await load.next()) as VaultModule;
  const kept: string[] = [];
  next.setBoardCopier?.((_path, text) => { kept.push(text); return true; });
  expect(await next.flushHandoff()).toBe(true);
  expect(disk.get("F.excalidraw")).toBe("drawing newer");
  expect([...kept, ...copies().map((path) => disk.get(path))].sort()).toEqual(["drawing left", "drawing right"]);
  expect(copies().every((path) => path.endsWith(".excalidraw"))).toBe(true);
  // A restart finds nothing left to keep again.
  expect(await next.flushHandoff()).toBe(true);
  expect([...kept, ...copies()]).toHaveLength(2);
}

test("two windows' different edits of one drawing, the later one stored over the other's record, both survive beside a newer drawing (S1208 SK review r9)", async () => {
  await twoDrawings({
    // @ts-expect-error Vite query instance: the second window
    second: () => import("./vaultWrite.ts?window=drawings-later-second"),
    // @ts-expect-error Vite query instance: the next start
    next: () => import("./vaultWrite.ts?window=drawings-later-next"),
  }, 1, 3);
});

test("two windows' different edits of one drawing that both reach the next start both survive beside a newer drawing (S1208 SK review r9)", async () => {
  await twoDrawings({
    // @ts-expect-error Vite query instance: the second window
    second: () => import("./vaultWrite.ts?window=drawings-older-second"),
    // @ts-expect-error Vite query instance: the next start
    next: () => import("./vaultWrite.ts?window=drawings-older-next"),
  }, 3, 1);
});

// S1208 RY and SK together (merge of main b0678776): RY makes a cell's change from the queued record itself
// and follows a move with a replay still out; SK tells two pages' records apart by their bases.
const queueHere = async (path: string, text: string, gen: number, base?: string) => {
  sealWrites();
  expect(await writeVaultNote(path, text, undefined, gen, "/vault-a", undefined, undefined, undefined, base)).toBe("queued");
  unsealWrites();
};
for (const [name, text, load] of [
  // @ts-expect-error Vite query instance
  ["other text", "two\n", () => import("./vaultWrite.ts?window=ry-int-made-from")],
  // @ts-expect-error Vite query instance
  ["the text that record was based on", "zero\n", () => import("./vaultWrite.ts?window=ry-int-made-back")],
] as const) {
  test(`a change made from another window's queued record, to ${name}, takes its place: written once, no conflicted copy, nothing left`, async () => {
    disk.set("N.md", "zero\n");
    await queueHere("N.md", "one\n", 1, "zero\n");
    // This page's own count for the path is higher; it says nothing about the other window's record.
    for (let i = 0; i < 5; i++) bumpPathGen("N.md");
    const next = (await load()) as VaultModule;
    const start = next.pendingNote("/vault-a", "N.md");
    expect(start).toMatchObject({ text: "one\n", base: "zero\n" });
    expect(await next.writeNoteFrom("N.md", text, start!, undefined, "/vault-a")).toBe("sent");
    expect(disk.get("N.md")).toBe(text);
    expect(await next.flushHandoff()).toBe(true);
    expect([...disk.keys()]).toEqual(["N.md"]);
    expect(api.createNote).not.toHaveBeenCalled();
    expect([...store.keys()]).toEqual([]);
    next.resetHandoffForTests();
  });
}

for (const [fate, load] of [
  // @ts-expect-error Vite query instance
  ["moved", () => import("./vaultWrite.ts?window=ry-int-board-moved")],
  // @ts-expect-error Vite query instance
  ["deleted", () => import("./vaultWrite.ts?window=ry-int-board-deleted")],
] as const) {
  test(`a board handed off with no base, ${fate} while its replay reads it: the old name isn't written again`, async () => {
    disk.set("Old.canvas", "{\"nodes\":[]}");
    await queueHere("Old.canvas", "{\"nodes\":[1]}", 1);
    const next = (await load()) as VaultModule;
    const kept: string[][] = [];
    next.setBoardCopier((path, text) => { kept.push([path, text]); return true; });
    let answer!: () => void;
    vi.mocked(api.readNote).mockImplementationOnce(() => new Promise((_, reject) => { answer = () => reject(new Error("not found")); }));
    const flush = next.flushHandoff();
    await vi.waitFor(() => expect(answer).toBeDefined());
    const old = disk.get("Old.canvas")!;
    disk.delete("Old.canvas");
    if (fate === "moved") {
      disk.set("New.canvas", old);
      next.retargetHandoff("/vault-a", (path) => path === "Old.canvas", () => "New.canvas");
    } else next.discardHandoff("/vault-a", (path) => path === "Old.canvas");
    answer();
    expect(await flush).toBe(true);
    expect(kept).toEqual(fate === "moved" ? [["New.canvas", "{\"nodes\":[1]}"]] : []);
    expect([...disk.keys()]).toEqual(fate === "moved" ? ["New.canvas"] : []);
    expect([...store.keys()]).toEqual([]);
    next.resetHandoffForTests();
  });
}
