import { expect, test } from "vitest";
import { restoreSnapshot, type RestoreHost, type RestoreStatus } from "./restore";

function status(over: Partial<RestoreStatus> = {}): RestoreStatus {
  return { text: "current", dirty: false, inFlight: false, revision: 1, ...over };
}

function host(over: Partial<RestoreHost> = {}): RestoreHost & { calls: string[] } {
  const calls: string[] = [];
  let current = status();
  const base: RestoreHost = {
    exists: () => true,
    inspect: () => current,
    settle: async () => {
      calls.push("settle");
      current = { ...current, inFlight: false };
      return current;
    },
    confirmOverwrite: async () => {
      calls.push("confirm");
      return true;
    },
    preserve: async (_path, text, revision) => {
      calls.push(`preserve:${text}:${revision}`);
    },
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
  return {
    calls,
    ...base,
    ...over,
    inspect: over.inspect ?? (() => current),
    settle: over.settle ?? base.settle,
  };
}

test("an existing note is opened and replaced in the editor, and not created", async () => {
  const h = host();
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open", "replace:snapshot"]);
});

test("the same text is opened and left in place so undo is not cleared", async () => {
  const h = host({ inspect: () => status({ text: "snapshot" }) });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "snapshot")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open"]);
});

test("a missing note is created and then opened", async () => {
  const h = host({ exists: () => false });
  await expect(restoreSnapshot(h, "Gone.md", "back", "")).resolves.toBe("create");
  expect(h.calls).toEqual(["create:back", "open"]);
});

test("a failed open of an existing note does not create or replace it", async () => {
  const h = host({
    open: async () => {
      throw new Error("busy");
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current")).rejects.toThrow("busy");
  expect(h.calls).toEqual([]);
});

test("unsaved text is confirmed and preserved before the snapshot replaces it", async () => {
  const seen = status({ text: "typed", dirty: true, revision: 4 });
  const h = host({ inspect: () => seen });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "typed")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open", "confirm", "preserve:typed:4", "replace:snapshot"]);
});

test("a declined confirm does not preserve or replace", async () => {
  const h = host({
    inspect: () => status({ text: "typed", dirty: true }),
    confirmOverwrite: async () => false,
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "typed")).rejects.toThrow("cancelled");
  expect(h.calls).toEqual(["open"]);
});

test("a document that changed during preserve is not replaced", async () => {
  let revision = 2;
  const h = host({
    inspect: () => status({ text: "typed", dirty: true, revision }),
    preserve: async () => {
      revision = 3;
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "typed")).rejects.toThrow("changed");
  expect(h.calls).toEqual(["open", "confirm"]);
});

test("an in-flight save settles before a clean preview is replaced", async () => {
  let inflight = true;
  const h = host({
    inspect: () => status({ inFlight: inflight, text: "current" }),
    settle: async () => {
      inflight = false;
      return status({ text: "current" });
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current")).resolves.toBe("editor");
  expect(h.calls[0]).toBe("open");
  expect(h.calls.at(-1)).toBe("replace:snapshot");
  expect(h.calls).not.toContain("confirm");
});
