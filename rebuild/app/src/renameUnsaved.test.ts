// S1208 TI review r2: a rename in Grove also keeps the links that an open note has not saved yet, which the backend's
// index cannot name. The vault, the editors, the rename and the link update are the real ones; the disk is a map.
import { undo } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type FileEntry } from "./api";
import { fileSettings, renameFile } from "./fileOps";
import { resetHoldsForTests } from "./holdDrain";
import { updateLinks } from "./links/update";
import { NoteEditors } from "./noteEditors";
import { Vault } from "./vault";
import { resetBackendRootForTests } from "./vaultRoot";
import { resetHandoffForTests } from "./vaultWrite";
import type { Workspace } from "./workspace";

vi.mock("./shell/notice", () => ({ notice: vi.fn() }));
vi.mock("./api", () => ({
  isTauri: false,
  api: { readNote: vi.fn(), writeNote: vi.fn(), listFiles: vi.fn(), linkIndex: vi.fn(), lastVault: vi.fn(), onVaultChanged: vi.fn(), renamePath: vi.fn(), linkSources: vi.fn() },
}));

let disk: Map<string, string>;
const renamed = fileSettings.renamed;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.mocked(api.readNote).mockImplementation(async (path) => disk.get(path)!);
  vi.mocked(api.writeNote).mockImplementation(async (path, text) => { disk.set(path, text); });
  vi.mocked(api.listFiles).mockImplementation(async () => {
    const dirs = new Set([...disk.keys()].filter((path) => path.includes("/")).map((path) => path.replace(/\/.*/, "")));
    const entry = (path: string, is_dir: boolean): FileEntry => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/, ""), is_dir, mtime_ms: 1, ctime_ms: 1, size: 0 });
    return [...[...dirs].map((path) => entry(path, true)), ...[...disk.keys()].map((path) => entry(path, false))].sort((a, b) => (a.path < b.path ? -1 : 1));
  });
  vi.mocked(api.linkIndex).mockResolvedValue({ outgoing: {} });
  vi.mocked(api.lastVault).mockResolvedValue(null);
  vi.mocked(api.onVaultChanged).mockResolvedValue(() => {});
  vi.mocked(api.linkSources).mockResolvedValue([]); // nothing on disk links there
  vi.mocked(api.renamePath).mockImplementation(async (from, to) => {
    disk = new Map([...disk].map(([path, text]) => [path === from || path.startsWith(`${from}/`) ? to + path.slice(from.length) : path, text]));
  });
});

afterEach(() => {
  fileSettings.renamed = renamed;
  resetHandoffForTests();
  resetHoldsForTests();
  resetBackendRootForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

for (const failing of [false, true]) test(`a link pasted into an open note just before a rename keeps its file${failing ? ", also when the note can't be saved" : ""}`, async () => {
  disk = new Map([["Home.md", ""], ["M/Plan.md", "m"], ["Z/Plan.md", "z"]]);
  const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved() {} });
  const vault = new Vault(() => {}, (path) => editors.reload(path));
  await vault.open();
  await editors.load("Home.md");
  const ws = {
    vault, editors, layout: { tabs: () => [{ path: "Home.md" }] }, onMove: () => () => {},
    linkStyle: () => ({ format: "shortest", wikilinks: true }), followMove: async () => { await vault.refreshFiles(); },
  } as unknown as Workspace;
  let done: Promise<number> | undefined;
  fileSettings.renamed = (from, to, before, sources) => { done = updateLinks(ws, from, to, before, sources, ws.linkStyle(), null); };
  const states = (editors as unknown as { states: Map<string, EditorState> }).states;
  const text = () => states.get("Home.md")!.doc.toString();
  const save = vi.mocked(api.writeNote).getMockImplementation()!;
  if (failing) vi.mocked(api.writeNote).mockRejectedValue(new Error("read-only"));

  const pasted = "[[Plan]] [p](Plan.md#Top)", kept = "[[M/Plan]] [p](M/Plan.md#Top)";
  editors.change("Home.md", { changes: { from: 0, insert: pasted }, userEvent: "input.paste" });
  if (failing) await vi.advanceTimersByTimeAsync(5000);
  expect(disk.get("Home.md")).toBe("");
  const renaming = renameFile(ws, "Z", "A");
  await vi.advanceTimersByTimeAsync(0);
  await renaming;
  expect(await done).toBe(2);
  expect(text()).toBe(kept);
  vi.mocked(api.writeNote).mockImplementation(save);
  await vi.advanceTimersByTimeAsync(60_000);
  expect([...disk].sort()).toEqual([["A/Plan.md", "z"], ["Home.md", kept], ["M/Plan.md", "m"]]);
  // The rewrite is a step of its own.
  expect(undo({ state: states.get("Home.md")!, dispatch: (tr) => states.set("Home.md", tr.state) })).toBe(true);
  expect(text()).toBe(pasted);
});
