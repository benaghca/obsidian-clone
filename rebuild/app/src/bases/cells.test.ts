// A Base's cell writes to a note that isn't open (S1208 RY review r24 to r26): each waits its turn behind
// the one before, and edits the text that one left, whether it landed or was queued (a vault switch's
// seal, a rename's hold), but not a queued text a later write has passed. Reads are bound to the vault
// the edit was accepted in, so a switch that has moved the backend can't hand one vault's note to
// another, and are tried again until that vault is served. Each write is made over the text it was made
// from, so another window's save meanwhile is merged, not overwritten. The backend is a stand-in with
// two vaults, each with its own Pair.md; the queue, its seal, holds, replay and tracking are the real ones.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { popPathHold, pushPathHold, resetHoldsForTests } from "../holdDrain";
import { sealWrites, unsealWrites } from "../saveSeal";
import { resetBackendRootForTests, setBackendRoot, setPageVault } from "../vaultRoot";
import { flushHandoff, resetHandoffForTests, retargetHandoff } from "../vaultWrite";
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

const ws = { editors: { doc: () => undefined, isLoaded: () => false }, vault: { written: vi.fn() } } as unknown as Workspace;

beforeEach(() => {
  disks = { [A]: new Map([["Pair.md", PAIR("Body of A.")]]), [B]: new Map([["Pair.md", PAIR("Body of B.")]]) };
  serving = A;
  stored.clear();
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
  // A write over a base the note no longer holds is refused with the note's text, as the backend does.
  vi.mocked(api.writeNote).mockImplementation(async (path: string, content: string, _expected?: unknown, _vault?: string, _approved?: string[], base?: string) => {
    const now = disks[serving].get(path);
    if (base !== undefined && now !== undefined && now !== base) throw new Error(`note-changed-since-read\n${now}`);
    disks[serving].set(path, content);
  });
  setBackendRoot(A);
  setPageVault(A);
});

afterEach(() => {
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
  // The queued date is passed now: the next cell starts from the note, not from it.
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-20");
  const whole = `---\ndue: 2026-12-20\ndone: true\n---\n${body}\n`;
  expect(disks[A].get("Pair.md")).toBe(whole);
  // The flush skips the passed record: nothing undone, no conflict copy, B untouched.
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
