// Vault identity, path holds, and handoff ordering. Each case is a loss the
// seal used to allow. No window is opened.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type FileEntry } from "./api";
import mainSource from "./main.ts?raw";
import { editCanvas } from "./canvas/document";
import type { CanvasNode } from "./canvas/model";
import { attachCanvas, discardCanvases } from "./canvas/pending";
import { attachDrawing, discardDrawings } from "./drawing/pending";
import { addElement, emptyDrawing, parseScene, serializeScene } from "./drawing/scene";
import { copyNote, deleteFile, renameFile, updateNoteText } from "./fileOps";
import { listeners } from "./listeners";
import { NoteEditors } from "./noteEditors";
import { installPathBarrier, usePathPeers } from "./pathBarrier";
import { bindCloseFlush, flushForClose, flushOpenSaves, freezeForClose, QUIT_FLUSH_MS, stillRunning } from "./quitFlush";
import { pendingWork, resetEditGateForTests, workPending } from "./editGate";
import { sealWrites, unsealWrites, writesSealed } from "./saveSeal";
import type { Tab } from "./tabs";
import { resetBackendRootForTests, setBackendRoot } from "./vaultRoot";
import { resetHoldsForTests } from "./holdDrain";
import {
  commitVaultSwitch,
  createVaultCoordinator,
  installVaultSwitch,
  localSaveBus,
  resetVaultSwitchForTests,
} from "./vaultSwitch";
import {
  flushHandoff,
  handoffPending,
  preserveAccepted,
  queuedBytes,
  queuedNote,
  queuedStructural,
  queueVaultCreate,
  restoreDurableHandoff,
  retargetHandoff,
  submitBytes,
  vaultQuiet,
  resetHandoffForTests,
  setDirtyCapture,
  writeVaultNote,
} from "./vaultWrite";
import { Workspace } from "./workspace";
import { BATCH_MAX, writeAttachments } from "./editor/saveAttachments";
import { notice } from "./shell/notice";

vi.mock("./shell/notice", () => ({ notice: vi.fn() }));
vi.mock("./api", () => ({
  isTauri: false,
  api: {
    readNote: vi.fn(),
    writeNote: vi.fn(),
    writeConfig: vi.fn(),
    deletePath: vi.fn(),
    renamePath: vi.fn(),
    linkSources: vi.fn(),
    createNote: vi.fn(),
    createFolder: vi.fn(),
    listFiles: vi.fn(),
    noteVersion: vi.fn(),
    readFileBytes: vi.fn(),
    writeFileBytes: vi.fn(),
    replaceFileBytes: vi.fn(),
  },
}));

const events = { shown() {}, loaded() {}, changed() {}, saved: vi.fn() };
const store = new Map<string, string>();

function editors() {
  return new NoteEditors({} as never, events);
}

function entry(path: string, isDir = false): FileEntry {
  return { path, name: path, is_dir: isDir, mtime_ms: 0, ctime_ms: 0, size: 1 };
}

function renameWs(notes: NoteEditors, path: string): Workspace {
  return {
    vault: {
      isFolder: (p: string) => p === "Notes",
      files: [{ path }],
      notes: [],
      fileRefs: () => [],
      refreshFiles: vi.fn(async () => {}),
      written: vi.fn(),
    },
    editors: notes,
    linkStyle: () => ({ format: "shortest" as const, wikilinks: true }),
    followMove: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
    saveNow: async () => true,
    open: async () => {},
    active: { path: null },
  } as unknown as Workspace;
}

function handoffValue(fragment: string): string {
  for (const [key, value] of store) if (key.startsWith("grove.saveHandoff.") && value.includes(fragment)) return value;
  return "";
}

function noteTab(path: string): Tab {
  return {
    id: 1,
    path,
    back: ["Earlier.md", path],
    forward: [],
    mode: "live",
    pinned: false,
    backlinks: false,
    memory: { path, scrollTop: 4, selection: null },
    viewFile: path,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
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
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  vi.mocked(api.readNote).mockResolvedValue("old");
  vi.mocked(api.writeConfig).mockResolvedValue(undefined);
  vi.mocked(api.deletePath).mockResolvedValue(undefined);
  vi.mocked(api.renamePath).mockResolvedValue(undefined);
  vi.mocked(api.linkSources).mockResolvedValue([]);
  vi.mocked(api.createNote).mockImplementation(async (path: string) => entry(path));
  vi.mocked(api.createFolder).mockImplementation(async (path: string) => entry(path, true));
  setBackendRoot("/vault-a");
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
});

test("a peer edit after CONFIRM_ACK is kept for the old vault", async () => {
  vi.useFakeTimers();
  const popout = editors();
  await popout.load("Note.md");
  setDirtyCapture(() => popout.snapshot());
  const bus = localSaveBus();
  const reload = vi.fn();
  await installVaultSwitch({
    flushNotes: () => popout.flush(),
    dirty: () => popout.hasUnsaved(),
    reload,
  }, { bus, self: "note-1" });
  await bus.listen("grove-save-confirm-ack", () => {
    popout.change("Note.md", { changes: { from: 0, to: 3, insert: "after-ack" } });
  });
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open: async () => ({ path: "/vault-b", name: "B" }),
    reload() {},
  }, { bus, others: ["note-1"], self: "main" })).resolves.toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  expect(queuedNote("/vault-a", "Note.md")).toBe("after-ack");
  expect(api.writeNote).not.toHaveBeenCalled();
  expect(handoffValue("after-ack")).toContain("after-ack");
  expect(store.has("grove.saveHandoff")).toBe(false);
});

test("an edit during RELOAD is preserved and does not roll the root back", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  setDirtyCapture(() => notes.snapshot());
  const bus = localSaveBus();
  const wrapped = {
    listen: bus.listen.bind(bus),
    emit(event: string, payload?: unknown) {
      if (event === "grove-save-reload") notes.change("Note.md", { changes: { from: 0, to: 3, insert: "during-reload" } });
      return bus.emit(event, payload);
    },
  };
  const open = vi.fn(async () => ({ path: "/vault-b", name: "B" }));
  const reload = vi.fn();
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    vault: () => "/vault-a",
    open,
    reload,
  }, { bus: wrapped, others: [], self: "main" })).resolves.toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledOnce();
  expect(queuedNote("/vault-a", "Note.md")).toBe("during-reload");
  expect(api.writeNote).not.toHaveBeenCalled();
});

test("a failed rollback keeps the dirty bytes and does not write them onto the new vault", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  setDirtyCapture(() => notes.snapshot());
  const open = vi.fn(async (path: string) => {
    if (path === "/vault-b") {
      notes.change("Note.md", { changes: { from: 0, to: 3, insert: "kept-bytes" } });
      return { path, name: "B" };
    }
    throw new Error("restore failed");
  });
  const reload = vi.fn();
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    vault: () => "/vault-a",
    open,
    reload,
  })).resolves.toBe(false);
  expect(reload).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledWith("/vault-a", false);
  expect(api.writeNote).not.toHaveBeenCalled();
  expect(writesSealed()).toBe(true);
  expect(notes.doc("Note.md")?.toString()).toBe("kept-bytes");
  const savedKey = [...store.keys()].find((key) => key.startsWith("grove.saveHandoff.") && (store.get(key) ?? "").includes("kept-bytes"));
  const blob = savedKey ? store.get(savedKey) ?? "" : "";
  expect(blob).toContain("kept-bytes");
  expect(store.has("grove.saveHandoff")).toBe(false);
  resetHandoffForTests();
  store.set(savedKey ?? "grove.saveHandoff.restored", blob);
  restoreDurableHandoff();
  expect(queuedNote("/vault-a", "Note.md")).toBe("kept-bytes");
  unsealWrites();
  setBackendRoot("/vault-a");
  await flushHandoff();
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Note.md", "kept-bytes"]);
});

test("a rejected open flushes a queued direct write instead of stranding it", async () => {
  vi.useFakeTimers();
  const notes = editors();
  const ws = { editors: notes, vault: { written: vi.fn() } } as unknown as Workspace;
  const open = vi.fn(async (path: string) => {
    if (path === "/vault-b") {
      await updateNoteText(ws, "Queued.md", "from-queue");
      throw new Error("nope");
    }
    return { path, name: "A" };
  });
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open,
    reload() {},
  })).resolves.toBe(false);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Queued.md", "from-queue"]);
  expect(writesSealed()).toBe(false);
  expect(handoffPending()).toBe(false);
  open.mockResolvedValue({ path: "/vault-c", name: "C" });
  await expect(commitVaultSwitch("/vault-c", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open,
    reload() {},
  })).resolves.toBe(true);
});

test("a failed handoff retries, and close flushes the queue", async () => {
  vi.useFakeTimers();
  sealWrites();
  await writeVaultNote("Note.md", "later");
  unsealWrites();
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("disk"));
  await expect(flushHandoff()).resolves.toBe(false);
  expect(handoffPending("/vault-a")).toBe(true);
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  await vi.advanceTimersByTimeAsync(500);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Note.md", "later"]);

  sealWrites();
  await writeVaultNote("Other.md", "on-close");
  unsealWrites();
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("disk"));
  await expect(flushOpenSaves(async () => true)).resolves.toBe(false);
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  await expect(flushOpenSaves(async () => true)).resolves.toBe(true);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Other.md", "on-close"]);
});

test("an older queued snapshot does not overwrite a newer editor edit", async () => {
  const notes = editors();
  await notes.load("Note.md");
  sealWrites();
  await writeVaultNote("Note.md", "queued-old");
  notes.change("Note.md", { changes: { from: 0, to: 3, insert: "typed-new" } });
  unsealWrites();
  await notes.flush();
  await flushHandoff();
  const texts = vi.mocked(api.writeNote).mock.calls.map((call) => call[1]);
  expect(texts.at(-1)).toBe("typed-new");
  expect(texts).not.toContain("queued-old");
});

test("a sealed copy waits for the vault it was accepted on", async () => {
  const notes = editors();
  vi.mocked(api.readNote).mockResolvedValue("page-a");
  await notes.load("Note.md");
  const ws = renameWs(notes, "Note.md");
  sealWrites();
  const pending = copyNote(ws, "Note.md");
  await vi.waitFor(() => expect(queuedStructural().some((job) => job.vault === "/vault-a" && job.content === "page-a")).toBe(true));
  setBackendRoot("/vault-b");
  await flushHandoff();
  expect(api.createNote).not.toHaveBeenCalled();
  expect(queuedStructural().every((job) => job.vault === "/vault-a")).toBe(true);
  setBackendRoot("/vault-a");
  unsealWrites();
  await flushHandoff();
  await pending;
  expect(api.createNote).toHaveBeenCalledWith("Note 1.md", "page-a", "/vault-a");
});

test("rename and delete resume against the vault they started on", async () => {
  const bus = localSaveBus();
  let release!: (ok: boolean) => void;
  let started = false;
  const hung = new Promise<boolean>((resolve) => { release = resolve; });
  usePathPeers({ bus, others: ["note-1"], self: "main" });
  await installPathBarrier({
    hold() {},
    release() {},
    flush: () => { started = true; return hung; },
    retarget() {},
    discard() {},
  }, { bus, self: "note-1" });
  const notes = editors();
  const renaming = renameFile(renameWs(notes, "Old.md"), "Old.md", "New");
  await vi.waitFor(() => expect(started).toBe(true));
  setBackendRoot("/vault-b");
  release(true);
  await renaming;
  expect(api.renamePath).not.toHaveBeenCalled();

  started = false;
  setBackendRoot("/vault-a");
  const deleteBus = localSaveBus();
  const hungDelete = new Promise<boolean>((resolve) => { release = resolve; });
  usePathPeers({ bus: deleteBus, others: ["note-1"], self: "main" });
  await installPathBarrier({
    hold() {},
    release() {},
    flush: () => { started = true; return hungDelete; },
    retarget() {},
    discard() {},
  }, { bus: deleteBus, self: "note-1" });
  const deleting = deleteFile(renameWs(notes, "Old.md"), "Old.md", { confirmed: true });
  await vi.waitFor(() => expect(started).toBe(true));
  setBackendRoot("/vault-b");
  release(true);
  await expect(deleting).resolves.toBe(false);
  expect(api.deletePath).not.toHaveBeenCalled();
});

test("eager flushes after rename ingress do not recreate the old path", async () => {
  const notes = editors();
  await notes.load("Notes/Old.md");
  notes.change("Notes/Old.md", { changes: { from: 0, to: 3, insert: "v1" } });
  const board = attachCanvas("Notes/Old.canvas");
  board.setBase("{}");
  board.setText('{"nodes":[{"id":"a"}]}');
  board.touch();
  const drawing = attachDrawing("Notes/Old.excalidraw");
  drawing.setBase(emptyDrawing());
  drawing.setText(emptyDrawing());
  drawing.touch();
  const peer = editors();
  await peer.load("Notes/Old.md");
  peer.change("Notes/Old.md", { changes: { from: 0, to: 3, insert: "peer" } });
  const bus = localSaveBus();
  usePathPeers({ bus, others: ["note-1"], self: "main" });
  await installPathBarrier({
    hold: (under) => peer.hold(under),
    release: (under) => peer.release(under),
    flush: (under) => peer.flush(under),
    retarget: (under, swap) => peer.move(under, swap),
    discard: (under) => peer.forget(under),
  }, { bus, self: "note-1" });
  let release!: () => void;
  let renamed = false;
  const leaked: string[] = [];
  vi.mocked(api.renamePath).mockImplementation(() => new Promise((resolve) => {
    renamed = true;
    release = () => resolve(undefined);
  }));
  vi.mocked(api.writeNote).mockImplementation(async (path: string) => {
    if (renamed && path.startsWith("Notes/")) leaked.push(path);
  });
  const ws = renameWs(notes, "Notes");
  ws.vault.files = [
    entry("Notes", true),
    entry("Notes/Old.md"),
    entry("Notes/Old.canvas"),
    entry("Notes/Old.excalidraw"),
  ];
  ws.vault.fileRefs = () => [
    { path: "Notes/Old.md", name: "Old" },
    { path: "Notes/Old.canvas", name: "Old.canvas" },
    { path: "Notes/Old.excalidraw", name: "Old.excalidraw" },
  ];
  const pending = renameFile(ws, "Notes", "Moved");
  await vi.waitFor(() => expect(renamed).toBe(true));
  notes.change("Notes/Old.md", { changes: { from: 0, to: 2, insert: "v2" } });
  await notes.flush();
  board.setText('{"nodes":[{"id":"b"}]}');
  await board.flush();
  drawing.setText(emptyDrawing());
  await drawing.flush();
  peer.change("Notes/Old.md", { changes: { from: 0, to: 4, insert: "peer2" } });
  await peer.flush();
  expect(leaked).toEqual([]);
  release();
  await pending;
  expect(leaked).toEqual([]);
});

test("a clean sibling adopts a saved element before its own edit", async () => {
  const node = (id: string): CanvasNode => ({ id, type: "text", x: 0, y: 0, width: 40, height: 40, text: id });
  let sourceA = "{\"nodes\":[]}";
  let sourceB = "{\"nodes\":[]}";
  const boardA = attachCanvas("Board.canvas", {
    prepare: () => sourceA,
    adopt: (text) => { sourceA = text; },
  });
  const boardB = attachCanvas("Board.canvas", {
    prepare: () => sourceB,
    adopt: (text) => { sourceB = text; },
  });
  boardA.setBase(sourceA);
  boardB.setBase(sourceB);
  sourceA = editCanvas(sourceA, [], undefined, [node("alpha")]);
  boardA.setText(sourceA);
  boardA.touch();
  await boardA.flush();
  expect(sourceB).toContain("alpha");
  sourceB = editCanvas(sourceB, [], undefined, [node("beta")]);
  boardB.setText(sourceB);
  boardB.touch();
  await boardB.flush();
  const canvasText = vi.mocked(api.writeNote).mock.calls.at(-1)?.[1] ?? "";
  expect(canvasText).toContain("alpha");
  expect(canvasText).toContain("beta");

  const sceneA = parseScene(emptyDrawing());
  const sceneB = parseScene(emptyDrawing());
  if (!sceneA.ok || !sceneB.ok) throw new Error("empty drawing");
  addElement(sceneA.scene, "rectangle", { id: "box-a" });
  const drawA = attachDrawing("D.excalidraw", {
    prepare: () => serializeScene(sceneA.scene),
    adopt: (text) => {
      const next = parseScene(text);
      if (!next.ok) return;
      sceneA.scene.data = next.scene.data;
      sceneA.scene.elements = next.scene.elements;
      sceneA.scene.dirty = true;
    },
  });
  const drawB = attachDrawing("D.excalidraw", {
    prepare: () => serializeScene(sceneB.scene),
    adopt: (text) => {
      const next = parseScene(text);
      if (!next.ok) return;
      sceneB.scene.data = next.scene.data;
      sceneB.scene.elements = next.scene.elements;
      sceneB.scene.dirty = true;
    },
  });
  drawA.setBase(emptyDrawing());
  drawB.setBase(emptyDrawing());
  drawA.setText(serializeScene(sceneA.scene));
  drawA.touch();
  await drawA.flush();
  expect(serializeScene(sceneB.scene)).toContain("box-a");
  addElement(sceneB.scene, "ellipse", { id: "box-b" });
  drawB.setText(serializeScene(sceneB.scene));
  drawB.touch();
  await drawB.flush();
  const drawingText = vi.mocked(api.writeNote).mock.calls.at(-1)?.[1] ?? "";
  expect(drawingText).toContain("box-a");
  expect(drawingText).toContain("box-b");
});

test("a peer rename updates the real tab and a lost DONE still delivers the edit", async () => {
  vi.useFakeTimers();
  const tab = noteTab("Old.md");
  const closed = [{ saved: { path: "Old.md", back: [], forward: [] }, group: null, index: 0 }];
  const host = {
    layout: { tabs: () => [tab] },
    closed,
    recent: ["Old.md"],
    moves: listeners<[(path: string) => string]>(),
    vault: { refreshFiles: async () => {}, refreshLinks() {} },
    emit() {},
    shownKey: "x",
    settle() {},
    presentAll() {},
  };
  let heard = "";
  host.moves.on((swap) => { heard = swap("Old.md"); });
  const peer = editors();
  await peer.load("Old.md");
  const bus = localSaveBus();
  let failDone = true;
  const wrapped = {
    listen: bus.listen.bind(bus),
    emit(event: string, payload?: unknown) {
      if (event === "grove-path-done" && failDone) return Promise.reject(new Error("lost"));
      return bus.emit(event, payload);
    },
  };
  usePathPeers({ bus: wrapped, others: ["note-1"], self: "main" });
  await installPathBarrier({
    hold: (under) => peer.hold(under),
    release: (under) => peer.release(under),
    flush: (under) => peer.flush(under),
    retarget: (under, swap) => peer.move(under, swap),
    discard: (under) => peer.forget(under),
    moved: (_from, _to, swap) => Workspace.prototype.followMove.call(host as unknown as Workspace, swap),
    removed: (under) => Workspace.prototype.forget.call(host as unknown as Workspace, under),
  }, { bus: wrapped, self: "note-1" });
  const pending = renameFile(renameWs(editors(), "Old.md"), "Old.md", "New");
  await vi.waitFor(() => expect(api.renamePath).toHaveBeenCalled());
  expect(tab.path).toBe("Old.md");
  peer.change("Old.md", { changes: { from: 0, to: 3, insert: "later" } });
  await peer.flush();
  expect(vi.mocked(api.writeNote).mock.calls.some((call) => call[0] === "Old.md" && call[1] === "later")).toBe(false);
  failDone = false;
  await vi.advanceTimersByTimeAsync(500);
  await pending;
  expect(tab.path).toBe("New.md");
  expect(tab.viewFile).toBe("New.md");
  expect(tab.back).toEqual(["Earlier.md", "New.md"]);
  expect(tab.memory?.path).toBe("New.md");
  expect(host.recent).toEqual(["New.md"]);
  expect(closed[0].saved.path).toBe("New.md");
  expect(heard).toBe("New.md");
  peer.change("New.md", { changes: { from: 0, to: 5, insert: "arrived" } });
  await vi.advanceTimersByTimeAsync(300);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["New.md", "arrived"]);
});

test("a peer delete clears the real tab", async () => {
  const tab = noteTab("Gone.md");
  const host = {
    layout: { tabs: () => [tab] },
    closed: [{ saved: { path: "Gone.md" }, group: null, index: 0 }],
    recent: ["Gone.md", "Keep.md"],
    moves: listeners<[(path: string) => string]>(),
    vault: { refreshFiles: async () => {}, refreshLinks() {} },
    emit() {},
    shownKey: "",
    settle() {},
    presentAll() {},
  };
  const peer = editors();
  await peer.load("Gone.md");
  const bus = localSaveBus();
  usePathPeers({ bus, others: ["note-1"], self: "main" });
  await installPathBarrier({
    hold: (under) => peer.hold(under),
    release: (under) => peer.release(under),
    flush: (under) => peer.flush(under),
    retarget: (under, swap) => peer.move(under, swap),
    discard: (under) => peer.forget(under),
    removed: (under) => Workspace.prototype.forget.call(host as unknown as Workspace, under),
  }, { bus, self: "note-1" });
  await expect(deleteFile(renameWs(editors(), "Gone.md"), "Gone.md", { confirmed: true })).resolves.toBe(true);
  expect(tab.path).toBeNull();
  expect(tab.viewFile).toBeNull();
  expect(host.recent).toEqual(["Keep.md"]);
  expect(host.closed).toEqual([]);
});

test("a close does not sweep the stored record of a replay still waiting for the backend, and it replays at the next open", async () => {
  // S1208 RA review r14: a create queued and stored by this window was taken out of the queue by
  // the close's flush, and was still waiting when the deadline passed. The keep (local main's
  // preserveAccepted) then swept its record as stale and closed without asking. The write failed
  // afterwards and nothing was left to replay.
  vi.useFakeTimers();
  sealWrites();
  void queueVaultCreate("note", "Kept.md", "# kept", "/vault-a");
  const stored = () => [...store.keys()].filter((key) => key.startsWith("grove.saveHandoff.") && (store.get(key) ?? "").includes("Kept.md"));
  expect(stored()).toHaveLength(1);
  unsealWrites();
  let refuse!: (err: Error) => void;
  vi.mocked(api.createNote).mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
  const destroy = vi.fn(async () => {});
  const confirm = vi.fn(async () => false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  // The default keep, as main.ts wires it.
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(async () => true), QUIT_FLUSH_MS, undefined, confirm);
  const closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 100);
  await closing;
  expect(api.createNote).toHaveBeenCalledOnce();
  expect(stored()).toHaveLength(1);
  // Nothing could be kept for it, so the user is asked; "Keep open" keeps the window.
  expect(confirm).toHaveBeenCalledOnce();
  expect(destroy).not.toHaveBeenCalled();
  // The backend refuses the held write. The record is all that is left of it.
  refuse(new Error("disk full"));
  await vi.advanceTimersByTimeAsync(0);
  expect(stored()).toHaveLength(1);
  // The next open (memory gone, storage kept) replays it.
  restoreDurableHandoff();
  expect(queuedStructural().map((job) => job.path)).toEqual(["Kept.md"]);
  vi.mocked(api.createNote).mockClear();
  await flushHandoff();
  expect(api.createNote).toHaveBeenCalledWith("Kept.md", "# kept", "/vault-a");
  expect(stored()).toEqual([]);
});

test("a close with the default keep stores a note it could not save with its base, and the next page writes it over that base", async () => {
  // Integration with local main 0163ba8 (S1208 RA review r14): the merged close's default keep,
  // with real storage, end to end for a Markdown note. The replay is guarded by the text the
  // editor last read, as a save is.
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  setDirtyCapture(() => notes.snapshot());
  notes.change("Note.md", { changes: { from: 3, insert: " typed before closing" } });
  vi.mocked(api.writeNote).mockRejectedValue(new Error("refused"));
  const destroy = vi.fn(async () => {});
  const confirm = vi.fn(async () => false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  try {
    await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(() => notes.flush()), QUIT_FLUSH_MS, undefined, confirm, () => notes.hasUnsaved(), freezeForClose);
    const closing = handler({ preventDefault() {} });
    await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 100);
    await closing;
    expect(confirm).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledOnce();
    const record = JSON.parse(handoffValue("typed before closing") || "null") as { path: string; text: string; base?: string } | null;
    expect(record).toMatchObject({ path: "Note.md", text: "old typed before closing", base: "old" });
  } finally {
    resetEditGateForTests();
  }
  // The next page: memory gone, storage kept, and the backend writes again.
  vi.mocked(api.writeNote).mockReset();
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  restoreDurableHandoff();
  expect(queuedNote("/vault-a", "Note.md")).toBe("old typed before closing");
  await expect(flushHandoff()).resolves.toBe(true);
  expect(api.writeNote).toHaveBeenCalledWith("Note.md", "old typed before closing", undefined, undefined, undefined, "old");
  expect(handoffValue("typed before closing")).toBe("");
});

test("a rename is tracked work until tabs and bookmarks follow it, so a close cannot finish between them", async () => {
  // S1208 RA review r14: the bookmark move (Workspace.onMove) ran when a rename's backend call
  // returned, which could be after the close's last check. Its settings change then missed the
  // close's flush and durable keep. Now the close waits for it and counts it as unsaved.
  const notes = editors();
  const ws = renameWs(notes, "Old.md");
  let land!: () => void;
  vi.mocked(api.renamePath).mockImplementationOnce(() => new Promise<void>((resolve) => { land = resolve; }));
  const atFollow: boolean[] = [];
  vi.mocked(ws.followMove).mockImplementation(async () => { atFollow.push(workPending()); });
  const renaming = renameFile(ws, "Old.md", "New");
  await vi.waitFor(() => expect(api.renamePath).toHaveBeenCalledWith("Old.md", "New.md"));
  expect(pendingWork()).toEqual(["the tabs and bookmarks for “New.md”"]);
  // The close's warning, as the dialog shows it (S1208 RY review r25: the message, not its spelling).
  expect(stillRunning()).toBe("Grove is still updating the tabs and bookmarks for “New.md”; closing now can leave links, tabs or bookmarks with the old name. ");
  land();
  await renaming;
  expect(atFollow).toEqual([true]);
  expect(workPending()).toBe(false);
  expect(mainSource).toMatch(/async function confirmCloseUnsaved\(\)[\s\S]{0,400}const still = stillRunning\(\);[\s\S]{0,200}message: `\$\{still\}/);
});

test("a rename the backend refuses ends its tracked work", async () => {
  const notes = editors();
  const ws = renameWs(notes, "Old.md");
  vi.mocked(api.renamePath).mockRejectedValueOnce(new Error("refused"));
  await expect(renameFile(ws, "Old.md", "New")).rejects.toThrow("refused");
  expect(workPending()).toBe(false);
});

test("a replay still in flight keeps its stored record through another job's commit and a second close", async () => {
  // S1208 RA review r15: only queued entries were live to persistOwn. A create the first close
  // took out of the queue was still waiting when the user chose Keep open; queuing another job
  // then swept its record. The second close drained that job clean and closed without asking,
  // and when the first write failed nothing was left to replay.
  vi.useFakeTimers();
  const stored = (path: string) => [...store.keys()].filter((key) => key.startsWith("grove.saveHandoff.") && (store.get(key) ?? "").includes(path));
  sealWrites();
  void queueVaultCreate("note", "Kept.md", "# kept", "/vault-a");
  unsealWrites();
  let refuse!: (err: Error) => void;
  vi.mocked(api.createNote).mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
  const destroy = vi.fn(async () => {});
  const confirm = vi.fn(async () => false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(async () => true), QUIT_FLUSH_MS, undefined, confirm);
  let closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 100);
  await closing;
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(destroy).not.toHaveBeenCalled();
  // "Keep open". Another job is accepted and committed while the first write still waits.
  void queueVaultCreate("note", "Other.md", "other", "/vault-a");
  expect(stored("Other.md")).toHaveLength(1);
  expect(stored("Kept.md")).toHaveLength(1);
  // The second close drains the other job clean, but the first write is still out: it asks,
  // and the user closes without saving.
  confirm.mockResolvedValueOnce(true);
  closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 100);
  await closing;
  expect(api.createNote).toHaveBeenCalledWith("Other.md", "other", "/vault-a");
  expect(stored("Other.md")).toEqual([]);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(destroy).toHaveBeenCalledOnce();
  expect(stored("Kept.md")).toHaveLength(1);
  // The held write fails after all. The record is still there, and the next open replays it.
  refuse(new Error("disk full"));
  await vi.advanceTimersByTimeAsync(0);
  restoreDurableHandoff();
  expect(queuedStructural().map((job) => job.path)).toEqual(["Kept.md"]);
  vi.mocked(api.createNote).mockClear();
  await expect(flushHandoff()).resolves.toBe(true);
  expect(api.createNote).toHaveBeenCalledWith("Kept.md", "# kept", "/vault-a");
  expect(stored("Kept.md")).toEqual([]);
});

test("a restored create whose note already holds its text is done, not retried forever", async () => {
  // S1208 RA review r15: the create landed after its page stopped, so its record was never
  // acknowledged. Replayed, it met its own note and was put back in the queue on every failure.
  const stored = () => [...store.keys()].filter((key) => key.startsWith("grove.saveHandoff.") && (store.get(key) ?? "").includes("Kept.md"));
  sealWrites();
  void queueVaultCreate("note", "Kept.md", "# kept", "/vault-a");
  unsealWrites();
  restoreDurableHandoff();
  vi.mocked(api.createNote).mockRejectedValueOnce(new Error("already exists: Kept.md"));
  vi.mocked(api.listFiles).mockResolvedValueOnce([entry("Kept.md")]);
  vi.mocked(api.noteVersion).mockResolvedValueOnce({ version: { mtime_ms: 1, size: 6, dev: 1, ino: 1 }, text: "# kept" });
  await expect(flushHandoff()).resolves.toBe(true);
  expect(api.noteVersion).toHaveBeenCalledWith("/vault-a", "Kept.md");
  expect(api.createNote).toHaveBeenCalledOnce();
  expect(api.writeNote).not.toHaveBeenCalled();
  expect(stored()).toEqual([]);
  expect(handoffPending("/vault-a")).toBe(false);
});

test("a restored create whose name now holds other text keeps its own as a conflicted copy, and overwrites nothing", async () => {
  // S1208 RA review r15: an existing destination is neither overwritten nor a reason to drop the
  // payload.
  const stored = () => [...store.keys()].filter((key) => key.startsWith("grove.saveHandoff.") && (store.get(key) ?? "").includes("Kept.md"));
  sealWrites();
  void queueVaultCreate("note", "Kept.md", "# kept", "/vault-a");
  unsealWrites();
  restoreDurableHandoff();
  vi.mocked(api.createNote).mockRejectedValueOnce(new Error("already exists: Kept.md"));
  vi.mocked(api.listFiles).mockResolvedValueOnce([entry("Kept.md")]);
  vi.mocked(api.noteVersion).mockResolvedValueOnce({ version: { mtime_ms: 1, size: 6, dev: 1, ino: 1 }, text: "someone else's note" });
  await expect(flushHandoff()).resolves.toBe(true);
  expect(api.writeNote).not.toHaveBeenCalled();
  const copy = vi.mocked(api.createNote).mock.calls[1];
  expect(copy?.[0]).not.toBe("Kept.md");
  expect(copy?.[0]).toMatch(/^Kept.*\.md$/);
  expect(copy?.[1]).toBe("# kept");
  // Created in the vault the create was accepted on, never in whichever the backend serves.
  expect(copy?.[2]).toBe("/vault-a");
  expect(stored()).toEqual([]);
});

test("a window holding a path for another window's rename counts it until DONE moves its tabs and bookmarks", async () => {
  // S1208 RA review r15: the receiving window had no tracked work while it waited for DONE, so
  // its close could finish first. DONE then moved its tabs and bookmarks (Workspace.followMove,
  // through ops.moved) after the close's last flush.
  vi.useFakeTimers();
  const bus = localSaveBus();
  const atMoved: boolean[] = [];
  const order: string[] = [];
  await installPathBarrier({
    hold() {},
    release() {},
    flush: async () => true,
    retarget() {},
    discard() {},
    moved: async () => { atMoved.push(workPending()); order.push("moved"); },
  }, { bus, self: "note-1" });
  const acks: unknown[] = [];
  await bus.listen("grove-path-ack", (payload) => { acks.push(payload); });
  await bus.emit("grove-path-hold", { id: "t1", from: "main", path: "Old.md" });
  await vi.waitFor(() => expect(acks).toHaveLength(1));
  expect(pendingWork()).toEqual(["“Old.md”, which another window is moving or deleting"]);
  const destroy = vi.fn(async () => { order.push("destroy"); });
  const confirm = vi.fn(async () => false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  try {
    await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushForClose(async () => true), QUIT_FLUSH_MS, undefined, confirm, () => workPending(), freezeForClose);
    const closing = handler({ preventDefault() {} });
    await vi.advanceTimersByTimeAsync(100);
    expect(destroy).not.toHaveBeenCalled();
    await bus.emit("grove-path-done", { id: "t1", from: "main", ok: true, to: "New.md" });
    await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS);
    await closing;
    expect(atMoved).toEqual([true]);
    expect(order).toEqual(["moved", "destroy"]);
    expect(confirm).not.toHaveBeenCalled();
    expect(workPending()).toBe(false);
  } finally {
    resetEditGateForTests();
  }
});

test("a rename whose follow-up save throws still moves tabs and bookmarks, and ends its tracked work", async () => {
  // S1208 RA review r15: after the backend rename, a rejected follow-up save skipped followMove,
  // so tabs and bookmarks kept the old name.
  const notes = editors();
  const ws = renameWs(notes, "Old.md");
  vi.spyOn(notes, "flush").mockImplementation(async (which?: (path: string) => boolean) => {
    if (which?.("New.md")) throw new Error("save refused");
    return true;
  });
  await expect(renameFile(ws, "Old.md", "New")).rejects.toThrow("save refused");
  expect(api.renamePath).toHaveBeenCalledWith("Old.md", "New.md");
  expect(ws.followMove).toHaveBeenCalledOnce();
  expect(workPending()).toBe(false);
});

function storedFor(path: string): string[] {
  return [...store.keys()].filter((key) => key.startsWith("grove.saveHandoff.") && (store.get(key) ?? "").includes(`"${path}"`));
}

test("an older replacement's acknowledgement leaves the newer replacement's record of the same file", async () => {
  // S1208 RA review r16: both replacements of Pic.png used one record key. The first one's write
  // landed and its acknowledgement dropped the key, which by then held the second payload: a
  // close before the second landed lost it.
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([1, 1, 1]), "replace");
  unsealWrites();
  let land!: () => void;
  vi.mocked(api.replaceFileBytes).mockImplementationOnce(() => new Promise((resolve) => { land = () => resolve(entry("Pic.png") as never); }));
  const first = flushHandoff();
  await vi.waitFor(() => expect(api.replaceFileBytes).toHaveBeenCalledOnce());
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace");
  land();
  await first;
  const left = storedFor("Pic.png").map((key) => JSON.parse(store.get(key)!) as { b64: string });
  expect(left).toEqual([expect.objectContaining({ b64: "AgIC" })]);
  // The next page (memory gone) writes the newer bytes.
  restoreDurableHandoff();
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockReset().mockResolvedValue(entry("Pic.png") as never);
  await expect(flushHandoff()).resolves.toBe(true);
  expect(Array.from(vi.mocked(api.replaceFileBytes).mock.calls[0]?.[1] as Uint8Array)).toEqual([2, 2, 2]);
  expect(storedFor("Pic.png")).toEqual([]);
});

test("a note's older snapshot landing leaves the newer snapshot's record", async () => {
  // S1208 RA review r16: the same key reuse for note snapshots.
  sealWrites();
  await writeVaultNote("Note.md", "first", undefined, 1, "/vault-a");
  unsealWrites();
  let land!: () => void;
  vi.mocked(api.writeNote).mockImplementationOnce(() => new Promise((resolve) => { land = () => resolve(undefined); }));
  const first = flushHandoff();
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledOnce());
  sealWrites();
  await writeVaultNote("Note.md", "second", undefined, 2, "/vault-a");
  land();
  await first;
  expect(storedFor("Note.md").map((key) => (JSON.parse(store.get(key)!) as { text: string }).text)).toEqual(["second"]);
});

test("two creates accepted for one path are two records", async () => {
  // S1208 RA review r16: they shared one key, so the second record replaced the first.
  sealWrites();
  void queueVaultCreate("note", "Same.md", "one", "/vault-a");
  void queueVaultCreate("note", "Same.md", "two", "/vault-a");
  const texts = storedFor("Same.md").map((key) => (JSON.parse(store.get(key)!) as { content: string }).content).sort();
  expect(texts).toEqual(["one", "two"]);
});

test("a rename that lands tells the other windows it moved even when its follow-up save throws", async () => {
  // S1208 RA review r16: the initiator threw after the backend rename, and DONE said ok: false,
  // so the other window released its hold without moving its editors, writes, tabs or bookmarks.
  const bus = localSaveBus();
  usePathPeers({ bus, others: ["note-1"], self: "main" });
  const retarget = vi.fn();
  const moved = vi.fn(async () => {});
  const discard = vi.fn();
  await installPathBarrier({
    hold() {},
    release() {},
    flush: async () => true,
    retarget,
    discard,
    moved,
  }, { bus, self: "note-1" });
  const notes = editors();
  const ws = renameWs(notes, "Old.md");
  vi.spyOn(notes, "flush").mockImplementation(async (which?: (path: string) => boolean) => {
    if (which?.("New.md")) throw new Error("save refused");
    return true;
  });
  await expect(renameFile(ws, "Old.md", "New")).rejects.toThrow("save refused");
  expect(api.renamePath).toHaveBeenCalledWith("Old.md", "New.md");
  expect(retarget).toHaveBeenCalledOnce();
  const swap = retarget.mock.calls[0]?.[1] as (path: string) => string;
  expect(swap("Old.md")).toBe("New.md");
  expect(moved).toHaveBeenCalledWith("Old.md", "New.md", expect.any(Function), undefined);
  expect(discard).not.toHaveBeenCalled();
  expect(workPending()).toBe(false);
});

test("a replay's collision check is part of vault quiet, and reads and writes only its own vault", async () => {
  // S1208 RA review r16: the check ran after the quiet chain's last call, without the source
  // vault, so a switch could answer it from the new vault or take a copy there.
  sealWrites();
  void queueVaultCreate("note", "Kept.md", "# kept", "/vault-a");
  unsealWrites();
  restoreDurableHandoff();
  vi.mocked(api.createNote).mockRejectedValueOnce(new Error("already exists: Kept.md"));
  let list!: (entries: FileEntry[]) => void;
  vi.mocked(api.listFiles).mockImplementationOnce(() => new Promise((resolve) => { list = resolve; }));
  const flushing = flushHandoff();
  await vi.waitFor(() => expect(api.listFiles).toHaveBeenCalledOnce());
  let quiet = false;
  void vaultQuiet().then(() => { quiet = true; });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(quiet).toBe(false);
  // The switch moves the backend while the check waits: its answer is not trusted.
  sealWrites();
  setBackendRoot("/vault-b");
  list([entry("Kept.md")]);
  await expect(flushing).resolves.toBe(false);
  await vi.waitFor(() => expect(quiet).toBe(true));
  expect(api.noteVersion).not.toHaveBeenCalled();
  expect(api.createNote).toHaveBeenCalledOnce();
  expect(storedFor("Kept.md")).toHaveLength(1);
  expect(queuedStructural().map((job) => job.path)).toEqual(["Kept.md"]);
});

test("a window with a replay still waiting for the backend does not agree to a vault switch", async () => {
  // S1208 RA review r16: the barrier's checks counted queued replays but not ones in flight.
  sealWrites();
  void queueVaultCreate("note", "Kept.md", "# kept", "/vault-a");
  unsealWrites();
  let land!: () => void;
  vi.mocked(api.createNote).mockImplementationOnce(() => new Promise((resolve) => { land = () => resolve(entry("Kept.md")); }));
  const flushing = flushHandoff();
  await vi.waitFor(() => expect(api.createNote).toHaveBeenCalledOnce());
  const peer = createVaultCoordinator({ seal: sealWrites, unseal: unsealWrites, sealed: writesSealed });
  const bus = localSaveBus();
  await peer.install({ flushNotes: async () => true, dirty: () => false, reload: vi.fn() }, { bus, self: "note-1" });
  const replies: (boolean | undefined)[] = [];
  await bus.listen("grove-save-ack", (body) => { replies.push((body as { ok?: boolean }).ok); });
  await bus.emit("grove-save-barrier", { id: "1-a", from: "main" });
  await vi.waitFor(() => expect(replies).toEqual([false]));
  land();
  await flushing;
});

test("a folder create that meets a file of that name stays queued, not reported as a folder", async () => {
  // S1208 RA review r16: "already exists" from a regular file completed the folder create with a
  // made-up folder entry.
  sealWrites();
  void queueVaultCreate("folder", "Things", "", "/vault-a");
  unsealWrites();
  restoreDurableHandoff();
  vi.mocked(api.createFolder).mockRejectedValueOnce(new Error("already exists: Things"));
  vi.mocked(api.listFiles).mockResolvedValueOnce([entry("Things")]);
  await expect(flushHandoff()).resolves.toBe(false);
  expect(queuedStructural().map((job) => job.path)).toEqual(["Things"]);
  expect(storedFor("Things")).toHaveLength(1);
});

test("a restored attachment record whose bytes cannot be decoded stays queued and stored", async () => {
  // S1208 RA review r16: the decode ran outside the job's failure path, so the flush rejected and
  // the record fell out of the queue, to be swept by the next commit.
  store.set("grove.saveHandoff.old-page.b.1", JSON.stringify({ vault: "/vault-a", path: "Bad.png", op: "write", b64: "!!not base64!!" }));
  restoreDurableHandoff();
  await expect(flushHandoff()).resolves.toBe(false);
  expect(api.writeFileBytes).not.toHaveBeenCalled();
  expect(store.has("grove.saveHandoff.old-page.b.1")).toBe(true);
  expect(handoffPending("/vault-a")).toBe(true);
});

function payloadsFor(path: string, field: string): unknown[] {
  return storedFor(path).map((key) => (JSON.parse(store.get(key)!) as Record<string, unknown>)[field]);
}

test("a failed older replacement is not put back over the newer one, in storage or in the replay", async () => {
  // S1208 RA review r17: replacement A was out when B was accepted under the same key. A failed
  // and was appended behind B, so the next commit stored A over B and the replay sent A last.
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([1, 1, 1]), "replace");
  unsealWrites();
  let refuse!: (err: Error) => void;
  vi.mocked(api.replaceFileBytes).mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
  const first = flushHandoff();
  await vi.waitFor(() => expect(api.replaceFileBytes).toHaveBeenCalledOnce());
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace");
  refuse(new Error("disk full"));
  await first;
  // Any later commit: here, another accepted create.
  void queueVaultCreate("note", "Other.md", "x", "/vault-a");
  expect(payloadsFor("Pic.png", "b64")).toEqual(["AgIC"]);
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockReset().mockResolvedValue(entry("Pic.png") as never);
  await flushHandoff();
  expect(vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array))).toEqual([[2, 2, 2]]);
  expect(storedFor("Pic.png")).toEqual([]);
});

test("a newer replacement waits until the older one still out has settled", async () => {
  // S1208 RA review r17: both were sent at once, so the older could land last.
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([1, 1, 1]), "replace");
  unsealWrites();
  let land!: () => void;
  vi.mocked(api.replaceFileBytes).mockImplementationOnce(() => new Promise((resolve) => { land = () => resolve(entry("Pic.png") as never); }));
  const first = flushHandoff();
  await vi.waitFor(() => expect(api.replaceFileBytes).toHaveBeenCalledOnce());
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace");
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  await expect(flushHandoff()).resolves.toBe(false);
  expect(api.replaceFileBytes).toHaveBeenCalledOnce();
  land();
  await first;
  expect(payloadsFor("Pic.png", "b64")).toEqual(["AgIC"]);
  await expect(flushHandoff()).resolves.toBe(true);
  expect(vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array))).toEqual([[1, 1, 1], [2, 2, 2]]);
  expect(storedFor("Pic.png")).toEqual([]);
});

test("two restored creates of one path stay two records when their folder moves", async () => {
  // S1208 RA review r17: the create's number was only in its key. Restored, both had none, and
  // the move wrote both to one destination key.
  sealWrites();
  void queueVaultCreate("note", "Folder/Same.md", "one", "/vault-a");
  void queueVaultCreate("note", "Folder/Same.md", "two", "/vault-a");
  restoreDurableHandoff();
  retargetHandoff("/vault-a", (path) => path === "Folder" || path.startsWith("Folder/"), (path) => path.replace(/^Folder/, "Moved"));
  expect(payloadsFor("Moved/Same.md", "content").sort()).toEqual(["one", "two"]);
  expect(storedFor("Folder/Same.md")).toEqual([]);
});

test("a move whose new record storage refuses keeps the old record", async () => {
  // S1208 RA review r17: the old key was dropped before the new one was written, so a refused
  // write (a full storage) left the attachment in memory only.
  sealWrites();
  void submitBytes("/vault-a", "Folder/Pic.png", new Uint8Array([3, 3, 3]), "write");
  const disk = localStorage as unknown as { setItem(key: string, value: string): void };
  const real = disk.setItem;
  disk.setItem = (key: string, value: string) => {
    if (key.includes(encodeURIComponent("Moved/Pic.png"))) throw new Error("quota exceeded");
    real(key, value);
  };
  try {
    retargetHandoff("/vault-a", (path) => path.startsWith("Folder/"), (path) => path.replace(/^Folder/, "Moved"));
  } finally {
    disk.setItem = real;
  }
  const kept = [...store.entries()].filter(([key, value]) => key.startsWith("grove.saveHandoff.") && value.includes("AwMD"));
  expect(kept).toHaveLength(1);
  // The next page writes it where the file is now.
  restoreDurableHandoff();
  unsealWrites();
  vi.mocked(api.writeFileBytes).mockResolvedValue(entry("Moved/Pic.png") as never);
  await flushHandoff();
  expect(api.writeFileBytes).toHaveBeenCalledOnce();
});

test("a move interrupted between its two writes is settled at the next load", async () => {
  // S1208 RA review r17: with the old key still there, both records replayed.
  sealWrites();
  void queueVaultCreate("note", "Folder/New.md", "body", "/vault-a");
  const disk = localStorage as unknown as { removeItem(key: string): void };
  const real = disk.removeItem;
  disk.removeItem = () => { throw new Error("the page stopped"); };
  try {
    retargetHandoff("/vault-a", (path) => path.startsWith("Folder/"), (path) => path.replace(/^Folder/, "Moved"));
  } finally {
    disk.removeItem = real;
  }
  expect(storedFor("Folder/New.md")).toHaveLength(1);
  expect(storedFor("Moved/New.md")).toHaveLength(1);
  restoreDurableHandoff();
  expect(queuedStructural().map((job) => job.path)).toEqual(["Moved/New.md"]);
  expect(storedFor("Folder/New.md")).toEqual([]);
});

test("a legacy note record moves to its own record before the legacy entry goes, and an interrupted move settles", async () => {
  // S1208 RA review r17: the legacy entry was stripped and nothing durable written in its place.
  store.set("grove.saveHandoff.oldpage", JSON.stringify({ notes: [{ vault: "/vault-a", path: "Folder/N.md", text: "legacy text", gen: 1 }] }));
  restoreDurableHandoff();
  retargetHandoff("/vault-a", (path) => path.startsWith("Folder/"), (path) => path.replace(/^Folder/, "Moved"));
  expect(payloadsFor("Moved/N.md", "text")).toEqual(["legacy text"]);
  expect(store.get("grove.saveHandoff.oldpage") ?? "").not.toContain("Folder/N.md");
  // Interrupted after the new record, before the legacy entry went: the next load drops it.
  store.clear();
  store.set("grove.saveHandoff.oldpage", JSON.stringify({ notes: [{ vault: "/vault-a", path: "Folder/N.md", text: "legacy text", gen: 1 }] }));
  store.set(`grove.saveHandoff.oldpage.n.${encodeURIComponent("/vault-a\0Moved/N.md")}`, JSON.stringify({ vault: "/vault-a", path: "Moved/N.md", text: "legacy text", gen: 1, movedFrom: { key: "grove.saveHandoff.oldpage", note: { vault: "/vault-a", path: "Folder/N.md", gen: 1 } } }));
  restoreDurableHandoff();
  expect(queuedNote("/vault-a", "Folder/N.md")).toBeUndefined();
  expect(queuedNote("/vault-a", "Moved/N.md")).toBe("legacy text");
});

test("a vault switch gives up waiting for a replay whose backend call never answers, and keeps its record", async () => {
  // S1208 RA review r17: the switch waited for vault quiet without a deadline.
  vi.useFakeTimers();
  sealWrites();
  void queueVaultCreate("note", "Kept.md", "# kept", "/vault-a");
  unsealWrites();
  vi.mocked(api.createNote).mockImplementationOnce(() => new Promise(() => {}));
  void flushHandoff();
  await vi.advanceTimersByTimeAsync(0);
  const warn = vi.fn();
  const open = vi.fn(async (path: string) => ({ path, name: "B" }));
  let result: boolean | undefined;
  void commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open,
    reload: vi.fn(),
    warn,
  }, { bus: localSaveBus(), others: [], self: "main" }).then((ok) => { result = ok; });
  await vi.advanceTimersByTimeAsync(10_100);
  expect(result).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(writesSealed()).toBe(false);
  expect(storedFor("Kept.md")).toHaveLength(1);
});

test("a rename tells the other windows it moved even when a step right after the backend reply throws", async () => {
  // S1208 RA review r17: the committed state was set only after the editors and the queue were
  // retargeted, so a throw there still sent DONE ok: false.
  const bus = localSaveBus();
  usePathPeers({ bus, others: ["note-1"], self: "main" });
  const retarget = vi.fn();
  const discard = vi.fn();
  await installPathBarrier({ hold() {}, release() {}, flush: async () => true, retarget, discard, moved: async () => {} }, { bus, self: "note-1" });
  const notes = editors();
  const ws = renameWs(notes, "Old.md");
  vi.spyOn(notes, "move").mockImplementation(() => { throw new Error("editor move failed"); });
  await expect(renameFile(ws, "Old.md", "New")).rejects.toThrow("editor move failed");
  expect(retarget).toHaveBeenCalledOnce();
  expect(discard).not.toHaveBeenCalled();
  expect(ws.followMove).toHaveBeenCalledOnce();
  expect(workPending()).toBe(false);
});

const moveOut = (path: string) => path === "Folder" || path.startsWith("Folder/");
const toMoved = (path: string) => path.replace(/^Folder/, "Moved");

/** Storage refuses to remove the records of `paths` until the returned function is called. */
function failRemoves(...paths: string[]): () => void {
  const disk = localStorage as unknown as { removeItem(key: string): void };
  const real = disk.removeItem;
  disk.removeItem = (key: string) => {
    if (paths.some((path) => key.includes(encodeURIComponent(path)))) throw new Error("storage refused");
    real(key);
  };
  return () => { disk.removeItem = real; };
}

test("two drops of one file name while writes are held keep both attachments", async () => {
  // S1208 RA review r18: names came from the file list alone, which does not show a queued write,
  // so both drops picked one path, and the second write superseded the first.
  sealWrites();
  const ws = { vault: { files: [], refreshFiles: vi.fn(async () => {}) } } as unknown as Workspace;
  const drop = (bytes: number[]) => ({ name: "pic.png", type: "image/png", arrayBuffer: async () => new Uint8Array(bytes).buffer }) as unknown as File;
  const [a, b] = await Promise.all([writeAttachments(ws, "Note.md", [drop([1, 1])], false), writeAttachments(ws, "Note.md", [drop([2, 2])], false)]);
  expect(a).toHaveLength(1);
  expect(b).toHaveLength(1);
  expect(a[0]).not.toBe(b[0]);
  unsealWrites();
  vi.mocked(api.writeFileBytes).mockImplementation(async (path: string) => entry(path) as never);
  await flushHandoff();
  const sent = vi.mocked(api.writeFileBytes).mock.calls.map((call) => [call[0], Array.from(call[1] as Uint8Array)]);
  expect(sent).toEqual(expect.arrayContaining([[a[0], [1, 1]], [b[0], [2, 2]]]));
  expect(sent).toHaveLength(2);
});

test("a newer replacement does not go straight to the backend past an older one still queued", async () => {
  // S1208 RA review r18: only the flush ordered same-file replacements. With submissions open, the
  // newer took the direct call and landed, then the older queued one replaced it on its retry.
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([1, 1, 1]), "replace");
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockRejectedValueOnce(new Error("busy"));
  await expect(flushHandoff()).resolves.toBe(false);
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  await submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace");
  await flushHandoff();
  expect(vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array))).toEqual([[1, 1, 1], [2, 2, 2]]);
  expect(storedFor("Pic.png")).toEqual([]);
});

test("a move's cleanup marker survives a later commit, its acknowledgement and another move", async () => {
  // S1208 RA review r18: the next commit rewrote the moved record without its marker, and an
  // acknowledgement dropped it, so a source that could not be removed was replayed at the next load.
  sealWrites();
  void queueVaultCreate("note", "Folder/New.md", "body", "/vault-a");
  const restore = failRemoves("Folder/New.md", "Moved/New.md");
  retargetHandoff("/vault-a", moveOut, toMoved);
  void queueVaultCreate("note", "Other.md", "x", "/vault-a");
  retargetHandoff("/vault-a", (path) => path.startsWith("Moved/"), (path) => path.replace(/^Moved/, "Again"));
  void queueVaultCreate("note", "Third.md", "y", "/vault-a");
  restoreDurableHandoff();
  expect(queuedStructural().map((job) => job.path).sort()).toEqual(["Again/New.md", "Other.md", "Third.md"]);
  // The moved record's own write lands while the sources still cannot be removed.
  unsealWrites();
  await flushHandoff();
  expect(queuedStructural()).toEqual([]);
  restoreDurableHandoff();
  expect(queuedStructural()).toEqual([]);
  restore();
  restoreDurableHandoff();
  expect([...store.keys()].filter((key) => key.startsWith("grove.saveHandoff."))).toEqual([]);
});

test("a move never writes over another payload's record at its destination, nor takes a source changed since", async () => {
  // S1208 RA review r18: the move wrote its record over a queued replacement of the destination
  // file, and removed a source record by what storage held then, not by what the job owned.
  sealWrites();
  void submitBytes("/vault-a", "Moved/Pic.png", new Uint8Array([1, 1, 1]), "replace");
  void submitBytes("/vault-a", "Folder/Pic.png", new Uint8Array([2, 2, 2]), "replace");
  retargetHandoff("/vault-a", moveOut, toMoved);
  restoreDurableHandoff();
  expect(payloadsFor("Moved/Pic.png", "b64").sort()).toEqual(["AQEB", "AgIC"]);
  // Another page's record, loaded here, then changed by that page.
  store.clear();
  restoreDurableHandoff();
  const theirs = `grove.saveHandoff.otherpage.b.${encodeURIComponent("/vault-a\0Folder/Doc.png\0replace")}`;
  store.set(theirs, JSON.stringify({ vault: "/vault-a", path: "Folder/Doc.png", op: "replace", b64: "AwMD" }));
  restoreDurableHandoff();
  const changed = JSON.stringify({ vault: "/vault-a", path: "Folder/Doc.png", op: "replace", b64: "BAQE" });
  store.set(theirs, changed);
  retargetHandoff("/vault-a", moveOut, toMoved);
  expect(store.get(theirs)).toBe(changed);
});

test("numbered creates stored by review r17 stay two records when their folder moves", async () => {
  // S1208 RA review r18: those records had their number only in the key. Loaded without it, both
  // moved to one destination key.
  const key = (n: number) => `grove.saveHandoff.oldpage.s.${encodeURIComponent(`/vault-a\0Folder/Same.md\0note\0${n}`)}`;
  store.set(key(1), JSON.stringify({ vault: "/vault-a", kind: "note", path: "Folder/Same.md", content: "one" }));
  store.set(key(2), JSON.stringify({ vault: "/vault-a", kind: "note", path: "Folder/Same.md", content: "two" }));
  restoreDurableHandoff();
  retargetHandoff("/vault-a", moveOut, toMoved);
  expect(payloadsFor("Moved/Same.md", "content").sort()).toEqual(["one", "two"]);
  restoreDurableHandoff();
  expect(queuedStructural().map((job) => job.content).sort()).toEqual(["one", "two"]);
});

test("a vault switch gives up waiting for a replay it starts itself, and keeps its record", async () => {
  // S1208 RA review r18: with nothing in flight at the first check, the switch drained the queue
  // without a deadline.
  vi.useFakeTimers();
  sealWrites();
  void queueVaultCreate("note", "Kept.md", "# kept", "/vault-a");
  unsealWrites();
  vi.mocked(api.createNote).mockImplementation(() => new Promise(() => {}));
  const open = vi.fn(async (path: string) => ({ path, name: "B" }));
  let result: boolean | undefined;
  void commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open,
    reload: vi.fn(),
    warn: vi.fn(),
  }, { bus: localSaveBus(), others: [], self: "main" }).then((ok) => { result = ok; });
  await vi.advanceTimersByTimeAsync(10_100);
  expect(result).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(storedFor("Kept.md")).toHaveLength(1);
});

test("a move storage refuses entirely is stored where the file went once storage takes writes again", async () => {
  // S1208 RA review r18: with both the new record and the in-place rewrite refused, the record
  // keeps its old path. The close is told (the keep fails); the next commit stores the new path.
  sealWrites();
  void submitBytes("/vault-a", "Folder/Pic.png", new Uint8Array([3, 3, 3]), "write");
  const disk = localStorage as unknown as { setItem(key: string, value: string): void };
  const real = disk.setItem;
  disk.setItem = () => { throw new Error("quota exceeded"); };
  try {
    retargetHandoff("/vault-a", moveOut, toMoved);
    expect(payloadsFor("Folder/Pic.png", "path")).toEqual(["Folder/Pic.png"]);
    expect(preserveAccepted("/vault-a")).toBe(false);
  } finally {
    disk.setItem = real;
  }
  expect(preserveAccepted("/vault-a")).toBe(true);
  restoreDurableHandoff();
  unsealWrites();
  vi.mocked(api.writeFileBytes).mockResolvedValue(entry("Moved/Pic.png") as never);
  await flushHandoff();
  expect(vi.mocked(api.writeFileBytes).mock.calls.map((call) => call[0])).toEqual(["Moved/Pic.png"]);
});

test("a move whose new record alone storage refuses is kept under the old key with the new path", async () => {
  // S1208 RA review r18: the r17 test checked only that a record survived, not where it replays.
  sealWrites();
  void submitBytes("/vault-a", "Folder/Pic.png", new Uint8Array([3, 3, 3]), "write");
  const disk = localStorage as unknown as { setItem(key: string, value: string): void };
  const real = disk.setItem;
  disk.setItem = (key: string, value: string) => {
    if (key.includes(encodeURIComponent("Moved/Pic.png"))) throw new Error("quota exceeded");
    real(key, value);
  };
  try {
    retargetHandoff("/vault-a", moveOut, toMoved);
  } finally {
    disk.setItem = real;
  }
  restoreDurableHandoff();
  unsealWrites();
  vi.mocked(api.writeFileBytes).mockResolvedValue(entry("Moved/Pic.png") as never);
  await flushHandoff();
  expect(vi.mocked(api.writeFileBytes).mock.calls.map((call) => call[0])).toEqual(["Moved/Pic.png"]);
});

const other = (kind: string, id: string) => `grove.saveHandoff.otherpage.${kind}.${encodeURIComponent(id)}`;

/** Storage refuses to write keys `refuse` matches until the returned function is called. */
function failWrites(refuse: (key: string) => boolean): () => void {
  const disk = localStorage as unknown as { setItem(key: string, value: string): void };
  const real = disk.setItem;
  disk.setItem = (key: string, value: string) => {
    if (refuse(key)) throw new Error("quota exceeded");
    real(key, value);
  };
  return () => { disk.setItem = real; };
}

test("a move storage refuses at the new key leaves a source another window changed as that window wrote it", async () => {
  // S1208 RA review r19: the fallback rewrote the old key with this window's stale payload.
  const theirs = other("b", "/vault-a\0Folder/Doc.png\0replace");
  store.set(theirs, JSON.stringify({ vault: "/vault-a", path: "Folder/Doc.png", op: "replace", b64: "AwMD" }));
  restoreDurableHandoff();
  const changed = JSON.stringify({ vault: "/vault-a", path: "Folder/Doc.png", op: "replace", b64: "BAQE" });
  store.set(theirs, changed);
  const restore = failWrites((key) => key.includes(encodeURIComponent("Moved/Doc.png")));
  retargetHandoff("/vault-a", moveOut, toMoved);
  restore();
  expect(store.get(theirs)).toBe(changed);
});

test("a newer note committed in another window keeps the marker of a move whose source is still stored", async () => {
  // S1208 RA review r19: releasing the other page's older record of the moved note removed it,
  // and with it the only marker naming the pre-rename record, which then replayed at the old path.
  const source = other("n", "/vault-a\0Folder/N.md");
  const sourceRaw = JSON.stringify({ vault: "/vault-a", path: "Folder/N.md", text: "old place", gen: 1 });
  store.set(source, sourceRaw);
  store.set(other("n", "/vault-a\0Moved/N.md"), JSON.stringify({ vault: "/vault-a", path: "Moved/N.md", text: "old place", gen: 1, movedFrom: [{ key: source, raw: sourceRaw }] }));
  const restore = failRemoves("Folder/N.md");
  setDirtyCapture(() => [{ path: "Moved/N.md", text: "newer", gen: 2 }]);
  preserveAccepted("/vault-a");
  setDirtyCapture(() => []);
  restoreDurableHandoff();
  expect(queuedNote("/vault-a", "Folder/N.md")).toBeUndefined();
  expect(queuedNote("/vault-a", "Moved/N.md")).toBe("newer");
  restore();
});

test("a superseded replacement whose record storage cannot remove does not replay after the newer one lands", async () => {
  // S1208 RA review r19: the older record (another page's key) stayed when its removal was
  // refused; the newer one landed and went, and a restart replaced the file with the older bytes.
  const theirs = other("b", "/vault-a\0Pic.png\0replace");
  store.set(theirs, JSON.stringify({ vault: "/vault-a", path: "Pic.png", op: "replace", b64: "AQEB" }));
  restoreDurableHandoff();
  const disk = localStorage as unknown as { removeItem(key: string): void };
  const real = disk.removeItem;
  disk.removeItem = (key: string) => {
    if (key === theirs) throw new Error("storage refused");
    real(key);
  };
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace");
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  await flushHandoff();
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
  await flushHandoff();
  expect(vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array))).toEqual([[2, 2, 2]]);
});

test("a superseding replacement storage refuses to store keeps the older record and the older caller waiting", async () => {
  // S1208 RA review r19: the older record was removed, and its caller told it was done, before
  // the newer one was stored anywhere.
  const theirs = other("b", "/vault-a\0Pic.png\0replace");
  const theirsRaw = JSON.stringify({ vault: "/vault-a", path: "Pic.png", op: "replace", b64: "AQEB" });
  store.set(theirs, theirsRaw);
  restoreDurableHandoff();
  sealWrites();
  let restore = failWrites((key) => key.includes(encodeURIComponent("Pic.png")) && key !== theirs);
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace");
  restore();
  expect(store.get(theirs)).toBe(theirsRaw);
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBe("AQEB");
  // This page's own older caller is done only when the newer bytes land.
  store.clear();
  restoreDurableHandoff();
  let olderDone = false;
  void submitBytes("/vault-a", "Doc.png", new Uint8Array([1, 1, 1]), "replace").then(() => { olderDone = true; });
  restore = failWrites((key) => key.includes(encodeURIComponent("Doc.png")));
  void submitBytes("/vault-a", "Doc.png", new Uint8Array([3, 3, 3]), "replace");
  restore();
  await Promise.resolve();
  await Promise.resolve();
  expect(olderDone).toBe(false);
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Doc.png") as never);
  await flushHandoff();
  await vi.waitFor(() => expect(olderDone).toBe(true));
  expect(vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array))).toEqual([[3, 3, 3]]);
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Doc.png")).toBeUndefined();
});

test("a second drop does not take the name of a file the first drop landed before the list shows it", async () => {
  // S1208 RA review r19: a landed write left the reservation before the batch refreshed the list.
  const ws = { vault: { files: [], refreshFiles: vi.fn(async () => {}) } } as unknown as Workspace;
  const drop = (name: string, bytes: number[]) => ({ name, type: "image/png", arrayBuffer: async () => new Uint8Array(bytes).buffer }) as unknown as File;
  let release!: () => void;
  vi.mocked(api.writeFileBytes)
    .mockImplementationOnce(async (path: string) => entry(path) as never)
    .mockImplementationOnce((path: string) => new Promise((resolve) => { release = () => resolve(entry(path) as never); }))
    .mockImplementation(async (path: string) => entry(path) as never);
  const first = writeAttachments(ws, "Note.md", [drop("pic.png", [1]), drop("other.png", [2])], false);
  await vi.waitFor(() => expect(api.writeFileBytes).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = await writeAttachments(ws, "Note.md", [drop("pic.png", [3])], false);
  release();
  const firstPaths = await first;
  expect(firstPaths).toHaveLength(2);
  expect(second).toHaveLength(1);
  expect(firstPaths).not.toContain(second[0]);
});

/** Ten photos of 15 MB (by their size; the bytes are one each), read one at a time. */
function photos(read: () => void) {
  return (async function* () {
    for (let i = 0; i < 10; i++) {
      read();
      yield { name: "photo.jpg", type: "image/jpeg", size: 15 * 1024 * 1024, arrayBuffer: async () => new Uint8Array([i]).buffer } as unknown as File;
    }
  })();
}

test("a big import is read and written in batches, in order", async () => {
  // S1208 TE review r2: every file was read before the first was written.
  const ws = { vault: { files: [], refreshFiles: vi.fn(async () => {}) } } as unknown as Workspace;
  let read = 0, landed = 0, most = 0;
  vi.mocked(api.writeFileBytes).mockImplementation(async (path: string) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    landed++;
    return entry(path) as never;
  });
  const saved = await writeAttachments(ws, "Note.md", photos(() => { read++; most = Math.max(most, read - landed); }), false);
  expect(landed).toBe(10);
  expect(most * 15 * 1024 * 1024).toBeLessThanOrEqual(BATCH_MAX + 20 * 1024 * 1024);
  expect(new Set(saved).size).toBe(10);
  const sent = vi.mocked(api.writeFileBytes).mock.calls;
  expect(sent.map((call) => call[0])).toEqual(saved);
  expect(sent.map((call) => (call[1] as Uint8Array)[0])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(ws.vault.refreshFiles).toHaveBeenCalledOnce();
});

test("a big import whose writes are held reads no further until they land", async () => {
  sealWrites();
  const ws = { vault: { files: [], refreshFiles: vi.fn(async () => {}) } } as unknown as Workspace;
  vi.mocked(api.writeFileBytes).mockImplementation(async (path: string) => entry(path) as never);
  let read = 0;
  const work = writeAttachments(ws, "Note.md", photos(() => { read++; }), false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const held = read;
  expect(held).toBeLessThan(10);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(read).toBe(held);
  expect(api.writeFileBytes).not.toHaveBeenCalled();
  unsealWrites();
  await flushHandoff();
  expect(new Set(await work).size).toBe(10);
  expect(read).toBe(10);
});

test("a file that cannot be read does not cost the others", async () => {
  const ws = { vault: { files: [], refreshFiles: vi.fn(async () => {}) } } as unknown as Workspace;
  vi.mocked(api.writeFileBytes).mockImplementation(async (path: string) => entry(path) as never);
  const file = (name: string, arrayBuffer: () => Promise<ArrayBuffer>) => ({ name, type: "", size: 1, arrayBuffer }) as unknown as File;
  const saved = await writeAttachments(ws, "Note.md", [file("a.pdf", async () => new ArrayBuffer(1)), file("b.pdf", async () => { throw new Error("gone"); }), file("c.pdf", async () => new ArrayBuffer(1))], false);
  expect(saved.map((path) => path.split("/").pop())).toEqual(["a.pdf", "c.pdf"]);
  expect(vi.mocked(notice).mock.calls.map(([lines]) => lines)).toEqual([["“b.pdf” was not added: it could not be read."]]);
});

test("a legacy note's move whose destination storage cannot read keeps it, and the other jobs still move", async () => {
  // S1208 RA review r19: the read threw out of the retarget, after the note's path had changed.
  store.set("grove.saveHandoff.oldpage", JSON.stringify({ notes: [{ vault: "/vault-a", path: "Folder/N.md", text: "legacy text", gen: 1 }] }));
  restoreDurableHandoff();
  sealWrites();
  void queueVaultCreate("note", "Folder/New.md", "body", "/vault-a");
  const disk = localStorage as unknown as { getItem(key: string): string | null };
  const real = disk.getItem;
  disk.getItem = (key: string) => {
    if (key.includes(encodeURIComponent("Moved/N.md"))) throw new Error("storage refused");
    return real(key);
  };
  try {
    expect(() => retargetHandoff("/vault-a", moveOut, toMoved)).not.toThrow();
  } finally {
    disk.getItem = real;
  }
  expect(queuedStructural().map((job) => job.path)).toEqual(["Moved/New.md"]);
  expect(store.get("grove.saveHandoff.oldpage") ?? "").toContain("legacy text");
});

/** Storage refuses to remove keys `refuse` matches until the returned function is called. */
function failRemovesOf(refuse: (key: string) => boolean): () => void {
  const disk = localStorage as unknown as { removeItem(key: string): void };
  const real = disk.removeItem;
  disk.removeItem = (key: string) => {
    if (refuse(key)) throw new Error("storage refused");
    real(key);
  };
  return () => { disk.removeItem = real; };
}

test("a replacement that lands after storage refused its record is done only once the older record cannot replay", async () => {
  // S1208 RA review r20: the newer record was refused and so was removing the older one. The
  // newer one landed and reported success; a restart replayed the older bytes over it.
  const theirs = other("b", "/vault-a\0Pic.png\0replace");
  store.set(theirs, JSON.stringify({ vault: "/vault-a", path: "Pic.png", op: "replace", b64: "AQEB" }));
  restoreDurableHandoff();
  sealWrites();
  const writes = failWrites((key) => key.includes(encodeURIComponent("Pic.png")) && key !== theirs);
  const removes = failRemovesOf((key) => key === theirs);
  let newerDone = false;
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace").then(() => { newerDone = true; });
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  await expect(flushHandoff()).resolves.toBe(false);
  expect(newerDone).toBe(false);
  expect(handoffPending("/vault-a")).toBe(true);
  expect(preserveAccepted("/vault-a")).toBe(false);
  // Storage takes writes again: the next flush retires the older record, without sending again.
  writes();
  removes();
  await expect(flushHandoff()).resolves.toBe(true);
  await vi.waitFor(() => expect(newerDone).toBe(true));
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
  expect(vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array))).toEqual([[2, 2, 2]]);
});

test("a legacy replacement row a newer replacement superseded does not replay after the newer one lands", async () => {
  // S1208 RA review r20: the legacy row had no marker, and stripping it failed unnoticed.
  store.set("grove.saveHandoff.oldpage", JSON.stringify({ bytes: [{ vault: "/vault-a", path: "Pic.png", op: "replace", b64: "AQEB" }] }));
  restoreDurableHandoff();
  const removes = failRemovesOf((key) => key === "grove.saveHandoff.oldpage");
  sealWrites();
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace");
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  await flushHandoff();
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
  removes();
  restoreDurableHandoff();
  expect(store.has("grove.saveHandoff.oldpage")).toBe(false);
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
});

test("a released older note whose move is unfinished cannot replay even when storage refuses to change its record", async () => {
  // S1208 RA review r20: the tombstone write in the other page's key was refused, so that older
  // record of the moved note stayed loadable, and replayed once the newer one had landed.
  const source = other("n", "/vault-a\0Folder/N.md");
  const sourceRaw = JSON.stringify({ vault: "/vault-a", path: "Folder/N.md", text: "old place", gen: 1 });
  store.set(source, sourceRaw);
  const moved = other("n", "/vault-a\0Moved/N.md");
  store.set(moved, JSON.stringify({ vault: "/vault-a", path: "Moved/N.md", text: "old place", gen: 1, movedFrom: [{ key: source, raw: sourceRaw }] }));
  const removes = failRemoves("Folder/N.md");
  const writes = failWrites((key) => key === moved);
  setDirtyCapture(() => [{ path: "Moved/N.md", text: "newer", gen: 2 }]);
  preserveAccepted("/vault-a");
  setDirtyCapture(() => []);
  await flushHandoff();
  expect(api.writeNote).toHaveBeenCalledWith("Moved/N.md", "newer");
  restoreDurableHandoff();
  expect(queuedNote("/vault-a", "Folder/N.md")).toBeUndefined();
  expect(queuedNote("/vault-a", "Moved/N.md")).toBeUndefined();
  writes();
  removes();
});

test("a later replacement of the file is not done while the earlier one's retirement is owed", async () => {
  // S1208 RA review r21: with B landed and owed, export C took the direct path and reported
  // done with nothing durable naming A; a restart then wrote A over C.
  const theirs = other("b", "/vault-a\0Pic.png\0replace");
  store.set(theirs, JSON.stringify({ vault: "/vault-a", path: "Pic.png", op: "replace", b64: "AQEB" }));
  restoreDurableHandoff();
  sealWrites();
  const writes = failWrites((key) => key.includes(encodeURIComponent("Pic.png")) && key !== theirs);
  const removes = failRemovesOf((key) => key === theirs);
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace");
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  await expect(flushHandoff()).resolves.toBe(false);
  let laterDone = false;
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([3, 3, 3]), "replace").then(() => { laterDone = true; });
  // Its own flush sends it; it lands, and is owed in turn.
  await flushHandoff();
  await vaultQuiet();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array))).toContainEqual([3, 3, 3]);
  expect(laterDone).toBe(false);
  expect(handoffPending("/vault-a")).toBe(true);
  writes();
  removes();
  await flushHandoff();
  await vi.waitFor(() => expect(laterDone).toBe(true));
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
  const sent = vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array));
  expect(sent[sent.length - 1]).toEqual([3, 3, 3]);
  expect(sent).not.toContainEqual([1, 1, 1]);
});

test("a newer note whose marker storage refuses is not kept, and the older record stays out through two restarts", async () => {
  // S1208 RA review r21: the newer note's plain record fit, its rewrite naming the older record
  // did not, and the commit still reported kept. Its acknowledgement could not write the
  // tombstone either; after one restart it was acknowledged away, and the next restart loaded
  // the older text at the moved path.
  const source = other("n", "/vault-a\0Folder/N.md");
  const sourceRaw = JSON.stringify({ vault: "/vault-a", path: "Folder/N.md", text: "old place", gen: 1 });
  store.set(source, sourceRaw);
  const moved = other("n", "/vault-a\0Moved/N.md");
  store.set(moved, JSON.stringify({ vault: "/vault-a", path: "Moved/N.md", text: "old place", gen: 1, movedFrom: [{ key: source, raw: sourceRaw }] }));
  const removes = failRemoves("Folder/N.md");
  const disk = localStorage as unknown as { setItem(key: string, value: string): void };
  const real = disk.setItem;
  // Too big: any record of this page that names another one.
  disk.setItem = (key: string, value: string) => {
    if (!key.includes("otherpage") && value.includes("movedFrom")) throw new Error("quota exceeded");
    real(key, value);
  };
  setDirtyCapture(() => [{ path: "Moved/N.md", text: "newer", gen: 2 }]);
  expect(preserveAccepted("/vault-a")).toBe(false);
  setDirtyCapture(() => []);
  await expect(flushHandoff()).resolves.toBe(false);
  expect(handoffPending("/vault-a")).toBe(true);
  for (let restart = 1; restart <= 2; restart++) {
    restoreDurableHandoff();
    expect(queuedNote("/vault-a", "Folder/N.md")).toBeUndefined();
    expect(queuedNote("/vault-a", "Moved/N.md")).toBe("newer");
    await flushHandoff();
  }
  disk.setItem = real;
  await expect(flushHandoff()).resolves.toBe(true);
  restoreDurableHandoff();
  expect(queuedNote("/vault-a", "Folder/N.md")).toBeUndefined();
  expect(queuedNote("/vault-a", "Moved/N.md")).toBeUndefined();
  removes();
});

test("a replacement whose own record storage cannot remove after it lands is not done until it is", async () => {
  // S1208 RA review r21: the replay ignored a failed acknowledgement, so the landed bytes were
  // reported done and stayed stored to replay over a later export.
  sealWrites();
  let done = false;
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([2, 2, 2]), "replace").then(() => { done = true; });
  unsealWrites();
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  const removes = failRemovesOf((key) => key.includes(encodeURIComponent("Pic.png")));
  await expect(flushHandoff()).resolves.toBe(false);
  expect(done).toBe(false);
  removes();
  await expect(flushHandoff()).resolves.toBe(true);
  await vi.waitFor(() => expect(done).toBe(true));
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
  expect(api.replaceFileBytes).toHaveBeenCalledOnce();
});

test("a replacement queued while an earlier replay was out takes over that replay's owed retirement", async () => {
  // S1208 RA review r22: C queued behind B's flight; B landed and was owed; C landed and was
  // done with nothing naming B, so a restart wrote B over C.
  const theirs = other("b", "/vault-a\0Pic.png\0replace");
  store.set(theirs, JSON.stringify({ vault: "/vault-a", path: "Pic.png", op: "replace", b64: "AQEB" }));
  restoreDurableHandoff();
  let land!: () => void;
  vi.mocked(api.replaceFileBytes).mockImplementationOnce(() => new Promise((resolve) => { land = () => resolve(entry("Pic.png") as never); }));
  const first = flushHandoff();
  await vi.waitFor(() => expect(api.replaceFileBytes).toHaveBeenCalledOnce());
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([3, 3, 3]), "replace");
  const removes = failRemovesOf((key) => key === theirs);
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  land();
  await first;
  await flushHandoff();
  await vaultQuiet();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(vi.mocked(api.replaceFileBytes).mock.calls.map((call) => Array.from(call[1] as Uint8Array))).toEqual([[1, 1, 1], [3, 3, 3]]);
  // The page stops before the older record could be removed.
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
  removes();
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
  expect(store.has(theirs)).toBe(false);
});

test("a landed legacy replacement row storage cannot strip is owed, and a later replacement waits for it", async () => {
  // S1208 RA review r22: a legacy key counted as retired whether or not its row went, so a later
  // export was done at once and a restart replayed the row.
  store.set("grove.saveHandoff.oldpage", JSON.stringify({ bytes: [{ vault: "/vault-a", path: "Pic.png", op: "replace", b64: "AQEB" }] }));
  restoreDurableHandoff();
  const removes = failRemovesOf((key) => key === "grove.saveHandoff.oldpage");
  vi.mocked(api.replaceFileBytes).mockResolvedValue(entry("Pic.png") as never);
  await expect(flushHandoff()).resolves.toBe(false);
  expect(handoffPending("/vault-a")).toBe(true);
  void submitBytes("/vault-a", "Pic.png", new Uint8Array([3, 3, 3]), "replace");
  await flushHandoff();
  await vaultQuiet();
  await new Promise((resolve) => setTimeout(resolve, 0));
  restoreDurableHandoff();
  expect(queuedBytes("/vault-a", "Pic.png")).toBeUndefined();
  removes();
  restoreDurableHandoff();
  expect(store.has("grove.saveHandoff.oldpage")).toBe(false);
});
