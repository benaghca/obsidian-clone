// The same note in two of Grove's windows (S1208 TJ review r1). Each window has its own copy of the modules, as two
// pages do; they share the disk, which refuses a save whose `base` is not what it holds, and the channel between them.
import type { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteEditors, NoteVersion } from "./noteEditors";

const PATH = "A.md";
let disk: Map<string, string>;
let windows: { notes: NoteEditors }[];
/** How long the channel takes. */
let lag: number;

async function openWindow() {
  vi.resetModules();
  // Its own, not one for both: a mock's factory is kept across resetModules.
  const api = { readNote: vi.fn(), writeNote: vi.fn(), createNote: vi.fn() };
  vi.doMock("./api", () => ({ isTauri: false, api }));
  const { NoteEditors: Editors } = await import("./noteEditors");
  const { keepConflictCopy } = await import("./vaultWrite");
  const win = {
    /** A save of this window waits for it before the disk sees it. */
    slow: null as Promise<void> | null,
    /** When set, an ambiguity copy uses this instead of writing a file. */
    keep: null as ((path: string, text: string) => Promise<string>) | null,
    notes: new Editors({} as never, {
      shown() {}, loaded() {}, changed() {}, saved() {}, copied() {},
      keepCopy: (path: string, text: string): Promise<string> => (win.keep ?? keepConflictCopy)(path, text),
    }),
    text: () => win.notes.doc(PATH)!.toString(),
    type: (insert: string, at = win.text().length) => win.notes.change(PATH, { changes: { from: at, insert }, userEvent: "input.type" }),
    state: () => (win.notes as unknown as { states: Map<string, EditorState> }).states.get(PATH)!,
    /** The keyboard goes to another window. */
    leave() { win.notes.shareUnsaved(); void win.notes.flush(); },
  };
  api.readNote.mockImplementation(async (path: string) => {
    if (!disk.has(path)) throw new Error(`not found: ${path}`);
    return disk.get(path)!;
  });
  api.writeNote.mockImplementation(async (path: string, content: string, _expected?: unknown, _vault?: string, _approved?: string[], base?: string) => {
    await win.slow;
    const now = disk.get(path);
    if (base !== undefined && now !== undefined && now !== base) throw new Error(`note-changed-since-read\n${now}`);
    disk.set(path, content);
    // The backend tells the others.
    for (const other of windows) if (other !== win) setTimeout(() => void other.notes.reload(path), 5);
  });
  api.createNote.mockImplementation(async (path: string, content: string) => {
    disk.set(path, content);
    return { path, name: path, is_dir: false, mtime_ms: 0, ctime_ms: 0, size: content.length };
  });
  win.notes.tell = (version: NoteVersion) => {
    for (const other of windows) if (other !== win) setTimeout(() => other.notes.hear(version), lag);
    return true;
  };
  await win.notes.load(PATH);
  windows.push(win);
  return win;
}
const copies = () => [...disk.keys()].filter((path) => path !== PATH);
const slowly = () => { let go!: () => void; return { gate: new Promise<void>((resolve) => { go = resolve; }), go }; };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  disk = new Map([[PATH, "top\nzero"]]);
  windows = [];
  lag = 2;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("typing goes on in the second window while the first one's save is slow, on the same line", async () => {
  const one = await openWindow(), two = await openWindow();
  const { gate, go } = slowly();
  one.slow = gate;
  one.type(" one");
  one.leave();
  await vi.advanceTimersByTimeAsync(5);
  expect(two.text()).toBe("top\nzero one");
  two.type(" two");
  await vi.advanceTimersByTimeAsync(1000); // the second window has saved; the first still waits
  expect(disk.get(PATH)).toBe("top\nzero one two");
  go();
  one.slow = null;
  await vi.advanceTimersByTimeAsync(2000);
  expect([disk.get(PATH), one.text(), two.text()]).toEqual(Array(3).fill("top\nzero one two"));
  expect(copies()).toEqual([]);
  expect([one.notes.hasUnsaved(), two.notes.hasUnsaved()]).toEqual([false, false]);
});

test("the first window's save may also land in the middle of the second one's typing", async () => {
  const one = await openWindow(), two = await openWindow();
  const { gate, go } = slowly();
  one.slow = gate;
  one.type(" one");
  one.leave();
  await vi.advanceTimersByTimeAsync(5);
  two.type(" two");
  go();
  one.slow = null;
  await vi.advanceTimersByTimeAsync(50);
  expect(disk.get(PATH)).toBe("top\nzero one");
  two.type("!");
  await vi.advanceTimersByTimeAsync(2000);
  expect([disk.get(PATH), one.text(), two.text()]).toEqual(Array(3).fill("top\nzero one two!"));
  expect(copies()).toEqual([]);
});

test("a key pressed before word of the first window's typing arrives is kept with it", async () => {
  const one = await openWindow(), two = await openWindow();
  lag = 40;
  one.type(" one");
  one.leave();
  two.type(" two");
  await vi.advanceTimersByTimeAsync(2000);
  expect([disk.get(PATH), one.text(), two.text()]).toEqual(Array(3).fill("top\nzero one two"));
  expect(copies()).toEqual([]);
});

test("what a window that then went away had typed is saved by the one that shows it", async () => {
  const one = await openWindow(), two = await openWindow();
  one.slow = new Promise(() => {});
  one.type(" one");
  one.leave();
  await vi.advanceTimersByTimeAsync(4000);
  expect([two.text(), disk.get(PATH)]).toEqual(["top\nzero one", "top\nzero"]);
  windows.splice(0, 1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(disk.get(PATH)).toBe("top\nzero one");
});

test("back and forth between the windows", async () => {
  const one = await openWindow(), two = await openWindow();
  for (const [win, word] of [[one, " a"], [two, " b"], [one, " c"], [one, " d"], [two, " e"]] as const) {
    win.type(word);
    win.leave();
    await vi.advanceTimersByTimeAsync(5);
  }
  await vi.advanceTimersByTimeAsync(2000);
  expect([disk.get(PATH), one.text(), two.text()]).toEqual(Array(3).fill("top\nzero a b c d e"));
  expect(copies()).toEqual([]);
});

test("another program's change still merges, and still keeps a copy where it meets typing", async () => {
  const one = await openWindow(), two = await openWindow();
  one.type(" one");
  one.leave();
  await vi.advanceTimersByTimeAsync(500);
  disk.set(PATH, "TOP\nzero one");
  for (const win of windows) void win.notes.reload(PATH);
  await vi.advanceTimersByTimeAsync(10);
  expect([one.text(), two.text()]).toEqual(["TOP\nzero one", "TOP\nzero one"]);
  two.type(" two");
  disk.set(PATH, "TOP\nzero 1");
  await vi.advanceTimersByTimeAsync(2000);
  expect(disk.get(PATH)).toBe("TOP\nzero one two");
  expect(copies().map((path) => disk.get(path))).toEqual(["TOP\nzero 1"]);
});

test("independent identical digits survive a delayed and repeated delivery", async () => {
  disk.set(PATH, "total 1");
  const a = await openWindow(), b = await openWindow();
  lag = 40;
  const deliver = a.notes.tell!;
  a.notes.tell = (v) => { deliver(v); return deliver(v); };
  a.type("0");
  a.leave();
  b.type("0");
  await vi.advanceTimersByTimeAsync(2000);
  expect([a.text(), b.text(), disk.get(PATH)]).toEqual(Array(3).fill("total 100"));
  expect(copies()).toEqual([]);
});

test("both blurs precede delivery in either direction", async () => {
  const a = await openWindow(), b = await openWindow();
  lag = 250; // longer than the old disk conflict delay
  a.type(" one");
  a.leave();
  await vi.advanceTimersByTimeAsync(1);
  b.type(" two");
  b.leave();
  await vi.advanceTimersByTimeAsync(2000);
  expect([a.text(), b.text(), disk.get(PATH)]).toEqual(Array(3).fill("top\nzero one two"));
  expect(copies()).toEqual([]);
  expect([a.notes.hasUnsaved(), b.notes.hasUnsaved()]).toEqual([false, false]);
});

test("a faster watcher cannot collapse equal insertions beside a different edit", async () => {
  disk.set(PATH, "top\nunchanged\ntotal 1");
  const a = await openWindow(), b = await openWindow();
  lag = 40;
  a.notes.change(PATH, { changes: { from: 0, to: 3, insert: "TOP" }, userEvent: "input.type" });
  a.type("0");
  a.leave();
  b.type("0");
  await vi.advanceTimersByTimeAsync(2000);
  expect([a.text(), b.text(), disk.get(PATH)]).toEqual(Array(3).fill("TOP\nunchanged\ntotal 100"));
  expect(copies()).toEqual([]);
});

test("a peer message after the watcher times out keeps an independent insertion", async () => {
  const base = "top\ngap\nkeep\ngap\ntotal 1";
  disk.set(PATH, base);
  const a = await openWindow(), b = await openWindow();
  lag = 1500; // the watcher gives up at about 1005 ms; this message is still on its way
  const zeroAt = base.length, keepAt = base.indexOf("keep") + "keep".length;
  a.notes.change(PATH, { changes: { from: 0, to: 3, insert: "TOP" }, userEvent: "input.type" });
  a.type("0", zeroAt);
  a.leave();
  b.type("0", zeroAt);
  // Separate line, faster than the 300 ms autosave, so no branch is shared before the watcher stops waiting.
  for (let i = 0; i < 6; i++) {
    await vi.advanceTimersByTimeAsync(200);
    b.type("x", keepAt);
  }
  await vi.advanceTimersByTimeAsync(5000);
  const text = "TOP\ngap\nkeepxxxxxx\ngap\ntotal 100";
  expect([a.text(), b.text(), disk.get(PATH)]).toEqual([text, text, text]);
  expect(copies()).toEqual([]);
  expect([a.notes.hasUnsaved(), b.notes.hasUnsaved()]).toEqual([false, false]);
});

test("a late peer message does not repeat a remote-only insertion", async () => {
  const base = "alpha\ngap\nomega";
  disk.set(PATH, base);
  const a = await openWindow(), b = await openWindow();
  lag = 1500; // the watcher gives up at about 1005 ms; this message is still on its way
  const gapAt = base.indexOf("gap");
  a.notes.change(PATH, { changes: { from: gapAt, insert: "NEW\n" }, userEvent: "input.type" });
  a.type("0");
  a.leave();
  b.type("0", base.length);
  // Another line, faster than the 300 ms autosave, so no branch is shared before the watcher stops waiting.
  for (let i = 0; i < 6; i++) {
    await vi.advanceTimersByTimeAsync(200);
    b.type("x", "alpha".length);
  }
  await vi.advanceTimersByTimeAsync(5000);
  const text = "alphaxxxxxx\nNEW\ngap\nomega00";
  expect([a.text(), b.text(), disk.get(PATH)]).toEqual([text, text, text]);
  expect(text.split("NEW").length - 1).toBe(1);
  expect(copies()).toEqual([]);
  expect([a.notes.hasUnsaved(), b.notes.hasUnsaved()]).toEqual([false, false]);
});

test("a failed ambiguity copy stays retryable when the same peer message is delivered again", async () => {
  const base = "a\nb";
  disk.set(PATH, base);
  const a = await openWindow(), b = await openWindow();
  let version!: NoteVersion;
  // Held here so the test can redeliver it after the copy fails. The disk watcher still runs.
  a.notes.tell = (next) => { version = next; return true; };
  // A joins the lines. B only replaces the first line, then keeps typing on a new one.
  a.notes.change(PATH, { changes: { from: 0, to: 2, insert: "b" }, userEvent: "input.type" });
  a.leave();
  b.notes.change(PATH, { changes: { from: 0, to: 1, insert: "b" }, userEvent: "input.type" });
  b.type("\n");
  for (let i = 0; i < 6; i++) {
    await vi.advanceTimersByTimeAsync(200);
    b.type("x");
  }
  const held = b.text();
  let calls = 0;
  b.keep = async (_path, text) => {
    calls += 1;
    expect(text).toBe("bb");
    if (calls === 1) throw new Error("full");
    return "A (conflicted copy).md";
  };
  b.notes.hear(version);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toBe(1);
  expect(b.text()).toBe(held);
  b.notes.hear(version);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toBe(2);
  expect(b.text()).toBe(held);
  b.notes.hear(version);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toBe(2);
});

test("two local sends retain the parent of a concurrent reply", async () => {
  const a = await openWindow(), b = await openWindow();
  lag = 40;
  a.type(" a");
  a.leave();
  await vi.advanceTimersByTimeAsync(1);
  a.type(" b");
  a.leave();
  await vi.advanceTimersByTimeAsync(1);
  b.type(" c");
  b.leave();
  await vi.advanceTimersByTimeAsync(2500);
  expect([a.text(), b.text(), disk.get(PATH)]).toEqual(Array(3).fill("top\nzero a b c"));
  expect(copies()).toEqual([]);
});
