// Edits that arrive after a vault seal, a peer thaw, a delete, or a second
// drawing view. Each one used to land in the wrong vault, get dropped, or
// overwrite a newer scene. No window is opened.
import { resetEditGateForTests } from "./editGate";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./api";
import { attachCanvas, boardChanged, discardCanvases, holdCanvases, releaseCanvases, trackCanvas, useCanvasCopies } from "./canvas/pending";
import { attachDrawing, commitDrawing, discardDrawings, drawingsPending, saveDrawings, trackDrawing, useDrawingCopies } from "./drawing/pending";
import { deleteFile, keepCanvasCopy, renameFile, updateNoteText } from "./fileOps";
import { keepFailedSave, trackWork } from "./editGate";
import { updateLinks } from "./links/update";
import { NoteEditors } from "./noteEditors";
import { coordinatePaths, installPathBarrier, usePathPeers } from "./pathBarrier";
import { sealWrites, unsealWrites, writesSealed } from "./saveSeal";
import { type EventBus } from "./vaultSwitch";
import { backendRoot, resetBackendRootForTests } from "./vaultRoot";
import { resetHoldsForTests } from "./holdDrain";
import { resetHandoffForTests } from "./vaultWrite";
import { settings } from "./settings/store";
import { notice } from "./shell/notice";
import {
  commitVaultSwitch,
  createVaultCoordinator,
  installVaultSwitch,
  localSaveBus,
  resetVaultSwitchForTests,
} from "./vaultSwitch";
import type { Workspace } from "./workspace";

vi.mock("./shell/notice", () => ({ notice: vi.fn() }));
vi.mock("./api", () => ({
  isTauri: false,
  api: {
    readNote: vi.fn(),
    noteVersion: vi.fn(),
    writeNote: vi.fn(),
    writeConfig: vi.fn(),
    deletePath: vi.fn(),
    renamePath: vi.fn(),
    linkSources: vi.fn(),
    createNote: vi.fn(),
  },
}));

const events = { shown() {}, loaded() {}, changed() {}, saved: vi.fn() };
const handoffDisk = new Map<string, string>();

function editors() {
  return new NoteEditors({} as never, events);
}

function renameWs(notes: NoteEditors, path: string): Workspace {
  return {
    vault: { isFolder: () => false, files: [{ path }], notes: [], fileRefs: () => [] },
    editors: notes,
    followMove: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
  } as unknown as Workspace;
}

beforeEach(() => {
  vi.clearAllMocks();
  handoffDisk.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => handoffDisk.get(key) ?? null,
    setItem: (key: string, value: string) => { handoffDisk.set(key, value); },
    removeItem: (key: string) => { handoffDisk.delete(key); },
    key: (index: number) => [...handoffDisk.keys()][index] ?? null,
    get length() { return handoffDisk.size; },
    clear: () => { handoffDisk.clear(); },
  });
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number, ...rest: unknown[]) => globalThis.setTimeout(fn, ms, ...rest),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  vi.mocked(api.readNote).mockResolvedValue("old");
  vi.mocked(api.writeConfig).mockResolvedValue(undefined);
  vi.mocked(api.deletePath).mockResolvedValue(undefined);
  vi.mocked(api.renamePath).mockResolvedValue(undefined);
  vi.mocked(api.linkSources).mockResolvedValue([]);
});

afterEach(async () => {
  // A path hold is tracked work until DONE (S1208 RA review r15); a test whose peer never
  // sends it must not leave that work to the next test.
  resetEditGateForTests();
  resetVaultSwitchForTests();
  unsealWrites();
  resetHandoffForTests();
  resetHoldsForTests();
  resetBackendRootForTests();
  usePathPeers(undefined);
  discardCanvases(() => true);
  discardDrawings(() => true);
  vi.useRealTimers();
  if (settings.get("app.json").showLineNumber) {
    vi.mocked(api.writeConfig).mockResolvedValue(undefined);
    settings.set("app.json", "showLineNumber", false);
    await settings.flush();
  }
});

test("an edit typed after the new vault starts opening is written back to the old one", async () => {
  vi.useFakeTimers();
  let root = "/vault-a";
  const writes: { text: string; root: string }[] = [];
  vi.mocked(api.writeNote).mockImplementation(async (_path, text) => { writes.push({ text, root }); });
  const notes = editors();
  await notes.load("Note.md");
  const open = vi.fn(async (path: string) => {
    root = path;
    if (path === "/vault-b") notes.change("Note.md", { changes: { from: 0, to: 3, insert: "late" } });
    return { path, name: "B" };
  });
  const reload = vi.fn();
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    vault: () => "/vault-a",
    open,
    reload,
  })).resolves.toBe(false);
  expect(open).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenLastCalledWith("/vault-a", false);
  expect(reload).not.toHaveBeenCalled();
  expect(writes.some((w) => w.text === "late" && w.root === "/vault-a")).toBe(true);
  expect(writes.some((w) => w.root === "/vault-b")).toBe(false);
  expect(writesSealed()).toBe(false);
});

// S1208 SI review r5: the root ends in U+0085, which JS trim keeps and Rust trim drops. A typed
// request with the same text opens the trimmed sibling; the rollback must still put back the
// exact root, through restore, not through the request's typed open.
test("a rolled-back switch restores the exact old root even when the request has the same text", async () => {
  vi.useFakeTimers();
  const old = "/tmp/grove-s1208-si-root\u0085";
  const notes = editors();
  await notes.load("Note.md");
  const open = vi.fn(async (_path: string) => {
    // The backend trimmed the typed text and installed the sibling; then an edit forces a rollback.
    notes.change("Note.md", { changes: { from: 0, to: 3, insert: "late" } });
    return { path: "/tmp/grove-s1208-si-root", name: "sibling" };
  });
  const restore = vi.fn(async (path: string) => ({ path, name: "root" }));
  await expect(commitVaultSwitch(old, false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    vault: () => old,
    open,
    restore,
    reload: vi.fn(),
  })).resolves.toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(old, false);
  expect(restore).toHaveBeenCalledTimes(1);
  expect(restore).toHaveBeenCalledWith(old);
  expect(backendRoot()).toBe(old);
});

test("a pop-out edit after its ack is written to the old vault", async () => {
  vi.useFakeTimers();
  let root = "/vault-a";
  const writes: { text: string; root: string }[] = [];
  vi.mocked(api.writeNote).mockImplementation(async (_path, text) => { writes.push({ text, root }); });
  const bus = localSaveBus();
  const popout = editors();
  await popout.load("Note.md");
  const reload = vi.fn();
  await installVaultSwitch({
    flushNotes: () => popout.flush(),
    dirty: () => popout.hasUnsaved(),
    reload,
  }, { bus, self: "note-1" });
  const open = vi.fn(async (path: string) => {
    root = path;
    if (path === "/vault-b") popout.change("Note.md", { changes: { from: 0, to: 3, insert: "from-peer" } });
    return { path, name: "B" };
  });
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open,
    reload() {},
  }, { bus, others: ["note-1"], self: "main" })).resolves.toBe(false);
  expect(open).toHaveBeenLastCalledWith("/vault-a", false);
  expect(writesSealed()).toBe(false);
  await vi.advanceTimersByTimeAsync(300);
  expect(writes).toContainEqual({ text: "from-peer", root: "/vault-a" });
  expect(writes.some((w) => w.root === "/vault-b")).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});

test("an unloaded note written while the new vault is opening stays on the old vault", async () => {
  vi.useFakeTimers();
  let root = "/vault-a";
  const writes: { text: string; root: string }[] = [];
  vi.mocked(api.writeNote).mockImplementation(async (_path, text) => { writes.push({ text, root }); });
  const notes = editors();
  const ws = { editors: notes, vault: { written: vi.fn() } } as unknown as Workspace;
  const open = vi.fn(async (path: string) => {
    root = path;
    if (path === "/vault-b") await updateNoteText(ws, "Note.md", "from-links");
    return { path, name: "B" };
  });
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open,
    reload() {},
  })).resolves.toBe(false);
  expect(writes).toEqual([{ text: "from-links", root: "/vault-a" }]);
  expect(open).toHaveBeenLastCalledWith("/vault-a", false);
});

test("a slow peer learns the switch was cancelled and its next edit still saves", async () => {
  vi.useFakeTimers();
  let peerSealed = false;
  const peer = createVaultCoordinator({
    seal: () => { peerSealed = true; },
    unseal: () => { peerSealed = false; },
    sealed: () => peerSealed,
  });
  const main = createVaultCoordinator({
    seal: () => {},
    unseal: () => {},
    sealed: () => false,
  });
  const bus = localSaveBus();
  let releaseFlush!: (ok: boolean) => void;
  const hung = new Promise<boolean>((resolve) => { releaseFlush = resolve; });
  await peer.install({
    flushNotes: () => hung,
    dirty: () => false,
    reload() {},
  }, { bus, self: "note-1" });
  const open = vi.fn(async () => ({ path: "/vault-b", name: "B" }));
  const pending = main.commit("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open,
    reload() {},
  }, { bus, others: ["note-1"], self: "main" });
  await vi.advanceTimersByTimeAsync(2_000);
  await pending;
  expect(open).not.toHaveBeenCalled();
  expect(peerSealed).toBe(false);
  let answered = false;
  await bus.listen("grove-save-ack", () => { answered = true; });
  releaseFlush(true);
  await vi.waitFor(() => expect(answered).toBe(true));
  expect(peerSealed).toBe(false);
  if (!peerSealed) await api.writeNote("Note.md", "after");
  expect(api.writeNote).toHaveBeenCalledWith("Note.md", "after");
});

test("two windows cannot open two vaults for one switch", async () => {
  const bus = localSaveBus();
  let aSealed = false;
  let bSealed = false;
  const a = createVaultCoordinator({
    seal: () => { aSealed = true; },
    unseal: () => { aSealed = false; },
    sealed: () => aSealed,
  });
  const b = createVaultCoordinator({
    seal: () => { bSealed = true; },
    unseal: () => { bSealed = false; },
    sealed: () => bSealed,
  });
  const quiet = { flushNotes: async () => true, dirty: () => false, reload() {} };
  await a.install(quiet, { bus, self: "a" });
  await b.install(quiet, { bus, self: "b" });
  const opens: string[] = [];
  await Promise.all([
    a.commit("/vault-a", false, { ...quiet, vault: () => "/old", open: async (path) => { opens.push(path); return { path, name: "" }; } }, { bus, others: ["b"], self: "a" }),
    b.commit("/vault-b", false, { ...quiet, vault: () => "/old", open: async (path) => { opens.push(path); return { path, name: "" }; } }, { bus, others: ["a"], self: "b" }),
  ]);
  expect(opens).toHaveLength(1);
  expect(opens[0] === "/vault-a" ? aSealed : bSealed).toBe(true);
});

test("a failed reload notice after the vault opened does not unseal onto the new root", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  const bus = localSaveBus();
  const wrapped = {
    listen: bus.listen.bind(bus),
    emit: (event: string, payload?: unknown) => {
      if (event === "grove-save-reload") return Promise.reject(new Error("bus"));
      return bus.emit(event, payload);
    },
  };
  const reload = vi.fn();
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    vault: () => "/vault-a",
    open: async () => ({ path: "/vault-b", name: "B" }),
    reload,
  }, { bus: wrapped, others: [], self: "main" })).resolves.toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  expect(writesSealed()).toBe(true);
  notes.change("Note.md", { changes: { from: 0, to: 3, insert: "sneak" } });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(api.writeNote).not.toHaveBeenCalled();
});

test("delete trashes the edit still waiting out its debounce", async () => {
  vi.useFakeTimers();
  const disk = new Map<string, string>([["Note.md", "old"]]);
  let trashed = "";
  vi.mocked(api.writeNote).mockImplementation(async (path: string, text: string) => { disk.set(path, text); });
  vi.mocked(api.deletePath).mockImplementation(async (path: string) => {
    trashed = disk.get(path) ?? "";
    disk.delete(path);
  });
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 0, to: 3, insert: "newest" } });
  await expect(deleteFile(renameWs(notes, "Note.md"), "Note.md", { confirmed: true })).resolves.toBe(true);
  expect(trashed).toBe("newest");
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  const calls = vi.mocked(api.writeNote).mock.calls.length;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(api.writeNote).toHaveBeenCalledTimes(calls);
});

test("an ordinary note without a mounted editor keeps a newer edit made during a flush", async () => {
  const notes = editors(), path = "Note.md";
  await notes.load(path);
  notes.change(path, { changes: { from: 3, insert: " A" } });
  const first = notes.snapshot()[0];
  let second = first;
  vi.mocked(api.writeNote).mockImplementationOnce(async () => {
    notes.change(path, { changes: { from: 5, insert: " B" } });
    second = notes.snapshot()[0];
  });
  expect(await notes.flush()).toBe(true);
  expect(second.gen).toBeGreaterThan(first.gen);
  expect(vi.mocked(api.writeNote).mock.calls.map(call => [call[1], call[5]])).toEqual([
    ["old A", "old"], ["old A B", "old A"],
  ]);
  expect(notes.snapshot()).toEqual([]);
});

test("a flush writes the drawing view that edited, not the one opened later", async () => {
  let scene = "scene-a";
  const first = attachDrawing("D.excalidraw", {
    prepare: () => scene,
    onWrote: () => { expect(first.echoing).toBe(true); },
  });
  attachDrawing("D.excalidraw", { prepare: () => "scene-b" });
  first.setBase("original");
  first.touch();
  await first.flush();
  expect(api.writeNote).toHaveBeenCalledWith("D.excalidraw", "scene-a", undefined, undefined, undefined, "original");

  let release!: () => void;
  let held = true;
  vi.mocked(api.writeNote).mockImplementation(() => held ? new Promise<void>((resolve) => { release = resolve; }) : Promise.resolve());
  scene = "a2";
  first.touch();
  const flushing = first.flush();
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledWith("D.excalidraw", "a2", undefined, undefined, undefined, "scene-a"));
  scene = "a3";
  first.setText("a3");
  first.touch();
  held = false;
  release();
  await flushing;
  expect(api.writeNote).toHaveBeenLastCalledWith("D.excalidraw", "a3", undefined, undefined, undefined, "a2");
});

test("a window that started alone still flushes when a later window renames", async () => {
  const bus = localSaveBus();
  const main = editors();
  await main.load("Old.md");
  main.change("Old.md", { changes: { from: 0, to: 3, insert: "from-main" } });
  usePathPeers({ bus, others: [], self: "main" });
  await installPathBarrier({
    hold: (under) => main.hold(under),
    release: (under) => main.release(under),
    flush: (under) => main.flush(under),
    retarget: (under, swap) => main.move(under, swap),
    discard: (under) => main.forget(under),
  });
  usePathPeers({ bus, others: ["main"], self: "note-1" });
  const order: string[] = [];
  vi.mocked(api.writeNote).mockImplementation(async (path: string, text: string) => { order.push(`write ${path} ${text}`); });
  vi.mocked(api.renamePath).mockImplementation(async () => { order.push("rename"); });
  await renameFile(renameWs(editors(), "Old.md"), "Old.md", "New");
  const wrote = order.indexOf("write Old.md from-main");
  const renamed = order.indexOf("rename");
  expect(wrote).toBeGreaterThanOrEqual(0);
  expect(renamed).toBeGreaterThan(wrote);
});

test("a pop-out's unsent edit is flushed before this window renames the file", async () => {
  const bus = localSaveBus();
  const peer = editors();
  await peer.load("Old.md");
  peer.change("Old.md", { changes: { from: 0, to: 3, insert: "from-peer" } });
  usePathPeers({ bus, others: ["note-1"], self: "main" });
  await installPathBarrier({
    hold: (under) => peer.hold(under),
    release: (under) => peer.release(under),
    flush: (under) => peer.flush(under),
    retarget: (under, swap) => peer.move(under, swap),
    discard: (under) => peer.forget(under),
  }, { bus, self: "note-1" });
  const order: string[] = [];
  vi.mocked(api.writeNote).mockImplementation(async (path: string, text: string) => { order.push(`write ${path} ${text}`); });
  vi.mocked(api.renamePath).mockImplementation(async () => { order.push("rename"); });
  await renameFile(renameWs(editors(), "Old.md"), "Old.md", "New");
  const wrote = order.indexOf("write Old.md from-peer");
  const renamed = order.indexOf("rename");
  expect(wrote).toBeGreaterThanOrEqual(0);
  expect(renamed).toBeGreaterThan(wrote);
});

test("a board's conflicted copy is in the write journal before the call returns (S1208 SK review r3)", () => {
  const ws = { vault: { isFolder: () => false, files: [{ path: "Week.canvas" }], notes: [], fileEpoch: () => 0 } } as unknown as Workspace;
  sealWrites(); // the backend can't take it now: it must still be kept
  keepCanvasCopy(ws, "Week.canvas", '{"nodes":[{"id":"mine"}]}');
  expect([...handoffDisk.values()].some((value) => value.includes('{\\"nodes\\":[{\\"id\\":\\"mine\\"}]}') && value.includes("Week (conflicted copy"))).toBe(true);
  unsealWrites();
});

test("a board's conflicted copy that storage refuses is not reported kept until its create lands (S1208 SK review r4)", async () => {
  const ws = { vault: { isFolder: () => false, files: [{ path: "Week.canvas" }], notes: [], fileEpoch: () => 0, refreshFiles: async () => {} } } as unknown as Workspace;
  // Storage is full: no record can be journaled.
  vi.stubGlobal("localStorage", { ...localStorage, setItem: () => { throw new Error("QuotaExceededError"); }, getItem: (key: string) => handoffDisk.get(key) ?? null, removeItem: (key: string) => { handoffDisk.delete(key); }, key: (i: number) => [...handoffDisk.keys()][i] ?? null, get length() { return handoffDisk.size; } });
  let land = (_entry: unknown) => {};
  vi.mocked(api.createNote).mockImplementation(() => new Promise((resolve) => { land = resolve; }) as never);
  vi.mocked(notice).mockClear();
  const kept = keepCanvasCopy(ws, "Week.canvas", '{"nodes":[{"id":"mine"}]}');
  expect(kept).not.toBe(true);
  expect(notice).not.toHaveBeenCalled();
  let settled: boolean | undefined;
  void (kept as Promise<boolean>).then((ok) => { settled = ok; });
  await vi.waitFor(() => expect(api.createNote).toHaveBeenCalled());
  expect(settled).toBeUndefined();
  land({ path: vi.mocked(api.createNote).mock.calls[0][0], name: "copy", is_dir: false, mtime_ms: 0, ctime_ms: 0, size: 1 });
  await vi.waitFor(() => expect(settled).toBe(true));
  expect(notice).toHaveBeenCalledTimes(1);
});

test("a peer that took a hold is released when the hold could not be sent to every window (S1208 SK review r3)", async () => {
  const inner = localSaveBus();
  const bus: EventBus = {
    listen: (event, handler) => inner.listen(event, handler),
    // The hold reaches the peer, then the send fails (another window could not be reached).
    emit: async (event, payload) => { await inner.emit(event, payload); if (event === "grove-path-hold") throw new Error("send failed"); },
  };
  const released = vi.fn();
  await installPathBarrier({ hold() {}, release: released, flush: async () => true, retarget() {}, discard() {} }, { bus, self: "note-1" });
  usePathPeers({ bus, others: ["note-1", "note-2"], self: "main" });
  const run = vi.fn(async () => true);
  expect(await coordinatePaths("A.md", "B.md", run)).toBe(false);
  expect(run).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(released).toHaveBeenCalled());
});

test("a peer that took a hold still hears it ended when acks can't be heard (S1208 SK review r3)", async () => {
  const inner = localSaveBus();
  const bus: EventBus = {
    listen: (event, handler) => event === "grove-path-done-ack" ? Promise.reject(new Error("no listener")) : inner.listen(event, handler),
    emit: (event, payload) => inner.emit(event, payload),
  };
  const released = vi.fn(), retargeted = vi.fn();
  await installPathBarrier({ hold() {}, release: released, flush: async () => true, retarget: retargeted, discard() {} }, { bus, self: "note-1" });
  usePathPeers({ bus, others: ["note-1"], self: "main" });
  expect(await coordinatePaths("A.md", "B.md", async () => true)).toBe(true);
  expect(retargeted).toHaveBeenCalledTimes(1);
  expect(released).toHaveBeenCalledTimes(1);
});

test("a board saved or deleted elsewhere just before the move's write keeps that version (S1208 SK review r2)", async () => {
  // At the instant of the write, another writer saves the board (it gains a card) or deletes it.
  // The write is only over the version read, so the newer board stays at its path and takes the
  // move when read again, and a deleted board is not created again.
  usePathPeers({ bus: localSaveBus(), others: [], self: "main" });
  const SAVED = "Boards/Saved.canvas", GONE = "Boards/Gone.canvas";
  const disk = new Map<string, { text: string; v: number }>();
  const put = (path: string, text: string) => disk.set(path, { text, v: (disk.get(path)?.v ?? 0) + 1 });
  const board = (...cards: string[]) => JSON.stringify({ nodes: [{ id: "a", type: "file", file: "Old.md" }, ...cards.map((text, i) => ({ id: `t${i}`, type: "text", text }))], edges: [] });
  put(SAVED, board());
  put(GONE, board());
  const first = new Set<string>();
  vi.mocked(api.readNote).mockImplementation(async (path: string) => {
    const at = disk.get(path);
    if (!at) throw new Error("not found");
    return at.text;
  });
  vi.mocked(api.noteVersion).mockImplementation(async (_vault: string, path: string) => {
    const at = disk.get(path);
    return at ? { version: { mtime_ms: at.v, size: at.text.length, dev: 1, ino: 1 }, text: at.text } : null;
  });
  vi.mocked(api.writeNote).mockImplementation(async (path: string, text: string, expected?: { mtime_ms: number }) => {
    if (!path.endsWith(".canvas")) return;
    if (!first.has(path)) {
      first.add(path);
      if (path === SAVED) put(SAVED, board("saved elsewhere"));
      else disk.delete(GONE);
    }
    const at = disk.get(path);
    if (!at) throw new Error("note-changed-on-disk: couldn't preserve the file on disk");
    if (!expected || expected.mtime_ms !== at.v) throw new Error("note-changed-on-disk");
    put(path, text);
  });
  const ws = {
    ...renameWs(editors(), "Old.md"),
    vault: { isFolder: () => false, files: [{ path: "Old.md" }], notes: [], fileRefs: () => [{ path: "New.md" }, { path: SAVED }, { path: GONE }], written() {} },
  } as unknown as Workspace;
  await renameFile(ws, "Old.md", "New");
  await vi.waitFor(() => expect(JSON.parse(disk.get(SAVED)!.text).nodes[0].file).toBe("New.md"));
  expect(JSON.parse(disk.get(SAVED)!.text).nodes.map((n: { file?: string; text?: string }) => n.file ?? n.text)).toEqual(["New.md", "saved elsewhere"]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(disk.has(GONE)).toBe(false);
});

test.each([
  ["canvas", "Old"], ["canvas", "New"], ["excalidraw", "Old"], ["excalidraw", "New"],
])("a rename preserves an external %s edit with [[%s]] through the next local save (S1208 TL)", async (ext, target) => {
  const path = `Board.${ext}`;
  const before = [{ path: "Old.md", name: "Old" }, { path, name: "Board" }];
  const initial = JSON.stringify({ [ext === "canvas" ? "nodes" : "elements"]: [{ id: "t", type: "text", text: "[[Old]]", x: 0 }] });
  let source = initial, disk = initial;
  const owned = ext === "canvas" ? attachCanvas(path) : attachDrawing(path);
  const track = ext === "canvas" ? trackCanvas : trackDrawing;
  owned.setBase(source);
  const untrack = track({
    path, save: async () => {},
    move(change) { source = change(source) ?? source; },
    replace(text) { source = text; },
  });
  vi.mocked(api.readNote).mockImplementation(async () => disk);
  vi.mocked(api.noteVersion).mockImplementationOnce(async () => {
    // The watcher hasn't delivered the other writer's edit yet. They may have fixed the link too.
    disk = initial.replace('"x":0', '"x":42').replace("Old", target);
    return { text: disk, version: { mtime_ms: 2, size: disk.length, dev: 1, ino: 1 } };
  });
  vi.mocked(api.writeNote).mockImplementation(async (_path, text, expected, _vault, _approved, base) => {
    if (!expected && base !== disk) throw new Error("note-changed-since-read\n" + disk);
    disk = text;
    if (ext === "canvas") boardChanged(path, disk);
  });
  const ws = {
    onMove: () => () => {},
    vault: { notes: [{ path: "New.md", name: "New" }], onModified: () => () => {}, written() {} },
    editors: editors(),
  } as unknown as Workspace;
  try {
    // If the other writer already changed the target we adopt it but
    // performed no rewrite ourselves.
    expect(await updateLinks(ws, "Old.md", "New.md", before, [], { format: "shortest", wikilinks: true }, null)).toBe(target === "Old" ? 1 : 0);
    const renamed = initial.replace('"x":0', '"x":42').replace("[[Old]]", "[[New]]");
    expect(disk).toBe(renamed);
    expect(source).toBe(renamed);
    owned.setText(source.replace("[[New]]", "typed [[New]]"));
    owned.touch();
    expect(await owned.flush()).toBe(true);
    expect(vi.mocked(api.writeNote).mock.calls.at(-1)?.[5]).toBe(renamed);
    expect(disk).toBe(renamed.replace("[[New]]", "typed [[New]]"));
  } finally {
    untrack();
    owned.detach();
  }
});

test.each(["held", "disk only", "disk and copy"])("a rename accounts for the surviving canvas link (%s)", async mode => {
  const path = "Pending.canvas", under = (p: string) => p === path;
  const initial = '{"nodes":[{"id":"a","type":"text","text":"[[Old]]"}],"edges":[]}';
  const local = initial.replace("[[Old]]", mode === "held" ? "typed [[Old]]" : mode === "disk only" ? "typed" : "typed [[Old]] [[Old]]");
  let disk = initial.replace("[[Old]]", "outside [[Old]]");
  const owned = attachCanvas(path);
  const copies = vi.fn(() => true as const), failed = vi.fn();
  useCanvasCopies(copies);
  owned.setBase(initial);
  owned.setText(local);
  owned.touch();
  vi.mocked(api.readNote).mockImplementation(async () => disk);
  vi.mocked(api.noteVersion).mockImplementation(async () => ({ text: disk, version: { mtime_ms: 2, size: disk.length, dev: 1, ino: 1 } }));
  vi.mocked(api.writeNote).mockImplementation(async (_path, text) => { disk = text; });
  const ws = {
    onMove: () => () => {}, editors: editors(),
    vault: { notes: [{ path: "New.md", name: "New" }], onModified: () => () => {}, written() {} },
  } as unknown as Workspace;
  if (mode === "held") holdCanvases(under);
  try {
    const before = [{ path: "Old.md", name: "Old" }, { path, name: "Pending" }];
    const count = await updateLinks(ws, "Old.md", "New.md", before, [], { format: "shortest", wikilinks: true }, null, failed);
    if (mode === "held") {
      expect(count).toBe(0);
      expect(failed).toHaveBeenCalledWith([path]);
      expect(api.writeNote).not.toHaveBeenCalled();
      expect(owned.text()).toBe(local.replace("Old", "New"));
      expect(owned.base).toBe(initial);
    } else {
      expect(count).toBe(1);
      if (mode === "disk and copy") expect(failed).toHaveBeenCalledWith([path]);
      else expect(failed).not.toHaveBeenCalled();
      expect(disk).toBe(initial.replace("[[Old]]", "outside [[New]]"));
      expect(copies).toHaveBeenCalledWith(path, local);
    }
  } finally {
    if (mode === "held") releaseCanvases(under);
    discardCanvases(under);
  }
});

test.each(["watcher", "copy in flight", "removed", "already changed", "pending"])("count only surviving link updates (%s)", async mode => {
  const path = "Count.canvas";
  const initial = '{"nodes":[{"id":"a","type":"text","text":"plain"}],"edges":[]}';
  const local = initial.replace("plain", "[[Old]]");
  let disk = mode === "already changed" ? local : initial;
  const owned = attachCanvas(path);
  owned.setBase(disk);
  if (mode !== "already changed") {
    owned.setText(local);
    owned.touch();
  }
  let finishCopy = () => {};
  const copies = vi.fn(() => mode === "copy in flight"
    ? new Promise<boolean>(resolve => { finishCopy = () => resolve(true); })
    : true as const);
  const failed = vi.fn();
  useCanvasCopies(copies);
  if (mode === "copy in flight") {
    disk = initial.replace("plain", "outside");
    expect(() => boardChanged(path, disk)).toThrow(/not kept yet/);
  }
  vi.mocked(api.readNote).mockImplementation(async () => disk);
  vi.mocked(api.noteVersion).mockImplementation(async () => {
    if (mode === "removed") owned.setText(initial);
    if (mode === "already changed") disk = local.replace("Old", "New");
    return { text: disk, version: { mtime_ms: 2, size: disk.length, dev: 1, ino: 1 } };
  });
  const ws = {
    onMove: () => () => {}, editors: editors(),
    vault: { notes: [{ path: "New.md", name: "New" }], onModified: () => () => {}, written() {} },
  } as unknown as Workspace;
  const before = [{ path: "Old.md", name: "Old" }, { path, name: "Count" }];
  const ask = vi.fn(async () => {
    if (mode === "watcher") boardChanged(path, disk = initial.replace("plain", "outside"));
    if (mode === "copy in flight") {
      finishCopy();
      await vi.waitFor(() => expect(owned.dirty).toBe(false));
    }
    return true;
  });
  const count = await updateLinks(ws, "Old.md", "New.md", before, [], { format: "shortest", wikilinks: true }, ask, failed);
  expect(ask).toHaveBeenCalledWith(1, 1);
  expect(count).toBe(mode === "pending" ? 1 : 0);
  expect(api.writeNote).not.toHaveBeenCalled();
  if (mode === "pending") expect(owned.text()).toBe(local.replace("Old", "New"));
  if (mode === "watcher" || mode === "copy in flight") {
    expect(copies).toHaveBeenCalledWith(path, local);
    expect(failed).toHaveBeenCalledWith([path]);
  } else expect(failed).not.toHaveBeenCalled();
});

test("a journaled copy awaiting publication when discovery starts is reported", async () => {
  const path = "Waiting.canvas";
  const initial = '{"nodes":[{"id":"a","type":"text","text":"plain"}]}';
  const ws = {
    onMove: () => () => {}, editors: editors(),
    vault: {
      files: [{ path }], notes: [{ path: "New.md", name: "New" }], onModified: () => () => {},
      written() {}, refreshFiles: async () => {},
    },
  } as unknown as Workspace;
  let land!: () => void;
  vi.mocked(api.createNote).mockImplementation(name => new Promise(resolve => {
    land = () => resolve({ path: name, name, is_dir: false, mtime_ms: 0, ctime_ms: 0, size: 1 });
  }));
  expect(keepCanvasCopy(ws, path, initial.replace("plain", "[[Old]]"))).toBe(true);
  await vi.waitFor(() => expect(land).toBeDefined());
  const ask = vi.fn(async () => true), failed = vi.fn();
  vi.mocked(api.readNote).mockResolvedValue(initial);
  vi.mocked(api.noteVersion).mockResolvedValue({ text: initial, version: { mtime_ms: 1, dev: 1, ino: 1, size: initial.length } });
  const before = [{ path: "Old.md", name: "Old" }, { path, name: "Waiting" }];
  try {
    expect(await updateLinks(ws, "Old.md", "New.md", before, [], { format: "shortest", wikilinks: true }, ask, failed)).toBe(0);
    expect(ask).toHaveBeenCalledWith(1, 1);
    expect(failed).toHaveBeenCalledWith([path]);
  } finally { land(); }
});

test("a refused drawing branch stays pending until a flush can keep it", async () => {
  const path = "Deferred.excalidraw", original = '{"elements":[]}';
  const a = attachDrawing(path), b = attachDrawing(path);
  a.setBase(original);
  b.setBase(original);
  const first = '{"elements":[{"id":"first"}]}', second = '{"elements":[{"id":"second"}]}';
  let writable = false;
  const keep = vi.fn(async () => writable);
  useDrawingCopies(keep);
  commitDrawing(a, original, first);
  expect(commitDrawing(b, original, second)).toBe(first);
  expect(await saveDrawings()).toBe(false);
  expect(drawingsPending()).toBe(true);
  writable = true;
  expect(await saveDrawings()).toBe(true);
  expect(keep).toHaveBeenLastCalledWith(path, second);
  expect(drawingsPending()).toBe(false);
  expect(vi.mocked(api.writeNote).mock.calls.map(call => call[1])).toEqual([first]);
});

test("a drawing save keeps an edit made on an older version as a copy and reconciles both splits", async () => {
  const path = "Both.excalidraw";
  const initial = '{"elements":[]}', disk = '{"elements":[{"id":"outside"}]}';
  const local = '{"elements":[{"id":"local"}]}';
  const copies = vi.fn(() => true as const);
  useDrawingCopies(copies);
  const first = attachDrawing(path), second = attachDrawing(path);
  const views = [vi.fn(), vi.fn()];
  const untrack = views.map(replace => trackDrawing({ path, save: async () => {}, move() {}, replace }));
  try {
    first.setBase(initial);
    second.setBase(initial);
    first.setText(local);
    first.touch();
    vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("note-changed-since-read\n" + disk));
    await first.flush();
    expect(vi.mocked(api.writeNote).mock.calls[0][5]).toBe(initial);
    expect(copies).toHaveBeenCalledWith(path, local);
    expect(first.dirty).toBe(false);
    for (const replace of views) expect(replace).toHaveBeenCalledWith(disk, initial);
  } finally {
    for (const stop of untrack) stop();
    first.detach();
    second.detach();
  }
});

test("a closed board with a UTF-8 BOM follows a rename, keeping the BOM and every other byte (S1208 SK review r8)", async () => {
  usePathPeers({ bus: localSaveBus(), others: [], self: "main" });
  const BOM = "Boards/Bom.canvas";
  const body = '{\n\t"nodes":[\n\t\t{"id":"a","type":"file","file":"Old.md","x":0,"y":0,"width":400,"height":400,"big":12345678901234567890},\n\t\t{"id":"t","type":"text","text":"Old.md stays"}\n\t],\n\t"edges":[]\n}';
  let raw = `\uFEFF${body}`;
  // As the backend: a plain read gives the text without its BOM, the versioned read gives the
  // file as it is, and a write keeps the file's BOM whether or not the text has one.
  vi.mocked(api.readNote).mockImplementation(async (path: string) => path === BOM ? raw.replace(/^\uFEFF/, "") : "");
  vi.mocked(api.noteVersion).mockImplementation(async (_vault: string, path: string) => path === BOM ? { version: { mtime_ms: 1, size: raw.length, dev: 1, ino: 1 }, text: raw } as never : null);
  vi.mocked(api.writeNote).mockImplementation(async (path: string, text: string) => {
    if (path === BOM) raw = `\uFEFF${text.replace(/^\uFEFF/, "")}`;
  });
  const ws = {
    ...renameWs(editors(), "Old.md"),
    vault: { isFolder: () => false, files: [{ path: "Old.md" }], notes: [], fileRefs: () => [{ path: "New.md" }, { path: BOM }], written() {} },
  } as unknown as Workspace;
  await renameFile(ws, "Old.md", "New");
  await vi.waitFor(() => expect(raw).toBe(`\uFEFF${body.replace('"file":"Old.md"', '"file":"New.md"')}`));
});

test("a board too large to update is reported, not counted as updated (S1208 SK review r3)", async () => {
  usePathPeers({ bus: localSaveBus(), others: [], self: "main" });
  const BIG = "Boards/Big.canvas";
  const big = JSON.stringify({ nodes: [{ id: "a", type: "file", file: "Old.md" }], edges: [] });
  vi.mocked(api.readNote).mockImplementation(async (path: string) => path === BIG ? big : "");
  // Over note_version's limit: a version, no text.
  vi.mocked(api.noteVersion).mockImplementation(async () => ({ version: { mtime_ms: 1, size: 2 << 20, dev: 1, ino: 1 }, text: null }) as never);
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  vi.mocked(notice).mockClear();
  const ws = {
    ...renameWs(editors(), "Old.md"),
    vault: { isFolder: () => false, files: [{ path: "Old.md" }], notes: [], fileRefs: () => [{ path: "New.md" }, { path: BIG }], written() {} },
  } as unknown as Workspace;
  await renameFile(ws, "Old.md", "New");
  await vi.waitFor(() => expect(notice).toHaveBeenCalled());
  expect(vi.mocked(notice).mock.calls[0][0].join(" ")).toContain("Big.canvas (too large to update)");
  expect(vi.mocked(api.writeNote).mock.calls.some(([path]) => path === BIG)).toBe(false);
});

test("a vault switch waits for an accepted link update that is between its writes", async () => {
  // S1208 RA review r10: a rename's accepted link update had written A.md and was reading B.md
  // again (it changed on disk meanwhile). Nothing was unsaved and nothing was being written, so
  // the switch opened the new vault and reloaded, and B.md kept its old link. Now the switch
  // waits for the tracked update and then flushes what it wrote.
  const notes = editors();
  const disk: Record<string, string> = { "A.md": "see [[Old]]", "B.md": "also [[Old]]" };
  const events: string[] = [];
  let readsOfB = 0;
  let releaseB!: () => void;
  let modified!: (path: string) => void;
  vi.mocked(api.readNote).mockImplementation(async (path: string) => {
    if (path === "B.md" && ++readsOfB === 2) await new Promise<void>((resolve) => { releaseB = resolve; });
    return disk[path] ?? "old";
  });
  vi.mocked(api.writeNote).mockImplementation(async (path: string, text: string) => {
    disk[path] = text;
    events.push(`write ${path}`);
    if (path === "A.md") modified("B.md");
  });
  const before = [{ path: "Old.md", name: "Old" }, { path: "A.md", name: "A" }, { path: "B.md", name: "B" }];
  const ws = {
    onMove: () => () => {},
    vault: {
      notes: [{ path: "New.md", name: "New" }, before[1], before[2]],
      onModified: (fn: (path: string) => void) => { modified = fn; return () => {}; },
      written() {},
    },
    editors: notes,
  } as unknown as Workspace;
  const updating = updateLinks(ws, "Old.md", "New.md", before, ["A.md", "B.md"], { format: "shortest", wikilinks: true }, null);
  await vi.waitFor(() => expect(readsOfB).toBe(2));
  expect(events).toEqual(["write A.md"]);

  const open = vi.fn(async (path: string) => { events.push(`open ${path}`); return { path, name: "B" }; });
  const reload = vi.fn(() => { events.push("reload"); });
  const switching = commitVaultSwitch("/vault-b", false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    vault: () => "/vault-a",
    open,
    reload,
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(open).not.toHaveBeenCalled();
  releaseB();
  expect(await updating).toBe(2);
  await expect(switching).resolves.toBe(true);
  expect(events).toEqual(["write A.md", "write B.md", "open /vault-b", "reload"]);
  expect(disk["B.md"]).toBe("also [[New]]");
});

test("a window with an accepted link update still running does not agree to a vault switch", async () => {
  // S1208 RA review r10: the same check in a window asked by another window to switch. It
  // agreed while its link update still had notes to write, and then reloaded.
  vi.useFakeTimers();
  const peer = createVaultCoordinator({ seal() {}, unseal() {}, sealed: () => false });
  const bus = localSaveBus();
  await peer.install({ flushNotes: async () => true, dirty: () => false, reload() {} }, { bus, self: "note-1" });
  const acks: unknown[] = [];
  const confirms: unknown[] = [];
  await bus.listen("grove-save-ack", (body) => { acks.push((body as { ok?: boolean }).ok); });
  await bus.listen("grove-save-confirm-ack", (body) => { confirms.push((body as { ok?: boolean }).ok); });
  const end = trackWork("the links to “New”");
  try {
    // It answers at once (S1208 RA review r11): the window that asked waits only 2 seconds.
    await bus.emit("grove-save-barrier", { id: "1-a", from: "main" });
    await vi.advanceTimersByTimeAsync(0);
    expect(acks).toEqual([false]);
    await bus.emit("grove-save-confirm", { id: "1-a", from: "main" });
    expect(confirms).toEqual([false]);
    end();
    await bus.emit("grove-save-barrier", { id: "2-a", from: "main" });
    await vi.advanceTimersByTimeAsync(0);
    expect(acks).toEqual([false, true]);
  } finally {
    end();
  }
});

test("a vault switch that waited out a stuck link update says so and stays", async () => {
  // S1208 RA review r10: tracked work that does not finish within the wait keeps the vault, and
  // the refusal names it.
  vi.useFakeTimers();
  const notes = editors();
  const open = vi.fn(async (path: string) => ({ path, name: "B" }));
  const reload = vi.fn();
  const warn = vi.fn();
  const end = trackWork("the links to “New”");
  try {
    const switching = commitVaultSwitch("/vault-b", false, {
      flushNotes: () => notes.flush(),
      dirty: () => notes.hasUnsaved(),
      vault: () => "/vault-a",
      open,
      reload,
      warn,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(switching).resolves.toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(warn.mock.calls[0]?.[0]).toBe("Could not open vault while Grove is still updating the links to “New”");
  } finally {
    end();
  }
});

test("a vault switch tries a cell's failed save again: it stays and says so while that fails, and goes on once it is saved (S1208 RY int3)", async () => {
  vi.useFakeTimers();
  const notes = editors();
  const open = vi.fn(async (path: string) => ({ path, name: "B" }));
  const reload = vi.fn();
  const warn = vi.fn();
  let works = false;
  const end = keepFailedSave({ label: () => "“due” in Note.md", retry: async () => { if (!works) throw new Error("I/O error"); end(); } });
  const change = () => commitVaultSwitch("/vault-b", false, { flushNotes: () => notes.flush(), dirty: () => notes.hasUnsaved(), vault: () => "/vault-a", open, reload, warn }, { bus: localSaveBus(), others: [], self: "main" });
  await expect(change()).resolves.toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(warn.mock.calls[0]?.[0]).toBe("Could not open vault: “due” in Note.md could not be saved");
  works = true;
  await expect(change()).resolves.toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);
});

/**
 * A rename's link update with its "Update links?" question still open. Sources: A.md, loaded
 * in an editor, then B.md, not loaded. Answering yes also marks B.md changed on disk, so the
 * update reads it again before writing it, and that read is held: the update is then between
 * its sources, A.md rewritten in its editor and B.md not yet.
 */
async function openLinkQuestion(notes: NoteEditors) {
  const disk: Record<string, string> = { "A.md": "see [[Old]]", "B.md": "also [[Old]]" };
  let readsOfB = 0;
  let releaseB = () => {};
  let modified = (_path: string) => {};
  vi.mocked(api.readNote).mockImplementation(async (path: string) => {
    if (path === "B.md" && ++readsOfB === 2) await new Promise<void>((resolve) => { releaseB = resolve; });
    return disk[path] ?? "old";
  });
  vi.mocked(api.writeNote).mockImplementation(async (path: string, text: string) => { disk[path] = text; });
  await notes.load("A.md");
  const before = [{ path: "Old.md", name: "Old" }, { path: "A.md", name: "A" }, { path: "B.md", name: "B" }];
  const ws = {
    onMove: () => () => {},
    vault: {
      notes: [{ path: "New.md", name: "New" }, before[1], before[2]],
      onModified: (fn: (path: string) => void) => { modified = fn; return () => {}; },
      written() {},
    },
    editors: notes,
  } as unknown as Workspace;
  let answer!: (yes: boolean) => void;
  const asked = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
  const cancelled = vi.fn();
  // Before review r12 updateLinks took no `cancelled`; the extra argument is ignored there.
  const run = updateLinks as (...args: unknown[]) => Promise<number>;
  const updating = run(ws, "Old.md", "New.md", before, ["A.md", "B.md"], { format: "shortest", wikilinks: true }, asked, undefined, cancelled);
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  return {
    disk,
    updating,
    cancelled,
    accept() {
      answer(true);
      modified("B.md");
    },
    release: () => releaseB(),
    /** The notes whose links were rewritten, wherever: in an editor or on disk. */
    rewritten: () => ["A.md", "B.md"].filter((path) => (notes.doc(path)?.toString() ?? disk[path]).includes("[[New]]")),
  };
}

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

test("a window that agreed to a vault switch cancels a link update answered afterwards, and says so", async () => {
  // S1208 RA review r11, r12: the question was open when the window acknowledged the switch's
  // confirm, so nothing was pending, and it was answered yes before the reload arrived. Before
  // r11 the update rewrote A.md and was reading B.md when the page reloaded: A.md new, B.md old.
  // In r11 it waited on the seal and the reload dropped it without a word. Now the yes is not
  // taken: the update is cancelled before it writes anything, the user is told, and it has ended.
  // (In the app the question itself refuses "Update" while sealed; see the next test.)
  const notes = editors();
  const peer = createVaultCoordinator({ seal: sealWrites, unseal: unsealWrites, sealed: writesSealed });
  const bus = localSaveBus();
  const reload = vi.fn();
  await peer.install({ flushNotes: () => notes.flush(), dirty: () => notes.hasUnsaved(), reload }, { bus, self: "note-1" });
  const replies: unknown[] = [];
  await bus.listen("grove-save-ack", (body) => { replies.push(["ack", (body as { ok?: boolean }).ok]); });
  await bus.listen("grove-save-confirm-ack", (body) => { replies.push(["confirm", (body as { ok?: boolean }).ok]); });
  const job = await openLinkQuestion(notes);

  await bus.emit("grove-save-barrier", { id: "1-a", from: "main" });
  await vi.waitFor(() => expect(replies).toEqual([["ack", true]]));
  await bus.emit("grove-save-confirm", { id: "1-a", from: "main" });
  expect(replies).toEqual([["ack", true], ["confirm", true]]);
  job.accept();
  await settle();
  expect(job.cancelled).toHaveBeenCalledOnce();
  await expect(job.updating).resolves.toBe(0);
  await bus.emit("grove-save-reload", { id: "1-a", from: "main" });
  expect(reload).toHaveBeenCalledOnce();
  expect(job.rewritten()).toEqual([]);
  // Nothing is left waiting: lifting the seal starts nothing.
  unsealWrites();
  await settle();
  expect(job.rewritten()).toEqual([]);
});

test("the window that starts a vault switch cancels a link update answered while it tells the others to reload, and says so", async () => {
  // S1208 RA review r11, r12: the same question, answered yes in the starting window after its
  // last check, while it sends the reload to the other windows.
  const notes = editors();
  const handlers = new Map<string, ((payload: unknown) => unknown)[]>();
  // A bus whose emit waits for its listeners, so a listener can let the page run on meanwhile.
  const bus: EventBus = {
    listen: async (event, handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => {};
    },
    emit: async (event, payload) => { for (const handler of handlers.get(event) ?? []) await handler(payload); },
  };
  const job = await openLinkQuestion(notes);
  await bus.listen("grove-save-barrier", (body) => bus.emit("grove-save-ack", { id: (body as { id: string }).id, label: "note-1", ok: true }));
  await bus.listen("grove-save-confirm", (body) => bus.emit("grove-save-confirm-ack", { id: (body as { id: string }).id, label: "note-1", ok: true }));
  await bus.listen("grove-save-reload", async () => {
    job.accept();
    await settle();
  });
  let atReload: { rewritten: string[]; told: number } | null = null;
  const switched = await commitVaultSwitch("/vault-b", false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    vault: () => "/vault-a",
    open: async (path: string) => ({ path, name: "B" }),
    reload: () => { atReload = { rewritten: job.rewritten(), told: job.cancelled.mock.calls.length }; },
  }, { bus, others: ["note-1"], self: "main" });
  expect(switched).toBe(true);
  expect(atReload).toEqual({ rewritten: [], told: 1 });
  await expect(job.updating).resolves.toBe(0);
});

test("the link question refuses Update while a vault switch has the window sealed, and says why", async () => {
  // S1208 RA review r12: the question's "Update" is checked when clicked. While sealed it is
  // refused with a reason and the question stays open; once the seal lifts it is taken.
  const update = await import("./links/update") as { linkUpdateBlocked?: () => string | null; linkCancelLines?: (from: string, to: string) => string[] };
  expect(update.linkUpdateBlocked?.()).toBeNull();
  sealWrites();
  expect(update.linkUpdateBlocked?.()).toBe("Grove is switching vaults and cannot update links until that is done. The question stays open: choose again once the switch has finished or stopped.");
  unsealWrites();
  expect(update.linkUpdateBlocked?.()).toBeNull();
  expect(update.linkCancelLines?.("Old.md", "New.md")).toEqual([
    "Grove did not update the links to “New”: a vault switch started first.",
    "They still point at “Old”.",
  ]);
  const { default: main } = await import("./main.ts?raw");
  expect(main).toMatch(/accept: \(\) => \{\s*const blocked = linkUpdateBlocked\(\);\s*if \(blocked\) notice\(\[blocked\], \d+\);\s*return !blocked;/);
  expect(main).toMatch(/updateLinks\(ws, from, to, before, sources, ws\.linkStyle\(\), ask, failed, cancelled, copies\)/);
  expect(main).toMatch(/const cancelled = \(\) => notice\(linkCancelLines\(from, to\)/);
});

test("a window running a link update refuses a vault switch at once, and the refusal names the update", async () => {
  // S1208 RA review r11: a window that was asked waited up to 10 seconds for its update, but the
  // window that started the switch gave up after 2 and said only that a window was still saving.
  const bus = localSaveBus();
  await bus.listen("grove-save-barrier", (body) => {
    void bus.emit("grove-save-ack", { id: (body as { id: string }).id, label: "note-1", ok: false, work: ["the links to “New”"] });
  });
  const warn = vi.fn();
  const open = vi.fn(async (path: string) => ({ path, name: "B" }));
  const switched = await commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open,
    reload() {},
    warn,
  }, { bus, others: ["note-1"], self: "main" });
  expect(switched).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(warn.mock.calls[0]?.[0]).toBe("Could not switch vaults while another window is still updating the links to “New”");
});
