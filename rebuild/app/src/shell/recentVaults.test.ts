import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addRecent, readRecents, rememberVault, type VaultRef } from "./recentVaults";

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
