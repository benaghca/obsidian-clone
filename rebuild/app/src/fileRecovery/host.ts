// The app's restore host. An open note is changed in the editor (undoable,
// then the usual save). A missing note is created, then opened.

import { createNote } from "../fileOps";
import type { Workspace } from "../workspace";
import type { RestoreHost } from "./restore";

export function recoveryHost(ws: Workspace): RestoreHost {
  return {
    exists: (path) => ws.vault.files.some((file) => file.path === path && !file.is_dir),
    currentText: (path) => ws.editors.doc(path)?.toString() ?? null,
    open: (path) => ws.open(path).then(() => undefined),
    replaceInEditor: (path, text) => {
      const doc = ws.editors.doc(path);
      if (!doc) throw new Error(`Couldn't open ${path}`);
      ws.editors.change(path, { changes: { from: 0, to: doc.length, insert: text } });
    },
    create: (path, text) => createNote(ws, path, text).then(() => undefined),
  };
}
