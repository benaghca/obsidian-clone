// S1208 TI review r1: a rename made outside Grove takes the open note with it whatever happens to the file list read
// that shows it, and through several renames in one batch. The vault, its batching and the editors are the real ones;
// the disk is a map, and an editor save of a file that is not there makes it, as the backend does.
import { undo } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type FileEntry } from "./api";
import * as fileOps from "./fileOps";
import { resetHoldsForTests } from "./holdDrain";
import { NoteEditors } from "./noteEditors";
import { notice } from "./shell/notice";
import { Vault } from "./vault";
import { resetBackendRootForTests } from "./vaultRoot";
import { resetHandoffForTests } from "./vaultWrite";
import type { Workspace } from "./workspace";

vi.mock("./shell/notice", () => ({ notice: vi.fn() }));
vi.mock("./api", () => ({
  isTauri: false,
  api: { readNote: vi.fn(), writeNote: vi.fn(), listFiles: vi.fn(), linkIndex: vi.fn(), lastVault: vi.fn(), onVaultChanged: vi.fn() },
}));

let disk: Map<string, string>;
let emit: (change: { kind: "create" | "modify" | "remove" | "rename"; paths: string[] }) => void;
/** Set: file list reads wait here, each with the disk as it was when it started. */
let reads: (() => void)[] | null;

const listed = (): FileEntry[] => {
  const folders = new Set([...disk.keys()].filter((path) => path.includes("/")).map((path) => path.replace(/\/[^/]*$/, "")));
  return [...folders, ...disk.keys()].sort().map((path) => ({ path, name: path, is_dir: folders.has(path), mtime_ms: 1, ctime_ms: 1, size: 0 }));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  disk = new Map();
  reads = null;
  vi.mocked(api.readNote).mockImplementation(async (path) => {
    if (!disk.has(path)) throw new Error(`not found: ${path}`);
    return disk.get(path)!;
  });
  vi.mocked(api.writeNote).mockImplementation(async (path, text) => { disk.set(path, text); });
  vi.mocked(api.listFiles).mockImplementation(() => {
    const files = listed();
    return reads ? new Promise((resolve) => reads!.push(() => resolve(files))) : Promise.resolve(files);
  });
  vi.mocked(api.linkIndex).mockResolvedValue({ outgoing: {} });
  vi.mocked(api.lastVault).mockResolvedValue(null);
  vi.mocked(api.onVaultChanged).mockImplementation((handler) => { emit = handler; return Promise.resolve(() => {}); });
});

afterEach(() => {
  resetHandoffForTests();
  resetHoldsForTests();
  resetBackendRootForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The vault with `path` open in a tab, wired as main.ts wires it. */
async function opened(path: string, files: Record<string, string>) {
  for (const [at, text] of Object.entries(files)) disk.set(at, text);
  const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved() {} });
  const vault = new Vault(() => {}, (at) => editors.reload(at));
  await vault.open();
  await editors.load(path);
  const tab = { path }, tabs = [tab];
  const followMove = vi.fn(async (swap: (at: string) => string) => { for (const t of tabs) t.path = swap(t.path); });
  const ws = { vault, editors, layout: { tabs: () => tabs }, followMove } as unknown as Workspace;
  if (fileOps.holdOutside) vault.onDiskChange((kind, paths) => fileOps.holdOutside(ws, kind, paths));
  vault.onOutside((...changes) => fileOps.followOutside(ws, ...changes));
  const states = (editors as unknown as { states: Map<string, EditorState> }).states;
  const uses = (tab: { path: string }) => ({
    tab,
    type: (insert: string) => editors.change(tab.path, { changes: { from: states.get(tab.path)!.doc.length, insert }, userEvent: "input.type" }),
    undoLast: () => undo({ state: states.get(tab.path)!, dispatch: (tr) => states.set(tab.path, tr.state) }),
    text: () => states.get(tab.path)?.doc.toString(),
  });
  /** Another note in a tab of its own. */
  const also = async (path: string) => {
    await editors.load(path);
    const tab = { path };
    tabs.push(tab);
    return uses(tab);
  };
  const move = (from: string, to: string) => {
    disk.set(to, disk.get(from)!);
    disk.delete(from);
    emit({ kind: "rename", paths: [from, to] });
  };
  return { vault, editors, move, also, ...uses(tab) };
}

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

test("several renames of one note in a batch are followed to its last name, with its typing and undo", async () => {
  const { tab, type, undoLast, move, text } = await opened("A.md", { "A.md": "one", "Other.md": "x" });
  type(" two");
  move("A.md", "B.md");
  move("B.md", "C.md");
  await settle(1000);
  expect(tab.path).toBe("C.md");
  expect(text()).toBe("one two");
  expect([...disk]).toEqual([["Other.md", "x"], ["C.md", "one two"]]);
  expect(undoLast()).toBe(true);
  expect(text()).toBe("one");
  type(" three");
  await settle(1000);
  expect([...disk]).toEqual([["Other.md", "x"], ["C.md", "one three"]]);
  expect(notice).not.toHaveBeenCalled();
});

test("a note renamed in a folder that is renamed as well is followed, whichever came first", async () => {
  for (const pairs of [[["Box", "Crate"], ["Crate/A.md", "Crate/B.md"]], [["Box/A.md", "Box/B.md"], ["Box", "Crate"]]]) {
    const { tab } = await opened("Box/A.md", { "Box/A.md": "one" });
    disk = new Map([["Crate/B.md", "one"]]);
    for (const paths of pairs) emit({ kind: "rename", paths });
    await settle(1000);
    expect(tab.path).toBe("Crate/B.md");
    disk = new Map();
  }
});

test("a safe save by another program is not a rename, with or without a second step", async () => {
  const { tab, type } = await opened("A.md", { "A.md": "one" });
  disk.set("A.md~", "one");
  disk.set("A.md", "one, saved");
  emit({ kind: "rename", paths: ["A.md", "A.md~"] });
  emit({ kind: "rename", paths: [".A.md.tmp", "A.md"] });
  await settle(1000);
  expect(tab.path).toBe("A.md");
  type("!");
  await settle(1000);
  expect(disk.get("A.md")).toBe("one, saved!");
});

test("a rename waits for the list that shows it when its own read is given up for a newer one", async () => {
  const { vault, tab, type, move, text } = await opened("A.md", { "A.md": "one" });
  reads = [];
  type(" two");
  move("A.md", "C.md");
  await settle(100); // the batch reads the list
  expect(reads).toHaveLength(1);
  const newer = vault.refreshFiles(); // and something else asks for it too
  reads[0]();
  await settle(1000); // the first reply is dropped; the autosave's time comes and goes
  expect(tab.path).toBe("A.md");
  expect([...disk.keys()]).toEqual(["C.md"]);
  type(" three");
  await settle(1000);
  expect([...disk]).toEqual([["C.md", "one"]]);
  reads[1]();
  await newer;
  reads = null;
  await settle(1000);
  expect(tab.path).toBe("C.md");
  expect(text()).toBe("one two three");
  expect([...disk]).toEqual([["C.md", "one two three"]]);
});

test("a rename waits for the read that follows an edit of the list made here", async () => {
  const { vault, tab, type, move } = await opened("A.md", { "A.md": "one" });
  reads = [];
  move("A.md", "C.md");
  await settle(100);
  disk.set("New.md", "");
  vault.adoptAdded({ path: "New.md", name: "New", is_dir: false, mtime_ms: 1, ctime_ms: 1, size: 0 });
  type(" two");
  reads[0](); // it began before the edit, so it is dropped and the list is read again
  await settle(1000);
  expect(reads).toHaveLength(2);
  expect(disk.has("A.md")).toBe(false);
  reads[1]();
  await settle(1000);
  expect(tab.path).toBe("C.md");
  expect(disk.get("C.md")).toBe("one two");
  expect(disk.has("A.md")).toBe(false);
});

test("a slow list read does not let the autosave write the old name, and one that never comes does not stop saving", async () => {
  const { tab, type, move } = await opened("A.md", { "A.md": "one" });
  reads = [];
  type(" two");
  move("A.md", "C.md");
  await settle(3000);
  expect([...disk]).toEqual([["C.md", "one"]]);
  await settle(20_000);
  expect(tab.path).toBe("A.md");
  expect(disk.get("A.md")).toBe("one two");
});

/** List reads that wait as well, but show the disk as it is when they end. */
function lateReads() {
  const waiting: (() => void)[] = [];
  vi.mocked(api.listFiles).mockImplementation(() => new Promise((resolve) => waiting.push(() => resolve(listed()))));
  return waiting;
}

test("a second rename that comes while the list is read for the first is followed too (S1208 TI review r2)", async () => {
  for (const inTime of [true, false]) {
    const { tab, type, undoLast, move, text } = await opened("A.md", { "A.md": "one" });
    const waiting = lateReads();
    type(" two");
    move("A.md", "B.md");
    await settle(100);
    expect(waiting).toHaveLength(1);
    // Its event comes before the reply, or after it.
    if (inTime) move("B.md", "C.md");
    else {
      disk.set("C.md", disk.get("B.md")!);
      disk.delete("B.md");
    }
    waiting.shift()!(); // the disk has only C.md
    await settle(50);
    if (!inTime) emit({ kind: "rename", paths: ["B.md", "C.md"] });
    await settle(3000);
    expect(tab.path).toBe("A.md");
    expect([...disk]).toEqual([["C.md", "one"]]); // the autosave's time came and went
    waiting.shift()!();
    await settle(3000);
    expect(tab.path).toBe("C.md");
    expect(text()).toBe("one two");
    expect([...disk]).toEqual([["C.md", "one two"]]);
    expect(undoLast()).toBe(true);
    expect(text()).toBe("one");
    expect(notice).not.toHaveBeenCalled();
    disk = new Map();
    vi.mocked(api.listFiles).mockImplementation(async () => listed());
  }
});

test("a new file under a name the note only passed through does not get its typing (S1208 TI review r3)", async () => {
  for (const [a, b, c, pairs] of [
    ["A.md", "B.md", "C.md", [["A.md", "B.md"], ["B.md", "C.md"]]],
    // The same with folders, and with a note in a folder.
    ["Box/A.md", "Crate/A.md", "Chest/A.md", [["Box", "Crate"], ["Crate", "Chest"]]],
    ["Box/A.md", "Crate/A.md", "Crate/C.md", [["Box", "Crate"], ["Crate/A.md", "Crate/C.md"]]],
  ] as const) {
    const { tab, type, undoLast, text } = await opened(a, { [a]: "one" });
    const waiting = lateReads();
    type(" two");
    disk = new Map([[b, "one"]]);
    emit({ kind: "rename", paths: [...pairs[0]] });
    await settle(100);
    expect(waiting).toHaveLength(1);
    // Moved on, and a new note of the same text is where it was, before the list is read.
    disk = new Map([[b, "one"], [c, "one"]]);
    emit({ kind: "rename", paths: [...pairs[1]] });
    emit({ kind: "create", paths: [b] });
    waiting.shift()!();
    await settle(3000);
    expect(tab.path).toBe(a);
    expect([...disk]).toEqual([[b, "one"], [c, "one"]]); // nothing is saved meanwhile
    waiting.shift()!();
    await settle(3000);
    expect(tab.path).toBe(c);
    expect(text()).toBe("one two");
    expect([...disk]).toEqual([[b, "one"], [c, "one two"]]);
    expect(undoLast()).toBe(true);
    expect(text()).toBe("one");
    type(" three");
    await settle(3000);
    expect([...disk]).toEqual([[b, "one"], [c, "one three"]]);
    expect(notice).not.toHaveBeenCalled();
    disk = new Map();
    vi.mocked(api.listFiles).mockImplementation(async () => listed());
  }
});

type Change = Parameters<typeof emit>[0];
const renamed = (from: string, to: string): Change => ({ kind: "rename", paths: [from, to] });
const replaced: [what: string, a: string, b: string, first: Change, then: Change[]][] = [
  ["deleted and made again", "A.md", "B.md", renamed("A.md", "B.md"), [{ kind: "remove", paths: ["B.md"] }, { kind: "create", paths: ["B.md"] }]],
  ["replaced by another file", "A.md", "B.md", renamed("A.md", "B.md"), [renamed("D.md", "B.md")]],
  // The same with the folder it is in.
  ["its folder deleted and made again", "Box/A.md", "Crate/A.md", renamed("Box", "Crate"), [{ kind: "remove", paths: ["Crate"] }, { kind: "create", paths: ["Crate", "Crate/A.md"] }]],
  ["its folder replaced by another", "Box/A.md", "Crate/A.md", renamed("Box", "Crate"), [renamed("Other", "Crate")]],
  ["replaced in its renamed folder", "Box/A.md", "Crate/A.md", renamed("Box", "Crate"), [renamed("D.md", "Crate/A.md")]],
];
test.each(replaced)("a file put where a renamed note just went does not get its typing (S1208 TI review r4): %s", async (_, a, b, first, then) => {
  const ends: unknown[] = [];
  for (const split of [false, true]) {
    const what = split ? "two batches" : "one batch";
    const { tab, type, undoLast, text } = await opened(a, { [a]: "one" });
    const waiting = lateReads();
    type(" two");
    disk = new Map([[b, "one"]]); // the replacement has the same text, so no conflict would stop a save
    emit(first);
    if (split) await settle(100);
    for (const change of then) emit(change);
    if (!split) await settle(100);
    expect(waiting, what).toHaveLength(1);
    waiting.shift()!();
    await settle(100);
    expect(tab.path, what).toBe(a);
    expect(disk.get(b), what).toBe("one");
    if (split) {
      // Which file is there is not settled yet: nothing is saved.
      await settle(3000);
      expect([...disk], what).toEqual([[b, "one"]]);
      waiting.shift()!();
    }
    await settle(3000);
    expect(tab.path, what).toBe(a);
    expect(text(), what).toBe("one two");
    expect([...disk], what).toEqual([[b, "one"], [a, "one two"]]);
    expect(undoLast(), what).toBe(true);
    expect(text(), what).toBe("one");
    type(" three");
    await settle(3000);
    expect([...disk], what).toEqual([[b, "one"], [a, "one three"]]);
    ends.push([tab.path, text(), [...disk], vi.mocked(notice).mock.calls.length]);
    disk = new Map();
    vi.mocked(notice).mockClear();
    vi.mocked(api.listFiles).mockImplementation(async () => listed());
  }
  expect(ends[1]).toEqual(ends[0]);
});

test.each([[true], [false]])("a note renamed in a folder that is renamed next goes on in the new folder, in one batch or two (S1208 TI review r5), another in its place: %s", async (another) => {
  const ends: unknown[] = [];
  for (const split of [false, true]) {
    const what = split ? "two batches" : "one batch";
    const { tab, type, undoLast, text } = await opened("Box/A.md", { "Box/A.md": "one" });
    const waiting = lateReads();
    const other: [string, string][] = another ? [["Crate/A.md", "one"]] : [];
    type(" two");
    disk = new Map([...other, ["Crate/B.md", "one"]]);
    emit(renamed("Box/A.md", "Box/B.md"));
    if (split) await settle(100);
    if (another) emit({ kind: "create", paths: ["Box/A.md"] });
    emit(renamed("Box", "Crate"));
    if (!split) await settle(100);
    expect(waiting, what).toHaveLength(1);
    waiting.shift()!();
    if (split) {
      await settle(3000);
      expect(tab.path, what).toBe("Box/A.md");
      expect([...disk], what).toEqual([...other, ["Crate/B.md", "one"]]); // nothing is saved meanwhile
      waiting.shift()!();
    }
    await settle(3000);
    expect(tab.path, what).toBe("Crate/B.md");
    expect(text(), what).toBe("one two");
    expect([...disk], what).toEqual([...other, ["Crate/B.md", "one two"]]);
    expect(undoLast(), what).toBe(true);
    expect(text(), what).toBe("one");
    type(" three");
    await settle(3000);
    expect([...disk], what).toEqual([...other, ["Crate/B.md", "one three"]]);
    ends.push([tab.path, text(), [...disk], vi.mocked(notice).mock.calls.length]);
    disk = new Map();
    vi.mocked(notice).mockClear();
    vi.mocked(api.listFiles).mockImplementation(async () => listed());
  }
  expect(ends[1]).toEqual(ends[0]);
});

/** Found by trying every order of two and three changes: what happens, the files there then, and where the tab and typing go. */
const orders: [what: string, a: string, changes: Change[], there: string[], end: string][] = [
  ["deleted and made again under its own name, then renamed", "A.md", [{ kind: "remove", paths: ["A.md"] }, { kind: "create", paths: ["A.md"] }, renamed("A.md", "B.md")], ["B.md"], "B.md"],
  ["replaced under its own name, then renamed", "A.md", [renamed("D.md", "A.md"), renamed("A.md", "B.md")], ["B.md"], "B.md"],
  ["the same, and the other file's name in use again", "A.md", [renamed("D.md", "A.md"), renamed("A.md", "B.md"), { kind: "create", paths: ["D.md"] }], ["B.md", "D.md"], "B.md"],
  ["its folder renamed, and the folder's old name in use again", "Box/A.md", [renamed("Box", "Crate"), { kind: "create", paths: ["Box/B.md"] }], ["Box/B.md", "Crate/A.md"], "Crate/A.md"],
  ["renamed, and another file from the old name put in its place", "A.md", [renamed("A.md", "B.md"), { kind: "create", paths: ["A.md"] }, renamed("A.md", "B.md")], ["B.md"], "A.md"],
  ["replaced in its renamed folder, which is renamed again", "Box/A.md", [renamed("Box", "Crate"), renamed("D.md", "Crate/A.md"), renamed("Crate", "Chest")], ["Chest/A.md"], "Box/A.md"],
];
test.each(orders)("an open note goes the same way however its changes are split into batches (S1208 TI review r5): %s", async (_, a, changes, there, end) => {
  for (let first = changes.length; first > 0; first--) {
    const what = `${first} in the first batch`;
    const { tab, type, undoLast, text } = await opened(a, { [a]: "one" });
    const waiting = lateReads();
    type(" two");
    disk = new Map(there.map((path) => [path, "one"]));
    for (const { kind, paths } of changes.slice(0, first)) emit({ kind, paths: [...paths] });
    await settle(100);
    for (const { kind, paths } of changes.slice(first)) emit({ kind, paths: [...paths] });
    waiting.shift()!();
    await settle(100);
    waiting.shift()?.();
    await settle(3000);
    expect(tab.path, what).toBe(end);
    expect(Object.fromEntries(disk), what).toEqual({ ...Object.fromEntries(there.map((path) => [path, "one"])), [end]: "one two" });
    expect(undoLast(), what).toBe(true);
    expect(text(), what).toBe("one");
    disk = new Map();
    vi.mocked(api.listFiles).mockImplementation(async () => listed());
  }
});

test.each([["A.md", "D.md"], ["D.md", "A.md"]])("two open notes renamed one over the other, then on, both keep their typing and undo (S1208 TI review r6): %s first", async (one, two) => {
  for (const split of [false, true]) {
    const what = split ? "two batches" : "one batch";
    const first = await opened(one, { "A.md": "same", "D.md": "same" }), second = await first.also(two);
    const [a, d] = one === "A.md" ? [first, second] : [second, first];
    const waiting = lateReads();
    a.type(" from A");
    d.type(" from D");
    disk = new Map([["B.md", "same"]]);
    emit(renamed("D.md", "A.md"));
    if (split) await settle(100);
    emit(renamed("A.md", "B.md"));
    await settle(100);
    waiting.shift()!();
    await settle(100);
    waiting.shift()?.();
    await settle(3000);
    // B is what was D. The file that was A is gone, so its text is saved there again.
    expect([a.tab.path, d.tab.path], what).toEqual(["A.md", "B.md"]);
    expect(Object.fromEntries(disk), what).toEqual({ "A.md": "same from A", "B.md": "same from D" });
    expect(a.undoLast(), what).toBe(true);
    expect([a.text(), d.text()], what).toEqual(["same", "same from D"]);
    expect(d.undoLast(), what).toBe(true);
    expect(d.text(), what).toBe("same");
    a.type("!");
    d.type("?");
    await settle(3000);
    expect(Object.fromEntries(disk), what).toEqual({ "A.md": "same!", "B.md": "same?" });
    disk = new Map();
    vi.mocked(api.listFiles).mockImplementation(async () => listed());
  }
});

/** Found the same way, with D.md open and edited as well: where each ends, one batch or two. */
const pairs: [what: string, changes: Change[], there: string[], a: string, d: string][] = [
  ["one put over the other, and a new file under its old name renamed", [renamed("A.md", "D.md"), { kind: "create", paths: ["A.md"] }, renamed("A.md", "B.md")], ["B.md", "D.md"], "A.md", "D.md"],
  ["the other put over the first and renamed, and its old name in use again", [renamed("D.md", "A.md"), renamed("A.md", "B.md"), { kind: "create", paths: ["D.md"] }], ["B.md", "D.md"], "A.md", "D.md"],
];
test.each(pairs)("of two open notes, neither takes a file that is not its own (S1208 TI review r6): %s", async (_, changes, there, a, d) => {
  for (let first = changes.length; first > 0; first--) {
    const what = `${first} in the first batch`;
    const one = await opened("A.md", { "A.md": "same", "D.md": "same" }), two = await one.also("D.md");
    const waiting = lateReads();
    one.type(" from A");
    two.type(" from D");
    disk = new Map(there.map((path) => [path, "same"]));
    for (const { kind, paths } of changes.slice(0, first)) emit({ kind, paths: [...paths] });
    await settle(100);
    for (const { kind, paths } of changes.slice(first)) emit({ kind, paths: [...paths] });
    waiting.shift()!();
    await settle(100);
    waiting.shift()?.();
    await settle(3000);
    expect([one.tab.path, two.tab.path], what).toEqual([a, d]);
    expect(Object.fromEntries(disk), what).toEqual({ ...Object.fromEntries(there.map((path) => [path, "same"])), [a]: "same from A", [d]: "same from D" });
    disk = new Map();
    vi.mocked(api.listFiles).mockImplementation(async () => listed());
  }
});

test("a note renamed in a folder whose rename was followed already goes on from there (S1208 TI review r2)", async () => {
  const { tab, type } = await opened("Box/A.md", { "Box/A.md": "one", "Box/Other.md": "x" });
  type(" two");
  disk = new Map([["Crate/B.md", "one"], ["Crate/Other.md", "x"]]);
  emit({ kind: "rename", paths: ["Box", "Crate"] });
  await settle(3000);
  emit({ kind: "rename", paths: ["Crate/A.md", "Crate/B.md"] });
  await settle(3000);
  expect(tab.path).toBe("Crate/B.md");
  expect([...disk]).toEqual([["Crate/B.md", "one two"], ["Crate/Other.md", "x"]]);
});

test("a note that is back under its old name and renamed again is followed from there (S1208 TI review r2)", async () => {
  const { tab, type, move } = await opened("A.md", { "A.md": "one" });
  move("A.md", "B.md");
  disk.delete("B.md");
  await settle(1000);
  disk.set("A.md", "one");
  move("A.md", "D.md");
  await settle(1000);
  expect(tab.path).toBe("D.md");
  type(" two");
  await settle(1000);
  expect([...disk]).toEqual([["D.md", "one two"]]);
});

test("a renamed note that is nowhere is told as deleted: at once when that is known, else after a while (S1208 TI review r2)", async () => {
  const { tab, type, move } = await opened("A.md", { "A.md": "one" });
  move("A.md", "B.md");
  disk.delete("B.md");
  await settle(3000);
  expect(notice).not.toHaveBeenCalled();
  emit({ kind: "remove", paths: ["B.md"] });
  await settle(100);
  expect(notice).toHaveBeenCalledTimes(1);
  type(" two"); // typing saves it again, at once
  await settle(3000);
  expect([...disk]).toEqual([["A.md", "one two"]]);
  move("A.md", "B.md");
  disk.delete("B.md");
  await settle(20_000);
  expect(notice).toHaveBeenCalledTimes(2);
  type("!");
  await settle(3000);
  expect(tab.path).toBe("A.md");
  expect([...disk]).toEqual([["A.md", "one two!"]]);
});

test("text changed elsewhere after a rename is taken once the rename is followed late", async () => {
  const { vault, tab, move, text } = await opened("A.md", { "A.md": "one" });
  reads = [];
  move("A.md", "C.md");
  disk.set("C.md", "one, edited");
  await settle(100);
  const newer = vault.refreshFiles();
  reads[0]();
  await settle(100);
  reads[1]();
  await newer;
  await settle(100);
  expect(tab.path).toBe("C.md");
  expect(text()).toBe("one, edited");
});
