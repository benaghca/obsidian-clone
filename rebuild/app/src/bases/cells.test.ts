// A Base's cell writes to a note that isn't open (S1208 RY review r24 to r27): each waits its turn behind
// the one before, and edits the text that one left, whether it landed or was queued (a vault switch's
// seal, a rename's hold), but not a queued text a later write has landed over. A queued text stays
// until its successor lands or is queued in its place, so a failed write loses nothing. Reads are bound to the vault
// the edit was accepted in, so a switch that has moved the backend can't hand one vault's note to
// another, and are tried again until that vault is served. Each write is made over the text it was made
// from, so another window's save meanwhile is merged, not overwritten. The backend is a stand-in with
// two vaults, each with its own Pair.md; the queue, its seal, holds, replay and tracking are the real ones.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type DiskVersion } from "../api";
import { NoteEditors } from "../noteEditors";
import { popPathHold, pushPathHold, resetHoldsForTests } from "../holdDrain";
import { sealWrites, unsealWrites } from "../saveSeal";
import { resetBackendRootForTests, setBackendRoot, setPageVault } from "../vaultRoot";
import { authoritativeNote, flushHandoff, pendingNote, queuedNote, resetHandoffForTests, retargetHandoff, writeVaultNote } from "../vaultWrite";
import type { Workspace } from "../workspace";
import { pendingWork } from "../editGate";
import { cellTarget, commitCell, writeCell } from "./cells";

vi.mock("../api", () => ({
  isTauri: false,
  api: { readNote: vi.fn(), writeNote: vi.fn() },
}));

const A = "/vaults/A", B = "/vaults/B";
const PAIR = (body: string) => `---\ndue: 2026-12-02\ndone: false\n---\n${body}\n`;
let disks: Record<string, Map<string, string>>;
// The vault the backend serves, which a switch changes before the page hears of it.
let serving = A;
const stored = new Map<string, string>();
// Each file's version, as a restore's condition names it: it changes with every write.
const versions = new Map<string, number>();
const versionOf = (vault: string, path: string): DiskVersion => ({ mtime_ms: versions.get(`${vault}\0${path}`) ?? 0, size: 0, dev: 0, ino: 0 });
function put(vault: string, path: string, text: string): void {
  disks[vault].set(path, text);
  versions.set(`${vault}\0${path}`, (versions.get(`${vault}\0${path}`) ?? 0) + 1);
}

const ws = { editors: { doc: () => undefined, isLoaded: () => false }, vault: { written: vi.fn() } } as unknown as Workspace;

beforeEach(() => {
  disks = { [A]: new Map([["Pair.md", PAIR("Body of A.")]]), [B]: new Map([["Pair.md", PAIR("Body of B.")]]) };
  serving = A;
  stored.clear();
  versions.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
    key: (index: number) => [...stored.keys()][index] ?? null,
    get length() { return stored.size; },
    clear: () => { stored.clear(); },
  });
  vi.stubGlobal("window", { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, addEventListener() {}, removeEventListener() {} });
  // As the backend: a read for a vault it doesn't serve is refused; a write goes to the vault it serves.
  vi.mocked(api.readNote).mockImplementation(async (path: string, vault?: string) => {
    if (vault !== undefined && vault !== serving) throw new Error("file recovery is for a different vault");
    const text = disks[serving].get(path);
    if (text === undefined) throw new Error(`no note ${path}`);
    return text;
  });
  // A write over a base the note no longer holds is refused with the note's text, and a restore whose
  // file changed is refused, as the backend does.
  vi.mocked(api.writeNote).mockImplementation(async (path: string, content: string, expected?: DiskVersion, _vault?: string, _approved?: string[], base?: string) => {
    const now = disks[serving].get(path);
    if (expected && expected.mtime_ms !== versionOf(serving, path).mtime_ms) throw new Error("note-changed-on-disk: the file changed");
    if (base !== undefined && now !== undefined && now !== base) throw new Error(`note-changed-since-read\n${now}`);
    put(serving, path, content);
  });
  setBackendRoot(A);
  setPageVault(A);
});

afterEach(() => {
  vi.useRealTimers();
  unsealWrites();
  resetHandoffForTests();
  resetHoldsForTests();
  resetBackendRootForTests();
  setPageVault("");
  vi.unstubAllGlobals();
});

/** The next read takes its text now and hands it over only when released. */
function holdNextRead(): () => void {
  let release!: () => void;
  const until = new Promise<void>((resolve) => { release = resolve; });
  const read = vi.mocked(api.readNote).getMockImplementation()!;
  vi.mocked(api.readNote).mockImplementationOnce(async (path: string, vault?: string) => {
    const text = await read(path, vault);
    await until;
    return text;
  });
  return release;
}

test("a switch that moves the backend while a row's two cell writes wait, then rolls back: both edits land in A, on A's body", async () => {
  const release = holdNextRead();
  // The date is left by a click on the row's checkbox: both accepted while A is the vault.
  const date = writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-15");
  const box = writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(1));
  // The switch: writes sealed, then the backend opens B (and the page hears of it).
  sealWrites();
  serving = B;
  setBackendRoot(B);
  release();
  await Promise.all([date, box]);
  // Both are queued for A. The checkbox's turn edited the date's queued text, and read nothing from B.
  expect(vi.mocked(api.readNote).mock.calls).toEqual([["Pair.md", A]]);
  expect(api.writeNote).not.toHaveBeenCalled();
  // A peer refuses; the switch rolls back to A, and the queue is replayed there.
  serving = A;
  setBackendRoot(A);
  unsealWrites();
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe("---\ndue: 2026-12-15\ndone: true\n---\nBody of A.\n");
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
});

test("a cell write whose read starts after the backend moved waits for its vault, then lands there", async () => {
  // The backend serves B before the page hears of it; the write is accepted for A.
  serving = B;
  const box = writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(1));
  setBackendRoot(B);
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Refused for A, and nothing read from or written to B.
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
  // Rolled back: it reads A and writes there.
  serving = A;
  setBackendRoot(A);
  await box;
  expect(disks[A].get("Pair.md")).toBe("---\ndue: 2026-12-02\ndone: true\n---\nBody of A.\n");
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
});

for (const released of ["while the path is held", "after the move"] as const) {
  test(`a rename of the row's note while its two cell writes wait (the date's read released ${released}): both edits in the moved note, the old path not made again`, async () => {
    const release = holdNextRead();
    const date = writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-15");
    const box = writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
    await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(1));
    // The rename, as fileOps does it: hold the path, rename on disk, retarget the queue, release, flush.
    const under = (path: string) => path === "Pair.md";
    pushPathHold(under);
    if (released === "while the path is held") {
      release();
      await Promise.all([date, box]);
      expect(api.writeNote).not.toHaveBeenCalled();
    }
    disks[A].set("Moved.md", disks[A].get("Pair.md")!);
    disks[A].delete("Pair.md");
    retargetHandoff(A, under, (path) => (under(path) ? "Moved.md" : path));
    popPathHold(under);
    expect(await flushHandoff()).toBe(true);
    if (released === "after the move") {
      release();
      await Promise.all([date, box]);
      expect(await flushHandoff()).toBe(true);
    }
    expect(disks[A].get("Moved.md")).toBe("---\ndue: 2026-12-15\ndone: true\n---\nBody of A.\n");
    expect(disks[A].has("Pair.md")).toBe(false);
  });
}

test("a peer unsealed with a cell write still queued, then two cell edits written at once and the flush: the whole note right, another window's body kept", async () => {
  // While the peer is sealed for a switch, the date is queued for A.
  sealWrites();
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-15");
  expect(api.writeNote).not.toHaveBeenCalled();
  // The switch rolls back. The peer is only unsealed (no flush), and another window saves a new body.
  unsealWrites();
  const body = "Body of A, saved by another window.";
  disks[A].set("Pair.md", PAIR(body));
  // The checkbox starts from the queued date, and is merged onto the note as it is now.
  await writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  expect(disks[A].get("Pair.md")).toBe(`---\ndue: 2026-12-15\ndone: true\n---\n${body}\n`);
  // The queued date is retired now the checkbox written from it landed: the next cell starts from the note.
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-20");
  const whole = `---\ndue: 2026-12-20\ndone: true\n---\n${body}\n`;
  expect(disks[A].get("Pair.md")).toBe(whole);
  // The flush has nothing of it to replay: nothing undone, no conflict copy, B untouched.
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe(whole);
  expect([...disks[A].keys()]).toEqual(["Pair.md"]);
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
});

test("a sealed peer's cell read refused while the backend serves B, its own root never changing: retried at a growing pause, not in a tight loop", async () => {
  sealWrites();
  serving = B;
  const box = commitCell(ws, "Pair.md", "done", "checkbox", true, Promise.resolve(), () => {});
  await new Promise((resolve) => setTimeout(resolve, 650));
  // Tried at 0, 100 and 300ms, then 700: no more than three reads, and none of B written.
  const reads = vi.mocked(api.readNote).mock.calls.length;
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(reads).toBeLessThanOrEqual(3);
  expect(pendingWork("save")).toContain("“done” in Pair.md");
  serving = A;
  unsealWrites();
  await box;
  expect(disks[A].get("Pair.md")).toBe("---\ndue: 2026-12-02\ndone: true\n---\nBody of A.\n");
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
  expect(pendingWork()).toEqual([]);
});

test("a sealed peer's refusal that arrives after the rollback, and a cell after it, its own root never changing: both written in A, tracked until then", async () => {
  // The peer is sealed and the starter has opened B; this page still has A as its root, throughout.
  sealWrites();
  serving = B;
  let deliver!: () => void;
  const late = new Promise<void>((resolve) => { deliver = resolve; });
  const read = vi.mocked(api.readNote).getMockImplementation()!;
  // Refused while B is served; the refusal reaches the page only after the backend is back on A.
  vi.mocked(api.readNote).mockImplementationOnce(async (path: string, vault?: string) => {
    try { return await read(path, vault); } finally { await late; }
  });
  const box = commitCell(ws, "Pair.md", "done", "checkbox", true, Promise.resolve(), () => {});
  await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(1));
  const date = commitCell(ws, "Pair.md", "due", "date", "2026-12-15", Promise.resolve(), () => {});
  expect(pendingWork("save")).toEqual(["“done” in Pair.md", "“due” in Pair.md"]);
  // The peer refused the switch: the starter rolls back (the backend serves A again) and thaws the peer.
  serving = A;
  deliver();
  unsealWrites();
  await Promise.all([box, date]);
  expect(disks[A].get("Pair.md")).toBe("---\ndue: 2026-12-15\ndone: true\n---\nBody of A.\n");
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
  // The refused read, its retry, and the date's own read of the note the checkbox wrote.
  expect(vi.mocked(api.readNote).mock.calls).toEqual([["Pair.md", A], ["Pair.md", A], ["Pair.md", A]]);
  expect(pendingWork()).toEqual([]);
});

test("a cell write made from a queued date that fails before writing: the date stays queued, and the flush writes it on the newer body", async () => {
  sealWrites();
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-15");
  unsealWrites();
  const body = "Body of A, saved by another window.";
  put(A, "Pair.md", PAIR(body));
  // The checkbox's write fails once, before any bytes are written; then the disk works again.
  vi.mocked(api.writeNote).mockImplementationOnce(async () => { throw new Error("Input/output error (os error 5)"); });
  await expect(writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true)).rejects.toThrow("Input/output error");
  // The date is still the queued text to start from, with its base.
  expect(pendingNote(A, "Pair.md")).toMatchObject({ text: "---\ndue: 2026-12-15\ndone: false\n---\nBody of A.\n", base: PAIR("Body of A.") });
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe(`---\ndue: 2026-12-15\ndone: false\n---\n${body}\n`);
  expect([...disks[A].keys()]).toEqual(["Pair.md"]);
  expect(pendingNote(A, "Pair.md")).toBeUndefined();
});

test("a cell write made from a queued restore whose file changed since: refused, the restore kept with its condition, the changed file left alone", async () => {
  // A restore queued while the peer was sealed, conditional on the file as it was then.
  const restored = "---\ndue: 2026-11-30\ndone: false\n---\nRestored body.\n";
  sealWrites();
  expect(await writeVaultNote("Pair.md", restored, undefined, undefined, A, versionOf(A, "Pair.md"), A)).toBe("queued");
  unsealWrites();
  const changed = PAIR("Body of A, saved by another window.");
  put(A, "Pair.md", changed);
  await expect(writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true)).rejects.toThrow("note-changed-on-disk");
  expect(disks[A].get("Pair.md")).toBe(changed);
  // The restore is still queued as it was, with its condition: its replay is refused too, and changes nothing.
  expect(queuedNote(A, "Pair.md")).toBe(restored);
  expect(pendingNote(A, "Pair.md")).toMatchObject({ text: restored, expected: { mtime_ms: 0 } });
  expect(await flushHandoff()).toBe(false);
  expect(disks[A].get("Pair.md")).toBe(changed);
  expect(queuedNote(A, "Pair.md")).toBe(restored);
});

test("the note opened after a cell write from a queued date landed: the editor shows the note as written, and a cell changed through it is saved", async () => {
  sealWrites();
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-15");
  unsealWrites();
  const body = "Body of A, saved by another window.";
  put(A, "Pair.md", PAIR(body));
  await writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  const landed = `---\ndue: 2026-12-15\ndone: true\n---\n${body}\n`;
  expect(disks[A].get("Pair.md")).toBe(landed);
  expect(authoritativeNote(A, "Pair.md")).toBeUndefined();
  // Opened before any flush: the whole document is the note on disk, not the queued date-only text.
  vi.useFakeTimers(); // the editor's own save timer: the flush below saves
  const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved: vi.fn() });
  await editors.load("Pair.md");
  expect(editors.doc("Pair.md")?.toString()).toBe(landed);
  // The table, refreshed, unchecks the box: through the editor, then saved.
  const open = { editors, vault: { written: vi.fn() } } as unknown as Workspace;
  await writeCell(open, cellTarget("Pair.md"), "done", "checkbox", false);
  expect(editors.doc("Pair.md")?.toString()).toBe(`---\ndue: 2026-12-15\ndone: false\n---\n${body}\n`);
  expect(await editors.flush()).toBe(true);
  vi.useRealTimers();
  expect(disks[A].get("Pair.md")).toBe(`---\ndue: 2026-12-15\ndone: false\n---\n${body}\n`);
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe(`---\ndue: 2026-12-15\ndone: false\n---\n${body}\n`);
});
