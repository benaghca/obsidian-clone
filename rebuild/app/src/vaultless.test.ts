// S1208 SI review r7: a window that started with no vault (the first launch was dismissed).
// A setting changed there must not stop the first vault from opening or being created, and must
// not be written into that vault. The real settings store, write layer and vault switch, against
// a backend that refuses every vault-scoped read and write while it has no vault.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./api";
import { settings } from "./settings/store";
import { unsealWrites } from "./saveSeal";
import { resetEditGateForTests } from "./editGate";
import { resetBackendRootForTests } from "./vaultRoot";
import { commitVaultSwitch, resetVaultSwitchForTests, savesPending } from "./vaultSwitch";
import { keepSettingsInMemory, resetHandoffForTests } from "./vaultWrite";

vi.mock("./api", () => ({
  isTauri: false,
  api: {
    readConfig: vi.fn(),
    readConfigVersioned: vi.fn(),
    writeConfig: vi.fn(),
    confirmConfig: vi.fn(),
    readNote: vi.fn(),
    writeNote: vi.fn(),
  },
}));

let root = "";
const NO_VAULT = "no vault open";
const disk = new Map<string, string>();

beforeEach(() => {
  vi.clearAllMocks();
  root = "";
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => { disk.set(key, value); },
    removeItem: (key: string) => { disk.delete(key); },
    key: (index: number) => [...disk.keys()][index] ?? null,
    get length() { return disk.size; },
    clear: () => { disk.clear(); },
  });
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number, ...rest: unknown[]) => globalThis.setTimeout(fn, ms, ...rest),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  // The backend: with no vault, every vault-scoped read and write is refused.
  vi.mocked(api.readConfig).mockImplementation(async () => { if (!root) throw NO_VAULT; return null; });
  vi.mocked(api.readConfigVersioned).mockImplementation(async () => { if (!root) throw NO_VAULT; return { text: null, version: null } as never; });
  vi.mocked(api.writeConfig).mockImplementation(async () => { if (!root) throw NO_VAULT; });
  vi.mocked(api.confirmConfig).mockImplementation(async () => { if (!root) throw NO_VAULT; });
});

afterEach(() => {
  resetEditGateForTests();
  resetVaultSwitchForTests();
  unsealWrites();
  resetHandoffForTests();
  resetBackendRootForTests();
  disk.clear();
  vi.unstubAllGlobals();
});

for (const create of [false, true]) {
  test(`dismissed, then a setting and a hotkey changed, then ${create ? "Create" : "Open"}: the vault is established and the settings are not written into it`, async () => {
    const tell = vi.fn();
    keepSettingsInMemory(tell);
    await settings.load();
    // An Obsidian-shared key (its .obsidian lane), a .grove-only file, and a hotkey.
    const value = !settings.get("app.json").showLineNumber;
    settings.set("app.json", "showLineNumber", value);
    const interval = settings.get("file-recovery.json").interval + 1;
    settings.set("file-recovery.json", "interval", interval);
    settings.setHotkeys("app:open-settings", [{ modifiers: ["Mod"], key: create ? "J" : "K" }]);
    expect(settings.get("app.json").showLineNumber).toBe(value);
    const target = `/tmp/grove-s1208-si-vaultless/${create ? "Made" : "Vault"}`;
    const open = vi.fn(async (path: string) => { root = path; return { path, name: "Vault" }; });
    const reload = vi.fn();
    await expect(commitVaultSwitch(target, create, {
      flushNotes: async () => true,
      dirty: () => savesPending({ hasUnsaved: () => false }),
      vault: () => "",
      open,
      reload,
      warn: (message) => { throw new Error(`refused: ${message}`); },
    })).resolves.toBe(true);
    expect(open).toHaveBeenCalledWith(target, create);
    expect(reload).toHaveBeenCalledTimes(1);
    // Said once, kept in memory, never sent: not before the open, and not into the new vault.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tell).toHaveBeenCalledTimes(1);
    expect(api.writeConfig).not.toHaveBeenCalled();
    expect(settings.hasUnsaved()).toBe(false);
    expect(settings.get("app.json").showLineNumber).toBe(value);
    expect(settings.get("file-recovery.json").interval).toBe(interval);
    // Nor recorded for a later replay: nothing in storage holds the changes.
    expect([...disk.values()].some((text) => text.includes("showLineNumber") || text.includes("interval") || text.includes("app:open-settings"))).toBe(false);
  });
}

// The control: the same steps without the in-memory mode are the reported blocker (a .grove
// file's save that cannot succeed with no vault).
test("without the in-memory mode, the failed settings save refuses the switch", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await settings.load();
    settings.set("file-recovery.json", "interval", settings.get("file-recovery.json").interval + 1);
    const warned: string[] = [];
    const open = vi.fn(async (path: string) => { root = path; return { path, name: "Vault" }; });
    const result = commitVaultSwitch("/tmp/grove-s1208-si-vaultless/Vault", false, {
      flushNotes: async () => true,
      dirty: () => savesPending({ hasUnsaved: () => false }),
      vault: () => "",
      open,
      reload: vi.fn(),
      warn: (message) => { warned.push(message); },
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(result).resolves.toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(warned.join(" ")).toMatch(/Could not open vault/);
  } finally {
    vi.useRealTimers();
  }
});
