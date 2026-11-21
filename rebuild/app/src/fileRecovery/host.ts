// The app's restore host. An open note is changed in the editor (undoable,
// then the usual save). A missing note is created, then opened. Unsaved text
// is snapshotted before that replacement.

import { api } from "../api";
import { createNote } from "../fileOps";
import type { Workspace } from "../workspace";
import type { RestoreHost, RestoreStatus } from "./restore";

export function recoveryHost(ws: Workspace): RestoreHost {
  const inspect = (path: string): RestoreStatus => ws.editors.recoveryStatus(path);
  return {
    exists: (path) => ws.vault.files.some((file) => file.path === path && !file.is_dir),
    inspect,
    settle: async (path) => {
      await ws.editors.flush((note) => note === path);
      return inspect(path);
    },
    confirmOverwrite: (path) => Promise.resolve(window.confirm(`Restore this snapshot over unsaved changes in ${path}? The current text is kept in File recovery.`)),
    preserve: async (path, text, revision) => {
      const before = inspect(path);
      if (before.revision !== revision || before.text !== text) throw new Error("The note changed.");
      await api.preserveSnapshot(path, text);
      const after = inspect(path);
      if (after.revision !== revision || after.text !== text) throw new Error("The note changed.");
    },
    open: (path) => ws.open(path).then(() => undefined),
    replaceInEditor: (path, text) => {
      const doc = ws.editors.doc(path);
      if (!doc) throw new Error(`Couldn't open ${path}`);
      ws.editors.change(path, { changes: { from: 0, to: doc.length, insert: text } });
    },
    create: (path, text) => createNote(ws, path, text).then(() => undefined),
  };
}
