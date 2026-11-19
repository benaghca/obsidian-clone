// Restore one snapshot through the editor when the note is still in the vault,
// so the change is undoable and saved on the normal path. A missing note is
// created, then opened. Nothing here writes over an open editor.

export interface RestoreHost {
  exists(path: string): boolean;
  currentText(path: string): string | null;
  open(path: string): Promise<void>;
  replaceInEditor(path: string, text: string): void;
  create(path: string, text: string): Promise<void>;
}

/**
 * Put `text` back into `path`.
 * An existing note is opened and replaced in the editor only when the text differs.
 * A missing note is created, then opened. If opening an existing note fails, the
 * snapshot is not written by another path.
 */
export async function restoreSnapshot(host: RestoreHost, path: string, text: string): Promise<"editor" | "create"> {
  if (!host.exists(path)) {
    await host.create(path, text);
    await host.open(path);
    return "create";
  }
  await host.open(path);
  const current = host.currentText(path);
  if (current === null) throw new Error(`Couldn't open ${path}`);
  if (current !== text) host.replaceInEditor(path, text);
  return "editor";
}
