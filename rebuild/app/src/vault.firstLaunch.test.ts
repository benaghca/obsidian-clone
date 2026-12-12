// S1208 SI: the first launch (no last vault) asks for the folder through the app's folder
// prompt (with Browse) instead of the bare window.prompt, and nothing else changes.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./api";
import { Vault } from "./vault";
import { resetBackendRootForTests } from "./vaultRoot";

vi.mock("./api", () => ({
  api: {
    listFiles: vi.fn(),
    linkIndex: vi.fn(),
    lastVault: vi.fn(),
    openVault: vi.fn(),
    onVaultChanged: vi.fn(),
  },
  isTauri: true,
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.mocked(api.onVaultChanged).mockResolvedValue(() => {});
  vi.mocked(api.listFiles).mockResolvedValue([]);
  vi.mocked(api.linkIndex).mockResolvedValue({ outgoing: {} });
  vi.mocked(api.openVault).mockImplementation(async (path) => ({ path, name: path.split("/").pop()! }));
});

afterEach(() => {
  resetBackendRootForTests();
  vi.unstubAllGlobals();
});

it("asks through the given prompt on the first launch and opens the folder it answers", async () => {
  vi.mocked(api.lastVault).mockResolvedValue(null);
  const ask = vi.fn(async () => ({ path: "/tmp/grove-s1208-si-first/Picked", exact: false }));
  const vault = new Vault(() => {}, async () => {});
  await vault.open(false, ask);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0]).toEqual(["/home/chris/workspaces/remote/grove-test-vault"]);
  expect(api.openVault).toHaveBeenCalledWith("/tmp/grove-s1208-si-first/Picked", false);
  expect(vault.path).toBe("/tmp/grove-s1208-si-first/Picked");
});

it("opens a browsed first-launch folder exactly, a trailing space and all", async () => {
  vi.mocked(api.lastVault).mockResolvedValue(null);
  const vault = new Vault(() => {}, async () => {});
  await vault.open(false, async () => ({ path: "/tmp/grove-s1208-si-first/Vault ", exact: true }));
  expect(api.openVault).toHaveBeenCalledWith("/tmp/grove-s1208-si-first/Vault ", true);
  expect(vault.path).toBe("/tmp/grove-s1208-si-first/Vault ");
});

it("opens no vault when the first-launch prompt is dismissed", async () => {
  vi.mocked(api.lastVault).mockResolvedValue(null);
  const vault = new Vault(() => {}, async () => {});
  await vault.open(false, async () => null);
  expect(api.openVault).not.toHaveBeenCalled();
});

it("does not ask when there is a last vault", async () => {
  vi.mocked(api.lastVault).mockResolvedValue({ path: "/tmp/grove-s1208-si-last ", name: "grove-s1208-si-last " });
  const ask = vi.fn(async () => ({ path: "/elsewhere", exact: false }));
  const vault = new Vault(() => {}, async () => {});
  await vault.open(false, ask);
  expect(ask).not.toHaveBeenCalled();
  // The backend's own path, so exactly that folder (not a trimmed sibling).
  expect(api.openVault).toHaveBeenCalledWith("/tmp/grove-s1208-si-last ", true);
});
