// A Base's cell writes to a note that isn't open (S1208 RY review r24, r25): each waits its turn behind
// the one before, and edits the text that one left, whether it landed or was queued (a vault switch's
// seal, a rename's hold). Reads are bound to the vault the edit was accepted in, so a switch that has
// moved the backend can't hand one vault's note to another. The backend is a stand-in with two vaults,
// each with its own Pair.md; the queue, its seal, holds and replay are the real ones.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { popPathHold, pushPathHold, resetHoldsForTests } from "../holdDrain";
import { sealWrites, unsealWrites } from "../saveSeal";
import { resetBackendRootForTests, setBackendRoot, setPageVault } from "../vaultRoot";
import { flushHandoff, resetHandoffForTests, retargetHandoff } from "../vaultWrite";
import type { Workspace } from "../workspace";
import { cellTarget, writeCell } from "./cells";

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
  vi.mocked(api.writeNote).mockImplementation(async (path: string, content: string) => { disks[serving].set(path, content); });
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
