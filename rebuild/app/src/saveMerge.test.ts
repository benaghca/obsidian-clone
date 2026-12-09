// S1208 RA review: an outside save that reaches disk before Grove's own save, whether or not
// the watcher has told the editor yet, is merged into the typing instead of overwritten; where
// both sides changed the same lines, the outside version is kept as a copy. The fake disk below
// refuses an editor save whose `base` is not what is on disk, as the backend does.
import { redo, undo } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./api";
import { NoteEditors } from "./noteEditors";
import { resetBackendRootForTests } from "./vaultRoot";
import { resetHoldsForTests } from "./holdDrain";
import { resetHandoffForTests } from "./vaultWrite";

vi.mock("./api", () => ({
  isTauri: false,
  api: { readNote: vi.fn(), writeNote: vi.fn(), createNote: vi.fn() },
}));

const events = { shown() {}, loaded() {}, changed() {}, saved: vi.fn(), copied: vi.fn() };
let disk: Map<string, string>;
/** Holds the next write between the call and its check, as a write in flight does. */
let gate: Promise<void> | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number, ...rest: unknown[]) => globalThis.setTimeout(fn, ms, ...rest),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  disk = new Map();
  gate = null;
  vi.mocked(api.readNote).mockImplementation(async (path: string) => {
    const text = disk.get(path);
    if (text === undefined) throw new Error(`not found: ${path}`);
    return text;
  });
  vi.mocked(api.writeNote).mockImplementation(async (path, content, _expected, _vault, _approved, base) => {
    if (gate) await gate;
    const now = disk.get(path);
    if (base !== undefined && now !== undefined && now !== base) throw new Error(`note-changed-since-read\n${now}`);
    disk.set(path, content);
  });
  vi.mocked(api.createNote).mockImplementation(async (path, content) => {
    if (disk.has(path)) throw new Error(`already exists: ${path}`);
    disk.set(path, content);
    return { path, name: path, is_dir: false, mtime_ms: 0, ctime_ms: 0, size: content.length };
  });
});

afterEach(() => {
  resetHandoffForTests();
  resetHoldsForTests();
  resetBackendRootForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function opened(text: string) {
  disk.set("A.md", text);
  const notes = new NoteEditors({} as never, events);
  await notes.load("A.md");
  const state = () => (notes as unknown as { states: Map<string, EditorState> }).states.get("A.md")!;
  const type = (at: number, insert: string) => notes.change("A.md", { changes: { from: at, insert }, userEvent: "input.type" });
  return { notes, state, type };
}

const copies = () => [...disk.keys()].filter((path) => path.includes("(conflicted copy"));

test("an outside save during the save delay, before any watcher event, is merged and not overwritten", async () => {
  const { notes, state, type } = await opened("# Day\n\n## Plan\n- one\n\n## Notes\n");
  type(state().doc.length, "Typing here");
  await vi.advanceTimersByTimeAsync(250);
  // The phone's save lands 250 ms into the 300 ms delay. The watcher has not said anything yet.
  disk.set("A.md", "# Day\n\n## Plan\n- one\n- from phone\n\n## Notes\n");
  await vi.advanceTimersByTimeAsync(100);
  const both = "# Day\n\n## Plan\n- one\n- from phone\n\n## Notes\nTyping here";
  expect(disk.get("A.md")).toBe(both);
  expect(state().doc.toString()).toBe(both);
  expect(copies()).toEqual([]);
  // The watcher event arrives late: nothing changes, nothing more is written.
  const writes = vi.mocked(api.writeNote).mock.calls.length;
  await notes.reload("A.md");
  await vi.advanceTimersByTimeAsync(400);
  expect(state().doc.toString()).toBe(both);
  expect(vi.mocked(api.writeNote).mock.calls.length).toBe(writes);
  expect(notes.hasUnsaved()).toBe(false);
});

test("an outside save that lands while Grove's own write is in flight is merged, not overwritten", async () => {
  const { state, type } = await opened("a\nb\nc");
  type(1, " typed");
  let open!: () => void;
  gate = new Promise((resolve) => { open = resolve; });
  await vi.advanceTimersByTimeAsync(300); // the write has started and waits at the gate
  disk.set("A.md", "a\nb\nc synced");
  gate = null;
  open();
  await vi.advanceTimersByTimeAsync(10);
  expect(disk.get("A.md")).toBe("a typed\nb\nc synced");
  expect(state().doc.toString()).toBe("a typed\nb\nc synced");
});

test("a slow reload that overlaps an autosave does not take back the merge", async () => {
  const { notes, state, type } = await opened("a\nb\nc");
  type(1, " typed");
  disk.set("A.md", "a\nb\nc synced");
  // The watcher's reload reads, slowly, the synced text.
  let finishRead!: () => void;
  const slowRead = new Promise<void>((resolve) => { finishRead = resolve; });
  vi.mocked(api.readNote).mockImplementationOnce(async (path: string) => {
    const text = disk.get(path)!;
    await slowRead;
    return text;
  });
  const reload = notes.reload("A.md");
  // Meanwhile the autosave runs, is refused, merges the synced line and writes both.
  await vi.advanceTimersByTimeAsync(300);
  expect(disk.get("A.md")).toBe("a typed\nb\nc synced");
  type(state().doc.length, "!");
  finishRead();
  await reload;
  await vi.advanceTimersByTimeAsync(300);
  expect(state().doc.toString()).toBe("a typed\nb\nc synced!");
  expect(disk.get("A.md")).toBe("a typed\nb\nc synced!");
});

test("the same line changed on both sides keeps the typing and the outside version as a copy", async () => {
  const start = "---\nstatus: doing\n---\nMeet at 10\n\n## Notes\n";
  const { notes, state } = await opened(start);
  const at = (word: string) => start.indexOf(word);
  notes.change("A.md", {
    changes: [{ from: at("doing"), to: at("doing") + 5, insert: "done" }, { from: at("10"), to: at("10") + 2, insert: "11" }],
    userEvent: "input.type",
  });
  await vi.advanceTimersByTimeAsync(250);
  const phone = "---\nstatus: blocked\n---\nMeet at 9\n\n## Notes\nfrom phone\n";
  disk.set("A.md", phone);
  await vi.advanceTimersByTimeAsync(100);
  // Each changed line is one side's text, never a mix ("Meet at 91"); the line only the phone added merges.
  const kept = "---\nstatus: done\n---\nMeet at 11\n\n## Notes\nfrom phone\n";
  expect(disk.get("A.md")).toBe(kept);
  expect(state().doc.toString()).toBe(kept);
  expect(copies()).toEqual([expect.stringMatching(/^A \(conflicted copy \d{4}-\d\d-\d\d \d{4}\)\.md$/)]);
  expect(disk.get(copies()[0])).toBe(phone);
  // The front matter on disk is one side's value, still valid YAML.
  expect(disk.get("A.md")!.split("\n")[1]).toBe("status: done");
});

test("a change made on both sides is saved once: a task ticked on both is [x], not [xx]", async () => {
  const { state, notes } = await opened("- [ ] call\n\nSome text");
  notes.change("A.md", { changes: [{ from: 3, to: 4, insert: "x" }, { from: 21, insert: ", edited" }], userEvent: "input.type" });
  disk.set("A.md", "- [x] call\n\nSome text");
  await vi.advanceTimersByTimeAsync(300);
  expect(disk.get("A.md")).toBe("- [x] call\n\nSome text, edited");
  expect(state().doc.toString()).toBe("- [x] call\n\nSome text, edited");
  expect(copies()).toEqual([]);
});

test("undo and redo across a merge act on the typing only, and the save has the synced line", async () => {
  const { notes, state, type } = await opened("a\nb\nc");
  const states = (notes as unknown as { states: Map<string, EditorState> }).states;
  type(1, "X");
  disk.set("A.md", "a\nb\nC");
  await notes.reload("A.md"); // the watcher this time, before the save
  expect(state().doc.toString()).toBe("aX\nb\nC");
  expect(undo({ state: state(), dispatch: (tr) => states.set("A.md", tr.state) })).toBe(true);
  expect(state().doc.toString()).toBe("a\nb\nC");
  expect(redo({ state: state(), dispatch: (tr) => states.set("A.md", tr.state) })).toBe(true);
  expect(state().doc.toString()).toBe("aX\nb\nC");
  await vi.advanceTimersByTimeAsync(300);
  expect(disk.get("A.md")).toBe("aX\nb\nC");
});

test("an outside version that contains the reply words is still merged, and the typing still saved", async () => {
  // S1208 RA review r2: the refusal carries the other writer's text. A note that mentions
  // "note-changed-on-disk" made the save read as a restore conflict, which dropped the pending
  // save and left the typing only on screen.
  const { notes, state, type } = await opened("a\nb\nc");
  type(1, " typed");
  const theirs = "a\nb\nc note-changed-on-disk\nnote-changed-since-read\nnote-changed-on-disk: couldn't preserve";
  disk.set("A.md", theirs);
  await vi.advanceTimersByTimeAsync(300);
  const both = "a typed\nb\nc note-changed-on-disk\nnote-changed-since-read\nnote-changed-on-disk: couldn't preserve";
  expect(disk.get("A.md")).toBe(both);
  expect(state().doc.toString()).toBe(both);
  expect(notes.hasUnsaved()).toBe(false);
  expect(copies()).toEqual([]);
});

test("a save the backend wrote beside another writer's copy is done: no retry, and the copy is listed", async () => {
  // S1208 RA review r3: another app replaced the note in the instant between the backend's check
  // and its write. The backend saves, keeps that version as a conflicted copy and says so; that
  // reply is a success, not a failure to retry.
  const { notes, type } = await opened("a\nb");
  type(1, " typed");
  vi.mocked(api.writeNote).mockImplementationOnce(async (path, content) => {
    disk.set(path, content);
    disk.set("A (conflicted copy 2026-12-08 1500).md", "a\nb from phone");
    throw new Error("note-saved-other-kept\nA (conflicted copy 2026-12-08 1500).md");
  });
  await vi.advanceTimersByTimeAsync(300);
  expect(disk.get("A.md")).toBe("a typed\nb");
  expect(events.copied).toHaveBeenCalledWith("A (conflicted copy 2026-12-08 1500).md");
  await vi.advanceTimersByTimeAsync(5000);
  expect(vi.mocked(api.writeNote)).toHaveBeenCalledTimes(1);
  expect(notes.hasUnsaved()).toBe(false);
});
