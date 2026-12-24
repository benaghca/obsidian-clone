import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { noteWindowCloser, readNoteWindow, saveNoteWindow } from "./noteWindows";

const memory = () => {
  const map = new Map<string, string>();
  return new Proxy({
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }, { ownKeys: () => [...map.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
};
beforeEach(() => { vi.stubGlobal("localStorage", memory()); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const record = (vault: string, closed = false) => ({ vault, note: "A.md", layout: null, closed });

test("the main window waits for the notes' windows, and those open then come back", async () => {
  saveNoteWindow("a", record("/v"));
  saveNoteWindow("b", record("/v", true));
  saveNoteWindow("other", record("/w"));
  const open = new Set(["main", "note-1"]);
  const closed: string[] = [];
  const close = noteWindowCloser(async () => [...open].map((label) => ({ label, close: async () => { closed.push(label); } })), () => "/v");
  let done: boolean | null = null;
  void close().then((ok) => { done = ok; });
  await vi.advanceTimersByTimeAsync(2000);
  expect([done, closed]).toEqual([null, ["note-1"]]);
  // As the window leaves its record when it goes.
  saveNoteWindow("a", record("/v", true));
  open.delete("note-1");
  await vi.advanceTimersByTimeAsync(100);
  expect(done).toBe(true);
  expect([readNoteWindow("a")!.closed, readNoteWindow("b")!.closed, readNoteWindow("other")!.closed]).toEqual([false, true, false]);
});

test("a window that doesn't go holds the main one, but not a second close after a while", async () => {
  const close = noteWindowCloser(async () => [{ label: "note-1", close: async () => {} }], () => "/v");
  const first = close();
  await vi.advanceTimersByTimeAsync(1000);
  expect(await close()).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await close()).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(await first).toBe(false);
});

test("without other windows it goes on at once", async () => {
  expect(await noteWindowCloser(async () => [{ label: "main", close: async () => { throw new Error("not this one"); } }], () => "/v")()).toBe(true);
});

test("a record that isn't one is no window", () => {
  localStorage.setItem("grove.noteWindow:x", "{\"note\":3}");
  expect(readNoteWindow("x")).toBe(null);
  expect(readNoteWindow("nope")).toBe(null);
});
