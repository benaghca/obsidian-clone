import { beforeEach, expect, test, vi } from "vitest";
import { api, type Backlink } from "../api";
import { sealWrites, unsealWrites } from "../saveSeal";
import { resetBackendRootForTests, setBackendRoot, setPageVault } from "../vaultRoot";
import type { Workspace } from "../workspace";
import { noteBacklinks, VaultMoved } from "./backlinks";

vi.mock("../api", () => ({ api: { backlinks: vi.fn() } }));
beforeEach(() => {
  vi.resetAllMocks();
  resetBackendRootForTests();
  unsealWrites();
});
const workspace = () => ({ vault: { files: [], links: { outgoing: {} } } }) as unknown as Workspace;

test("shares one targeted read for the status bar and pane until the file/link snapshot changes", async () => {
  const ws = workspace();
  vi.mocked(api.backlinks).mockResolvedValue({ "A.md": [{ from: "Source.md", line: 1, text: "[[A]]" }] });
  const read = noteBacklinks(ws), first = read("A.md");
  expect(read("A.md")).toBe(first);
  expect(await first).toHaveLength(1);
  expect(api.backlinks).toHaveBeenCalledExactlyOnceWith(["A.md"]);
  expect(await read("B.md")).toEqual([]);
  ws.vault.links = { outgoing: {} };
  await read("A.md");
  ws.vault.files = [];
  await read("A.md");
  expect(api.backlinks).toHaveBeenCalledTimes(4);
});

test("an old failed reply cannot evict a newer cached read", async () => {
  let reject!: (reason: unknown) => void;
  const old = new Promise<Record<string, Backlink[]>>((_resolve, no) => { reject = no; });
  vi.mocked(api.backlinks).mockReturnValueOnce(old).mockResolvedValue({});
  const ws = workspace(), read = noteBacklinks(ws);
  const first = read("A.md").catch(() => null);
  ws.vault.links = { outgoing: {} };
  const latest = read("A.md");
  await latest;
  reject(new Error("stale")); await first;
  expect(read("A.md")).toBe(latest);
  expect(api.backlinks).toHaveBeenCalledTimes(2);
});

test("no read starts while a vault switch holds the page, and none is kept", async () => {
  setBackendRoot("/old"); setPageVault("/old");
  vi.mocked(api.backlinks).mockResolvedValue({ "A.md": [{ from: "New.md", line: 1, text: "[[A]]" }] });
  const read = noteBacklinks(workspace());
  sealWrites();
  await expect(read("A.md")).rejects.toBeInstanceOf(VaultMoved);
  unsealWrites();
  // The backend moved to the destination; this page still shows the old vault.
  setBackendRoot("/new");
  await expect(read("A.md")).rejects.toBeInstanceOf(VaultMoved);
  expect(api.backlinks).not.toHaveBeenCalled();
  // Rolled back: reads run again.
  setBackendRoot("/old");
  expect(await read("A.md")).toHaveLength(1);
  expect(api.backlinks).toHaveBeenCalledOnce();
});

test("a reply that lands after the backend moved is neither shown nor cached", async () => {
  setBackendRoot("/old"); setPageVault("/old");
  let answer!: (found: Record<string, Backlink[]>) => void;
  vi.mocked(api.backlinks)
    .mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }))
    .mockResolvedValue({ "A.md": [] });
  const read = noteBacklinks(workspace());
  const first = read("A.md");
  setBackendRoot("/new");
  answer({ "A.md": [{ from: "Destination only.md", line: 1, text: "[[A]]" }] });
  await expect(first).rejects.toBeInstanceOf(VaultMoved);
  // The switch rolls back: the dropped reply is not served from the cache.
  setBackendRoot("/old");
  expect(await read("A.md")).toEqual([]);
  expect(api.backlinks).toHaveBeenCalledTimes(2);
});

test("a cached read from one backend vault is not served once the backend is another", async () => {
  setBackendRoot("/old"); setPageVault("/old");
  vi.mocked(api.backlinks)
    .mockResolvedValueOnce({ "A.md": [{ from: "Old.md", line: 1, text: "[[A]]" }] })
    .mockResolvedValue({ "A.md": [] });
  const read = noteBacklinks(workspace());
  expect(await read("A.md")).toHaveLength(1);
  // Same page, same snapshots, but the backend root changed and this page owns it.
  setBackendRoot("/other"); setPageVault("/other");
  expect(await read("A.md")).toEqual([]);
  expect(api.backlinks).toHaveBeenCalledTimes(2);
});

test("a reply sent before a switch that lands after a rollback to the same vault is dropped", async () => {
  setBackendRoot("/old"); setPageVault("/old");
  let answer!: (found: Record<string, Backlink[]>) => void;
  vi.mocked(api.backlinks)
    .mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }))
    .mockResolvedValue({ "A.md": [{ from: "Old.md", line: 1, text: "[[A]]" }] });
  const read = noteBacklinks(workspace());
  const first = read("A.md");
  // The native command may run against the destination; the switch then rolls back.
  sealWrites();
  setBackendRoot("/new");
  setBackendRoot("/old");
  unsealWrites();
  answer({ "A.md": [{ from: "Destination only.md", line: 1, text: "[[A]]" }] });
  await expect(first).rejects.toBeInstanceOf(VaultMoved);
  // Same root, same snapshots as before: the destination answer was not kept.
  expect(await read("A.md")).toEqual([{ from: "Old.md", line: 1, text: "[[A]]" }]);
  expect(api.backlinks).toHaveBeenCalledTimes(2);
});

test("in a peer window, a reply sent before BARRIER that lands after THAW is dropped and not cached", async () => {
  setBackendRoot("/old"); setPageVault("/old");
  let answer!: (found: Record<string, Backlink[]>) => void;
  vi.mocked(api.backlinks)
    .mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }))
    .mockResolvedValue({ "A.md": [{ from: "Old.md", line: 1, text: "[[A]]" }] });
  const read = noteBacklinks(workspace());
  const first = read("A.md");
  // The peer's own root marker stays at /old: it only seals and unseals.
  sealWrites();
  unsealWrites();
  answer({ "A.md": [{ from: "Destination only.md", line: 1, text: "[[A]]" }] });
  await expect(first).rejects.toBeInstanceOf(VaultMoved);
  // Same root and snapshots: the pending entry is not reused for the next read.
  expect(await read("A.md")).toEqual([{ from: "Old.md", line: 1, text: "[[A]]" }]);
  expect(api.backlinks).toHaveBeenCalledTimes(2);
});

test("a valid read survives an initiator aborting the switch before it sealed", async () => {
  setBackendRoot("/old"); setPageVault("/old");
  let answer!: (found: Record<string, Backlink[]>) => void;
  vi.mocked(api.backlinks).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  const read = noteBacklinks(workspace());
  const first = read("A.md");
  // A peer refused BARRIER: the initiator unseals without having sealed; the backend never moved.
  unsealWrites();
  answer({ "A.md": [{ from: "Old.md", line: 1, text: "[[A]]" }] });
  expect(await first).toEqual([{ from: "Old.md", line: 1, text: "[[A]]" }]);
  expect(read("A.md")).toBe(first);
  expect(api.backlinks).toHaveBeenCalledOnce();
});
