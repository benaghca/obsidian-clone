import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./api";
import { noteWindowCloser, readNoteWindow, reopenNoteWindows, saveNoteWindow } from "./noteWindows";

const memory = () => {
  const map = new Map<string, string>();
  return new Proxy({
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }, { ownKeys: () => [...map.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
};
vi.mock("./shell/notice", () => ({ notice: vi.fn() }));
beforeEach(() => { vi.stubGlobal("localStorage", memory()); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const record = (vault: string, closed = false) => ({ vault, note: "A.md", layout: null, closed });

/** Windows that close when told to, and what each says. */
function windows(vault: string, ...labels: string[]) {
  const open = new Set(["main", ...labels]), asked: string[] = [];
  const closer = noteWindowCloser(async () => [...open].map((label) => ({ label, close: async () => { asked.push(label); closer.heard({ label, state: "closing" }); } })), () => vault);
  return {
    closer, asked,
    /** It goes, leaving its record as a window that is closed does. */
    goes(label: string, id: string) { saveNoteWindow(id, { ...readNoteWindow(id)!, closed: true }); open.delete(label); },
    stays: (label: string) => closer.heard({ label, state: "stayed" }),
  };
}
const closedOf = (...ids: string[]) => ids.map((id) => readNoteWindow(id)!.closed);
const outcome = (answer: Promise<boolean>) => { const seen = { done: null as boolean | null }; void answer.then((ok) => { seen.done = ok; }); return seen; };

test("the main window waits for the notes' windows, and those open then come back", async () => {
  saveNoteWindow("a", record("/v"));
  saveNoteWindow("b", record("/v", true));
  saveNoteWindow("other", record("/w"));
  const w = windows("/v", "note-1");
  const quit = outcome(w.closer.close());
  await vi.advanceTimersByTimeAsync(2000);
  expect([quit.done, w.asked]).toEqual([null, ["note-1"]]);
  w.goes("note-1", "a");
  await vi.advanceTimersByTimeAsync(100);
  expect(quit.done).toBe(true);
  expect(closedOf("a", "b", "other")).toEqual([false, true, false]);
});

test("a window the user keeps open calls the quit off, for good", async () => {
  const opened = vi.spyOn(api, "openNoteWindow").mockResolvedValue();
  saveNoteWindow("a", record("/v"));
  saveNoteWindow("b", record("/v"));
  const w = windows("/v", "note-1", "note-2");
  const first = outcome(w.closer.close());
  await vi.advanceTimersByTimeAsync(100);
  w.goes("note-2", "b");
  await vi.advanceTimersByTimeAsync(100);
  expect(first.done).toBe(null);
  w.stays("note-1");
  await vi.advanceTimersByTimeAsync(100);
  // The one that had gone is opened again; nothing is left waiting.
  expect(first.done).toBe(false);
  expect(opened.mock.calls).toEqual([["A.md", "b"]]);
  expect(closedOf("a", "b")).toEqual([false, false]);
  expect(vi.getTimerCount()).toBe(0);
  // Closed by itself later, it neither quits Grove nor comes back.
  w.goes("note-1", "a");
  w.goes("note-2", "b");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(closedOf("a", "b")).toEqual([true, true]);
  // A fresh quit starts over.
  expect(await w.closer.close()).toBe(true);
  expect(closedOf("a", "b")).toEqual([true, true]);
});

test("a main window that stays after all gets back the windows that went for its close", async () => {
  const opened = vi.spyOn(api, "openNoteWindow").mockResolvedValue();
  saveNoteWindow("a", record("/v"));
  const w = windows("/v", "note-1");
  const quit = outcome(w.closer.close());
  await vi.advanceTimersByTimeAsync(50);
  w.goes("note-1", "a");
  await vi.advanceTimersByTimeAsync(50);
  expect([quit.done, opened.mock.calls.length]).toEqual([true, 0]);
  await w.closer.undo();
  await w.closer.undo();
  expect(opened.mock.calls).toEqual([["A.md", "a"]]);
});

test("a second close doesn't leave a window behind that is asking, only one that never answers", async () => {
  saveNoteWindow("a", record("/v"));
  const w = windows("/v", "note-1");
  const first = outcome(w.closer.close());
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await w.closer.close()).toBe(false);
  expect(first.done).toBe(null);
  w.goes("note-1", "a");
  await vi.advanceTimersByTimeAsync(100);
  expect(first.done).toBe(true);

  const hung = noteWindowCloser(async () => [{ label: "note-1", close: async () => {} }], () => "/v");
  const stuck = outcome(hung.close());
  await vi.advanceTimersByTimeAsync(1000);
  expect(await hung.close()).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await hung.close()).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(stuck.done).toBe(false);
});

test("without other windows it goes on at once", async () => {
  expect(await noteWindowCloser(async () => [{ label: "main", close: async () => { throw new Error("not this one"); } }], () => "/v").close()).toBe(true);
});

test("a window comes back with the tabs whose files are still there", async () => {
  vi.stubGlobal("sessionStorage", memory());
  const opened = vi.spyOn(api, "openNoteWindow").mockResolvedValue();
  const layout = (...tabs: { path: string | null; file?: string }[]) => ({ v: 1, active: 0, root: { type: "split", children: [{ type: "group", active: 0, tabs: tabs.map((tab) => ({ ...tab, back: ["Gone too.md"] })) }] } });
  saveNoteWindow("a", { ...record("/v"), note: "B.md", layout: layout({ path: "A.md" }, { path: "B.md" }) });
  saveNoteWindow("b", { ...record("/v"), note: "B.md", layout: layout({ path: "B.md" }, { path: null, file: "Board.canvas" }) });
  saveNoteWindow("c", { ...record("/v"), note: "B.md", layout: layout({ path: "B.md" }) });
  await reopenNoteWindows("/v", (file) => file === "A.md" || file === "Board.canvas");
  expect(opened.mock.calls).toEqual([["A.md", "a"], ["Board.canvas", "b"]]);
  expect([readNoteWindow("a")?.note, readNoteWindow("c")]).toEqual(["B.md", null]);
});

test("a record that isn't one is no window", () => {
  localStorage.setItem("grove.noteWindow:x", "{\"note\":3}");
  expect(readNoteWindow("x")).toBe(null);
  expect(readNoteWindow("nope")).toBe(null);
});

test.each(["closing", "stayed"] as const)("a silent sibling cannot override a child reporting %s", async (state) => {
  const closer = noteWindowCloser(async () => ["note-a", "note-b"].map(label => ({ label, close: async () => {} })), () => "/v");
  const first = outcome(closer.close());
  await vi.advanceTimersByTimeAsync(5100);
  closer.heard({ label: "note-a", state });
  expect(await closer.close()).toBe(false);
  closer.heard({ label: "note-a", state: "stayed" });
  await vi.advanceTimersByTimeAsync(5200);
  expect(first.done).toBe(false);
});

test("coordination errors cancel quit", async () => {
  const closer = noteWindowCloser(async () => { throw new Error("list failed"); }, () => "/v");
  expect(await closer.close()).toBe(false);
});
