// A Base's cell writes to a note that isn't open (S1208 RY review r24 to r28): each waits its turn behind
// the one before, and edits the text that one left, whether it landed or was queued (a vault switch's
// seal, a rename's hold). A change made from a queued text takes its place in the queue, and the queue's
// own replay sends it; a replay already out is waited for. Whenever the note's state changed before a
// change is committed, the cell's value is set again on what is there now. Reads are bound to the vault
// the edit was accepted in, so a switch that has moved the backend can't hand one vault's note to
// another, and are tried again until that vault is served. Each write is made over the text it was made
// from, so another window's save meanwhile is merged, not overwritten. The backend is a stand-in with
// two vaults, each with its own Pair.md; the queue, its seal, holds, replay and tracking are the real ones.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type DiskVersion } from "../api";
import { NoteEditors } from "../noteEditors";
import { popPathHold, pushPathHold, resetHoldsForTests } from "../holdDrain";
import { sealWrites, unsealWrites } from "../saveSeal";
import { bumpPathGen, resetBackendRootForTests, setBackendRoot, setPageVault } from "../vaultRoot";
import { authoritativeNote, discardHandoff, flushHandoff, handoffPending, pendingNote, preserveAccepted, queuedNote, resetHandoffForTests, retargetHandoff, setConflictCopier, commitObsidianLane, obsidianDurable, obsidianPending, stageObsidianEdits, writeVaultNote } from "../vaultWrite";
import type { Workspace } from "../workspace";
import { failedSaves, pendingWork, resetEditGateForTests, retryFailedSaves } from "../editGate";
import { commitVaultSwitch, createVaultCoordinator, localSaveBus, type SaveBarrier, type VaultSwitchDeps } from "../vaultSwitch";
import { landingCount } from "../shell/propertyIndex";
import { cellTarget, commitCell, writeCell } from "./cells";

vi.mock("../api", () => ({
  isTauri: false,
  api: { readNote: vi.fn(), writeNote: vi.fn(), readConfigVersioned: vi.fn(), writeConfig: vi.fn(), confirmConfig: vi.fn() },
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

const ws = { editors: { doc: () => undefined, isLoaded: () => false, wrote: async () => {} }, vault: { written: vi.fn() } } as unknown as Workspace;
/** A date cell as its row was read: at landing count `at`, now unless given. */
const shows = (day: string, at = landingCount()) => () => ({ state: JSON.stringify(["date", day]), at });
// Storage that refuses every change, as a full or locked store does.
let readOnly = false;
/**
 * The other ways storage fails (S1208 RY review r33): the page can't have it at all (its getter
 * throws, as a blocked origin's does), every read throws, every removal throws, or the read-back
 * right after a write throws while the write itself took (`readBack` counts those still to fail).
 * One read or listing among many (review r34): `readAt`, the read of `key` after `skip` more, once;
 * `removeAt`, the next removal of that key, once (review r35);
 * `denied`, the page's access to storage itself after that many more, once (-1: none) (review r36);
 * `nothing`, a refused access gives undefined instead of throwing (review r37);
 * `listAt`, the listing after that many more, stopping past its first key, once (-1: none).
 */
const fault = { unavailable: false, denied: -1, nothing: false, reads: false, removes: false, readBack: 0, readOf: "", readAt: { key: "", skip: 0 }, listAt: -1, removeAt: "" };
const noFault = () => ({ unavailable: false, denied: -1, nothing: false, reads: false, removes: false, readBack: 0, readOf: "", readAt: { key: "", skip: 0 }, listAt: -1, removeAt: "" });
let justSet: string | null = null;

beforeEach(() => {
  disks = { [A]: new Map([["Pair.md", PAIR("Body of A.")]]), [B]: new Map([["Pair.md", PAIR("Body of B.")]]) };
  serving = A;
  stored.clear();
  versions.clear();
  readOnly = false;
  Object.assign(fault, noFault());
  justSet = null;
  const disk = {
    getItem: (key: string) => {
      if (fault.reads || (fault.readOf !== "" && key === fault.readOf)) throw new Error("SecurityError: the operation is insecure");
      if (fault.readBack > 0 && key === justSet) {
        fault.readBack--;
        if (!fault.readBack) justSet = null;
        throw new Error("SecurityError: the operation is insecure");
      }
      if (fault.readAt.key !== "" && key === fault.readAt.key && fault.readAt.skip-- === 0) {
        fault.readAt = { key: "", skip: 0 };
        throw new Error("SecurityError: the operation is insecure");
      }
      return stored.get(key) ?? null;
    },
    setItem: (key: string, value: string) => { if (readOnly) throw new Error("QuotaExceededError"); stored.set(key, value); justSet = key; },
    removeItem: (key: string) => {
      if (readOnly || fault.removes) throw new Error("SecurityError");
      if (fault.removeAt !== "" && key === fault.removeAt) {
        fault.removeAt = "";
        throw new Error("SecurityError");
      }
      stored.delete(key);
    },
    key: (index: number) => {
      if (index === 0 && fault.listAt > 0) fault.listAt--;
      else if (index === 1 && fault.listAt === 0) {
        fault.listAt = -1;
        throw new Error("SecurityError: the operation is insecure");
      }
      return [...stored.keys()][index] ?? null;
    },
    get length() { return stored.size; },
    clear: () => { stored.clear(); },
  };
  // A getter, so the page can be refused storage itself (fault.unavailable).
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => {
      if (fault.unavailable || (fault.denied >= 0 && fault.denied-- === 0)) {
        if (fault.nothing) return undefined;
        throw new Error("SecurityError: access to localStorage is denied");
      }
      return disk;
    },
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
  setConflictCopier(null);
  unsealWrites();
  resetHandoffForTests();
  resetHoldsForTests();
  resetBackendRootForTests();
  resetEditGateForTests();
  setPageVault("");
  vi.unstubAllGlobals();
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

/** The next write waits until released; then it is made, or fails with the error given. */
function holdNextWrite(): (fail?: Error) => void {
  let open!: (fail?: Error) => void;
  const gate = new Promise<Error | undefined>((resolve) => { open = resolve; });
  const write = vi.mocked(api.writeNote).getMockImplementation()!;
  vi.mocked(api.writeNote).mockImplementationOnce(async (...args: Parameters<typeof api.writeNote>) => {
    const fail = await gate;
    if (fail) throw fail;
    return write(...args);
  });
  return (fail) => open(fail);
}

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

/** The date queued for A while the peer was sealed for a switch; the switch rolled back and only unsealed it. */
async function queuedDate(date = "2026-12-15"): Promise<void> {
  sealWrites();
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", date);
  unsealWrites();
}
const IO = () => new Error("Input/output error (os error 5)");
const NOTE = (due: string, done: boolean, body: string) => `---\ndue: ${due}\ndone: ${done}\n---\n${body}\n`;

test("a cell change made from a queued date whose replay fails once: both stay queued in one record, and the next flush writes both on the newer body", async () => {
  await queuedDate();
  const body = "Body of A, saved by another window.";
  put(A, "Pair.md", PAIR(body));
  vi.mocked(api.writeNote).mockImplementationOnce(async () => { throw IO(); });
  // Queued in the date's place, its own flush failing: accepted, nothing lost.
  await writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  expect(disks[A].get("Pair.md")).toBe(PAIR(body));
  expect(pendingNote(A, "Pair.md")).toMatchObject({ text: NOTE("2026-12-15", true, "Body of A."), base: PAIR("Body of A.") });
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe(NOTE("2026-12-15", true, body));
  expect([...disks[A].keys()]).toEqual(["Pair.md"]);
  expect(queuedNote(A, "Pair.md")).toBeUndefined();
});

test("a cell change made from a queued restore whose file changed since: queued in its place with its condition, never forced over the changed file", async () => {
  const restored = "---\ndue: 2026-11-30\ndone: false\n---\nRestored body.\n";
  sealWrites();
  expect(await writeVaultNote("Pair.md", restored, undefined, undefined, A, versionOf(A, "Pair.md"), A)).toBe("queued");
  unsealWrites();
  const changed = PAIR("Body of A, saved by another window.");
  put(A, "Pair.md", changed);
  await writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  expect(disks[A].get("Pair.md")).toBe(changed);
  expect(pendingNote(A, "Pair.md")).toMatchObject({ text: "---\ndue: 2026-11-30\ndone: true\n---\nRestored body.\n", expected: { mtime_ms: 0 } });
  expect(await flushHandoff()).toBe(false);
  expect(disks[A].get("Pair.md")).toBe(changed);
  expect(queuedNote(A, "Pair.md")).toBe("---\ndue: 2026-11-30\ndone: true\n---\nRestored body.\n");
});

test("the note opened after a cell change from a queued date landed: the editor shows the note as written, and a cell changed through it is saved", async () => {
  await queuedDate();
  const body = "Body of A, saved by another window.";
  put(A, "Pair.md", PAIR(body));
  await writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  const landed = NOTE("2026-12-15", true, body);
  expect(disks[A].get("Pair.md")).toBe(landed);
  expect(authoritativeNote(A, "Pair.md")).toBeUndefined();
  vi.useFakeTimers(); // the editor's own save timer: the flush below saves
  const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved: vi.fn() });
  await editors.load("Pair.md");
  expect(editors.doc("Pair.md")?.toString()).toBe(landed);
  const open = { editors, vault: { written: vi.fn() } } as unknown as Workspace;
  await writeCell(open, cellTarget("Pair.md"), "done", "checkbox", false);
  expect(await editors.flush()).toBe(true);
  vi.useRealTimers();
  expect(disks[A].get("Pair.md")).toBe(NOTE("2026-12-15", false, body));
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe(NOTE("2026-12-15", false, body));
});

for (const outcome of ["lands", "fails late"] as const) {
  test(`the date set back to the 2nd while a replay of the queued 15th is out, which ${outcome}: the change waits for it and is made on what it left; the 2nd stays`, async () => {
    await queuedDate();
    const release = holdNextWrite();
    // A retry's flush: the 15th is out.
    const flush = flushHandoff();
    await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
    const back = writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-02");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.writeNote).toHaveBeenCalledTimes(1);
    release(outcome === "lands" ? undefined : IO());
    expect(await flush).toBe(outcome === "lands");
    await back;
    expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
    expect(queuedNote(A, "Pair.md")).toBeUndefined();
    expect(await flushHandoff()).toBe(true);
    expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
  });
}

test("the date set back to the 2nd first, its write held, and a flush meanwhile: the 15th is never sent; a late failure leaves the 2nd to the next flush", async () => {
  await queuedDate();
  const release = holdNextWrite();
  const back = writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-02");
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
  // The change took the 15th's place in the queue: what is out is the 2nd.
  expect(vi.mocked(api.writeNote).mock.calls[0][1]).toBe(PAIR("Body of A."));
  expect(await flushHandoff()).toBe(true);
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  release(IO());
  await back;
  expect(queuedNote(A, "Pair.md")).toBe(PAIR("Body of A."));
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
  expect(vi.mocked(api.writeNote).mock.calls.some((call) => call[1].includes("2026-12-15"))).toBe(false);
});

test("a change that lands while storage refuses to drop the record: pending until storage works, then retired; after a reload nothing of it replays, and an unrelated record still does", async () => {
  await queuedDate();
  // Storage fails just as the change lands: its record can't be dropped.
  const write = vi.mocked(api.writeNote).getMockImplementation()!;
  let otherFails = false;
  vi.mocked(api.writeNote).mockImplementation(async (...args: Parameters<typeof api.writeNote>) => {
    if (args[0] === "Other.md" && otherFails) throw IO();
    await write(...args);
    if (args[0] === "Pair.md") readOnly = true;
  });
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-02");
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
  expect(queuedNote(A, "Pair.md")).toBeUndefined();
  expect(handoffPending(A)).toBe(true);
  const pairRecords = () => [...stored.values()].filter((raw) => raw.includes('"path":"Pair.md"') && raw.includes('"text"'));
  expect(pairRecords()).toHaveLength(1);
  // Storage works again. An unrelated save is queued under a seal, and its replay fails for now.
  readOnly = false;
  vi.mocked(api.writeNote).mockImplementation(async (...args: Parameters<typeof api.writeNote>) => {
    if (args[0] === "Other.md" && otherFails) throw IO();
    await write(...args);
  });
  put(A, "Other.md", "Other.\n");
  sealWrites();
  expect(await writeVaultNote("Other.md", "Other, typed.\n", undefined, undefined, A, undefined, undefined, undefined, "Other.\n")).toBe("queued");
  unsealWrites();
  otherFails = true;
  expect(await flushHandoff()).toBe(false);
  expect(pairRecords()).toHaveLength(0);
  // A reload: a new page reads the stored queue.
  // @ts-expect-error Vite query instance: a new page reading the stored queue
  const next = (await import("../vaultWrite.ts?window=r28-reload")) as typeof import("../vaultWrite");
  expect(next.queuedNote(A, "Pair.md")).toBeUndefined();
  expect(next.queuedNote(A, "Other.md")).toBe("Other, typed.\n");
  otherFails = false;
  expect(await next.flushHandoff()).toBe(true);
  expect(disks[A].get("Other.md")).toBe("Other, typed.\n");
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
});

test("a recovered date record from a higher clock, its startup replay failed, then the checkbox while writes are sealed: queued above it, and the flush writes both", async () => {
  // Another page's clock had run to 20 when it queued the date.
  for (let i = 0; i < 20; i++) bumpPathGen("Pair.md");
  await queuedDate();
  // This page's clock starts again at zero, the record still held.
  resetBackendRootForTests();
  setBackendRoot(A);
  setPageVault(A);
  vi.mocked(api.writeNote).mockImplementationOnce(async () => { throw IO(); });
  expect(await flushHandoff()).toBe(false);
  expect(queuedNote(A, "Pair.md")).toBe(NOTE("2026-12-15", false, "Body of A."));
  sealWrites();
  await writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  expect(queuedNote(A, "Pair.md")).toBe(NOTE("2026-12-15", true, "Body of A."));
  unsealWrites();
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe(NOTE("2026-12-15", true, "Body of A."));
});

test("a direct cell write refused because another window changed the note, while a newer snapshot is queued under a seal: the change is made on that snapshot, its body edit kept", async () => {
  const release = holdNextWrite();
  const box = writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
  put(A, "Pair.md", PAIR("Body changed by another window."));
  sealWrites();
  const snapshot = PAIR("Body changed, then edited here.");
  expect(await writeVaultNote("Pair.md", snapshot, undefined, undefined, A, undefined, undefined, undefined, PAIR("Body changed by another window."))).toBe("queued");
  release();
  await box;
  expect(pendingNote(A, "Pair.md")).toMatchObject({ text: NOTE("2026-12-02", true, "Body changed, then edited here."), base: PAIR("Body changed by another window.") });
  unsealWrites();
  expect(await flushHandoff()).toBe(true);
  expect(disks[A].get("Pair.md")).toBe(NOTE("2026-12-02", true, "Body changed, then edited here."));
});

for (const outcome of ["lands", "fails"] as const) {
  test(`a direct cell write that ${outcome} while a newer record is queued: that record is left as it was`, async () => {
    const release = holdNextWrite();
    const box = writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
    await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
    sealWrites();
    const snapshot = PAIR("Body of A, edited here.");
    expect(await writeVaultNote("Pair.md", snapshot, undefined, undefined, A, undefined, undefined, undefined, PAIR("Body of A."))).toBe("queued");
    release(outcome === "fails" ? IO() : undefined);
    if (outcome === "fails") await expect(box).rejects.toThrow("Input/output error");
    else await box;
    expect(queuedNote(A, "Pair.md")).toBe(snapshot);
    expect(disks[A].get("Pair.md")).toBe(outcome === "lands" ? NOTE("2026-12-02", true, "Body of A.") : PAIR("Body of A."));
    unsealWrites();
    expect(await flushHandoff()).toBe(true);
    expect(disks[A].get("Pair.md")).toBe(outcome === "lands" ? NOTE("2026-12-02", true, "Body of A, edited here.") : snapshot);
  });
}

for (const order of ["the editor loads while the change's write is out", "the editor's read is taken before the change lands and handed over after"] as const) {
  test(`the note opened in this window while a cell change from a queued date is written (${order}): the editor ends with the note as written, and a cell changed through it is saved`, async () => {
    await queuedDate();
    const body = "Body of A, saved by another window.";
    put(A, "Pair.md", PAIR(body));
    const landed = NOTE("2026-12-15", true, body);
    vi.useFakeTimers(); // the editor's own save timer: the flush below saves
    const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved: vi.fn() });
    const open = { editors, vault: { written: vi.fn() } } as unknown as Workspace;
    const writes = vi.mocked(api.writeNote).mock.calls.length, reads = vi.mocked(api.readNote).mock.calls.length;
    if (order === "the editor loads while the change's write is out") {
      const release = holdNextWrite();
      const box = writeCell(open, cellTarget("Pair.md"), "done", "checkbox", true);
      await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(writes + 1));
      await editors.load("Pair.md");
      release();
      await box;
    } else {
      const release = holdNextRead();
      const loading = editors.load("Pair.md");
      await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(reads + 1));
      await writeCell(open, cellTarget("Pair.md"), "done", "checkbox", true);
      expect(disks[A].get("Pair.md")).toBe(landed);
      release();
      await loading;
    }
    await vi.waitFor(() => expect(editors.doc("Pair.md")?.toString()).toBe(landed));
    // The table, refreshed, unchecks the box: through the editor, then saved.
    await writeCell(open, cellTarget("Pair.md"), "done", "checkbox", false);
    expect(await editors.flush()).toBe(true);
    vi.useRealTimers();
    expect(disks[A].get("Pair.md")).toBe(NOTE("2026-12-15", false, body));
  });
}

test("the date set back to the 2nd while storage already refuses every change, the 15th stored under the same key: owed until storage works, then retired; after a reload the 15th never replays, an unrelated record does", async () => {
  await queuedDate();
  const fifteenth = () => [...stored.values()].filter((raw) => raw.includes('"path":"Pair.md"') && raw.includes("2026-12-15"));
  expect(fifteenth()).toHaveLength(1);
  // Storage refuses before the change: its own record can't be stored, nor the 15th's dropped.
  readOnly = true;
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-02");
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
  expect(queuedNote(A, "Pair.md")).toBeUndefined();
  expect(fifteenth()).toHaveLength(1);
  // Nothing else is queued: what is pending is the 15th's retirement.
  expect(handoffPending(A)).toBe(true);
  // Storage works again. An unrelated save is queued under a seal, and its replay fails for now.
  readOnly = false;
  const write = vi.mocked(api.writeNote).getMockImplementation()!;
  let otherFails = true;
  vi.mocked(api.writeNote).mockImplementation(async (...args: Parameters<typeof api.writeNote>) => {
    if (args[0] === "Other.md" && otherFails) throw IO();
    return write(...args);
  });
  put(A, "Other.md", "Other.\n");
  sealWrites();
  expect(await writeVaultNote("Other.md", "Other, typed.\n", undefined, undefined, A, undefined, undefined, undefined, "Other.\n")).toBe("queued");
  unsealWrites();
  expect(await flushHandoff()).toBe(false);
  expect(fifteenth()).toHaveLength(0);
  // @ts-expect-error Vite query instance: a new page reading the stored queue
  const next = (await import("../vaultWrite.ts?window=r29-reload")) as typeof import("../vaultWrite");
  expect(next.queuedNote(A, "Pair.md")).toBeUndefined();
  expect(next.queuedNote(A, "Other.md")).toBe("Other, typed.\n");
  otherFails = false;
  expect(await next.flushHandoff()).toBe(true);
  expect(disks[A].get("Other.md")).toBe("Other, typed.\n");
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
});

for (const [how, fail, load] of [
  // @ts-expect-error Vite query instance: a new page reading the stored queue
  ["refuses every change", () => { readOnly = true; }, () => import("../vaultWrite.ts?window=int1-changes")],
  // @ts-expect-error Vite query instance: a new page reading the stored queue
  ["throws on every read", () => { fault.reads = true; }, () => import("../vaultWrite.ts?window=int1-reads")],
] as const) {
  test(`a queued 15th passed by a newer save of the 2nd, flushed while storage ${how}: pending until storage works, then retired; it is never sent, and a restart leaves the 2nd`, async () => {
    await queuedDate();
    const fifteenth = () => [...stored.values()].filter((raw) => raw.includes('"path":"Pair.md"') && raw.includes("2026-12-15"));
    // The newer save lands before the flush, which then skips the 15th's record.
    expect(await writeVaultNote("Pair.md", PAIR("Body of A."), undefined, undefined, A)).toBe("sent");
    expect(fifteenth()).toHaveLength(1);
    fail();
    expect(await flushHandoff()).toBe(false);
    expect(handoffPending(A)).toBe(true);
    expect(fifteenth()).toHaveLength(1);
    readOnly = false;
    Object.assign(fault, noFault());
    expect(await flushHandoff()).toBe(true);
    expect(handoffPending(A)).toBe(false);
    expect(fifteenth()).toHaveLength(0);
    const next = (await load()) as typeof import("../vaultWrite");
    expect(await next.flushHandoff()).toBe(true);
    expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
    expect(vi.mocked(api.writeNote).mock.calls.filter(([, text]) => text.includes("2026-12-15"))).toEqual([]);
    next.resetHandoffForTests();
  });
}

test("a date cell of a column `due` in a note that has `Due`: that property is changed, its spelling kept, none added", async () => {
  put(A, "Pair.md", PAIR("Body of A.").replace("due:", "Due:"));
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-15");
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A.").replace("due: 2026-12-02", "Due: 2026-12-15"));
});

/** The 15th committed in Pair's date cell, its next read or write failing. `shown`: the 2nd, as the cell shows it. */
const DUE = "“due” in Pair.md";
async function failedDate(how: "read" | "write", value = "2026-12-15"): Promise<void> {
  vi.mocked(how === "read" ? api.readNote : api.writeNote).mockRejectedValueOnce(new Error("Input/output error (os error 5)"));
  await expect(commitCell(ws, "Pair.md", "due", "date", value, Promise.resolve(), () => {}, shows("2026-12-02"))).rejects.toThrow("os error 5");
  expect(pendingWork()).toEqual([]);
  expect(failedSaves()).toEqual([DUE]);
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A."));
}
const FIFTEENTH = PAIR("Body of A.").replace("2026-12-02", "2026-12-15");

for (const how of ["read", "write"] as const) {
  test(`a cell edit whose note's ${how} fails is kept as a failed save, still kept when it fails again, and saved once it can be`, async () => {
    await failedDate(how);
    vi.mocked(how === "read" ? api.readNote : api.writeNote).mockRejectedValueOnce(new Error("Input/output error (os error 5)"));
    await retryFailedSaves();
    expect(failedSaves()).toEqual([DUE]);
    await retryFailedSaves();
    expect(failedSaves()).toEqual([]);
    expect(disks[A].get("Pair.md")).toBe(FIFTEENTH);
  });

  test(`a cell edit whose note's ${how} failed, the property changed since: a vault switch keeps the change and goes on only once the edit is given up`, async () => {
    await failedDate(how);
    const theirs = PAIR("Body of A.").replace("2026-12-02", "2026-12-20");
    put(A, "Pair.md", theirs);
    // Trying again finds the conflict. With no one to ask, the switch is refused and says so.
    const alone = switcher();
    await expect(alone.change()).resolves.toBe(false);
    expect(alone.warn.mock.calls.map(([message]) => message)).toEqual([`Could not open vault: ${CONFLICT}`]);
    // Asked: staying keeps the edit, and says nothing more.
    const stay = switcher(false);
    await expect(stay.change()).resolves.toBe(false);
    expect(stay.discard).toHaveBeenCalledWith([CONFLICT]);
    expect(stay.warn).not.toHaveBeenCalled();
    for (const { open, reload } of [alone, stay]) {
      expect(open).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    }
    // Given up for a switch the backend then refuses: still kept, and asked about again by the next one.
    const refused = switcher(true);
    refused.open.mockRejectedValueOnce(new Error("not a folder"));
    await expect(refused.change()).resolves.toBe(false);
    expect(failedSaves()).toEqual([DUE]);
    await expect(refused.change()).resolves.toBe(true);
    expect(refused.discard).toHaveBeenCalledTimes(2);
    expect(refused.reload).toHaveBeenCalledTimes(1);
    expect(disks[A].get("Pair.md")).toBe(theirs);
  });
}

const CONFLICT = "“due” in Pair.md was changed elsewhere meanwhile: yours wasn't saved over it";
/** A switch to B started in this window. `answer`: to the question about failed saves; none to ask without it. */
function switcher(answer?: boolean, more: Partial<VaultSwitchDeps> = {}) {
  const open = vi.fn(async (path: string) => { serving = path; return { path, name: "" }; });
  const reload = vi.fn(), warn = vi.fn(), discard = vi.fn(async (_problems: string[]) => !!answer);
  const deps: VaultSwitchDeps = { flushNotes: async () => true, dirty: () => false, vault: () => A, open, reload, warn, ...(answer === undefined ? {} : { discard }), ...more };
  return { open, reload, warn, discard, change: () => commitVaultSwitch(B, false, deps, { bus: localSaveBus(), others: [], self: "main" }) };
}

/** The 15th left in Pair's date cell, as leaving its field does. */
const leaveCell = () => { void commitCell(ws, "Pair.md", "due", "date", "2026-12-15", Promise.resolve(), () => {}, shows("2026-12-02")).catch(() => {}); };
/**
 * This window as the peer of a switch to B started in another one. Its date cell is `focused` with the 15th
 * typed: leaving the field, for the flush or as the gate shuts, starts the write. The starter's side has no
 * work of its own here (both share this page's modules), so its checks see the peer's too.
 */
async function peerSwitch(focused: boolean, during: Partial<Record<"open" | "confirmed", () => void>> = {}) {
  const cell = { focused, frozen: 0 };
  const leave = () => { if (cell.focused) { cell.focused = false; leaveCell(); } };
  const bus = localSaveBus(), reload = vi.fn(), warn = vi.fn(), starterReload = vi.fn(), starterWarn = vi.fn();
  const peer = createVaultCoordinator({ seal: sealWrites, unseal: unsealWrites, sealed: () => false });
  const deps: SaveBarrier = {
    flushNotes: async () => true, dirty: () => false, reload, warn, finishDates: leave,
    freeze: () => { leave(); cell.frozen++; return () => { cell.frozen--; }; },
  };
  await peer.install(deps, { bus, self: "note-1" });
  // After the peer's last acknowledgement has gone out: just before the starter's RELOAD reaches it.
  const starterBus = { listen: bus.listen, emit: async (event: string, payload?: unknown) => { if (event === "grove-save-reload") during.confirmed?.(); await bus.emit(event, payload); } };
  const starter = createVaultCoordinator({ seal() {}, unseal() {}, sealed: () => false });
  const open = vi.fn(async (path: string) => { serving = path; if (path === B) during.open?.(); return { path, name: "" }; });
  const change = () => starter.commit(B, false, { flushNotes: async () => true, dirty: () => false, vault: () => A, open, reload: starterReload, warn: starterWarn }, { bus: starterBus, others: ["note-1"], self: "main" });
  return { cell, open, reload, warn, starterReload, starterWarn, change };
}

test("a switch started in another window: a focused date is saved before this one agrees, or, its note's read failing, holds the switch", async () => {
  const at = await peerSwitch(true);
  vi.mocked(api.readNote).mockRejectedValue(new Error("Input/output error (os error 5)"));
  await expect(at.change()).resolves.toBe(false);
  expect(at.starterWarn.mock.calls[0]?.[0]).toBe("Could not switch vaults: in another window, “due” in Pair.md could not be saved. Set it again there, or close that window to discard it");
  expect(at.open).not.toHaveBeenCalled();
  expect(at.reload).not.toHaveBeenCalled();
  expect(failedSaves()).toEqual([DUE]);
  vi.mocked(api.readNote).mockImplementation(async (path: string) => disks[serving].get(path)!);
  await expect(at.change()).resolves.toBe(true);
  expect(at.reload).toHaveBeenCalledTimes(1);
  expect(disks[A].get("Pair.md")).toBe(FIFTEENTH);
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
});

test("a switch started in another window, which saved the 20th while the 15th was typed here over the 2nd: refused, the conflict named, the 20th kept", async () => {
  const at = await peerSwitch(true);
  const theirs = PAIR("Body of A.").replace("2026-12-02", "2026-12-20");
  put(A, "Pair.md", theirs);
  await expect(at.change()).resolves.toBe(false);
  expect(at.starterWarn.mock.calls[0]?.[0]).toBe(`Could not switch vaults: in another window, ${CONFLICT}. Set it again there, or close that window to discard it`);
  expect(at.open).not.toHaveBeenCalled();
  expect(at.reload).not.toHaveBeenCalled();
  expect(at.starterReload).not.toHaveBeenCalled();
  expect(failedSaves()).toEqual([DUE]);
  expect(disks[A].get("Pair.md")).toBe(theirs);
  // Set again over the 20th, as the cell now shows it: saved, and the switch goes.
  await commitCell(ws, "Pair.md", "due", "date", "2026-12-15", Promise.resolve(), () => {}, shows("2026-12-20"));
  await expect(at.change()).resolves.toBe(true);
  expect(disks[A].get("Pair.md")).toBe(FIFTEENTH);
});

test("a cell edit over a change made elsewhere before its first read: refused, unless that change is the same value", async () => {
  const over = (value: string) => commitCell(ws, "Pair.md", "due", "date", value, Promise.resolve(), () => {}, shows("2026-12-02"));
  const theirs = PAIR("Body of A.").replace("2026-12-02", "2026-12-20");
  put(A, "Pair.md", theirs);
  vi.mocked(ws.vault.written).mockClear();
  await expect(over("2026-12-15")).rejects.toThrow(CONFLICT);
  expect(disks[A].get("Pair.md")).toBe(theirs);
  // The table is told to read the note again.
  expect(ws.vault.written).toHaveBeenCalledWith("Pair.md");
  await over("2026-12-20");
  expect(failedSaves()).toEqual([]);
  expect(disks[A].get("Pair.md")).toBe(theirs);
});

test("a cell that still shows the value from before this window's own writes, queued or on disk, is edited over them; not over another's", async () => {
  // The row stays as it was read before any of the writes, unless `at` says later.
  const before = landingCount();
  const over = (value: string, shown: string, at = before) => commitCell(ws, "Pair.md", "due", "date", value, Promise.resolve(), () => {}, shows(shown, at));
  const day = (value: string) => PAIR("Body of A.").replace("2026-12-02", value);
  sealWrites();
  await over("2026-12-15", "2026-12-02");
  await over("2026-12-16", "2026-12-02");
  expect(queuedNote(A, "Pair.md")).toBe(day("2026-12-16"));
  unsealWrites();
  await flushHandoff();
  await over("2026-12-17", "2026-12-02");
  expect(disks[A].get("Pair.md")).toBe(day("2026-12-17"));
  put(A, "Pair.md", day("2026-12-20"));
  await expect(over("2026-12-18", "2026-12-02")).rejects.toThrow(CONFLICT);
  await expect(over("2026-12-18", "2026-12-17", landingCount())).rejects.toThrow(CONFLICT);
  expect(disks[A].get("Pair.md")).toBe(day("2026-12-20"));
});

test("a switch started in another window, after this one wrote the 20th itself, the 2nd was put back and read again, 15 typed over it and the 20th saved elsewhere once more: refused, the conflict named, the 20th kept", async () => {
  const theirs = PAIR("Body of A.").replace("2026-12-02", "2026-12-20"), older = landingCount();
  const over = (value: string, at: number) => commitCell(ws, "Pair.md", "due", "date", value, Promise.resolve(), () => {}, shows("2026-12-02", at));
  await over("2026-12-20", older);
  expect(disks[A].get("Pair.md")).toBe(theirs);
  put(A, "Pair.md", PAIR("Body of A."));
  // A fresh row, read now: it shows the 2nd put back, not the one this window wrote over.
  const at = await peerSwitch(true);
  put(A, "Pair.md", theirs);
  await expect(at.change()).resolves.toBe(false);
  expect(at.starterWarn.mock.calls[0]?.[0]).toBe(`Could not switch vaults: in another window, ${CONFLICT}. Set it again there, or close that window to discard it`);
  expect(at.open).not.toHaveBeenCalled();
  expect(at.reload).not.toHaveBeenCalled();
  expect(at.starterReload).not.toHaveBeenCalled();
  expect(failedSaves()).toEqual([DUE]);
  expect(disks[A].get("Pair.md")).toBe(theirs);
});

test("the same once this window's write was queued before it landed: a row read after the landing isn't excused by it, one read before is", async () => {
  const day = (value: string) => PAIR("Body of A.").replace("2026-12-02", value), older = landingCount();
  const over = (value: string, at: number) => commitCell(ws, "Pair.md", "due", "date", value, Promise.resolve(), () => {}, shows("2026-12-02", at));
  sealWrites();
  await over("2026-12-20", older);
  unsealWrites();
  await flushHandoff();
  expect(disks[A].get("Pair.md")).toBe(day("2026-12-20"));
  const fresh = landingCount();
  put(A, "Pair.md", PAIR("Body of A."));
  put(A, "Pair.md", day("2026-12-20"));
  await expect(over("2026-12-15", fresh)).rejects.toThrow(CONFLICT);
  expect(disks[A].get("Pair.md")).toBe(day("2026-12-20"));
  await over("2026-12-15", older);
  expect(disks[A].get("Pair.md")).toBe(FIFTEENTH);
});

test("a cell asked for the value another writer had already saved: that value isn't this window's own, so a row still showing the older one doesn't write over it", async () => {
  const theirs = PAIR("Body of A.").replace("2026-12-02", "2026-12-20"), older = landingCount();
  const over = (value: string) => commitCell(ws, "Pair.md", "due", "date", value, Promise.resolve(), () => {}, shows("2026-12-02", older));
  put(A, "Pair.md", theirs);
  await over("2026-12-20");
  await expect(over("2026-12-15")).rejects.toThrow(CONFLICT);
  expect(disks[A].get("Pair.md")).toBe(theirs);
});

test("a date typed in another window while the new vault opens puts the old one back and is saved there", async () => {
  const at = await peerSwitch(false, { open: () => { at.cell.focused = true; } });
  await expect(at.change()).resolves.toBe(false);
  expect(at.open).toHaveBeenLastCalledWith(A, false);
  expect(at.reload).not.toHaveBeenCalled();
  expect(at.starterReload).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(disks[A].get("Pair.md")).toBe(FIFTEENTH));
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
  expect(at.cell.frozen).toBe(0);
});

test("a cell's write started after a window's last acknowledgement keeps that window's page, and says so", async () => {
  const at = await peerSwitch(false, { confirmed: leaveCell });
  // The starter shares the page here, so the late write keeps its page as well.
  await expect(at.change()).resolves.toBe(false);
  expect(at.reload).not.toHaveBeenCalled();
  expect(at.starterReload).not.toHaveBeenCalled();
  expect(at.warn.mock.calls[0]?.[0]).toContain("“due” in Pair.md could not be saved before the vault changed");
  expect(at.cell.frozen).toBe(0);
  expect(pendingWork()).toEqual([DUE]);
  // The edit is still this page's: with its vault served again, it is written there, not to the new one.
  serving = A;
  setBackendRoot(A);
  unsealWrites();
  await vi.waitFor(() => expect(disks[A].get("Pair.md")).toBe(FIFTEENTH));
  expect(disks[B].get("Pair.md")).toBe(PAIR("Body of B."));
});

test("the window that starts a switch: a date typed while the new vault opens puts the old one back and is saved there", async () => {
  let typed = false, frozen = 0;
  const at = switcher(undefined, { freeze: () => { if (typed) { typed = false; leaveCell(); } frozen++; return () => { frozen--; }; } });
  at.open.mockImplementationOnce(async (path: string) => { serving = path; typed = true; return { path, name: "" }; });
  await expect(at.change()).resolves.toBe(false);
  expect(at.open).toHaveBeenLastCalledWith(A, false);
  expect(at.reload).not.toHaveBeenCalled();
  expect(frozen).toBe(0);
  await vi.waitFor(() => expect(disks[A].get("Pair.md")).toBe(FIFTEENTH));
  // With nothing typed it goes, and the gate stays shut until the page is gone.
  await expect(at.change()).resolves.toBe(true);
  expect(at.reload).toHaveBeenCalledTimes(1);
  expect(frozen).toBe(1);
});

test("a failed cell edit ends with a newer edit of the cell, whether that one lands or fails", async () => {
  await failedDate("read");
  await failedDate("write", "2026-12-16");
  await retryFailedSaves();
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A.").replace("2026-12-02", "2026-12-16"));
  put(A, "Pair.md", PAIR("Body of A."));
  await failedDate("read");
  await commitCell(ws, "Pair.md", "due", "date", "2026-12-17", Promise.resolve(), () => {});
  expect(failedSaves()).toEqual([]);
  await retryFailedSaves();
  expect(disks[A].get("Pair.md")).toBe(PAIR("Body of A.").replace("2026-12-02", "2026-12-17"));
});

test("a failed cell edit follows its note's move, and ends when the note is deleted", async () => {
  await failedDate("write");
  put(A, "Moved.md", disks[A].get("Pair.md")!);
  disks[A].delete("Pair.md");
  retargetHandoff(A, (path) => path === "Pair.md", () => "Moved.md");
  expect(failedSaves()).toEqual(["“due” in Moved.md"]);
  await retryFailedSaves();
  expect(disks[A].get("Moved.md")).toBe(FIFTEENTH);
  put(A, "Pair.md", PAIR("Body of A."));
  await failedDate("read");
  discardHandoff(A, (path) => path === "Pair.md");
  expect(failedSaves()).toEqual([]);
});

for (const late of ["the read's text", "the read failing", "the write failing"] as const) {
  test(`a failed cell edit tried again while its note is deleted, ${late} coming after: nothing is written, the note stays gone and no failure is kept`, async () => {
    await failedDate("read");
    vi.mocked(api.readNote).mockClear();
    vi.mocked(api.writeNote).mockClear();
    const text = disks[A].get("Pair.md")!, call = late === "the write failing" ? api.writeNote : api.readNote;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked<(...args: never[]) => Promise<unknown>>(call).mockImplementationOnce(async () => {
      await held;
      if (late !== "the read's text") throw new Error("Input/output error (os error 5)");
      return text;
    });
    const retry = retryFailedSaves();
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    const under = (path: string) => path === "Pair.md";
    pushPathHold(under);
    disks[A].delete("Pair.md");
    discardHandoff(A, under);
    popPathHold(under);
    expect(failedSaves()).toEqual([]);
    release();
    await retry;
    await flushHandoff();
    expect(disks[A].has("Pair.md")).toBe(false);
    expect(api.writeNote).toHaveBeenCalledTimes(late === "the write failing" ? 1 : 0);
    expect(queuedNote(A, "Pair.md")).toBeUndefined();
    expect(failedSaves()).toEqual([]);
    // Nothing is left to try again, and a new note at the name takes a cell's edit as usual.
    await retryFailedSaves();
    expect(disks[A].has("Pair.md")).toBe(false);
    put(A, "Pair.md", PAIR("Body of A."));
    await commitCell(ws, "Pair.md", "due", "date", "2026-12-15", Promise.resolve(), () => {}, shows("2026-12-02"));
    expect(disks[A].get("Pair.md")).toBe(FIFTEENTH);
  });
}

for (const name of ["note.due", "Note.Due"]) {
  test(`a cell write to the property \`note.due\` of a note with \`${name}\`, with \`due\` beside it and without: that one is changed, never \`due\`, none added`, async () => {
    for (const other of ["due: 2026-12-20\n", ""]) {
      const text = (day: string) => `---\n${name}: 2026-12-${day}\n${other}---\nBody of A.\n`;
      put(A, "Pair.md", text("02"));
      await writeCell(ws, cellTarget("Pair.md"), "note.due", "date", "2026-12-15");
      expect(disks[A].get("Pair.md")).toBe(text("15"));
    }
  });
}

test("another window adds `Due` between the read and the write of a `due` cell whose note had neither: the conflict is reported, theirs kept", async () => {
  put(A, "Pair.md", "---\ndone: false\n---\nBody of A.\n");
  const release = holdNextRead();
  const cell = writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-15");
  await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(1));
  const theirs = "---\ndone: false\nDue: 2026-12-20\n---\nBody of A.\n";
  put(A, "Pair.md", theirs);
  release();
  await expect(cell).rejects.toThrow("was changed elsewhere meanwhile");
  expect(disks[A].get("Pair.md")).toBe(theirs);
  expect(queuedNote(A, "Pair.md")).toBeUndefined();
});

for (const kind of ["a date", "a list"] as const) {
  test(`another window saves the same property (${kind}) between a cell's read and its write: the conflict is reported, the other value kept`, async () => {
    const path = kind === "a date" ? "Pair.md" : "List.md";
    if (kind === "a list") put(A, "List.md", "---\nitems:\n  - a\n---\nBody.\n");
    const release = holdNextRead();
    const cell = kind === "a date"
      ? writeCell(ws, cellTarget(path), "due", "date", "2026-12-15")
      : writeCell(ws, cellTarget(path), "items", "list", ["a", "c"]);
    await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(1));
    const theirs = kind === "a date" ? PAIR("Body of A.").replace("2026-12-02", "2026-12-20") : "---\nitems:\n  - a\n  - b\n---\nBody.\n";
    put(A, path, theirs);
    release();
    await expect(cell).rejects.toThrow("was changed elsewhere meanwhile");
    expect(disks[A].get(path)).toBe(theirs);
    expect(queuedNote(A, path)).toBeUndefined();
  });
}

test("another window changes another property between a cell's read and its write: the cell's value is set again on it, both kept", async () => {
  const release = holdNextRead();
  const date = writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-15");
  await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(1));
  put(A, "Pair.md", NOTE("2026-12-02", true, "Body of A."));
  release();
  await date;
  expect(disks[A].get("Pair.md")).toBe(NOTE("2026-12-15", true, "Body of A."));
});

for (const typing of ["", " typed"] as const) {
  test(`a direct checkbox write lands while the note is open in this window${typing ? ", with typing in it meanwhile" : ""}: the editor takes it, and an uncheck made at once is saved`, async () => {
    vi.useFakeTimers(); // the editor's own save timer: the flush below saves
    const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved: vi.fn() });
    const open = { editors, vault: { written: vi.fn() } } as unknown as Workspace;
    // No queued date: the checkbox reads the note and writes it directly. The write is held.
    const release = holdNextWrite();
    const box = writeCell(open, cellTarget("Pair.md"), "done", "checkbox", true);
    await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
    // The note opens meanwhile, unchecked as on disk then; perhaps typed in.
    await editors.load("Pair.md");
    expect(editors.doc("Pair.md")?.toString()).toBe(PAIR("Body of A."));
    if (typing) editors.change("Pair.md", { changes: { from: PAIR("Body of A.").length - 1, insert: typing }, userEvent: "input.type" });
    const reads = vi.mocked(api.readNote).mock.calls.length;
    // The write lands, and the table unchecks the box at once, before anything else runs.
    release();
    const uncheck = writeCell(open, cellTarget("Pair.md"), "done", "checkbox", false);
    await box;
    await uncheck;
    // The editor took the written note without reading it, typing kept; the uncheck was made on it.
    expect(vi.mocked(api.readNote).mock.calls.length).toBe(reads);
    expect(editors.doc("Pair.md")?.toString()).toBe(NOTE("2026-12-02", false, `Body of A.${typing}`));
    expect(await editors.flush()).toBe(true);
    vi.useRealTimers();
    expect(disks[A].get("Pair.md")).toBe(NOTE("2026-12-02", false, `Body of A.${typing}`));
  });
}

for (const op of ["moved, the copy released after the rename", "moved, the copy released before the rename (the path held)", "deleted"] as const) {
  test(`a queued cell change's replay waiting on its conflict copy while the note is ${op}: the old name is never written again`, async () => {
    await queuedDate();
    // Another window set the same date line: the replay's merge conflicts, and keeps that version as a copy.
    const theirs = PAIR("Body of A.").replace("2026-12-02", "2026-12-20");
    put(A, "Pair.md", theirs);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setConflictCopier(async (_path, text) => {
      await gate;
      put(A, "Pair (conflicted copy).md", text);
      return "Pair (conflicted copy).md";
    });
    const flush = flushHandoff();
    await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
    // The move or delete, as fileOps does it: hold, change on disk, retarget or discard, release.
    const under = (path: string) => path === "Pair.md";
    pushPathHold(under);
    if (op === "moved, the copy released before the rename (the path held)") {
      // Merged while the path is held: queued again, merged, not written.
      release();
      expect(await flush).toBe(false);
      expect(pendingNote(A, "Pair.md")).toMatchObject({ text: NOTE("2026-12-15", false, "Body of A."), base: theirs });
    }
    if (op === "deleted") {
      disks[A].delete("Pair.md");
      discardHandoff(A, under);
    } else {
      disks[A].set("Moved.md", disks[A].get("Pair.md")!);
      disks[A].delete("Pair.md");
      retargetHandoff(A, under, (path) => (under(path) ? "Moved.md" : path));
    }
    popPathHold(under);
    if (op === "moved, the copy released before the rename (the path held)") expect(await flushHandoff()).toBe(true);
    else {
      release();
      expect(await flush).toBe(true);
    }
    expect(disks[A].has("Pair.md")).toBe(false);
    if (op === "deleted") {
      expect(disks[A].has("Moved.md")).toBe(false);
      expect(queuedNote(A, "Pair.md")).toBeUndefined();
    } else {
      // The queued line kept where both changed it; the other version is the copy.
      expect(disks[A].get("Moved.md")).toBe(NOTE("2026-12-15", false, "Body of A."));
      expect(disks[A].get("Pair (conflicted copy).md")).toBe(theirs);
    }
    expect(handoffPending(A)).toBe(false);
  });
}

test("a cell's read handed over after the note was deleted: nothing is written, the old name stays absent", async () => {
  const release = holdNextRead();
  const box = writeCell(ws, cellTarget("Pair.md"), "done", "checkbox", true);
  await vi.waitFor(() => expect(api.readNote).toHaveBeenCalledTimes(1));
  const under = (path: string) => path === "Pair.md";
  pushPathHold(under);
  disks[A].delete("Pair.md");
  discardHandoff(A, under);
  popPathHold(under);
  release();
  await expect(box).rejects.toThrow("was deleted");
  expect(disks[A].has("Pair.md")).toBe(false);
  expect(api.writeNote).not.toHaveBeenCalled();
});

/** The queued 15th's replay over the 20th another window set on the same line, its conflict copy held until released (or failing). */
async function replayOnHeldCopy(copy: "kept" | "fails" = "kept", w: Workspace = ws, hold: "every copy" | "the first copy" = "every copy") {
  sealWrites();
  await writeCell(w, cellTarget("Pair.md"), "due", "date", "2026-12-15");
  unsealWrites();
  const theirs = PAIR("Body of A.").replace("2026-12-02", "2026-12-20");
  put(A, "Pair.md", theirs);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let copies = 0;
  setConflictCopier(async (path, text) => {
    // A later copy (another writer's merge) is kept at once when only the first is held.
    if (copies++ === 0 || hold === "every copy") await gate;
    if (copy === "fails") throw IO();
    const name = `${path.slice(0, -3)} (conflicted copy${copies > 1 ? ` ${copies}` : ""}).md`;
    put(A, name, text);
    return name;
  });
  const flush = flushHandoff();
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
  return { theirs, release, flush };
}
const isPair = (path: string) => path === "Pair.md";
/** A rename of Pair.md to Moved.md, as fileOps makes it: hold, rename on disk, retarget, release. */
function movePair(page: Pick<Page, "retargetHandoff"> = { retargetHandoff }): void {
  pushPathHold(isPair);
  disks[A].set("Moved.md", disks[A].get("Pair.md")!);
  disks[A].delete("Pair.md");
  page.retargetHandoff(A, isPair, (path) => (isPair(path) ? "Moved.md" : path));
  popPathHold(isPair);
}
/** The stored records naming `path`. */
const recordsOf = (path: string) => [...stored.values()].filter((raw) => raw.includes(`"path":${JSON.stringify(path)}`));

/** A new page each, reading the stored queue (Vite query instances). */
type Page = typeof import("../vaultWrite");
const newPage: Record<string, () => Promise<Page>> = {
  // @ts-expect-error Vite query instance
  "kept works": () => import("../vaultWrite.ts?window=r30-kept-works"),
  // @ts-expect-error Vite query instance
  "kept refuses": () => import("../vaultWrite.ts?window=r30-kept-refuses"),
  // @ts-expect-error Vite query instance
  "fails works": () => import("../vaultWrite.ts?window=r30-fails-works"),
  // @ts-expect-error Vite query instance
  "fails refuses": () => import("../vaultWrite.ts?window=r30-fails-refuses"),
  // @ts-expect-error Vite query instance
  "reuse kept": () => import("../vaultWrite.ts?window=r31-reuse-kept"),
  // @ts-expect-error Vite query instance
  "reuse fails": () => import("../vaultWrite.ts?window=r31-reuse-fails"),
  // @ts-expect-error Vite query instance
  "refused rewrite": () => import("../vaultWrite.ts?window=r32-refused-rewrite"),
  // @ts-expect-error Vite query instance
  "rewrite storage unavailable": () => import("../vaultWrite.ts?window=r33-rewrite-unavailable"),
  // @ts-expect-error Vite query instance
  "rewrite reads throw": () => import("../vaultWrite.ts?window=r33-rewrite-reads"),
  // @ts-expect-error Vite query instance
  "read-back commit": () => import("../vaultWrite.ts?window=r33-readback-commit"),
  // @ts-expect-error Vite query instance
  "read-back landing": () => import("../vaultWrite.ts?window=r33-readback-landing"),
  // @ts-expect-error Vite query instance
  "landing removal throws": () => import("../vaultWrite.ts?window=r33-landing-removes"),
  // @ts-expect-error Vite query instance
  "queued move unavailable": () => import("../vaultWrite.ts?window=r33-queued-move"),
  // @ts-expect-error Vite query instance
  "delete storage unavailable": () => import("../vaultWrite.ts?window=r33-delete-unavailable"),
  // @ts-expect-error Vite query instance
  "delete reads throw": () => import("../vaultWrite.ts?window=r33-delete-reads"),
  // @ts-expect-error Vite query instance
  "delete removal throws": () => import("../vaultWrite.ts?window=r33-delete-removes"),
  // @ts-expect-error Vite query instance
  "load read throws": () => import("../vaultWrite.ts?window=r33-load-read"),
  // @ts-expect-error Vite query instance
  "load read works": () => import("../vaultWrite.ts?window=r33-load-works"),
  // @ts-expect-error Vite query instance
  "ack read same": () => import("../vaultWrite.ts?window=r35-ack-read-same"),
  // @ts-expect-error Vite query instance
  "ack read fresh": () => import("../vaultWrite.ts?window=r35-ack-read-fresh"),
  // @ts-expect-error Vite query instance
  "ack removal same": () => import("../vaultWrite.ts?window=r35-ack-removal-same"),
  // @ts-expect-error Vite query instance
  "ack removal fresh": () => import("../vaultWrite.ts?window=r35-ack-removal-fresh"),
  // @ts-expect-error Vite query instance
  "ack memory": () => import("../vaultWrite.ts?window=r35-ack-memory"),
  // @ts-expect-error Vite query instance
  "ack external": () => import("../vaultWrite.ts?window=r35-ack-external"),
  // @ts-expect-error Vite query instance
  "ack unconfirmed": () => import("../vaultWrite.ts?window=r35-ack-unconfirmed"),
  // @ts-expect-error Vite query instance
  "ack denied same": () => import("../vaultWrite.ts?window=r36-ack-denied-same"),
  // @ts-expect-error Vite query instance
  "ack nothing same": () => import("../vaultWrite.ts?window=r37-ack-nothing-same"),
  // @ts-expect-error Vite query instance
  "ack nothing fresh": () => import("../vaultWrite.ts?window=r37-ack-nothing-fresh"),
  // @ts-expect-error Vite query instance
  "merge nothing": () => import("../vaultWrite.ts?window=r37-merge-nothing"),
  // @ts-expect-error Vite query instance
  "ack denied fresh": () => import("../vaultWrite.ts?window=r36-ack-denied-fresh"),
  // @ts-expect-error Vite query instance
  "merge denied": () => import("../vaultWrite.ts?window=r36-merge-denied"),
  // @ts-expect-error Vite query instance
  "storage lost": () => import("../vaultWrite.ts?window=r35-storage-lost"),
  // @ts-expect-error Vite query instance
  "config read one-shot": () => import("../vaultWrite.ts?window=r34-config-read-one-shot"),
  // @ts-expect-error Vite query instance
  "config order": () => import("../vaultWrite.ts?window=r34-config-order"),
  // @ts-expect-error Vite query instance
  "load second read": () => import("../vaultWrite.ts?window=r34-load-second-read"),
  // @ts-expect-error Vite query instance
  "load second list": () => import("../vaultWrite.ts?window=r34-load-second-list"),
  // @ts-expect-error Vite query instance
  "load second read next": () => import("../vaultWrite.ts?window=r34-load-second-read-next"),
  // @ts-expect-error Vite query instance
  "load second list next": () => import("../vaultWrite.ts?window=r34-load-second-list-next"),
  // @ts-expect-error Vite query instance
  "attempt read back": () => import("../vaultWrite.ts?window=r34-attempt-read-back"),
  // @ts-expect-error Vite query instance
  "attempt read back after": () => import("../vaultWrite.ts?window=r34-attempt-read-back-after"),
  // @ts-expect-error Vite query instance
  "attempt unread": () => import("../vaultWrite.ts?window=r34-attempt-unread"),
  // @ts-expect-error Vite query instance
  "attempt unread after": () => import("../vaultWrite.ts?window=r34-attempt-unread-after"),
  // @ts-expect-error Vite query instance
  "attempt refused": () => import("../vaultWrite.ts?window=r34-attempt-refused"),
  // @ts-expect-error Vite query instance
  "attempt refused after": () => import("../vaultWrite.ts?window=r34-attempt-refused-after"),
  // @ts-expect-error Vite query instance
  "attempt foreign": () => import("../vaultWrite.ts?window=r34-attempt-foreign"),
  // @ts-expect-error Vite query instance
  "legacy base": () => import("../vaultWrite.ts?window=r34-legacy-base"),
  // @ts-expect-error Vite query instance
  "legacy base after": () => import("../vaultWrite.ts?window=r34-legacy-base-after"),
  // @ts-expect-error Vite query instance
  "legacy plain": () => import("../vaultWrite.ts?window=r34-legacy-plain"),
  // @ts-expect-error Vite query instance
  "legacy plain after": () => import("../vaultWrite.ts?window=r34-legacy-plain-after"),
  // @ts-expect-error Vite query instance
  "legacy deleted": () => import("../vaultWrite.ts?window=r34-legacy-deleted"),
  // @ts-expect-error Vite query instance
  "legacy deleted after": () => import("../vaultWrite.ts?window=r34-legacy-deleted-after"),
  // @ts-expect-error Vite query instance
  "legacy in flight": () => import("../vaultWrite.ts?window=r34-legacy-in-flight"),
  // @ts-expect-error Vite query instance
  "legacy in flight after": () => import("../vaultWrite.ts?window=r34-legacy-in-flight-after"),
};

for (const copy of ["kept", "fails"] as const) {
  for (const storage of ["works", "refuses the removal at first"] as const) {
    test(`a queued cell change's replay waiting on its conflict copy while the note is deleted, the copy then ${copy === "kept" ? "kept" : "failing"}, storage ${storage}: its record is retired, and no reload writes the old name`, async () => {
      const { release, flush } = await replayOnHeldCopy(copy);
      expect(recordsOf("Pair.md")).toHaveLength(1);
      pushPathHold(isPair);
      if (storage !== "works") readOnly = true;
      disks[A].delete("Pair.md");
      discardHandoff(A, isPair);
      popPathHold(isPair);
      // Retired as the delete is made: a restart while the copy still waits has nothing of Pair to replay.
      expect(recordsOf("Pair.md")).toHaveLength(storage === "works" ? 0 : 1);
      release();
      expect(await flush).toBe(storage === "works");
      expect(disks[A].has("Pair.md")).toBe(false);
      if (storage !== "works") {
        // Owed: the note is pending while its record is still stored.
        expect(handoffPending(A)).toBe(true);
        expect(recordsOf("Pair.md")).toHaveLength(1);
        readOnly = false;
        expect(await flushHandoff()).toBe(true);
      }
      expect(handoffPending(A)).toBe(false);
      expect(recordsOf("Pair.md")).toHaveLength(0);
      // A new page reading the stored queue: nothing of Pair replays.
      const next = await newPage[`${copy} ${storage === "works" ? "works" : "refuses"}`]();
      expect(next.queuedNote(A, "Pair.md")).toBeUndefined();
      expect(await next.flushHandoff()).toBe(true);
      expect(disks[A].has("Pair.md")).toBe(false);
    });
  }
}

test("a queued cell change's replay waiting on its conflict copy while the note is moved: its stored record names the moved note at once, so a restart meanwhile wouldn't write the old name", async () => {
  const { release, flush } = await replayOnHeldCopy();
  movePair();
  expect(recordsOf("Pair.md")).toHaveLength(0);
  expect(recordsOf("Moved.md")).toHaveLength(1);
  expect(JSON.parse(recordsOf("Moved.md")[0]).text).toBe(NOTE("2026-12-15", false, "Body of A."));
  release();
  expect(await flush).toBe(true);
  expect(disks[A].has("Pair.md")).toBe(false);
  expect(recordsOf("Moved.md")).toHaveLength(0);
});

test("a cell edit to the moved note while the old name's replay waits on its conflict copy: it waits for that replay, and its value is the one on disk", async () => {
  const { theirs, release, flush } = await replayOnHeldCopy();
  movePair();
  // The note isn't open: the 21st is set from the table.
  const later = writeCell(ws, cellTarget("Moved.md"), "due", "date", "2026-12-21");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(disks[A].get("Moved.md")).toBe(theirs);
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  release();
  expect(await flush).toBe(true);
  await later;
  expect(disks[A].get("Moved.md")).toBe(NOTE("2026-12-21", false, "Body of A."));
  expect(disks[A].get("Pair (conflicted copy).md")).toBe(theirs);
  expect(disks[A].has("Pair.md")).toBe(false);
});

test("a queued cell change's replay lands at the moved note while that note is open and a new note at the old name is open too: only the moved note's editor takes it, and the next cell edit is saved", async () => {
  const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved: vi.fn() });
  const open = { editors, vault: { written: vi.fn() } } as unknown as Workspace;
  const { theirs, release, flush } = await replayOnHeldCopy("kept", open);
  movePair();
  // The moved note opens with the text being written to it (the replay's, as for a note not moved);
  // a new note made at the old name opens too, with its own text, not the moved note's.
  await editors.load("Moved.md");
  expect(editors.doc("Moved.md")?.toString()).toBe(NOTE("2026-12-15", false, "Body of A."));
  const fresh = "---\ndue: 2026-12-30\n---\nA new note.\n";
  put(A, "Pair.md", fresh);
  await editors.load("Pair.md");
  expect(editors.doc("Pair.md")?.toString()).toBe(fresh);
  release();
  expect(await flush).toBe(true);
  await vi.waitFor(() => expect(editors.doc("Moved.md")?.toString()).toBe(NOTE("2026-12-15", false, "Body of A.")));
  expect(disks[A].get("Pair (conflicted copy).md")).toBe(theirs);
  expect(editors.doc("Pair.md")?.toString()).toBe(fresh);
  // The table checks the moved note's box: made in its editor, on the text written, and saved.
  await writeCell(open, cellTarget("Moved.md"), "done", "checkbox", true);
  expect(editors.doc("Moved.md")?.toString()).toBe(NOTE("2026-12-15", true, "Body of A."));
  expect(await editors.flush()).toBe(true);
  expect(disks[A].get("Moved.md")).toBe(NOTE("2026-12-15", true, "Body of A."));
  expect(disks[A].get("Pair.md")).toBe(fresh);
  expect(editors.doc("Pair.md")?.toString()).toBe(fresh);
});


for (const copy of ["kept", "fails"] as const) {
  test(`a new note made at the old name, and a cell change to it queued, while the moved note's replay waits on its conflict copy (${copy === "kept" ? "a restart while it waits" : "the copy failing, then a restart"}): each keeps its own record, and both replay to their own files`, async () => {
    const { theirs, release, flush } = await replayOnHeldCopy(copy);
    movePair();
    // A new note made at the old name, and its date set from the table while writes are sealed (a switch).
    const fresh = "---\ndue: 2026-12-30\n---\nA new note.\n";
    put(A, "Pair.md", fresh);
    sealWrites();
    await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-31");
    const ours = fresh.replace("2026-12-30", "2026-12-31"), moved = NOTE("2026-12-15", false, "Body of A.");
    if (copy === "fails") {
      unsealWrites();
      release();
      expect(await flush).toBe(false);
      // Queued again, at the moved note: under its own key still, the new note's untouched.
      expect(queuedNote(A, "Moved.md")).toBe(moved);
      expect(queuedNote(A, "Pair.md")).toBe(ours);
      // A commit of the queue now (as a close's) stores each where it is.
      sealWrites();
      expect(preserveAccepted(A)).toBe(true);
    }
    const keyOf = (path: string) => [...stored].filter(([, raw]) => raw.includes(`"path":${JSON.stringify(path)}`)).map(([key]) => key);
    expect(recordsOf("Moved.md").map((raw) => JSON.parse(raw).text)).toEqual([moved]);
    expect(recordsOf("Pair.md").map((raw) => JSON.parse(raw).text)).toEqual([ours]);
    expect(keyOf("Moved.md")).not.toEqual(keyOf("Pair.md"));
    // The restart: this page is gone (its copy never finishes), and a new one reads the stored queue.
    unsealWrites();
    const next = await newPage[`reuse ${copy}`]();
    expect(next.queuedNote(A, "Moved.md")).toBe(moved);
    expect(next.queuedNote(A, "Pair.md")).toBe(ours);
    next.setConflictCopier(async (path, text) => {
      put(A, `${path.slice(0, -3)} (restart copy).md`, text);
      return `${path.slice(0, -3)} (restart copy).md`;
    });
    expect(await next.flushHandoff()).toBe(true);
    expect(disks[A].get("Moved.md")).toBe(moved);
    expect(disks[A].get("Moved (restart copy).md")).toBe(theirs);
    expect(disks[A].get("Pair.md")).toBe(ours);
    next.resetHandoffForTests();
  });
}

test("a cell edit to the moved note, open in this window, while the old name's replay waits on its first conflict copy: it waits for that replay, and the editor and the file end on it", async () => {
  const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved: vi.fn() });
  const open = { editors, vault: { written: vi.fn() } } as unknown as Workspace;
  const { theirs, release, flush } = await replayOnHeldCopy("kept", open, "the first copy");
  movePair();
  await editors.load("Moved.md");
  // The 21st set from the table, and the editor saved: neither goes ahead of the replay.
  const later = writeCell(open, cellTarget("Moved.md"), "due", "date", "2026-12-21");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await editors.flush()).toBe(true);
  expect(disks[A].get("Moved.md")).toBe(theirs);
  release();
  expect(await flush).toBe(true);
  await later;
  expect(await editors.flush()).toBe(true);
  const want = NOTE("2026-12-21", false, "Body of A.");
  expect(editors.doc("Moved.md")?.toString()).toBe(want);
  expect(disks[A].get("Moved.md")).toBe(want);
  expect(disks[A].get("Pair (conflicted copy).md")).toBe(theirs);
  expect(disks[A].has("Pair.md")).toBe(false);
});

test("storage refusing the rewrite of a moved replay's record while its conflict copy waits, then a new note at the old name queued once it works again: no commit counts as safe until the record names Moved.md, and a restart replays both to their own files", async () => {
  const { theirs } = await replayOnHeldCopy();
  readOnly = true;
  movePair();
  // Refused: the stored record still names the old path, and a commit (a close's) says it isn't safe.
  expect(recordsOf("Pair.md")).toHaveLength(1);
  expect(recordsOf("Moved.md")).toHaveLength(0);
  expect(preserveAccepted(A)).toBe(false);
  expect(recordsOf("Pair.md")).toHaveLength(1);
  // Storage works again. A new note is made at the old name, and its date set from the table while writes are sealed.
  readOnly = false;
  const fresh = "---\ndue: 2026-12-30\n---\nA new note.\n";
  put(A, "Pair.md", fresh);
  sealWrites();
  await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-31");
  expect(preserveAccepted(A)).toBe(true);
  const ours = fresh.replace("2026-12-30", "2026-12-31"), moved = NOTE("2026-12-15", false, "Body of A.");
  expect(recordsOf("Moved.md").map((raw) => JSON.parse(raw).text)).toEqual([moved]);
  expect(recordsOf("Pair.md").map((raw) => JSON.parse(raw).text)).toEqual([ours]);
  // The restart, the copy still held: a new page reads the stored queue.
  unsealWrites();
  const next = await newPage["refused rewrite"]();
  expect(next.queuedNote(A, "Moved.md")).toBe(moved);
  expect(next.queuedNote(A, "Pair.md")).toBe(ours);
  next.setConflictCopier(async (path, text) => {
    put(A, `${path.slice(0, -3)} (restart copy).md`, text);
    return `${path.slice(0, -3)} (restart copy).md`;
  });
  expect(await next.flushHandoff()).toBe(true);
  expect(disks[A].get("Moved.md")).toBe(moved);
  expect(disks[A].get("Moved (restart copy).md")).toBe(theirs);
  expect(disks[A].get("Pair.md")).toBe(ours);
  next.resetHandoffForTests();
});

test("a date set in the moved note's own Properties while the old name's replay waits on its first conflict copy: the editor's save waits for that replay, and the editor and the file end on the date set", async () => {
  const editors = new NoteEditors({} as never, { shown() {}, loaded() {}, changed() {}, saved: vi.fn() });
  const open = { editors, vault: { written: vi.fn() } } as unknown as Workspace;
  const { theirs, release, flush } = await replayOnHeldCopy("kept", open, "the first copy");
  movePair();
  await editors.load("Moved.md");
  // The 21st, as the note's own date field commits it: a property transaction in its editor.
  const doc = editors.doc("Moved.md")!.toString(), at = doc.indexOf("2026-12-15");
  expect(editors.change("Moved.md", { changes: { from: at, to: at + 10, insert: "2026-12-21" }, userEvent: "input.property" })).toBe(true);
  const saved = editors.flush();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // Not saved ahead of the replay: the note still has the 20th, and no copy of the editor's was made.
  expect(disks[A].get("Moved.md")).toBe(theirs);
  release();
  expect(await flush).toBe(true);
  expect(await saved).toBe(true);
  const want = NOTE("2026-12-21", false, "Body of A.");
  await vi.waitFor(() => expect(editors.doc("Moved.md")?.toString()).toBe(want));
  expect(await editors.flush()).toBe(true);
  expect(disks[A].get("Moved.md")).toBe(want);
  expect([...disks[A].keys()].filter((path) => path.includes("conflicted")).sort()).toEqual(["Pair (conflicted copy).md"]);
  expect(disks[A].get("Pair (conflicted copy).md")).toBe(theirs);
  expect(disks[A].has("Pair.md")).toBe(false);
});

/** A new page reading the stored queue (a restart), its own conflict copies kept at once. */
async function restart(name: string): Promise<Page> {
  const next = await newPage[name]();
  next.setConflictCopier(async (path, text) => {
    put(A, `${path.slice(0, -3)} (restart copy).md`, text);
    return `${path.slice(0, -3)} (restart copy).md`;
  });
  return next;
}

// The storage-failure sweep (S1208 RY review r33): each way storage can fail while a moved replay's
// record is rewritten, with its conflict copy held. No commit counts as safe until storage works and
// the record names Moved.md; then a new note at the old name is queued, and a restart replays both.
for (const [name, fail, heal] of [
  ["rewrite storage unavailable", () => { fault.unavailable = true; }, () => { fault.unavailable = false; }],
  ["rewrite reads throw", () => { fault.reads = true; }, () => { fault.reads = false; }],
] as const) {
  test(`a moved replay's record rewrite while ${name === "rewrite storage unavailable" ? "the page can't have storage at all" : "every storage read throws"}, its conflict copy held: no commit is safe until the record names Moved.md, and a restart replays both notes to their own files`, async () => {
    const { theirs } = await replayOnHeldCopy();
    expect(recordsOf("Pair.md")).toHaveLength(1);
    fail();
    movePair();
    expect(preserveAccepted(A)).toBe(false);
    heal();
    // Still naming the old path: not counted settled while storage failed.
    expect(recordsOf("Pair.md")).toHaveLength(1);
    const fresh = "---\ndue: 2026-12-30\n---\nA new note.\n";
    put(A, "Pair.md", fresh);
    sealWrites();
    await writeCell(ws, cellTarget("Pair.md"), "due", "date", "2026-12-31");
    expect(preserveAccepted(A)).toBe(true);
    const ours = fresh.replace("2026-12-30", "2026-12-31"), moved = NOTE("2026-12-15", false, "Body of A.");
    expect(recordsOf("Moved.md").map((raw) => JSON.parse(raw).text)).toEqual([moved]);
    expect(recordsOf("Pair.md").map((raw) => JSON.parse(raw).text)).toEqual([ours]);
    unsealWrites();
    const next = await restart(name);
    expect(await next.flushHandoff()).toBe(true);
    expect(disks[A].get("Moved.md")).toBe(moved);
    expect(disks[A].get("Moved (restart copy).md")).toBe(theirs);
    expect(disks[A].get("Pair.md")).toBe(ours);
    next.resetHandoffForTests();
  });
}

for (const commit of [true, false]) {
  test(`a moved replay's record rewritten while its conflict copy is held, the write taken but its read-back throwing once${commit ? ", then a commit" : ", no commit before it lands"}: the moved text is still its own, retired when it lands, and no restart replays it over a later change`, async () => {
    const { theirs, release, flush } = await replayOnHeldCopy();
    // Armed for the write the move makes: its read-back throws, once.
    justSet = null;
    fault.readBack = 1;
    movePair();
    expect(fault.readBack).toBe(0);
    // The write took: storage holds the moved record, unconfirmed.
    const moved = NOTE("2026-12-15", false, "Body of A.");
    expect(recordsOf("Moved.md").map((raw) => JSON.parse(raw).text)).toEqual([moved]);
    expect(recordsOf("Pair.md")).toHaveLength(0);
    if (commit) expect(preserveAccepted(A)).toBe(true);
    release();
    expect(await flush).toBe(true);
    expect(disks[A].get("Moved.md")).toBe(moved);
    expect(disks[A].get("Pair (conflicted copy).md")).toBe(theirs);
    // Landed: nothing of it stored, and nothing pending.
    expect(recordsOf("Moved.md")).toHaveLength(0);
    expect(handoffPending(A)).toBe(false);
    // Another window changes the note; a restart then has nothing to replay over it.
    const later = NOTE("2026-12-25", false, "Body of A.");
    put(A, "Moved.md", later);
    const next = await restart(commit ? "read-back commit" : "read-back landing");
    expect(next.queuedNote(A, "Moved.md")).toBeUndefined();
    expect(await next.flushHandoff()).toBe(true);
    expect(disks[A].get("Moved.md")).toBe(later);
    expect(disks[A].has("Pair.md")).toBe(false);
    next.resetHandoffForTests();
  });
}

test("a moved replay landing while every storage removal throws: pending and stored until removals work, then retired, and no restart replays it", async () => {
  const { release, flush } = await replayOnHeldCopy();
  movePair();
  fault.removes = true;
  release();
  expect(await flush).toBe(false);
  expect(handoffPending(A)).toBe(true);
  expect(recordsOf("Moved.md")).toHaveLength(1);
  fault.removes = false;
  expect(await flushHandoff()).toBe(true);
  expect(handoffPending(A)).toBe(false);
  expect(recordsOf("Moved.md")).toHaveLength(0);
  const later = NOTE("2026-12-25", false, "Body of A.");
  put(A, "Moved.md", later);
  const next = await restart("landing removal throws");
  expect(await next.flushHandoff()).toBe(true);
  expect(disks[A].get("Moved.md")).toBe(later);
  next.resetHandoffForTests();
});

test("a queued note moved while the page can't have storage, its replay then sent and held: no commit is safe until its record names Moved.md, and a restart writes Moved.md, never the old name", async () => {
  await queuedDate();
  expect(recordsOf("Pair.md")).toHaveLength(1);
  fault.unavailable = true;
  movePair();
  // Its replay goes out (the vault takes it), its write held.
  holdNextWrite();
  const flush = flushHandoff();
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.writeNote).mock.calls[0][0]).toBe("Moved.md");
  expect(preserveAccepted(A)).toBe(false);
  fault.unavailable = false;
  expect(recordsOf("Pair.md")).toHaveLength(1);
  expect(preserveAccepted(A)).toBe(true);
  expect(recordsOf("Pair.md")).toHaveLength(0);
  const moved = NOTE("2026-12-15", false, "Body of A.");
  expect(recordsOf("Moved.md").map((raw) => JSON.parse(raw).text)).toEqual([moved]);
  // The restart, the write never answered.
  const next = await restart("queued move unavailable");
  expect(await next.flushHandoff()).toBe(true);
  expect(disks[A].get("Moved.md")).toBe(moved);
  expect(disks[A].has("Pair.md")).toBe(false);
  next.resetHandoffForTests();
  void flush;
});

for (const [name, fail, heal] of [
  ["delete storage unavailable", () => { fault.unavailable = true; }, () => { fault.unavailable = false; }],
  ["delete reads throw", () => { fault.reads = true; }, () => { fault.reads = false; }],
  ["delete removal throws", () => { fault.removes = true; }, () => { fault.removes = false; }],
] as const) {
  test(`a queued note deleted while ${name === "delete storage unavailable" ? "the page can't have storage" : name === "delete reads throw" ? "every storage read throws" : "every storage removal throws"}: pending until its record is retired, and no restart writes the old name`, async () => {
    await queuedDate();
    expect(recordsOf("Pair.md")).toHaveLength(1);
    fail();
    pushPathHold(isPair);
    disks[A].delete("Pair.md");
    discardHandoff(A, isPair);
    popPathHold(isPair);
    expect(handoffPending(A)).toBe(true);
    expect(preserveAccepted(A)).toBe(false);
    heal();
    expect(await flushHandoff()).toBe(true);
    expect(handoffPending(A)).toBe(false);
    expect(recordsOf("Pair.md")).toHaveLength(0);
    const next = await restart(name);
    expect(next.queuedNote(A, "Pair.md")).toBeUndefined();
    expect(await next.flushHandoff()).toBe(true);
    expect(disks[A].has("Pair.md")).toBe(false);
    next.resetHandoffForTests();
  });
}

test("a restart that can't read the moved record while the one it replaced is still stored: nothing loads, so the old name isn't written, and the next start writes the moved note", async () => {
  await queuedDate();
  // The move's new record is written, but storage won't remove the one it replaced.
  fault.removes = true;
  movePair();
  fault.removes = false;
  const movedKey = [...stored].find(([, raw]) => raw.includes(`"path":"Moved.md"`))![0];
  expect(recordsOf("Pair.md")).toHaveLength(1);
  // The restart: that record's read throws.
  fault.readOf = movedKey;
  const next = await restart("load read throws");
  fault.readOf = "";
  expect(next.queuedNote(A, "Pair.md")).toBeUndefined();
  expect(next.queuedNote(A, "Moved.md")).toBeUndefined();
  expect(await next.flushHandoff()).toBe(true);
  expect(disks[A].has("Pair.md")).toBe(false);
  // Kept for the next start, which reads it: the moved note, never the old name.
  expect(stored.has(movedKey)).toBe(true);
  const after = await restart("load read works");
  expect(after.queuedNote(A, "Pair.md")).toBeUndefined();
  expect(await after.flushHandoff()).toBe(true);
  expect(disks[A].get("Moved.md")).toBe(NOTE("2026-12-15", false, "Body of A."));
  expect(disks[A].has("Pair.md")).toBe(false);
  after.resetHandoffForTests();
});

// S1208 RY review r34. The .obsidian edits' files, as the backend keeps them.
function configBackend(): Map<string, string> {
  const files = new Map<string, string>([["obsidian/app.json", "{}"]]);
  vi.mocked(api.readConfigVersioned).mockImplementation((async (name: string) => ({ text: files.get(name) ?? null, version: 0, kept: [] })) as never);
  vi.mocked(api.writeConfig).mockImplementation((async (name: string, text: string) => { files.set(name, text); }) as never);
  vi.mocked(api.confirmConfig).mockImplementation((async () => {}) as never);
  return files;
}
const tabSize = (value: number) => ({ values: new Map<string, unknown>([["tabSize", value]]), bookmarks: [] });
const configKeys = () => [...stored.keys()].filter((key) => key.includes(".c."));

test("a pending .obsidian edit whose record can't be read once while an unrelated note is committed: the commit fails and the record stays, the next commit succeeds, and a fresh page applies the edit", async () => {
  const files = configBackend();
  expect(stageObsidianEdits(A, "app.json", tabSize(8))).toBe(true);
  const [key] = configKeys(), raw = stored.get(key);
  await queuedDate();
  fault.readAt = { key, skip: 0 };
  expect(preserveAccepted(A)).toBe(false);
  expect(fault.readAt.key).toBe("");
  expect(stored.get(key)).toBe(raw);
  expect(preserveAccepted(A)).toBe(true);
  expect(stored.get(key)).toBe(raw);
  const next = await restart("config read one-shot");
  expect(await next.flushHandoff()).toBe(true);
  expect(JSON.parse(files.get("obsidian/app.json")!)).toEqual({ tabSize: 8 });
  expect(configKeys()).toEqual([]);
  next.resetHandoffForTests();
});

test("two pending edits of one .obsidian setting, the older one's record unreadable once: the newer isn't written ahead of it, and the file ends on the newer", async () => {
  const files = configBackend();
  stageObsidianEdits(A, "app.json", tabSize(2));
  stageObsidianEdits(A, "app.json", tabSize(8));
  const [older] = configKeys();
  const next = await restart("config order");
  // Once as the lane reads its edits to write them, after the flush lists the files.
  fault.readAt = { key: older, skip: 1 };
  await next.flushHandoff();
  expect(fault.readAt.key).toBe("");
  expect(files.get("obsidian/app.json")).toBe("{}");
  expect(configKeys()).toHaveLength(2);
  await next.flushHandoff();
  await next.flushHandoff();
  expect(JSON.parse(files.get("obsidian/app.json")!)).toEqual({ tabSize: 8 });
  expect(configKeys()).toEqual([]);
  next.resetHandoffForTests();
});

const FRESH = "---\ndue: 2026-12-30\n---\nA new note.\n";
const MOVED = NOTE("2026-12-15", false, "Body of A.");
/** Nothing at Moved.md replays over a later change, and nothing is written at the old name. */
async function nothingLeft(name: string, pair?: string): Promise<void> {
  expect(recordsOf("Moved.md")).toEqual([]);
  expect(recordsOf("Pair.md")).toEqual([]);
  const later = NOTE("2026-12-25", false, "Body of A.");
  if (disks[A].has("Moved.md")) put(A, "Moved.md", later);
  const next = await restart(name);
  expect(next.queuedNote(A, "Moved.md")).toBeUndefined();
  expect(next.queuedNote(A, "Pair.md")).toBeUndefined();
  expect(await next.flushHandoff()).toBe(true);
  if (disks[A].has("Moved.md")) expect(disks[A].get("Moved.md")).toBe(later);
  expect(disks[A].get("Pair.md")).toBe(pair);
  next.resetHandoffForTests();
}

for (const what of ["read", "list"] as const) {
  test(`a restart whose second ${what === "read" ? "read of the moved record throws" : "listing stops part way"}, the record it replaced still stored and a new note at the old name: the old path never loads, and the moved edit does`, async () => {
    await queuedDate();
    fault.removes = true;
    movePair();
    fault.removes = false;
    put(A, "Pair.md", FRESH);
    const movedKey = [...stored].find(([, raw]) => raw.includes(`"path":"Moved.md"`))![0];
    expect(recordsOf("Pair.md")).toHaveLength(1);
    if (what === "read") fault.readAt = { key: movedKey, skip: 1 };
    else fault.listAt = 2;
    let next = await restart(`load second ${what}`);
    Object.assign(fault, noFault());
    expect(next.queuedNote(A, "Pair.md")).toBeUndefined();
    // Loaded now, or kept whole for the next start.
    if (next.queuedNote(A, "Moved.md") === undefined) next = await restart(`load second ${what} next`);
    expect(next.queuedNote(A, "Pair.md")).toBeUndefined();
    expect(next.queuedNote(A, "Moved.md")).toBe(MOVED);
    expect(await next.flushHandoff()).toBe(true);
    expect(disks[A].get("Moved.md")).toBe(MOVED);
    expect(disks[A].get("Pair.md")).toBe(FRESH);
    expect(recordsOf("Pair.md")).toEqual([]);
    next.resetHandoffForTests();
  });
}

for (const [name, reads, removes] of [["attempt read back", 1, false], ["attempt unread", 2, false], ["attempt refused", 2, true]] as const) {
  test(`the preceding page's queued note moved, its new record written but ${reads === 1 ? "not read back once" : `not read back twice${removes ? ", and not removable" : ""}`}, then landed: no record of it is left to replay over a later edit`, async () => {
    await queuedDate();
    const page = await restart(name);
    justSet = null;
    fault.readBack = reads;
    fault.removes = removes;
    movePair(page);
    expect(fault.readBack).toBe(0);
    if (removes) {
      // Whatever is left of the attempt is still owed: pending, and no commit is safe.
      expect(page.handoffPending(A)).toBe(true);
      expect(page.preserveAccepted(A)).toBe(false);
      fault.removes = false;
    }
    expect(page.preserveAccepted(A)).toBe(true);
    expect(await page.flushHandoff()).toBe(true);
    expect(page.handoffPending(A)).toBe(false);
    expect(disks[A].get("Moved.md")).toBe(MOVED);
    await nothingLeft(`${name} after`);
  });
}

test("the preceding page's queued note moved, its unconfirmed new record replaced by another window's before it could be cleaned up: that one survives", async () => {
  await queuedDate();
  const page = await restart("attempt foreign");
  const before = new Set(stored.keys());
  justSet = null;
  fault.readBack = 2;
  fault.removes = true;
  movePair(page);
  fault.removes = false;
  const attempt = [...stored.keys()].find((key) => !before.has(key))!;
  expect(JSON.parse(stored.get(attempt)!).path).toBe("Moved.md");
  const foreign = JSON.stringify({ vault: A, path: "Moved.md", text: NOTE("2026-12-28", false, "Body of A."), gen: 9000 });
  stored.set(attempt, foreign);
  expect(await page.flushHandoff()).toBe(true);
  expect(page.handoffPending(A)).toBe(false);
  expect(disks[A].get("Moved.md")).toBe(MOVED);
  expect(stored.get(attempt)).toBe(foreign);
  page.resetHandoffForTests();
});

/** A queued date in an old single-record blob of the preceding page. */
const LEGACY = "grove.saveHandoff.oldpage";
const legacyDate = (base?: string) => stored.set(LEGACY, JSON.stringify({ notes: [{ vault: A, path: "Pair.md", text: MOVED, gen: 9000, ...(base !== undefined ? { base } : {}) }] }));

for (const kind of ["base", "plain"] as const) {
  test(`a legacy blob's note (${kind === "base" ? "over its base" : "no base, its first send failing"}) moved while storage refuses its own record, a new note at the old name: it lands in Moved.md, the new note untouched`, async () => {
    legacyDate(kind === "base" ? PAIR("Body of A.") : undefined);
    const page = await restart(`legacy ${kind}`);
    readOnly = true;
    movePair(page);
    put(A, "Pair.md", FRESH);
    expect(page.preserveAccepted(A)).toBe(false);
    if (kind === "plain") vi.mocked(api.writeNote).mockImplementationOnce(async () => { throw IO(); });
    expect(await page.flushHandoff()).toBe(false);
    if (kind === "plain") expect(page.queuedNote(A, "Moved.md")).toBe(MOVED);
    expect(page.queuedNote(A, "Pair.md")).toBeUndefined();
    readOnly = false;
    expect(await page.flushHandoff()).toBe(true);
    expect(vi.mocked(api.writeNote).mock.calls.every(([path]) => path === "Moved.md")).toBe(true);
    expect(disks[A].get("Moved.md")).toBe(MOVED);
    expect(disks[A].get("Pair.md")).toBe(FRESH);
    expect([...disks[A].keys()].sort()).toEqual(["Moved.md", "Pair.md"]);
    expect(stored.has(LEGACY)).toBe(false);
    await nothingLeft(`legacy ${kind} after`, FRESH);
  });
}

test("a legacy blob's note moved while storage refuses its own record, then deleted: its row is retired, and no restart writes the old name", async () => {
  legacyDate();
  const page = await restart("legacy deleted");
  readOnly = true;
  movePair(page);
  const isMoved = (path: string) => path === "Moved.md";
  pushPathHold(isMoved);
  disks[A].delete("Moved.md");
  page.discardHandoff(A, isMoved);
  popPathHold(isMoved);
  expect(page.handoffPending(A)).toBe(true);
  readOnly = false;
  expect(await page.flushHandoff()).toBe(true);
  expect(page.handoffPending(A)).toBe(false);
  await nothingLeft("legacy deleted after");
});

test("a legacy blob's note moved while its replay is out, that write then failing: queued again at Moved.md, and its landing retires the row naming the old path", async () => {
  legacyDate();
  const page = await restart("legacy in flight");
  const release = holdNextWrite();
  const flush = page.flushHandoff();
  await vi.waitFor(() => expect(api.writeNote).toHaveBeenCalledTimes(1));
  movePair(page);
  release(IO());
  expect(await flush).toBe(false);
  expect(page.queuedNote(A, "Moved.md")).toBe(MOVED);
  expect(await page.flushHandoff()).toBe(true);
  expect(disks[A].get("Moved.md")).toBe(MOVED);
  await nothingLeft("legacy in flight after");
});

// S1208 RY review r35: a write of two edits lands, and the older one's record can't be confirmed gone.
// A success also carries `text` (the file as written) so the settings store can adopt bookmarks. These checks match ok and wrote.
const onDisk = (files: Map<string, string>) => JSON.parse(files.get("obsidian/app.json")!) as unknown;
/** Tab size 2, then 8, both stored. Returns the older one's key. */
function twoSizes(): string {
  expect(stageObsidianEdits(A, "app.json", tabSize(2))).toBe(true);
  const [older] = configKeys();
  expect(stageObsidianEdits(A, "app.json", tabSize(8))).toBe(true);
  return older;
}

for (const failing of ["read", "removal"] as const) for (const recovery of ["same", "fresh"] as const) {
  test(`two edits of one .obsidian setting written, the older one's ${failing === "read" ? "acknowledgment read throwing" : "removal refused"} once, recovered by ${recovery === "same" ? "this page's next flush" : "a fresh page"}: the newer stays on disk, and no record is left`, async () => {
    const files = configBackend(), older = twoSizes();
    // The older record is read twice to merge; the third read is the acknowledgment's.
    if (failing === "read") fault.readAt = { key: older, skip: 2 };
    else fault.removeAt = older;
    expect(await commitObsidianLane(A, "app.json")).toMatchObject({ ok: true, wrote: true });
    expect(fault.readAt.key).toBe("");
    expect(fault.removeAt).toBe("");
    expect(onDisk(files)).toEqual({ tabSize: 8 });
    // Both kept, so a restart now ends on the newer; still pending here.
    expect(configKeys()).toHaveLength(2);
    expect(obsidianPending(A)).toBe(true);
    if (recovery === "same") {
      expect(await flushHandoff()).toBe(true);
      expect(configKeys()).toEqual([]);
      expect(obsidianPending(A)).toBe(false);
      // Retired only: not written, nor confirmed, a second time.
      expect(api.writeConfig).toHaveBeenCalledTimes(1);
      expect(api.confirmConfig).not.toHaveBeenCalled();
    }
    const next = await restart(`ack ${failing} ${recovery}`);
    expect(await next.flushHandoff()).toBe(true);
    expect(onDisk(files)).toEqual({ tabSize: 8 });
    expect(configKeys()).toEqual([]);
    next.resetHandoffForTests();
  });
}

test("an older .obsidian edit stored and a newer one held only in memory, written together, the older's removal refused: no close is safe until the newer is stored too, and a restart ends on it", async () => {
  const files = configBackend();
  stageObsidianEdits(A, "app.json", tabSize(2));
  const [older] = configKeys();
  readOnly = true;
  expect(stageObsidianEdits(A, "app.json", tabSize(8))).toBe(false);
  expect(await commitObsidianLane(A, "app.json")).toMatchObject({ ok: true, wrote: true });
  expect(onDisk(files)).toEqual({ tabSize: 8 });
  expect(configKeys()).toEqual([older]);
  expect(obsidianDurable(A)).toBe(false);
  expect(handoffPending(A)).toBe(true);
  expect(preserveAccepted(A)).toBe(false);
  expect(await flushHandoff()).toBe(false);
  // Writes work again, removals don't yet: a commit stores the newer beside the older.
  readOnly = false;
  fault.removes = true;
  expect(preserveAccepted(A)).toBe(true);
  expect(configKeys()).toHaveLength(2);
  expect(handoffPending(A)).toBe(false);
  fault.removes = false;
  const next = await restart("ack memory");
  expect(await next.flushHandoff()).toBe(true);
  expect(onDisk(files)).toEqual({ tabSize: 8 });
  expect(configKeys()).toEqual([]);
  next.resetHandoffForTests();
});

test("written .obsidian edits whose records haven't gone, then another program changing the setting and a new edit of another one here: only the new edit is written", async () => {
  const files = configBackend(), older = twoSizes();
  fault.removeAt = older;
  await commitObsidianLane(A, "app.json");
  files.set("obsidian/app.json", JSON.stringify({ tabSize: 4 }));
  fault.removes = true;
  stageObsidianEdits(A, "app.json", { values: new Map([["vimMode", true]]), bookmarks: [] });
  expect(await commitObsidianLane(A, "app.json")).toMatchObject({ ok: true, wrote: true });
  expect(onDisk(files)).toEqual({ tabSize: 4, vimMode: true });
  fault.removes = false;
  expect(await flushHandoff()).toBe(true);
  expect(configKeys()).toEqual([]);
  expect(onDisk(files)).toEqual({ tabSize: 4, vimMode: true });
});

test("a .obsidian edit stored but not read back, then written: its record goes too, and no restart writes it over a later change", async () => {
  const files = configBackend();
  justSet = null;
  fault.readBack = 1;
  expect(stageObsidianEdits(A, "app.json", tabSize(8))).toBe(false);
  expect(configKeys()).toHaveLength(1);
  expect(await commitObsidianLane(A, "app.json")).toMatchObject({ ok: true, wrote: true });
  expect(configKeys()).toEqual([]);
  files.set("obsidian/app.json", JSON.stringify({ tabSize: 4 }));
  const next = await restart("ack unconfirmed");
  expect(await next.flushHandoff()).toBe(true);
  expect(onDisk(files)).toEqual({ tabSize: 4 });
  next.resetHandoffForTests();
});

test("storage lost after an older .obsidian edit was stored: a newer one waits, and once storage is back both are written in order", async () => {
  const files = configBackend();
  stageObsidianEdits(A, "app.json", tabSize(2));
  fault.unavailable = true;
  expect(stageObsidianEdits(A, "app.json", tabSize(8))).toBe(false);
  expect(await commitObsidianLane(A, "app.json")).toMatchObject({ ok: false, reason: "read" });
  expect(files.get("obsidian/app.json")).toBe("{}");
  expect(handoffPending(A)).toBe(true);
  fault.unavailable = false;
  expect(await flushHandoff()).toBe(true);
  expect(onDisk(files)).toEqual({ tabSize: 8 });
  expect(configKeys()).toEqual([]);
  const next = await restart("storage lost");
  expect(await next.flushHandoff()).toBe(true);
  expect(onDisk(files)).toEqual({ tabSize: 8 });
  next.resetHandoffForTests();
});

// S1208 RY review r36: the page is refused storage for one access only (the getter
// throws, or gives nothing: review r37), and has it again the next time it asks.
for (const how of ["denied", "nothing"] as const) for (const recovery of ["same", "fresh"] as const) {
  test(`two edits of one .obsidian setting written, storage ${how === "denied" ? "refused" : "giving nothing"} for the one access that retires the older, recovered by ${recovery === "same" ? "this page's next flush" : "a fresh page"}: both records stay until then, and the newer stays on disk`, async () => {
    const files = configBackend(), older = twoSizes(), both = configKeys();
    // From the write on, the next access is the older record's retirement.
    const write = vi.mocked(api.writeConfig).getMockImplementation()!;
    vi.mocked(api.writeConfig).mockImplementationOnce((async (...args: Parameters<typeof api.writeConfig>) => {
      await write(...args);
      fault.nothing = how === "nothing";
      fault.denied = 0;
    }) as never);
    expect(await commitObsidianLane(A, "app.json")).toMatchObject({ ok: true, wrote: true });
    expect(fault.denied).toBe(-1);
    expect(onDisk(files)).toEqual({ tabSize: 8 });
    expect(both).toContain(older);
    expect(configKeys()).toEqual(both);
    expect(obsidianPending(A)).toBe(true);
    if (recovery === "same") {
      expect(await flushHandoff()).toBe(true);
      expect(onDisk(files)).toEqual({ tabSize: 8 });
      expect(configKeys()).toEqual([]);
      expect(obsidianPending(A)).toBe(false);
      expect(api.writeConfig).toHaveBeenCalledTimes(1);
    }
    const next = await restart(`ack ${how} ${recovery}`);
    expect(await next.flushHandoff()).toBe(true);
    expect(onDisk(files)).toEqual({ tabSize: 8 });
    expect(configKeys()).toEqual([]);
    next.resetHandoffForTests();
  });
}

for (const how of ["denied", "nothing"] as const) {
  test(`an older .obsidian edit stored and a newer one held only in memory, storage ${how === "denied" ? "refused" : "giving nothing"} for the one access that merges them: nothing is written, and the next flush writes both in order`, async () => {
    const files = configBackend();
    stageObsidianEdits(A, "app.json", tabSize(2));
    readOnly = true;
    expect(stageObsidianEdits(A, "app.json", tabSize(8))).toBe(false);
    readOnly = false;
    // The merge that is written reads the records again once the file has been read.
    const read = vi.mocked(api.readConfigVersioned).getMockImplementation()!;
    vi.mocked(api.readConfigVersioned).mockImplementationOnce((async (...args: Parameters<typeof api.readConfigVersioned>) => {
      const out = await read(...args);
      fault.nothing = how === "nothing";
      fault.denied = 0;
      return out;
    }) as never);
    expect(await commitObsidianLane(A, "app.json")).toMatchObject({ ok: false, reason: "read" });
    expect(fault.denied).toBe(-1);
    expect(files.get("obsidian/app.json")).toBe("{}");
    expect(configKeys()).toHaveLength(1);
    expect(await flushHandoff()).toBe(true);
    expect(onDisk(files)).toEqual({ tabSize: 8 });
    expect(configKeys()).toEqual([]);
    const next = await restart(`merge ${how}`);
    expect(await next.flushHandoff()).toBe(true);
    expect(onDisk(files)).toEqual({ tabSize: 8 });
    next.resetHandoffForTests();
  });
}

for (const how of ["throws", "gives nothing"] as const) {
  test(`a page that never had storage (its getter ${how}): a .obsidian edit is kept in memory and still written, and nothing waits after it`, async () => {
    const files = configBackend();
    resetHandoffForTests();
    fault.unavailable = true;
    fault.nothing = how === "gives nothing";
    expect(stageObsidianEdits(A, "app.json", tabSize(8))).toBe(false);
    expect(await commitObsidianLane(A, "app.json")).toMatchObject({ ok: true, wrote: true });
    expect(onDisk(files)).toEqual({ tabSize: 8 });
    expect(obsidianPending(A)).toBe(false);
  });
}
