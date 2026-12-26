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
  expect(ask.mock.calls[0]).toEqual([""]);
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

it("asks again with the reason when the chosen folder cannot be opened, then opens the next answer", async () => {
  vi.mocked(api.lastVault).mockResolvedValue(null);
  vi.mocked(api.openVault).mockImplementation(async (path) => {
    if (path === "/tmp/grove-s1208-si-first/Gone") throw "not a folder: /tmp/grove-s1208-si-first/Gone";
    return { path, name: path.split("/").pop()! };
  });
  const ask = vi.fn()
    .mockResolvedValueOnce({ path: "/tmp/grove-s1208-si-first/Gone", exact: true })
    .mockResolvedValueOnce({ path: "/tmp/grove-s1208-si-first/Other", exact: true });
  const vault = new Vault(() => {}, async () => {});
  await vault.open(false, ask);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.calls[1][0]).toBe("/tmp/grove-s1208-si-first/Gone");
  expect(ask.mock.calls[1][1]).toContain("not a folder: /tmp/grove-s1208-si-first/Gone");
  // Offered again exactly: an untouched Enter cannot become the trimmed sibling.
  expect(ask.mock.calls[1][2]).toBe(true);
  expect(vault.path).toBe("/tmp/grove-s1208-si-first/Other");
});

it("starts with no vault when the retry is dismissed, without throwing", async () => {
  vi.mocked(api.lastVault).mockResolvedValue(null);
  // The backend's own answer with no vault installed.
  vi.mocked(api.listFiles).mockRejectedValue("no vault open");
  vi.mocked(api.openVault).mockRejectedValue("not a folder: /tmp/grove-s1208-si-first/Gone");
  const ask = vi.fn().mockResolvedValueOnce({ path: "/tmp/grove-s1208-si-first/Gone", exact: true }).mockResolvedValueOnce(null);
  const vault = new Vault(() => {}, async () => {});
  await expect(vault.open(false, ask)).resolves.toBeUndefined();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(api.openVault).toHaveBeenCalledTimes(1);
  expect(vault.path).toBe("");
});

it("a first launch dismissed with no vault starts empty: nothing listed or watched", async () => {
  vi.mocked(api.lastVault).mockResolvedValue(null);
  vi.mocked(api.listFiles).mockRejectedValue("no vault open");
  vi.mocked(api.linkIndex).mockRejectedValue("no vault open");
  vi.mocked(api.onVaultChanged).mockRejectedValue("no vault open");
  const vault = new Vault(() => {}, async () => {});
  await expect(vault.open(false, async () => null)).resolves.toBeUndefined();
  expect(api.listFiles).not.toHaveBeenCalled();
  expect(api.onVaultChanged).not.toHaveBeenCalled();
  expect(vault.path).toBe("");
  expect(vault.files).toEqual([]);
});

// S1208 TE: the backend answers no last vault when its folder is gone, which looked like a first launch.
it("asks for the vault opened last, with the reason, when its folder is gone", async () => {
  vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "grove.recent-vaults" ? JSON.stringify([{ path: "/media/usb/Notes ", name: "Notes " }, { path: "/tmp/b", name: "b" }]) : null), setItem() {} });
  vi.mocked(api.lastVault).mockResolvedValue(null);
  vi.mocked(api.openVault).mockRejectedValue("not a folder: /media/usb/Notes ");
  const ask = vi.fn(async () => null);
  const vault = new Vault(() => {}, async () => {});
  await vault.open(false, ask);
  expect(api.openVault).toHaveBeenCalledExactlyOnceWith("/media/usb/Notes ", true);
  expect(ask).toHaveBeenCalledExactlyOnceWith("/media/usb/Notes ", expect.stringContaining("not a folder: /media/usb/Notes "), true);
  expect(vault.path).toBeFalsy();
});
