import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addRecent, forgetVault, readRecents, placeAmong, rememberVault, type VaultRef, vaultPlace } from "./recentVaults";

const vault = (path: string, name = path): VaultRef => ({ path, name });

test("a vault just opened is first, and opening it again does not duplicate it", () => {
  const once = addRecent([vault("/tmp/a", "a"), vault("/tmp/b", "b")], vault("/tmp/c", "c"));
  expect(once.map((v) => v.path)).toEqual(["/tmp/c", "/tmp/a", "/tmp/b"]);
  const again = addRecent(once, vault("/tmp/a", "A"));
  expect(again).toEqual([
    { path: "/tmp/a", name: "A" },
    { path: "/tmp/c", name: "c" },
    { path: "/tmp/b", name: "b" },
  ]);
});

test("the list stops at the cap and drops an empty path", () => {
  const start = [vault("/tmp/a"), vault("/tmp/b"), vault("/tmp/c")];
  expect(addRecent(start, vault("/tmp/d"), 3).map((v) => v.path)).toEqual(["/tmp/d", "/tmp/a", "/tmp/b"]);
  expect(addRecent(start, vault("  ", "nope")).map((v) => v.path)).toEqual(["/tmp/a", "/tmp/b", "/tmp/c"]);
});

test("a blank name falls back to the folder name", () => {
  expect(addRecent([], { path: "/tmp/scratch/Fresh Vault", name: "  " })).toEqual([
    { path: "/tmp/scratch/Fresh Vault", name: "Fresh Vault" },
  ]);
});

test("paths are kept exactly: a folder ending in a space and its trimmed sibling stay two vaults", () => {
  const both = addRecent([vault("/tmp/grove-s1208-si-r/Vault", "Vault")], vault("/tmp/grove-s1208-si-r/Vault ", "Vault "));
  expect(both).toEqual([
    { path: "/tmp/grove-s1208-si-r/Vault ", name: "Vault " },
    { path: "/tmp/grove-s1208-si-r/Vault", name: "Vault" },
  ]);
  expect(addRecent(both, vault("/tmp/grove-s1208-si-r/Vault", "Vault")).map((v) => v.path)).toEqual([
    "/tmp/grove-s1208-si-r/Vault",
    "/tmp/grove-s1208-si-r/Vault ",
  ]);
});

beforeEach(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

test("a remembered path ending in a space reads back exactly", () => {
  rememberVault(vault("/tmp/grove-s1208-si-r/Vault", "Vault"));
  rememberVault(vault("/tmp/grove-s1208-si-r/Vault ", "Vault "));
  expect(readRecents()).toEqual([
    { path: "/tmp/grove-s1208-si-r/Vault ", name: "Vault " },
    { path: "/tmp/grove-s1208-si-r/Vault", name: "Vault" },
  ]);
});

test("a vault taken off the list is gone from it, and only that one (S1208 TE)", () => {
  for (const path of ["/tmp/a/Notes", "/tmp/b/Notes", "/tmp/b/Notes "]) rememberVault(vault(path, "Notes"));
  forgetVault("/tmp/b/Notes");
  expect(readRecents().map((v) => v.path)).toEqual(["/tmp/b/Notes ", "/tmp/a/Notes"]);
});

test("where a vault is, short enough for a menu (S1208 TE)", () => {
  expect(vaultPlace("/home/me/Notes")).toBe("/home/me");
  expect(vaultPlace("/home/me/Notes/")).toBe("/home/me");
  expect(vaultPlace("/Notes")).toBe("/");
  expect(vaultPlace("C:\\Users\\me\\Notes")).toBe("C:\\Users\\me");
  const long = vaultPlace("/home/me/Documents/archive/2026/projects/client/Notes");
  expect(long).toBe("…/archive/2026/projects/client");
  expect(long.length).toBeLessThanOrEqual(36);
});

test("two vaults of one name whose places end alike are shown in full (S1208 TE review r1)", () => {
  const tail = "Documents/archive/2026/projects/client";
  const all = [vault(`/home/me/${tail}/Notes`, "Notes"), vault(`/media/usb/${tail}/Notes`, "Notes"), vault("/srv/Notes", "Notes"), vault(`/media/usb/${tail}/Work`, "Work")];
  expect(all.map((v) => placeAmong(v, all))).toEqual([`/home/me/${tail}`, `/media/usb/${tail}`, "/srv", "…/archive/2026/projects/client"]);
});
