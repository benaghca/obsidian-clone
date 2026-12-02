import { history, undo } from "@codemirror/commands";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { expect, test } from "vitest";
import { restoreEdit, restoreSnapshot, type RestoreHost, type RestoreStatus } from "./restore";

function status(over: Partial<RestoreStatus> = {}): RestoreStatus {
  return { text: "current", dirty: false, inFlight: false, revision: 1, ...over };
}

function host(over: Partial<RestoreHost> = {}): RestoreHost & { calls: string[] } {
  const calls: string[] = [];
  let current = status();
  const base: RestoreHost = {
    exists: () => true,
    sameVault: () => true,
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
    disk: async (path) => {
      calls.push("disk");
      const now = (over.inspect ?? (() => current))(path);
      return { version: "v1", text: now.text };
    },
    commit: async (_path, text, version) => {
      calls.push(`commit:${text}:${version}`);
    },
    refresh: async (_path, text) => {
      calls.push("refresh");
      if (typeof text === "string") current = { ...current, text, dirty: false, inFlight: false };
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

test("an existing note is preserved and replaced in the editor, and not created", async () => {
  const h = host();
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open", "preserve:current:1", "disk", "commit:snapshot:v1"]);
});

test("the same text is opened and left in place so undo is not cleared", async () => {
  const h = host({ inspect: () => status({ text: "snapshot" }) });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "snapshot", "vault")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open"]);
});

test("a missing note is created and then opened", async () => {
  const h = host({ exists: () => false });
  await expect(restoreSnapshot(h, "Gone.md", "back", "", "vault")).resolves.toBe("create");
  expect(h.calls).toEqual(["create:back", "open"]);
});

test("a failed open of an existing note does not create or replace it", async () => {
  const h = host({
    open: async () => {
      throw new Error("busy");
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).rejects.toThrow("busy");
  expect(h.calls).toEqual([]);
});

test("unsaved text is confirmed and preserved before the snapshot replaces it", async () => {
  const seen = status({ text: "typed", dirty: true, revision: 4 });
  const h = host({ inspect: () => seen });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "typed", "vault")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open", "confirm", "preserve:typed:4", "disk", "commit:snapshot:v1"]);
});

test("a declined confirm does not preserve or replace", async () => {
  const h = host({
    inspect: () => status({ text: "typed", dirty: true }),
    confirmOverwrite: async () => false,
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "typed", "vault")).rejects.toThrow("cancelled");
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
  await expect(restoreSnapshot(h, "A.md", "snapshot", "typed", "vault")).rejects.toThrow("changed");
  expect(h.calls).toEqual(["open", "confirm"]);
});

test("a flush that leaves the preview text still confirms and preserves the text that was in flight", async () => {
  let inflight = true;
  const h = host({
    inspect: () => status({ inFlight: inflight, text: "current", dirty: inflight }),
    settle: async () => {
      h.calls.push("settle");
      inflight = false;
      return status({ text: "current" });
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).resolves.toBe("editor");
  expect(h.calls).toEqual(["open", "settle", "confirm", "preserve:current:1", "disk", "commit:snapshot:v1"]);
});

test("a note whose text changes while the in-flight save settles is left alone", async () => {
  const h = host({
    inspect: () => status({ inFlight: true, text: "typed", dirty: true }),
    settle: async () => {
      h.calls.push("settle");
      return status({ text: "other" });
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "typed", "vault")).rejects.toThrow("changed");
  expect(h.calls).toEqual(["open", "settle"]);
});

test("a clean note that matches the preview and differs from the snapshot is preserved without asking", async () => {
  const h = host();
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).resolves.toBe("editor");
  expect(h.calls).not.toContain("confirm");
  expect(h.calls).toContain("preserve:current:1");
});

const raced = JSON.stringify({ version: { mtime_ms: 2, size: 2, dev: 1, ino: 8 }, text: "newer" });

test("a newer disk version is preserved by the failed save, then the restore asks once and retries", async () => {
  let stage = 0;
  const h = host({
    commit: async (_path, text, version) => {
      h.calls.push(`commit:${text}:${version}`);
      if (stage === 0) {
        stage = 1;
        throw new Error(`note-changed-on-disk\n${raced}`);
      }
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).resolves.toBe("editor");
  expect(h.calls).toEqual([
    "open",
    "preserve:current:1",
    "disk",
    "commit:snapshot:v1",
    "refresh",
    "confirm",
    "commit:snapshot:" + JSON.stringify({ mtime_ms: 2, size: 2, dev: 1, ino: 8 }),
  ]);
});

test("a second disk conflict aborts without writing the snapshot over the newer file", async () => {
  const h = host({
    commit: async () => {
      h.calls.push("commit");
      throw new Error(`note-changed-on-disk\n${raced}`);
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).rejects.toThrow("changed");
  expect(h.calls.filter((call) => call.startsWith("commit"))).toHaveLength(2);
  expect(h.calls).toContain("refresh");
});

test("a disk conflict whose text could not be preserved aborts before another replace", async () => {
  const h = host({
    commit: async () => {
      h.calls.push("commit");
      throw new Error("note-changed-on-disk: couldn't preserve the file on disk");
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).rejects.toThrow("changed");
  expect(h.calls.filter((call) => call.startsWith("commit"))).toHaveLength(1);
  expect(h.calls).not.toContain("refresh");
});

test("a restore stops when the vault changes before the editor is replaced", async () => {
  let open = true;
  const h = host({
    sameVault: () => open,
    preserve: async () => {
      open = false;
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).rejects.toThrow("different vault");
  expect(h.calls).not.toContain("disk");
});

test("one undo returns to the text from before the restore", () => {
  const apply = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;
  let state = EditorState.create({ doc: "A", extensions: [history()] });
  state = apply(state, { changes: { from: 1, insert: "B" } });
  expect(state.doc.toString()).toBe("AB");
  state = apply(state, restoreEdit(state.doc.length, "snapshot"));
  expect(state.doc.toString()).toBe("snapshot");
  const view = {
    state,
    dispatch(tr: Transaction) {
      view.state = tr.state;
    },
  };
  expect(undo(view)).toBe(true);
  expect(view.state.doc.toString()).toBe("AB");
  expect(undo(view)).toBe(true);
  expect(view.state.doc.toString()).toBe("A");
});

test("disk text the editor has not seen is preserved, and its identity is what the save publishes", async () => {
  const h = host({
    disk: async () => {
      h.calls.push("disk");
      return { version: "vC", text: "from-disk" };
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).resolves.toBe("editor");
  expect(h.calls).toEqual([
    "open",
    "preserve:current:1",
    "disk",
    "confirm",
    "preserve:from-disk:1",
    "commit:snapshot:vC",
  ]);
});

test("an edit during the disk read does not commit", async () => {
  let revision = 1;
  const h = host({
    inspect: () => status({ revision, text: revision === 1 ? "current" : "typed" }),
    disk: async () => {
      h.calls.push("disk");
      revision = 2;
      return { version: "v1", text: "current" };
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).rejects.toThrow("changed");
  expect(h.calls).not.toContain("commit:snapshot:v1");
  expect(h.calls.filter((call) => call.startsWith("commit"))).toHaveLength(0);
});

test("an edit during a disk conflict is left dirty and is not refreshed", async () => {
  let dirty = false;
  const h = host({
    inspect: () => status({ dirty, revision: dirty ? 2 : 1, text: dirty ? "typed-more" : "current" }),
    commit: async () => {
      h.calls.push("commit");
      dirty = true;
      throw new Error(`note-changed-on-disk\n${raced}`);
    },
  });
  await expect(restoreSnapshot(h, "A.md", "snapshot", "current", "vault")).rejects.toThrow("changed");
  expect(h.calls).not.toContain("refresh");
  expect(h.calls.filter((call) => call === "commit")).toHaveLength(1);
});
