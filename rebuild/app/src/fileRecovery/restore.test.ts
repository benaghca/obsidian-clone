import { expect, test } from "vitest";
import { restoreSnapshot, type RestoreHost } from "./restore";

function host(over: Partial<RestoreHost> = {}): RestoreHost & { calls: string[] } {
  const calls: string[] = [];
  const base: RestoreHost = {
    exists: () => true,
    currentText: () => "current",
    open: async () => {
      calls.push("open");
    },
    replaceInEditor: (_path, text) => {
      calls.push(`replace:${text}`);
    },
    create: async (_path, text) => {
      calls.push(`create:${text}`);
    },
  };
  return { calls, ...base, ...over };
}

test("an existing note is opened and replaced in the editor, and not created", async () => {
  const h = host();
  await expect(restoreSnapshot(h, "A.md", "snapshot")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open", "replace:snapshot"]);
});

test("the same text is opened and left in place so undo is not cleared", async () => {
  const h = host({ currentText: () => "snapshot" });
  await expect(restoreSnapshot(h, "A.md", "snapshot")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open"]);
});

test("a missing note is created and then opened", async () => {
  const h = host({ exists: () => false });
  await expect(restoreSnapshot(h, "Gone.md", "back")).resolves.toBe("create");
  expect(h.calls).toEqual(["create:back", "open"]);
});

test("a failed open of an existing note does not create or replace it", async () => {
  const h = host({
    open: async () => {
      throw new Error("busy");
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot")).rejects.toThrow("busy");
  expect(h.calls).toEqual([]);
});
