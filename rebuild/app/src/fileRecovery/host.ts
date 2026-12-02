// The app's restore host. An open note is changed in the editor (one undo
// step, then the usual save). A missing note is created, then opened. Text
// that would be replaced is snapshotted first. The save carries the disk
// version captured for this vault.

import { api, type DiskVersion } from "../api";
import { createNote } from "../fileOps";
import { backendRoot, pageVault } from "../vaultRoot";
import type { Workspace } from "../workspace";
import { restoreEdit, type RestoreHost, type RestoreStatus } from "./restore";

export function recoveryHost(ws: Workspace, vault: string): RestoreHost {
  const inspect = (path: string): RestoreStatus => ws.editors.recoveryStatus(path);
  const sameVault = (): boolean => {
    if (!vault || backendRoot() !== vault) return false;
    const page = pageVault();
    return page === "" || page === vault;
  };
  return {
    exists: (path) => ws.vault.files.some((file) => file.path === path && !file.is_dir),
    sameVault: () => sameVault(),
    inspect,
    settle: async (path) => {
      await ws.editors.flush((note) => note === path);
      return inspect(path);
    },
    confirmOverwrite: (path) => Promise.resolve(window.confirm(`Restore this snapshot over unsaved changes in ${path}? The current text is kept in File recovery.`)),
    preserve: async (path, text, revision) => {
      if (!sameVault()) throw new Error("File recovery is for a different vault.");
      const before = inspect(path);
      if (before.revision !== revision || before.text !== text) throw new Error("The note changed.");
      await api.preserveSnapshot(vault, path, text);
      const after = inspect(path);
      if (after.revision !== revision || after.text !== text) throw new Error("The note changed.");
    },
    open: (path) => ws.open(path).then(() => undefined),
    disk: async (path) => {
      if (!sameVault()) throw new Error("File recovery is for a different vault.");
      const disk = await api.noteVersion(vault, path);
      if (!sameVault()) throw new Error("File recovery is for a different vault.");
      if (!disk) return null;
      return { version: JSON.stringify(disk.version), text: disk.text };
    },
    commit: async (path, text, version, revision, editorText, approved) => {
      if (!sameVault()) throw new Error("File recovery is for a different vault.");
      const now = inspect(path);
      if (now.revision !== revision || now.text !== editorText) throw new Error("The note changed.");
      const doc = ws.editors.doc(path);
      if (!doc) throw new Error(`Couldn't open ${path}`);
      const expected = JSON.parse(version) as DiskVersion;
      ws.editors.armRestore(path, expected, vault, approved);
      if (doc.toString() !== text) ws.editors.change(path, restoreEdit(doc.length, text));
      const ok = await ws.editors.flush((note) => note === path);
      if (!ok) throw new Error("Couldn't save the restored note.");
    },
    refresh: async (path, text, revision) => {
      if (!sameVault()) throw new Error("File recovery is for a different vault.");
      let body = text;
      if (body === null) {
        body = await api.readNote(path, vault);
        if (!sameVault()) throw new Error("File recovery is for a different vault.");
      }
      if (inspect(path).revision !== revision) throw new Error("The note changed.");
      ws.editors.acceptDisk(path, body, revision);
    },
    create: (path, text) => createNote(ws, path, text, vault, vault).then(() => undefined),
  };
}
