// A restore save stays conditional until it lands or aborts, including a retry,
// a handoff, and an edit that arrives while the conflicting save is in flight.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type DiskVersion } from "../api";
import { NoteEditors } from "../noteEditors";
import { sealWrites, unsealWrites } from "../saveSeal";
import { resetBackendRootForTests, setBackendRoot, setPageVault } from "../vaultRoot";
import { flushHandoff, preserveAccepted, resetHandoffForTests, setDirtyCapture } from "../vaultWrite";
import { resetHoldsForTests } from "../holdDrain";
import { resetVaultSwitchForTests } from "../vaultSwitch";

vi.mock("../api", () => ({
  isTauri: false,
  api: {
    readNote: vi.fn(),
    writeNote: vi.fn(),
    writeConfig: vi.fn(),
    deletePath: vi.fn(),
    renamePath: vi.fn(),
    linkSources: vi.fn(),
  },
}));

const events = { shown() {}, loaded() {}, changed() {}, saved() {} };
const handoffDisk = new Map<string, string>();
const expected: DiskVersion = { mtime_ms: 5, size: 3, dev: 1, ino: 9 };

function editors() {
  return new NoteEditors({} as never, events);
}

beforeEach(() => {
  vi.clearAllMocks();
  handoffDisk.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => handoffDisk.get(key) ?? null,
    setItem: (key: string, value: string) => { handoffDisk.set(key, value); },
    removeItem: (key: string) => { handoffDisk.delete(key); },
    key: (index: number) => [...handoffDisk.keys()][index] ?? null,
    get length() { return handoffDisk.size; },
    clear: () => { handoffDisk.clear(); },
  });
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number, ...rest: unknown[]) => globalThis.setTimeout(fn, ms, ...rest),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  vi.mocked(api.readNote).mockResolvedValue("old");
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
});

afterEach(() => {
  resetVaultSwitchForTests();
  unsealWrites();
  resetHandoffForTests();
  resetHoldsForTests();
  resetBackendRootForTests();
  vi.useRealTimers();
});

test("a failed restore save retries with the same disk identity", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("A.md");
  notes.armRestore("A.md", expected, "/vault-a", ["old", "restored"]);
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "restored" } });
  let calls = 0;
  vi.mocked(api.writeNote).mockImplementation(async () => {
    calls += 1;
    if (calls === 1) throw new Error("disk full");
  });
  await notes.flush((path) => path === "A.md");
  expect(api.writeNote).toHaveBeenCalledTimes(1);
  expect(api.writeNote).toHaveBeenCalledWith("A.md", "restored", expected, "/vault-a", ["old", "restored"]);
  await vi.advanceTimersByTimeAsync(500);
  expect(api.writeNote).toHaveBeenCalledTimes(2);
  expect(api.writeNote).toHaveBeenLastCalledWith("A.md", "restored", expected, "/vault-a", ["old", "restored"]);
});

test("a restore handed to another vault replays the conditional write", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("A.md");
  setBackendRoot("/vault-b");
  notes.armRestore("A.md", expected, "/vault-a", ["approved"]);
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "restored" } });
  await notes.flush((path) => path === "A.md");
  expect(api.writeNote).not.toHaveBeenCalled();
  setBackendRoot("/vault-a");
  await flushHandoff();
  expect(api.writeNote).toHaveBeenCalledWith("A.md", "restored", expected, "/vault-a", ["approved"]);
});

test("a sealed restore keeps the disk identity in the handoff record", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("A.md");
  notes.armRestore("A.md", expected, "/vault-a", ["kept"]);
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "restored" } });
  sealWrites();
  setDirtyCapture(() => notes.snapshot());
  expect(preserveAccepted("/vault-a")).toBe(true);
  const stored = [...handoffDisk.values()].find((value) => value.includes("restored")) ?? "";
  expect(stored).toContain('"ino":9');
  expect(stored).toContain("kept");
  unsealWrites();
  await flushHandoff();
  expect(api.writeNote).toHaveBeenCalledWith("A.md", "restored", expected, "/vault-a", ["kept"]);
});

test("an edit during a conflicting restore stays dirty and drops the guard", async () => {
  vi.useFakeTimers();
  const notes = editors();
  await notes.load("A.md");
  notes.armRestore("A.md", expected, "/vault-a", ["old"]);
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "restored" } });
  vi.mocked(api.writeNote).mockImplementation(async () => {
    notes.change("A.md", { changes: { from: 0, to: "restored".length, insert: "typed-more" } });
    throw new Error("note-changed-on-disk");
  });
  await expect(notes.flush((path) => path === "A.md")).rejects.toThrow(/note-changed-on-disk/);
  expect(notes.doc("A.md")?.toString()).toBe("typed-more");
  expect(notes.recoveryStatus("A.md").dirty).toBe(true);
  vi.mocked(api.writeNote).mockResolvedValue(undefined);
  await notes.flush((path) => path === "A.md");
  expect(vi.mocked(api.writeNote).mock.lastCall?.slice(0, 2)).toEqual(["A.md", "typed-more"]);
});

test("acceptDisk ignores a stale revision and applies the current one", async () => {
  const notes = editors();
  await notes.load("A.md");
  notes.change("A.md", { changes: { from: 0, to: 3, insert: "typed" } });
  const stale = notes.recoveryStatus("A.md").revision;
  notes.change("A.md", { changes: { from: 0, to: 5, insert: "newer" } });
  notes.acceptDisk("A.md", "disk", stale);
  expect(notes.doc("A.md")?.toString()).toBe("newer");
  expect(notes.recoveryStatus("A.md").dirty).toBe(true);
  const current = notes.recoveryStatus("A.md").revision;
  notes.acceptDisk("A.md", "disk", current);
  expect(notes.doc("A.md")?.toString()).toBe("disk");
  expect(notes.recoveryStatus("A.md").dirty).toBe(false);
});
