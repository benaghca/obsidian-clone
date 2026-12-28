// Two pages, one backend. Only vault notifications, the file list and the
// window bus cross the boundary. In particular, no shared save listeners.
import { expect, test, vi } from "vitest";
import { api } from "../api";
import { attachCanvas } from "../canvas/pending";
import { attachDrawing } from "../drawing/pending";
import { listeners } from "../listeners";
import { installPathBarrier, usePathPeers } from "../pathBarrier";
import { localSaveBus } from "../vaultSwitch";
import type { Workspace } from "../workspace";
import { updateLinks } from "./update";

vi.mock("../api", () => ({
  isTauri: false,
  api: { readNote: vi.fn(), writeNote: vi.fn(), noteVersion: vi.fn(), listFiles: vi.fn() },
}));

test.each(["canvas", "excalidraw"])("another window saves or preserves the only %s link through completion", async ext => {
  vi.resetModules();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const peerCanvas = await import("../canvas/pending");
  const peerDrawing = await import("../drawing/pending");
  const peerLinks = await import("./update");
  expect(peerLinks.updateLinks).not.toBe(updateLinks);
  const path = "Board." + ext, second = "Second.canvas";
  const copy = "Board (conflicted copy 2026-12-28 0910) 2." + ext;
  const plain = JSON.stringify({ [ext === "canvas" ? "nodes" : "elements"]: [{ type: "text", text: "plain" }] });
  const linked = plain.replace("plain", "peer [[Old]]");
  const match = '{"nodes":[{"type":"text","text":"[[Old]]"}]}';
  const ref = (path: string) => ({ path, name: path.replace(/\.md$/, "") });
  const before = ["Old.md", path, second].map(ref);
  const bus = localSaveBus();
  const peer = { vault: { path: "" } } as Workspace;
  const ops = {
    hold() {}, release() {}, flush: async () => true, retarget() {}, discard() {},
    surfaces: () => peerLinks.boardSnapshots(peer),
  };
  await installPathBarrier(ops, { bus, self: "popout" });
  try {
    for (const when of [
      "question", "discovery", "last write", "version", "restored", "decline", "pending",
      "listed copy", "create", "unlisted copy", "late copy", "unread copy", "journal", "exchange",
    ]) {
      usePathPeers({ bus, self: "main", others: when === "exchange" ? [] : ["popout"] });
      const original = when === "restored" || when === "version" ? linked : plain;
      const lone = when === "discovery" || when === "listed copy" || when === "journal";
      const disk = new Map([[path, original], [second, lone ? "{}" : match]]);
      const files = ["New.md", path, second].map(ref);
      const modified = listeners<[string]>();
      const change = listeners<[string, string[]]>();
      let published: (() => void) | undefined;
      const ws = {
        vault: {
          path: "", notes: [files[0]], fileRefs: () => files,
          onModified: modified.on, onDiskChange: change.on,
          written(file: string) { modified.emit(file); },
        },
        editors: { text: (file: string) => api.readNote(file), doc() {} },
        onMove: () => () => {},
      } as unknown as Workspace;
      const attach = when === "exchange" ? (ext === "canvas" ? attachCanvas : attachDrawing)
        : (ext === "canvas" ? peerCanvas.attachCanvas : peerDrawing.attachDrawing);
      const owner = attach(path);
      owner.setBase(original);
      const save = async () => {
        owner.setBase(disk.get(path)!);
        owner.setText(when === "exchange" ? plain.replace("plain", "mine") : linked);
        owner.touch();
        if (when !== "pending") expect(await owner.flush()).toBe(true);
      };
      if (when === "listed copy") { disk.set(copy, linked); files.push(ref(copy)); }
      if (when === "journal") published = peerLinks.publishingBoardCopy(peer, path, linked);
      vi.mocked(api.listFiles).mockImplementation(async () => [...disk.keys()].filter(name => when !== "create" || name !== copy).map(name => ({
        name, path: name, is_dir: false, size: 1, mtime_ms: 1, ctime_ms: 1,
      })));
      vi.mocked(api.readNote).mockImplementation(async file => {
        if (when === "unread copy" && file === copy) throw new Error("unavailable");
        const text = disk.get(file)!;
        // A peer creates a copy while the last modified board is being rechecked.
        if (when === "late copy" && file === path && text === " " + plain) disk.set(copy, linked);
        if (when === "discovery" && file === path && text === plain) await save();
        return text;
      });
      vi.mocked(api.noteVersion).mockImplementation(async (_, file) => {
        const text = disk.get(file)!;
        // A stale no-op has no conditional write to reject it.
        if (when === "version" && file === path && text === plain) await save();
        return { text, version: { mtime_ms: 1, size: 1, dev: 1, ino: 1 } };
      });
      vi.mocked(api.writeNote).mockImplementation(async (file, text, expected) => {
        disk.set(file, text);
        if (!expected) {
          if (when === "exchange") {
            disk.set(copy, linked);
            throw new Error("note-saved-other-kept\n" + copy);
          }
          if (when === "last write") change.emit("modify", [file]);
          else modified.emit(file);
        } else if (file === second) {
          if (when === "late copy") { disk.set(path, " " + plain); modified.emit(path); }
          if (when === "last write" || when === "restored") await save();
          if (["create", "unlisted copy", "unread copy"].includes(when)) {
            disk.set(copy, linked);
            if (when === "create") change.emit("create", [copy]);
          }
        }
      });
      const failed = vi.fn();
      const ask = vi.fn(async () => {
        if (when === "version") disk.set(path, plain);
        if (["question", "decline", "pending", "exchange"].includes(when)) await save();
        return when !== "decline";
      });
      try {
        const count = await updateLinks(ws, "Old.md", "New.md", before, [], { format: "shortest", wikilinks: true }, ask, failed);
        const changed = ["question", "discovery", "last write", "version", "restored"].includes(when);
        const warn = ["restored", "pending", "listed copy", "create", "unlisted copy", "late copy", "unread copy", "journal", "exchange"].includes(when);
        const matches = original === linked ? 2 : 1;
        expect.soft(ask, when).toHaveBeenCalledWith(matches, matches);
        expect.soft(count, when).toBe(Number(!lone && when !== "decline") + Number(changed));
        expect.soft(disk.get(second), when).toBe(lone ? "{}" : when === "decline" ? match : match.replace("Old", "New"));
        expect.soft(disk.get(path), when).toBe(when === "restored" || when === "decline" ? linked
          : changed ? linked.replace("Old", "New") : when === "exchange" ? plain.replace("plain", "mine") : when === "late copy" ? " " + plain : plain);
        expect.soft(failed.mock.calls, when).toEqual(warn ? [[[path]]] : []);
        if (["listed copy", "create", "unlisted copy", "late copy", "unread copy", "exchange"].includes(when)) expect.soft(disk.get(copy), when).toBe(linked);
        if (when === "pending") expect.soft(owner.text()).toBe(linked);
      } finally {
        published?.();
        owner.drop();
        owner.detach();
        await Promise.resolve();
      }
    }
  } finally { usePathPeers(undefined); vi.unstubAllGlobals(); }
});

test.each(["canvas", "excalidraw"])("discovers new %s paths and private edits during confirmation", async ext => {
  vi.resetModules();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const canvas = await import("../canvas/pending");
  const drawing = await import("../drawing/pending");
  const peerLinks = await import("./update");
  const bus = localSaveBus();
  const peer = { vault: { path: "" } } as Workspace;
  let whileWaiting = () => {};
  const inputs = listeners<[string]>();
  await installPathBarrier({
    hold() {}, release() {}, flush: async () => true, retarget() {}, discard() {},
    surfaces: () => peerLinks.boardSnapshots(peer), watchSurfaces: inputs.on,
  }, { bus, self: "popout" });
  await installPathBarrier({
    hold() {}, release() {}, flush: async () => true, retarget() {}, discard() {},
    surfaces: () => { whileWaiting(); return []; },
  }, { bus, self: "second" });
  usePathPeers({ bus, self: "main", others: ["popout", "second"] });
  const path = "New board." + ext, copy = "New board (conflicted copy 2026-12-28 0910)." + ext;
  const plain = JSON.stringify({ [ext === "canvas" ? "nodes" : "elements"]: [{ type: "text", text: "plain" }] });
  const linked = plain.replace("plain", "peer [[Old]]");
  const ref = (path: string) => ({ path, name: path.replace(/\.md$/, "") });
  try {
    for (const when of ["index", "create", "private", "copy", "first board", "during index", "during peer", "during save", "private copy"]) {
      const trigger = when === "first board" ? "Source.md" : "Source.canvas";
      const existing = when.startsWith("during") ? [path] : [];
      const before = ["Old.md", trigger, ...existing].map(ref), files = ["New.md", trigger, ...existing].map(ref);
      const disk = new Map([[trigger, trigger.endsWith(".md") ? "[[Old]]" : '{"nodes":[{"type":"text","text":"[[Old]]"}]}']]);
      if (existing.length) disk.set(path, plain);
      const change = listeners<[string, string[]]>();
      const ws = {
        vault: { path: "", notes: files.filter(f => f.path.endsWith(".md")), fileRefs: () => files,
          onDiskChange: change.on, onModified: listeners<[string]>().on, written() {} },
        editors: { text: (file: string) => api.readNote(file), doc() {} },
        onMove: () => () => {},
      } as unknown as Workspace;
      const heldPath = when === "private copy" ? copy : path;
      const owner = (ext === "canvas" ? canvas.attachCanvas : drawing.attachDrawing)(heldPath);
      let live = "";
      const untrack = drawing.trackDrawing({ path: heldPath, liveText: () => live, save: async () => {} });
      const edit = () => {
        owner.setBase(plain);
        if (ext === "excalidraw") live = "[[Old]]";
        else { owner.setText(linked); owner.touch(); }
      };
      let indexed = false;
      whileWaiting = () => {
        if (when === "during peer" && indexed && !owner.dirty && !live) {
          edit();
          inputs.emit(path);
        }
      };
      vi.mocked(api.readNote).mockImplementation(async file => disk.get(file)!);
      vi.mocked(api.noteVersion).mockImplementation(async (_, file) => ({
        text: disk.get(file)!, version: { mtime_ms: 1, size: 1, dev: 1, ino: 1 },
      }));
      vi.mocked(api.writeNote).mockImplementation(async (file, text) => { disk.set(file, text); });
      vi.mocked(api.listFiles).mockImplementation(async () => {
        indexed = !!disk.get(trigger)?.includes("[[New]]");
        if (when === "during save" && indexed && (live || owner.dirty)) {
          disk.set(path, linked);
          live = "";
          owner.drop();
        }
        if (when === "during index" && indexed && !owner.dirty && !live) edit();
        return [...disk.keys()].filter(file => when !== "create" || file !== path).map(name => ({
          name, path: name, is_dir: false, size: 1, mtime_ms: 1, ctime_ms: 1,
        }));
      });
      const failed = vi.fn();
      const ask = vi.fn(async () => {
        disk.set(path, ["index", "create", "first board"].includes(when) ? linked : plain);
        if (when === "private copy") disk.set(copy, plain);
        if (when === "create") change.emit("create", [path]);
        if (when === "copy") disk.set(copy, linked);
        if (["private", "private copy", "during save"].includes(when)) edit();
        return true;
      });
      try {
        const count = await updateLinks(ws, "Old.md", "New.md", before, trigger.endsWith(".md") ? [trigger] : [],
          { format: "shortest", wikilinks: true }, ask, failed);
        const warn = ["private", "private copy", "copy", "during index", "during peer"].includes(when);
        expect.soft(ask, when).toHaveBeenCalledWith(1, 1);
        expect.soft(failed.mock.calls, when).toEqual(warn ? [[[path]]] : []);
        expect.soft(disk.get(path), when).toBe(warn ? plain : linked.replace("Old", "New"));
        expect.soft(count, when).toBe(warn ? 1 : 2);
        if (when === "copy") expect.soft(disk.get(copy)).toBe(linked);
        if (when === "private copy") expect.soft(disk.get(copy)).toBe(plain);
        expect.soft(inputs.size).toBe(0);
      } finally { untrack(); owner.drop(); owner.detach(); }
    }
  } finally { usePathPeers(undefined); vi.unstubAllGlobals(); }
});

test("a peer recognizes coalesced card and link writes but preserves a divergent edit", async () => {
  vi.resetModules();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const canvas = await import("../canvas/pending");
  const peerLinks = await import("./update");
  const peer = { vault: { path: "" } } as Workspace;
  const bus = localSaveBus();
  await installPathBarrier({
    hold() {}, release() {}, flush: async () => true, retarget() {}, discard() {},
    surfaces: () => peerLinks.boardSnapshots(peer), links: request => peerLinks.peerBoardLinks(peer, request),
  }, { bus, self: "popout" });
  usePathPeers({ bus, self: "main", others: ["popout"] });
  const path = "Peer.canvas";
  const base = '{"nodes":[{"id":"t","type":"text","text":"[[Old]]"},{"id":"f","type":"file","file":"Old.md"}]}';
  const mine = base.replace("[[", "mine [[");
  const ref = (path: string) => ({ path, name: path.replace(/\.md$/, "") });
  const before = ["Old.md", path].map(ref), files = ["New.md", path].map(ref);
  const ws = {
    vault: { path: "", notes: [files[0]], fileRefs: () => files, written() {} },
    editors: { text: (file: string) => api.readNote(file) }, onMove: () => () => {},
  } as unknown as Workspace;
  vi.mocked(api.listFiles).mockImplementation(async () => files.map(f => ({
    ...f, is_dir: false, size: 1, mtime_ms: 1, ctime_ms: 1,
  })));
  try {
    for (const divergent of [false, true]) {
      const copies: string[] = [];
      canvas.useCanvasCopies((_path, text) => { copies.push(text); return true; });
      const owner = canvas.attachCanvas(path);
      owner.setBase(base);
      owner.setText(mine);
      owner.touch();
      let disk = base.replace("Old.md", "New.md");
      if (divergent) disk = disk.replace("[[", "outside [[");
      vi.mocked(api.readNote).mockImplementation(async () => disk);
      vi.mocked(api.noteVersion).mockImplementation(async () => ({
        text: disk, version: { mtime_ms: 1, size: 1, dev: 1, ino: 1 },
      }));
      vi.mocked(api.writeNote).mockImplementation(async (_file, text) => {
        disk = text;
        // The peer can observe this before the sender gets its write reply.
        canvas.boardChanged(path, text);
      });
      const failed = vi.fn();
      try {
        expect(await updateLinks(ws, "Old.md", "New.md", before, [], { format: "shortest", wikilinks: true }, null, failed)).toBe(1);
        expect.soft(owner.base).toBe(disk);
        expect.soft(copies).toEqual(divergent ? [mine] : []);
        expect.soft(failed.mock.calls).toEqual(divergent ? [[[path]]] : []);
        expect.soft(owner.dirty).toBe(!divergent);
        if (!divergent) expect.soft(owner.text()).toBe(mine.replaceAll("Old", "New"));
        expect.soft(disk).toBe((divergent ? base.replace("[[", "outside [[") : base).replaceAll("Old", "New"));
      } finally { owner.drop(); owner.detach(); await Promise.resolve(); }
    }
  } finally { usePathPeers(undefined); vi.unstubAllGlobals(); }
});
