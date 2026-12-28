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
