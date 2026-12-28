// Invisible save-loss holes: a rename that drops a pending edit, a failed
// write that forgets the note is dirty, and a merge that deletes the source
// anyway. These assert the behaviour the app must keep; they do not open a window.
import { EditorState, type Transaction } from "@codemirror/state";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import mainSource from "./main.ts?raw";
import { api } from "./api";
import { attachCanvas, discardCanvases, trackCanvas } from "./canvas/pending";
import { attachDrawing, discardDrawings, trackDrawing } from "./drawing/pending";
import { deleteFile, mergeNote, renameFile, updateNoteText } from "./fileOps";
import { updateLinks } from "./links/update";
import { fileSave } from "./fileSave";
import { NoteEditors } from "./noteEditors";
import { pendingWork, resetEditGateForTests, trackWork } from "./editGate";
import * as close from "./quitFlush";
import { bindCloseFlush, editsFrozen, flushOpenSaves, freezeEdits, freezeForClose, freezeInSteps, installInputGuard, QUIT_FLUSH_MS, requestClose } from "./quitFlush";
import { unsealWrites, writesSealed } from "./saveSeal";
import { resetBackendRootForTests } from "./vaultRoot";
import { resetHoldsForTests } from "./holdDrain";
import { resetHandoffForTests } from "./vaultWrite";
import { settings } from "./settings/store";
import { commitVaultSwitch, installVaultSwitch, localSaveBus, resetVaultSwitchForTests, savesPending } from "./vaultSwitch";
import type { Workspace } from "./workspace";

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
  },
}));

const events = { shown() {}, loaded() {}, changed() {}, saved: vi.fn() };
const handoffDisk = new Map<string, string>();

function editors() {
  return new NoteEditors({} as never, events);
}

beforeEach(() => {
  vi.clearAllMocks();
  events.saved.mockClear();
  handoffDisk.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => handoffDisk.get(key) ?? null,
    setItem: (key: string, value: string) => { handoffDisk.set(key, value); },
    removeItem: (key: string) => { handoffDisk.delete(key); },
    key: (index: number) => [...handoffDisk.keys()][index] ?? null,
    get length() { return handoffDisk.size; },
    clear: () => { handoffDisk.clear(); },
  });
  // Vitest's node environment has no DOM. Saves schedule through window.setTimeout,
  // forwarded to the global so fake timers still own the clock.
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
  resetEditGateForTests();
  resetVaultSwitchForTests();
  unsealWrites();
  resetHandoffForTests();
  resetHoldsForTests();
  resetBackendRootForTests();
  discardCanvases(() => true);
  discardDrawings(() => true);
  vi.useRealTimers();
  if (settings.get("app.json").showLineNumber) {
    vi.mocked(api.writeConfig).mockResolvedValue(undefined);
    settings.set("app.json", "showLineNumber", false);
    await settings.flush();
  }
});

async function drain() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function renameWs(notes: NoteEditors, path: string): Workspace {
  return {
    vault: {
      isFolder: () => false,
      files: [{ path }],
      notes: [],
      fileRefs: () => [],
    },
    editors: notes,
    followMove: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
  } as unknown as Workspace;
}

test("a keystroke waiting out a rename is written to the new path", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Old.md");
  notes.change("Old.md", { changes: { from: 0, to: 3, insert: "typed" } });
  notes.move((path) => path === "Old.md", (path) => (path === "Old.md" ? "New.md" : path));
  await vi.advanceTimersByTimeAsync(300);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["New.md", "typed"]);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).not.toContainEqual(["Old.md", expect.anything()]);
});

test("an in-flight save still lands the edited text on the new path", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  vi.mocked(api.writeNote).mockImplementation((path: string) => {
    if (path === "Old.md") return new Promise<void>((resolve) => { release = resolve; });
    return Promise.resolve();
  });
  const notes = editors();
  await notes.load("Old.md");
  notes.change("Old.md", { changes: { from: 0, to: 3, insert: "typed" } });
  const saving = notes.flush();
  await vi.waitFor(() => expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Old.md", "typed"]));
  notes.move((path) => path === "Old.md", (path) => (path === "Old.md" ? "New.md" : path));
  release();
  await saving;
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["New.md", "typed"]);
  expect(notes.doc("New.md")!.toString()).toBe("typed");
});

test("a flush writes text that arrives while the save is in flight", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  let calls = 0;
  vi.mocked(api.writeNote).mockImplementation(() => {
    calls += 1;
    if (calls === 1) return new Promise<void>((resolve) => { release = resolve; });
    return Promise.resolve();
  });
  const notes = editors();
  await notes.load("A.md");
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "one" } });
  const saving = notes.flush();
  await vi.waitFor(() => expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["A.md", "one"]));
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "two" } });
  release();
  await saving;
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["A.md", "two"]);
  expect(notes.doc("A.md")!.toString()).toBe("two");
});

test("a failed write stays dirty, retries, and a later success clears it", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(undefined);
  const notes = editors();
  await notes.load("A.md");
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "kept" } });
  await expect(notes.flush()).resolves.toBe(false);
  expect(events.saved).not.toHaveBeenCalled();
  expect(notes.doc("A.md")!.toString()).toBe("kept");
  await vi.advanceTimersByTimeAsync(499);
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.writeNote).mock.lastCall?.slice(0, 2)).toEqual(["A.md", "kept"]);
  expect(events.saved).toHaveBeenCalledWith("A.md");
  await expect(notes.flush()).resolves.toBe(true);
  expect(api.writeNote).toHaveBeenCalledTimes(2);
  spy.mockRestore();
});

test("a reload does not replace text whose save failed", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("denied"));
  const notes = editors();
  await notes.load("A.md");
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "kept" } });
  await notes.flush();
  const typed = notes.doc("A.md")!.toString();
  vi.mocked(api.readNote).mockResolvedValue("from-disk");
  vi.mocked(api.createNote).mockImplementation(async (path, content) => ({ path, name: path, is_dir: false, mtime_ms: 0, ctime_ms: 0, size: content.length }));
  await notes.reload("A.md");
  // The unsaved text stays whole. Both sides changed its one line, so the version from disk is
  // kept as a copy, not dropped and not mixed in (S1208 RA).
  expect(notes.doc("A.md")!.toString()).toBe(typed);
  expect(api.createNote).toHaveBeenCalledWith(expect.stringMatching(/^A \(conflicted copy .*\)\.md$/), "from-disk");
  spy.mockRestore();
});

test("mergeNote does not delete the source when the target save fails", async () => {
  const saveNow = vi.fn().mockResolvedValue(false);
  const ws = {
    editors: {
      text: async () => "from",
      load: async () => ({ doc: { length: 2, sliceString: () => "o" } }),
      doc: () => ({ length: 2, sliceString: () => "o" }),
      change: vi.fn(),
      flush: vi.fn().mockResolvedValue(undefined),
      forget: vi.fn(),
      hold() {},
      release() {},
    },
    saveNow,
    layout: { tabs: () => [] },
    reopen: vi.fn(),
    forget: vi.fn().mockResolvedValue(undefined),
  } as unknown as Workspace;
  await mergeNote(ws, "From.md", "Into.md");
  expect(saveNow).toHaveBeenCalledWith("Into.md");
  expect(api.deletePath).not.toHaveBeenCalled();
  expect(ws.reopen).not.toHaveBeenCalled();
});

test("mergeNote still deletes the source after the target save succeeds", async () => {
  const saveNow = vi.fn().mockResolvedValue(true);
  const ws = {
    editors: {
      text: async () => "from",
      load: async () => ({ doc: { length: 2, sliceString: () => "o" } }),
      doc: () => ({ length: 2, sliceString: () => "o" }),
      change: vi.fn(),
      flush: vi.fn().mockResolvedValue(true),
      forget: vi.fn(),
      hold() {},
      release() {},
    },
    saveNow,
    layout: { tabs: () => [] },
    reopen: vi.fn(),
    forget: vi.fn().mockResolvedValue(undefined),
  } as unknown as Workspace;
  await mergeNote(ws, "From.md", "Into.md");
  expect(api.deletePath).toHaveBeenCalledWith("From.md", false);
  expect(ws.reopen).toHaveBeenCalled();
});

test("flushing settings waits until the write finishes", async () => {
  let release!: () => void;
  vi.mocked(api.writeConfig).mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
  expect(settings.set("app.json", "showLineNumber", true)).toBe(true);
  const pending = settings.flush();
  expect(pending).toBeInstanceOf(Promise);
  let done = false;
  void pending!.then(() => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  expect(done).toBe(false);
  expect(api.writeConfig).toHaveBeenCalled();
  release();
  await pending;
  expect(done).toBe(true);
  settings.set("app.json", "showLineNumber", false);
  await settings.flush();
});

test("a canvas or drawing write stays dirty and retries until it succeeds", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  let body = "board";
  const write = vi.fn<(text: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("full"))
    .mockResolvedValueOnce(undefined);
  const saved = vi.fn();
  const disk = fileSave({
    delay: 300,
    text: () => body,
    write,
    onSaved: saved,
    onError: (err) => console.error("save failed", err),
  });
  disk.touch();
  await vi.advanceTimersByTimeAsync(300);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith("board");
  expect(disk.dirty).toBe(true);
  expect(saved).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(499);
  expect(write).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(write).toHaveBeenCalledTimes(2);
  expect(disk.dirty).toBe(false);
  expect(saved).toHaveBeenCalledOnce();
  body = "later";
  await disk.flush();
  expect(write).toHaveBeenCalledTimes(2);
  spy.mockRestore();
});

test("a close request waits for a pending note, canvas, drawing and settings write", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 0, to: 3, insert: "typed" } });
  let releaseNote!: () => void;
  vi.mocked(api.writeNote).mockReturnValue(new Promise((resolve) => { releaseNote = resolve; }));
  let releaseCanvas!: () => void;
  const untrackCanvas = trackCanvas({ path: "Board.canvas", save: () => new Promise((resolve) => { releaseCanvas = resolve; }) });
  let releaseDrawing!: () => void;
  const untrackDrawing = trackDrawing({ path: "Sketch.excalidraw", save: () => new Promise((resolve) => { releaseDrawing = resolve; }) });
  let releaseConfig!: () => void;
  vi.mocked(api.writeConfig).mockReturnValue(new Promise((resolve) => { releaseConfig = resolve; }));
  expect(settings.set("app.json", "showLineNumber", true)).toBe(true);

  const destroy = vi.fn().mockResolvedValue(undefined);
  let prevented = false;
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({
    onCloseRequested: async (next) => { handler = next; },
    destroy,
  }, () => flushOpenSaves(() => notes.flush()));

  const closing = handler({ preventDefault() { prevented = true; } });
  await Promise.resolve();
  await Promise.resolve();
  expect(prevented).toBe(true);
  expect(destroy).not.toHaveBeenCalled();
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Note.md", "typed"]);
  expect(api.writeConfig).toHaveBeenCalled();

  // Enough turns for a finished write to reach destroy(). Each release leaves the others holding the close.
  const drain = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  releaseNote();
  await drain();
  expect(destroy).not.toHaveBeenCalled();
  releaseCanvas();
  await drain();
  expect(destroy).not.toHaveBeenCalled();
  releaseDrawing();
  await drain();
  expect(destroy).not.toHaveBeenCalled();
  releaseConfig();
  await closing;
  expect(destroy).toHaveBeenCalledOnce();

  untrackCanvas();
  untrackDrawing();
  settings.set("app.json", "showLineNumber", false);
  vi.mocked(api.writeConfig).mockResolvedValue(undefined);
  await settings.flush();
});

test("a close request stops waiting after a short timeout", async () => {
  vi.useFakeTimers();
  const destroy = vi.fn().mockResolvedValue(undefined);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({
    onCloseRequested: async (next) => { handler = next; },
    destroy,
  }, () => new Promise(() => {}), QUIT_FLUSH_MS);
  const closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS - 1);
  expect(destroy).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await closing;
  expect(destroy).toHaveBeenCalledOnce();
});

test("a vault switch writes a pending note before the new vault opens", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 0, to: 3, insert: "from-a" } });
  const seen: number[] = [];
  const open = vi.fn(async () => {
    seen.push(vi.mocked(api.writeNote).mock.calls.length);
    return { path: "/vault-b", name: "B" };
  });
  const reload = vi.fn();
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    open,
    reload,
  })).resolves.toBe(true);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Note.md", "from-a"]);
  expect(seen).toEqual([1]);
  const landed = vi.mocked(api.writeNote).mock.calls.length;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(api.writeNote).toHaveBeenCalledTimes(landed);
  expect(reload).toHaveBeenCalledOnce();
  expect(writesSealed()).toBe(true);
});

test("a failed save blocks the vault switch and the retry stays on the old vault", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("full")).mockResolvedValue(undefined);
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 0, to: 3, insert: "from-a" } });
  const open = vi.fn();
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: () => notes.flush(),
    dirty: () => notes.hasUnsaved(),
    open,
    reload() {},
  })).resolves.toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(writesSealed()).toBe(false);
  // The flush ran before the switch was refused. A stuck switch flag would
  // skip it and only the later debounce would write.
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(499);
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.writeNote).mock.lastCall?.slice(0, 2)).toEqual(["Note.md", "from-a"]);
  spy.mockRestore();
});

test("a vault switch does not open when a pop-out save fails", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.writeNote).mockRejectedValue(new Error("full"));
  const bus = localSaveBus();
  const popout = editors();
  await popout.load("Note.md");
  popout.change("Note.md", { changes: { from: 0, to: 3, insert: "from-popout" } });
  const reload = vi.fn();
  await installVaultSwitch({
    flushNotes: () => popout.flush(),
    dirty: () => popout.hasUnsaved(),
    reload,
  }, { bus, self: "note-1" });
  const open = vi.fn(async () => ({ path: "/vault-b", name: "B" }));
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    open,
    reload() {},
  }, { bus, others: ["note-1"], self: "main" })).resolves.toBe(false);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Note.md", "from-popout"]);
  expect(open).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(writesSealed()).toBe(false);
  spy.mockRestore();
});

test("a vault switch writes a pop-out's pending note before opening", async () => {
  vi.useFakeTimers();
  const bus = localSaveBus();
  const popout = editors();
  await popout.load("Note.md");
  popout.change("Note.md", { changes: { from: 0, to: 3, insert: "from-popout" } });
  const reload = vi.fn();
  await installVaultSwitch({
    flushNotes: () => popout.flush(),
    dirty: () => popout.hasUnsaved(),
    reload,
  }, { bus, self: "note-1" });
  const seen: number[] = [];
  const open = vi.fn(async () => {
    seen.push(vi.mocked(api.writeNote).mock.calls.length);
    return { path: "/vault-b", name: "B" };
  });
  await expect(commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    open,
    reload() {},
  }, { bus, others: ["note-1"], self: "main" })).resolves.toBe(true);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Note.md", "from-popout"]);
  expect(seen).toEqual([1]);
  expect(reload).toHaveBeenCalledOnce();
});

test("a vault switch aborts when another window never answers", async () => {
  vi.useFakeTimers();
  const open = vi.fn();
  const pending = commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    open,
    reload() {},
  }, { bus: localSaveBus(), others: ["ghost"], self: "main" });
  await vi.advanceTimersByTimeAsync(1_999);
  expect(open).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(pending).resolves.toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(writesSealed()).toBe(false);
});

test("typing while a rename is in flight is written only to the new path", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  vi.mocked(api.renamePath).mockReturnValue(new Promise((resolve) => { release = resolve; }));
  const notes = editors();
  await notes.load("Old.md");
  const pending = renameFile(renameWs(notes, "Old.md"), "Old.md", "New");
  await vi.waitFor(() => expect(api.renamePath).toHaveBeenCalledWith("Old.md", "New.md"));
  notes.change("Old.md", { changes: { from: 0, to: 3, insert: "newest" } });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(api.writeNote).not.toHaveBeenCalled();
  release();
  await pending;
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["New.md", "newest"]);
});

test("a failed rename keeps the pending edit on the old path", async () => {
  vi.useFakeTimers();
  let fail!: (err: Error) => void;
  vi.mocked(api.renamePath).mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
  const notes = editors();
  await notes.load("Old.md");
  const pending = renameFile(renameWs(notes, "Old.md"), "Old.md", "New");
  await vi.waitFor(() => expect(api.renamePath).toHaveBeenCalled());
  notes.change("Old.md", { changes: { from: 0, to: 3, insert: "newest" } });
  fail(new Error("no"));
  await expect(pending).rejects.toThrow("no");
  await vi.advanceTimersByTimeAsync(300);
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Old.md", "newest"]);
});

test("a canvas edited during rename is written only to the new path", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  vi.mocked(api.renamePath).mockReturnValue(new Promise((resolve) => { release = resolve; }));
  const notes = editors();
  const board = attachCanvas("Old.canvas");
  board.setBase("{}");
  const pending = renameFile(renameWs(notes, "Old.canvas"), "Old.canvas", "New");
  await vi.waitFor(() => expect(api.renamePath).toHaveBeenCalledWith("Old.canvas", "New.canvas"));
  board.setText('{"nodes":2}');
  board.touch();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(api.writeNote).not.toHaveBeenCalled();
  release();
  await pending;
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["New.canvas", '{"nodes":2}']);
});

test("a failed canvas or drawing save refuses the delete and keeps the text", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.writeNote).mockRejectedValue(new Error("full"));
  const notes = editors();
  for (const [attach, path] of [[attachCanvas, "Gone.canvas"], [attachDrawing, "Gone.excalidraw"]] as const) {
    vi.mocked(api.writeNote).mockClear();
    vi.mocked(api.deletePath).mockClear();
    const owned = attach(path);
    owned.setBase("v0");
    owned.setText("v1");
    owned.touch();
    await vi.advanceTimersByTimeAsync(300);
    expect(api.writeNote).toHaveBeenCalledTimes(1);
    await expect(deleteFile(renameWs(notes, path), path, { confirmed: true })).resolves.toBe(false);
    expect(api.deletePath).not.toHaveBeenCalled();
    expect(owned.dirty).toBe(true);
    expect(owned.text()).toBe("v1");
    vi.mocked(api.writeNote).mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(vi.mocked(api.writeNote).mock.lastCall?.slice(0, 2)).toEqual([path, "v1"]));
    discardCanvases(() => true);
    discardDrawings(() => true);
    vi.mocked(api.writeNote).mockRejectedValue(new Error("full"));
  }
  spy.mockRestore();
});

test("a closed canvas keeps a failed save and a reopen uses that writer", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.writeNote).mockRejectedValue(new Error("full"));
  const board = attachCanvas("Board.canvas");
  board.setBase("v0");
  board.setText("v1");
  board.touch();
  await vi.advanceTimersByTimeAsync(300);
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  board.detach();
  await drain();
  expect(api.writeNote).toHaveBeenCalledTimes(2);
  const again = attachCanvas("Board.canvas");
  expect(again.dirty).toBe(true);
  expect(again.text()).toBe("v1");
  again.setBase(again.text());
  again.setText("v2");
  again.touch();
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  await vi.advanceTimersByTimeAsync(300);
  expect(api.writeNote).toHaveBeenCalledTimes(3);
  expect(vi.mocked(api.writeNote).mock.lastCall?.slice(0, 2)).toEqual(["Board.canvas", "v2"]);
  spy.mockRestore();
});

test("closing the window retries a canvas whose tab already closed", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.writeNote)
    .mockRejectedValueOnce(new Error("full"))
    .mockRejectedValueOnce(new Error("full"))
    .mockRejectedValueOnce(new Error("full"))
    .mockResolvedValueOnce(undefined);
  const board = attachCanvas("Board.canvas");
  board.setBase("v0");
  board.setText("v1");
  board.touch();
  await vi.advanceTimersByTimeAsync(300);
  board.detach();
  await drain();
  expect(api.writeNote).toHaveBeenCalledTimes(2);
  const destroy = vi.fn().mockResolvedValue(undefined);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({
    onCloseRequested: async (next) => { handler = next; },
    destroy,
  }, () => flushOpenSaves(() => Promise.resolve(true)));
  const closing = handler({ preventDefault() {} });
  await drain();
  expect(destroy).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(499);
  expect(destroy).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await closing;
  expect(destroy).toHaveBeenCalledOnce();
  expect(vi.mocked(api.writeNote).mock.lastCall?.slice(0, 2)).toEqual(["Board.canvas", "v1"]);
  spy.mockRestore();
});

test("a close remembers the workspace (carets, scroll, panes) before the window goes", async () => {
  // S1208 RA: the window is destroyed without a beforeunload, so a caret moved since the last
  // tab or pane change came back where it was before.
  const order: string[] = [];
  const destroy = vi.fn(async () => { order.push("destroy"); });
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({
    onCloseRequested: async (next) => { handler = next; },
    destroy,
  }, async () => { order.push("flush"); return true; }, QUIT_FLUSH_MS, () => order.push("remember"));
  await handler({ preventDefault() {} });
  await handler({ preventDefault() {} });
  expect(order).toEqual(["remember", "flush", "destroy"]);
  // The app passes its workspace save to the close handler.
  expect(mainSource).toMatch(/bindCloseFlush\([^;]*rememberWorkspace[,)]/);
});

test("a close waits for a save that fails once and then succeeds", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.writeNote).mockRejectedValueOnce(new Error("full")).mockResolvedValue(undefined);
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 0, to: 3, insert: "kept" } });
  const destroy = vi.fn().mockResolvedValue(undefined);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({
    onCloseRequested: async (next) => { handler = next; },
    destroy,
  }, () => flushOpenSaves(() => notes.flush()));
  const closing = handler({ preventDefault() {} });
  await drain();
  expect(destroy).not.toHaveBeenCalled();
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(499);
  expect(destroy).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await closing;
  expect(destroy).toHaveBeenCalledOnce();
  expect(vi.mocked(api.writeNote).mock.lastCall?.slice(0, 2)).toEqual(["Note.md", "kept"]);
  spy.mockRestore();
});

test("the titlebar close starts the deadline instead of waiting on a flush that never ends", async () => {
  vi.useFakeTimers();
  const destroy = vi.fn().mockResolvedValue(undefined);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  const win = {
    onCloseRequested: async (next: typeof handler) => { handler = next; },
    destroy,
    close() { void handler({ preventDefault() {} }); },
  };
  await bindCloseFlush(win, () => new Promise(() => {}));
  requestClose(win);
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS - 1);
  expect(destroy).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(destroy).toHaveBeenCalledOnce();
  expect(mainSource).toContain("requestClose(win)");
  expect(mainSource).not.toContain("flushOpenSaves(() => ws.editors.flush()).finally");
});

test("settings flush writes the value changed while the previous write was in flight", async () => {
  vi.useFakeTimers();
  const writes: string[] = [];
  let release!: () => void;
  vi.mocked(api.writeConfig).mockImplementation((_file: string, text: string) => {
    writes.push(text);
    if (writes.length === 1) return new Promise<void>((resolve) => { release = resolve; });
    return Promise.resolve();
  });
  try {
    expect(settings.set("app.json", "showLineNumber", true)).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('"showLineNumber": true');
    expect(settings.set("app.json", "showLineNumber", false)).toBe(true);
    const pending = settings.flush();
    let done = false;
    void pending.then(() => { done = true; });
    await drain();
    expect(done).toBe(false);
    release();
    await pending;
    expect(done).toBe(true);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes.at(-1)).not.toContain('"showLineNumber": true');
    expect(settings.get("app.json").showLineNumber).toBe(false);
    const landed = writes.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes).toHaveLength(landed);
  } finally {
    if (settings.get("app.json").showLineNumber) settings.set("app.json", "showLineNumber", false);
    vi.mocked(api.writeConfig).mockResolvedValue(undefined);
    await settings.flush();
  }
});

test("a keystroke during a save keeps the rest of its debounce", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  vi.mocked(api.writeNote).mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
  const notes = editors();
  await notes.load("A.md");
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "one" } });
  await vi.advanceTimersByTimeAsync(300);
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "two" } });
  notes.move((path) => path === "A.md", (path) => (path === "A.md" ? "B.md" : path));
  release();
  await drain();
  await vi.advanceTimersByTimeAsync(299);
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(vi.mocked(api.writeNote).mock.lastCall?.slice(0, 2)).toEqual(["B.md", "two"]));
});

test("a save the backend refuses every time is not discarded by a normal close", async () => {
  // S1208 RA review r5: on a file system with neither RENAME_NOREPLACE nor hard links (or for a
  // note name too long for the safe save) the backend refuses the save, every time. The close
  // waited out its deadline and destroyed the window anyway, and the typing was gone on reopening.
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 3, insert: " typed before closing" } });
  const refused = "this file system can neither rename without replacing nor hard-link (Operation not permitted (os error 1)), so Grove cannot add a file there without risking another program's file";
  vi.mocked(api.writeNote).mockRejectedValue(new Error(refused));
  const destroy = vi.fn().mockResolvedValue(undefined);
  const confirm = vi.fn().mockResolvedValue(false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  // Since local main 0163ba8, what a close could not save is first kept in the durable handoff
  // record for the next open. This is the case where that cannot keep it either.
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(() => notes.flush()), QUIT_FLUSH_MS, undefined, confirm, undefined, undefined, () => false);

  // The window X: the save is tried until the deadline, then the user is asked.
  const closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 100);
  await closing;
  expect(vi.mocked(api.writeNote).mock.calls.length).toBeGreaterThan(0);
  expect(confirm).toHaveBeenCalledOnce();
  // "Keep open": the window stays, and the typing is still there, unsaved.
  expect(destroy).not.toHaveBeenCalled();
  expect(notes.doc("Note.md")?.toString()).toBe("old typed before closing");
  expect(notes.unsavedPaths()).toEqual(["Note.md"]);

  // A later close asks again; only "Close without saving" destroys the window.
  confirm.mockResolvedValue(true);
  const again = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 100);
  await again;
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(destroy).toHaveBeenCalledOnce();
  // The app asks with its own dialog, and "Keep open" is the way out.
  expect(mainSource).toMatch(/bindCloseFlush\([^;]*rememberWorkspace, confirmCloseUnsaved[,)]/);
  expect(mainSource).toMatch(/async function confirmCloseUnsaved\(\)[\s\S]{0,600}confirmDialog\(\{[\s\S]{0,400}cancel: "Keep open"/);
});

test("a close whose saves finish clean does not ask", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 3, insert: " typed" } });
  const destroy = vi.fn().mockResolvedValue(undefined);
  const confirm = vi.fn().mockResolvedValue(false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(() => notes.flush()), QUIT_FLUSH_MS, undefined, confirm);
  await handler({ preventDefault() {} });
  expect(confirm).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Note.md", "old typed"]);
});

test("a key typed while another save holds the close is saved before the window closes", async () => {
  // S1208 RA review r6: the note flush finished clean while a canvas save still held the close.
  // The editor stays editable, so a key typed then was not in that result; when the canvas save
  // finished, inside the note's 300 ms save delay, the close took the old clean result and
  // destroyed the window with the key unsaved.
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  let releaseCanvas!: () => void;
  let canvasSaves = 0;
  // The first canvas save holds the close; later ones (a second drain) finish at once.
  const untrack = trackCanvas({
    path: "Board.canvas",
    save: () => (canvasSaves++ === 0 ? new Promise((resolve) => { releaseCanvas = () => resolve(undefined); }) : Promise.resolve()),
  });
  const destroy = vi.fn().mockResolvedValue(undefined);
  const confirm = vi.fn().mockResolvedValue(false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush(
    { onCloseRequested: async (next) => { handler = next; }, destroy },
    () => flushOpenSaves(() => notes.flush()),
    QUIT_FLUSH_MS,
    undefined,
    confirm,
    () => savesPending(notes),
  );
  const closing = handler({ preventDefault() {} });
  await drain();
  // The note flush is done (nothing was waiting); the canvas save still holds the close.
  expect(api.writeNote).not.toHaveBeenCalled();
  notes.change("Note.md", { changes: { from: 3, insert: " typed during the close" } });
  releaseCanvas();
  await vi.advanceTimersByTimeAsync(50);
  await closing;
  expect(vi.mocked(api.writeNote).mock.calls.map((call) => call.slice(0, 2))).toContainEqual(["Note.md", "old typed during the close"]);
  expect(destroy).toHaveBeenCalledOnce();
  expect(vi.mocked(api.writeNote).mock.invocationCallOrder[0]).toBeLessThan(destroy.mock.invocationCallOrder[0]);
  expect(confirm).not.toHaveBeenCalled();
  // The app passes what is still waiting.
  expect(mainSource).toMatch(/bindCloseFlush\([^;]*confirmCloseUnsaved, \(\) => savesPending\(ws\.editors\)( \|\| workPending\(\))?[,)]/);
  untrack();
});

test("a close whose window could not be destroyed can be tried again", async () => {
  // S1208 RA review r6: a failed destroy() left the close latched on the rejected promise, so
  // every later close request was swallowed with the window still open.
  const destroy = vi.fn().mockRejectedValueOnce(new Error("could not destroy")).mockResolvedValue(undefined);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, async () => true, QUIT_FLUSH_MS);
  await expect(handler({ preventDefault() {} })).rejects.toThrow("could not destroy");
  // The second request must try again, not hand back the first one's failure.
  const second = await Promise.resolve(handler({ preventDefault() {} })).then(() => "closed", (err: Error) => err.message);
  expect(destroy).toHaveBeenCalledTimes(2);
  expect(second).toBe("closed");
});

test("editing stays frozen while the window waits for its native destruction", async () => {
  // S1208 RA review r7: destroy() only sends a request; the window goes away later, natively,
  // and the page took input until then. An edit made after the last check for unsaved text was
  // never saved. Now editing is frozen before that check, through the destruction, and thaws
  // only if the window stays (here: the destruction fails).
  const notes = editors();
  await notes.load("Note.md");
  let failDestroy!: (err: Error) => void;
  const destroy = vi.fn(() => new Promise<void>((_, reject) => { failDestroy = reject; }));
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush(
    { onCloseRequested: async (next) => { handler = next; }, destroy },
    () => flushOpenSaves(() => notes.flush()),
    QUIT_FLUSH_MS,
    undefined,
    vi.fn().mockResolvedValue(false),
    () => savesPending(notes),
    () => notes.freeze(),
  );
  const closing = Promise.resolve(handler({ preventDefault() {} })).catch((err: Error) => err.message);
  await drain();
  expect(destroy).toHaveBeenCalledOnce();
  // The destruction is still on its way: a key now must not be taken.
  notes.change("Note.md", { changes: { from: 3, insert: " typed while the window was going" } });
  expect(notes.doc("Note.md")?.toString()).toBe("old");
  expect(notes.hasUnsaved()).toBe(false);
  // Nor a key in an editor on screen: its transaction is not applied.
  const view = { update: vi.fn() };
  const typed = EditorState.create({ doc: "old" }).update({ changes: { from: 3, insert: "!" }, userEvent: "input.type" });
  (notes as unknown as { dispatch(trs: readonly Transaction[], view: unknown): void }).dispatch([typed], view);
  expect(view.update).not.toHaveBeenCalled();
  // Text from disk is still taken.
  notes.acceptDisk("Note.md", "from disk");
  expect(notes.doc("Note.md")?.toString()).toBe("from disk");
  // The window stays after all: editing comes back.
  failDestroy(new Error("could not destroy"));
  expect(await closing).toBe("could not destroy");
  notes.change("Note.md", { changes: { from: 9, insert: " typed after" } });
  expect(notes.doc("Note.md")?.toString()).toBe("from disk typed after");
  expect(notes.hasUnsaved()).toBe(true);
  // The app freezes its editors and the page's input.
  expect(mainSource).toMatch(/bindCloseFlush\([^;]*savesPending\(ws\.editors\)( \|\| workPending\(\))?, freezeForClose\)/);
  // Since review r8 the freeze is quitFlush's freezeForClose, and the input guard is main.ts's first import.
  expect(mainSource).toMatch(/^(\/\/[^\n]*\n)*import "\.\/inputGuard";/);
});

test("every pass of the close drain shares one deadline", async () => {
  // S1208 RA review r7: each extra pass started a deadline of its own, so the automatic drain
  // could run for nearly four times QUIT_FLUSH_MS.
  vi.useFakeTimers();
  const slow = () => new Promise<boolean>((resolve) => { window.setTimeout(() => resolve(true), QUIT_FLUSH_MS * 0.75); });
  let passes = 0;
  const destroy = vi.fn().mockResolvedValue(undefined);
  const confirm = vi.fn().mockResolvedValue(false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush(
    { onCloseRequested: async (next) => { handler = next; }, destroy },
    () => { passes += 1; return slow(); },
    QUIT_FLUSH_MS,
    undefined,
    confirm,
    () => passes < 2, // something new is waiting after the first pass only
    undefined,
    () => false, // and nothing can be kept for the next open (local main 0163ba8)
  );
  void handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 10);
  // The second pass had a quarter of the budget left and did not finish in it.
  expect(confirm).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS);
  expect(destroy).not.toHaveBeenCalled();
});

test("a close blocks the page's own input until it is thawed", () => {
  // S1208 RA review r7: canvases, drawings and settings fields take input outside the note
  // editors. While the window waits for its destruction, the page's input is cancelled first.
  // Since review r8 the guard is on window from startup, ahead of every other listener there
  // (the command registry's too), and acts only while the close's gate is shut.
  expect(typeof installInputGuard).toBe("function");
  const page = new EventTarget();
  const seen: string[] = [];
  const remove = installInputGuard(page);
  // Listeners added later on the same target, as the command registry's capture listener is.
  for (const type of ["keydown", "keyup", "beforeinput", "input", "compositionend", "paste", "drop", "pointerdown", "pointerup", "pointermove", "click"]) {
    page.addEventListener(type, () => seen.push(type), true);
  }
  page.dispatchEvent(new Event("keydown", { cancelable: true }));
  expect(seen).toEqual(["keydown"]);
  seen.length = 0;
  const thaw = freezeEdits();
  const key = new Event("keydown", { cancelable: true });
  page.dispatchEvent(key);
  for (const type of ["keyup", "beforeinput", "input", "compositionend", "paste", "drop", "pointerdown", "pointerup", "pointermove", "click"]) {
    page.dispatchEvent(new Event(type, { cancelable: true }));
  }
  expect(seen).toEqual([]);
  expect(key.defaultPrevented).toBe(true);
  thaw();
  page.dispatchEvent(new Event("pointerup", { cancelable: true }));
  expect(seen).toEqual(["pointerup"]);
  remove();
});

test("a close whose freeze fails asks before closing, and keeps the window when told to", async () => {
  // S1208 RA review r8: a freeze that threw was logged and the close went on to destroy the
  // window with nothing frozen. Now the close asks, as for unsaved work.
  const destroy = vi.fn().mockResolvedValue(undefined);
  const confirm = vi.fn().mockResolvedValue(false);
  const flush = vi.fn().mockResolvedValue(true);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush(
    { onCloseRequested: async (next) => { handler = next; }, destroy },
    flush,
    QUIT_FLUSH_MS,
    undefined,
    confirm,
    () => false,
    () => { throw new Error("could not freeze"); },
  );
  await handler({ preventDefault() {} });
  expect(confirm).toHaveBeenCalledOnce();
  expect(destroy).not.toHaveBeenCalled();
  // The latch is clear: a later close starts over.
  await handler({ preventDefault() {} });
  expect(flush).toHaveBeenCalledTimes(2);
  expect(editsFrozen()).toBe(false);
});

test("a close that fails after freezing thaws and can be tried again", async () => {
  // S1208 RA review r8: a throw between the freeze and destroy() (here the last pending check)
  // skipped the thaw, and the close stayed latched on the rejected attempt.
  const thaw = vi.fn();
  const destroy = vi.fn().mockResolvedValue(undefined);
  const flush = vi.fn().mockResolvedValue(true);
  let checks = 0;
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush(
    { onCloseRequested: async (next) => { handler = next; }, destroy },
    flush,
    QUIT_FLUSH_MS,
    undefined,
    vi.fn().mockResolvedValue(false),
    () => { if (checks++ === 0) throw new Error("could not check"); return false; },
    () => thaw,
  );
  const first = await Promise.resolve(handler({ preventDefault() {} })).then(() => "closed", (err: Error) => err.message);
  expect(first).toBe("could not check");
  expect(thaw).toHaveBeenCalledOnce();
  expect(destroy).not.toHaveBeenCalled();
  await handler({ preventDefault() {} });
  expect(flush).toHaveBeenCalledTimes(2);
  expect(destroy).toHaveBeenCalledOnce();
});

test("a freeze that fails part-way undoes the steps it took", () => {
  // S1208 RA review r8: the close's freeze had two steps; when the second threw, the first (the
  // note editors' freeze) stayed in place with nothing to undo it.
  expect(typeof freezeInSteps).toBe("function");
  const undone: string[] = [];
  expect(() => freezeInSteps([
    () => { const thaw = freezeEdits(); return () => { undone.push("edits"); thaw(); }; },
    () => () => undone.push("second"),
    () => { throw new Error("third failed"); },
  ])).toThrow("third failed");
  expect(undone).toEqual(["second", "edits"]);
  expect(editsFrozen()).toBe(false);
  // The close's own freeze shuts the gate and opens it again.
  const thaw = freezeForClose();
  expect(editsFrozen()).toBe(true);
  thaw();
  expect(editsFrozen()).toBe(false);
});

test("settings and commands take no change while the window closes", () => {
  // S1208 RA review r8: a settings write queued after the close's last check was lost.
  const level = settings.get("appearance.json").zoomLevel;
  const thaw = freezeEdits();
  try {
    expect(settings.set("appearance.json", "zoomLevel", level + 0.5)).toBe(false);
    expect(settings.get("appearance.json").zoomLevel).toBe(level);
    expect(settings.hasUnsaved()).toBe(false);
  } finally {
    thaw();
  }
});

test("a rename's accepted link updates finish, and are saved, before the window closes", async () => {
  // S1208 RA review r9: a rename's link update runs in the background, note by note. A close
  // did not wait for it: the window could go with some notes rewritten and others not, and a
  // loaded note's rewrite was refused by the shut gate while the job counted it as done. Now the
  // accepted update is tracked work: the close waits for it, and saves what it wrote, first.
  const notes = editors();
  const text: Record<string, string> = { "Loaded.md": "see [[Old]]", "Disk.md": "also [[Old]]" };
  vi.mocked(api.readNote).mockImplementation(async (path: string) => text[path] ?? "old");
  await notes.load("Loaded.md");
  let releaseDisk!: () => void;
  vi.mocked(api.writeNote).mockImplementation(async (path: string) => {
    if (path === "Disk.md") await new Promise<void>((resolve) => { releaseDisk = resolve; });
  });
  const before = [{ path: "Old.md", name: "Old" }, { path: "Disk.md", name: "Disk" }, { path: "Loaded.md", name: "Loaded" }];
  const ws = {
    onMove: () => () => {},
    vault: { notes: [{ path: "New.md", name: "New" }, before[1], before[2]], onModified: () => () => {}, written() {} },
    editors: notes,
  } as unknown as Workspace;
  // Updates links without asking (the setting is on): accepted from the start. Disk.md (not
  // loaded) is written first, and that write is held.
  const updating = updateLinks(ws, "Old.md", "New.md", before, ["Disk.md", "Loaded.md"], { format: "shortest", wikilinks: true }, null);
  await vi.waitFor(() => expect(vi.mocked(api.writeNote).mock.calls.some(([path]) => path === "Disk.md")).toBe(true));

  // The app's close, as main.ts wires it. Before review r9 there was no flushForClose and no
  // tracked work: the flush was flushOpenSaves and the pending check savesPending alone.
  const flush = close.flushForClose ?? close.flushOpenSaves;
  const destroy = vi.fn().mockResolvedValue(undefined);
  const confirm = vi.fn().mockResolvedValue(false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush(
    { onCloseRequested: async (next) => { handler = next; }, destroy },
    () => flush(() => notes.flush()),
    QUIT_FLUSH_MS,
    undefined,
    confirm,
    () => savesPending(notes) || (close.workPending?.() ?? false),
    freezeForClose,
  );
  const closing = handler({ preventDefault() {} });
  await drain();
  expect(destroy).not.toHaveBeenCalled();
  releaseDisk();
  expect(await updating).toBe(2);
  await closing;
  // Both notes were rewritten; the loaded one through its editor, and saved before the window went.
  expect(notes.doc("Loaded.md")?.toString()).toBe("see [[New]]");
  const loadedSave = vi.mocked(api.writeNote).mock.calls.findIndex(([path, saved]) => path === "Loaded.md" && saved === "see [[New]]");
  expect(loadedSave).toBeGreaterThanOrEqual(0);
  expect(vi.mocked(api.writeNote).mock.invocationCallOrder[loadedSave]).toBeLessThan(destroy.mock.invocationCallOrder[0]);
  expect(vi.mocked(api.writeNote).mock.calls.some(([path, saved]) => path === "Disk.md" && saved === "also [[New]]")).toBe(true);
  expect(destroy).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  expect(mainSource).toMatch(/bindCloseFlush\([^;]*flushForClose\([^;]*savesPending\(ws\.editors\) \|\| workPending\(\)/);
});

test("a change a closing window refuses is reported, not taken for done", async () => {
  // S1208 RA review r9: updateNoteText returned normally when the gate refused its edit, so its
  // caller counted a link as rewritten that was not.
  const notes = editors();
  vi.mocked(api.readNote).mockResolvedValue("see [[Old]]");
  await notes.load("Loaded.md");
  const ws = { vault: { written() {} }, editors: notes } as unknown as Workspace;
  const thaw = freezeEdits();
  try {
    const outcome = await updateNoteText(ws, "Loaded.md", "see [[New]]").then(() => "changed", () => "refused");
    expect(outcome).toBe("refused");
    expect(notes.doc("Loaded.md")?.toString()).toBe("see [[Old]]");
  } finally {
    thaw();
  }
});

test("an accepted link update held while the close shuts its gate still rewrites a loaded note", async () => {
  // S1208 RA review r9: the review's order. The close shuts its gate while an accepted rename's
  // link update is held between notes; then the update reaches a loaded note. Its rewrite was
  // refused there and counted as done. Now the edit of tracked work passes the gate, and the
  // note is left unsaved for the close's next pass to write.
  const notes = editors();
  const text: Record<string, string> = { "Loaded.md": "see [[Old]]", "Disk.md": "also [[Old]]" };
  vi.mocked(api.readNote).mockImplementation(async (path: string) => text[path] ?? "old");
  await notes.load("Loaded.md");
  let releaseDisk!: () => void;
  vi.mocked(api.writeNote).mockImplementation(async (path: string) => {
    if (path === "Disk.md") await new Promise<void>((resolve) => { releaseDisk = resolve; });
  });
  const before = [{ path: "Old.md", name: "Old" }, { path: "Disk.md", name: "Disk" }, { path: "Loaded.md", name: "Loaded" }];
  const ws = {
    onMove: () => () => {},
    vault: { notes: [{ path: "New.md", name: "New" }, before[1], before[2]], onModified: () => () => {}, written() {} },
    editors: notes,
  } as unknown as Workspace;
  const updating = updateLinks(ws, "Old.md", "New.md", before, ["Disk.md", "Loaded.md"], { format: "shortest", wikilinks: true }, null);
  await vi.waitFor(() => expect(vi.mocked(api.writeNote).mock.calls.some(([path]) => path === "Disk.md")).toBe(true));
  const thaw = freezeForClose();
  try {
    releaseDisk();
    const written = await updating;
    expect(notes.doc("Loaded.md")?.toString()).toBe("see [[New]]");
    expect(notes.hasUnsaved()).toBe(true);
    expect(written).toBe(2);
  } finally {
    thaw();
  }
});

test("a link update that outlasts the close's deadline reaches the dialog, and a later close saves it", async () => {
  // S1208 RA review r10: the tracked update is still held when the close's shared deadline
  // passes. The close asks within that budget; kept, the window stays and the update goes on.
  // Released, a second close waits for nothing more and saves what it wrote before it closes.
  const notes = editors();
  const text: Record<string, string> = { "Loaded.md": "see [[Old]]", "Disk.md": "also [[Old]]" };
  vi.mocked(api.readNote).mockImplementation(async (path: string) => text[path] ?? "old");
  await notes.load("Loaded.md");
  let releaseDisk!: () => void;
  vi.mocked(api.writeNote).mockImplementation(async (path: string) => {
    if (path === "Disk.md") await new Promise<void>((resolve) => { releaseDisk = resolve; });
  });
  const before = [{ path: "Old.md", name: "Old" }, { path: "Disk.md", name: "Disk" }, { path: "Loaded.md", name: "Loaded" }];
  const ws = {
    onMove: () => () => {},
    vault: { notes: [{ path: "New.md", name: "New" }, before[1], before[2]], onModified: () => () => {}, written() {} },
    editors: notes,
  } as unknown as Workspace;
  const updating = updateLinks(ws, "Old.md", "New.md", before, ["Disk.md", "Loaded.md"], { format: "shortest", wikilinks: true }, null);
  await vi.waitFor(() => expect(vi.mocked(api.writeNote).mock.calls.some(([path]) => path === "Disk.md")).toBe(true));

  // The clock is the test's from here (S1208 RA review r11), so the deadline is checked exactly.
  vi.useFakeTimers();
  const destroy = vi.fn().mockResolvedValue(undefined);
  const confirm = vi.fn().mockResolvedValue(false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  const budget = 100;
  await bindCloseFlush(
    { onCloseRequested: async (next) => { handler = next; }, destroy },
    () => close.flushForClose(() => notes.flush()),
    budget,
    undefined,
    confirm,
    () => savesPending(notes) || close.workPending(),
    freezeForClose,
  );
  const closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(budget - 1);
  expect(confirm).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(confirm).toHaveBeenCalledOnce();
  await closing;
  vi.useRealTimers();
  expect(destroy).not.toHaveBeenCalled();
  expect(close.pendingWork()).toEqual(["the links to “New”"]);
  // Kept: the gate is open again and the update is still running.
  expect(editsFrozen()).toBe(false);

  releaseDisk();
  expect(await updating).toBe(2);
  expect(notes.doc("Loaded.md")?.toString()).toBe("see [[New]]");
  await handler({ preventDefault() {} });
  expect(confirm).toHaveBeenCalledOnce();
  expect(destroy).toHaveBeenCalledOnce();
  const loadedSave = vi.mocked(api.writeNote).mock.calls.findIndex(([path, saved]) => path === "Loaded.md" && saved === "see [[New]]");
  expect(loadedSave).toBeGreaterThanOrEqual(0);
  expect(vi.mocked(api.writeNote).mock.invocationCallOrder[loadedSave]).toBeLessThan(destroy.mock.invocationCallOrder[0]);
});

test("a close that could not save keeps the changes for the next open, with the gate shut, and does not ask", async () => {
  // Integration with local main 0163ba8: past the deadline, what is unsaved goes in the durable
  // handoff record (written when the vault next opens) and the window goes without a question.
  // The record is taken after the last check, with the edit gate shut, so nothing typed after it
  // is left out; the gate stays shut through the destruction.
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 3, insert: " typed before closing" } });
  vi.mocked(api.writeNote).mockRejectedValue(new Error("refused"));
  const destroy = vi.fn().mockResolvedValue(undefined);
  const confirm = vi.fn().mockResolvedValue(false);
  const kept: { text: string | undefined; frozen: boolean }[] = [];
  const preserve = vi.fn(() => { kept.push({ text: notes.doc("Note.md")?.toString(), frozen: editsFrozen() }); return true; });
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(() => notes.flush()), QUIT_FLUSH_MS, undefined, confirm, () => savesPending(notes), freezeForClose, preserve);
  const closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 100);
  await closing;
  expect(kept).toEqual([{ text: "old typed before closing", frozen: true }]);
  expect(confirm).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
  expect(preserve.mock.invocationCallOrder[0]).toBeLessThan(destroy.mock.invocationCallOrder[0]);
  expect(editsFrozen()).toBe(true);
  // The main window's `closing` is getCurrentWindow() with the notes' own windows closed first (S1208 TJ).
  expect(mainSource).toMatch(/const win = getCurrentWindow\(\);[\s\S]{0,500}const closing[^=]*= \{[\s\S]{0,300}await win\.destroy\(\);/);
  expect(mainSource).toMatch(/bindCloseFlush\(closing, \(\) => flushForClose\([^;]*confirmCloseUnsaved, \(\) => savesPending\(ws\.editors\) \|\| workPending\(\), freezeForClose\);/);
});

test("a close with a link update still running asks, even when the rest could be kept", async () => {
  // Integration with local main 0163ba8: the handoff record holds text, not the steps an accepted
  // link update has left, so a close past its deadline with one running is still asked about,
  // naming it (S1208 RA review r9). Kept open, nothing is put in the record.
  vi.useFakeTimers();
  const notes = editors();
  const end = close.trackWork("the links to “New”");
  try {
    const destroy = vi.fn().mockResolvedValue(undefined);
    const confirm = vi.fn().mockResolvedValue(false);
    const preserve = vi.fn(() => true);
    let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
    await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => close.flushForClose(() => notes.flush()), 100, undefined, confirm, () => savesPending(notes) || close.workPending(), freezeForClose, preserve);
    const closing = handler({ preventDefault() {} });
    await vi.advanceTimersByTimeAsync(100);
    await closing;
    expect(confirm).toHaveBeenCalledOnce();
    expect(preserve).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
    expect(editsFrozen()).toBe(false);
  } finally {
    end();
  }
});

test("a close that can neither save nor keep, with no one to ask, leaves the window open", async () => {
  // Integration with local main 0163ba8: as on main, nothing kept and nothing asked keeps the
  // window, with the edits, and it can be closed again.
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("Note.md");
  notes.change("Note.md", { changes: { from: 3, insert: " typed" } });
  vi.mocked(api.writeNote).mockRejectedValue(new Error("refused"));
  const destroy = vi.fn().mockResolvedValue(undefined);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(() => notes.flush()), QUIT_FLUSH_MS, undefined, undefined, () => savesPending(notes), freezeForClose, () => false);
  const closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(QUIT_FLUSH_MS + 100);
  await closing;
  expect(destroy).not.toHaveBeenCalled();
  expect(editsFrozen()).toBe(false);
  expect(notes.unsavedPaths()).toEqual(["Note.md"]);
});

test("the close's warning names a pending cell save as a save, and keeps the rename warning for renames (S1208 RY review r24, r25)", () => {
  const RENAME = "Grove is still updating the links to “New”; closing now can leave links, tabs or bookmarks with the old name. ";
  const SAVE = "Grove is still saving “due” in Note.md; closing now can lose those changes. ";
  expect(close.stillRunning()).toBe("");
  // Save only.
  const save = trackWork("“due” in Note.md", "save");
  expect(pendingWork("rename")).toEqual([]);
  expect(close.stillRunning()).toBe(SAVE);
  // Both.
  const rename = trackWork("the links to “New”");
  expect(pendingWork()).toEqual(["“due” in Note.md", "the links to “New”"]);
  expect(close.stillRunning()).toBe(RENAME + SAVE);
  // Rename only.
  save();
  expect(close.stillRunning()).toBe(RENAME);
  rename();
  expect(close.stillRunning()).toBe("");
  // The dialog shows it first.
  expect(mainSource).toMatch(/async function confirmCloseUnsaved\(\)[\s\S]{0,400}const still = stillRunning\(\);[\s\S]{0,200}message: `\$\{still\}/);
});
