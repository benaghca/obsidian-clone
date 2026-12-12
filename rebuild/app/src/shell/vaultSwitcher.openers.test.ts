// S1208 SI review r5: a switch's request and its rollback reach the backend with their own
// provenance. The rollback reopens the backend's root exactly, even when the request was typed.
import { beforeEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { switchProblem, vaultOpeners } from "./vaultSwitcher";

vi.mock("../api", () => ({
  isTauri: false,
  api: { openVault: vi.fn(), createVault: vi.fn() },
}));
vi.mock("./recentVaults", () => ({ rememberVault: vi.fn(), addRecent: vi.fn(), readRecents: vi.fn(() => []) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.openVault).mockImplementation(async (path) => ({ path, name: "v" }));
  vi.mocked(api.createVault).mockImplementation(async (path) => ({ path, name: "v" }));
});

test("a typed request is trimmed by the backend, but its rollback reopens the old root exactly", async () => {
  const root = "/tmp/grove-s1208-si-root\u0085";
  const { open, restore } = vaultOpeners(false);
  await open(root, false);
  await restore(root);
  expect(vi.mocked(api.openVault).mock.calls).toEqual([[root, false], [root, true]]);
});

test("a browsed request is exact, and so is its rollback; create is create", async () => {
  const { open, restore } = vaultOpeners(true);
  await open("/tmp/grove-s1208-si-b/Vault ", false);
  await restore("/tmp/grove-s1208-si-b/Old ");
  await open("/tmp/grove-s1208-si-b/New", true);
  expect(vi.mocked(api.openVault).mock.calls).toEqual([["/tmp/grove-s1208-si-b/Vault ", true], ["/tmp/grove-s1208-si-b/Old ", true]]);
  expect(api.createVault).toHaveBeenCalledWith("/tmp/grove-s1208-si-b/New");
});

// S1208 SI review r10: a refused switch says the backend's reason.
test("a refused switch's notice carries the backend's reason when there is one", () => {
  expect(switchProblem("Could not create vault", "already exists: /tmp/x")).toBe("Could not create vault: already exists: /tmp/x.");
  expect(switchProblem("Could not create vault", new Error("the folder changed while it was being created: /a now resolves to /b; a folder may have been left at either; nothing was opened")))
    .toBe("Could not create vault: the folder changed while it was being created: /a now resolves to /b; a folder may have been left at either; nothing was opened.");
  expect(switchProblem("Could not open vault", "not a folder: /gone.")).toBe("Could not open vault: not a folder: /gone.");
  expect(switchProblem("Could not open vault while a save is still pending")).toBe("Could not open vault while a save is still pending.");
  expect(switchProblem("Could not open vault", "  ")).toBe("Could not open vault.");
});
