// Restore one snapshot through the editor when the note is still in the vault,
// so the change is undoable and saved on the normal path. A missing note is
// created, then opened. Unsaved text is confirmed and stored before it is replaced.

export interface RestoreStatus {
  text: string | null;
  dirty: boolean;
  inFlight: boolean;
  revision: number;
}

export interface RestoreHost {
  exists(path: string): boolean;
  inspect(path: string): RestoreStatus;
  /** Wait until an in-flight save settles, then look again. */
  settle(path: string): Promise<RestoreStatus>;
  confirmOverwrite(path: string): Promise<boolean>;
  /** Durably keep `text` before the editor is replaced. Throws if it did not land. */
  preserve(path: string, text: string, revision: number): Promise<void>;
  open(path: string): Promise<void>;
  replaceInEditor(path: string, text: string): void;
  create(path: string, text: string): Promise<void>;
}

/**
 * Put `text` back into `path`.
 * `preview` is the current note text the comparison showed. A dirty note, a
 * save still in flight, or a document that no longer matches that preview
 * asks first and keeps the current text. If the document changes again while
 * that is happening, the restore stops and the editor is left alone.
 */
export async function restoreSnapshot(
  host: RestoreHost,
  path: string,
  text: string,
  preview: string,
): Promise<"editor" | "create"> {
  if (!host.exists(path)) {
    await host.create(path, text);
    await host.open(path);
    return "create";
  }
  await host.open(path);
  let status = host.inspect(path);
  if (status.text === null) throw new Error(`Couldn't open ${path}`);
  if (status.inFlight) {
    status = await host.settle(path);
    if (status.text === null) throw new Error(`Couldn't open ${path}`);
  }
  const changed = status.dirty || status.inFlight || status.text !== preview;
  if (changed) {
    if (!(await host.confirmOverwrite(path))) throw new Error("Restore cancelled.");
    const revision = status.revision;
    const keep = status.text ?? "";
    if (changedAgain(host, path, revision, keep)) throw new Error("The note changed.");
    await host.preserve(path, keep, revision);
    if (changedAgain(host, path, revision, keep)) throw new Error("The note changed.");
    status = host.inspect(path);
  } else if (changedAgain(host, path, status.revision, status.text ?? "")) {
    throw new Error("The note changed.");
  }
  if (status.text !== text) host.replaceInEditor(path, text);
  return "editor";
}

function changedAgain(host: RestoreHost, path: string, revision: number, text: string): boolean {
  const now = host.inspect(path);
  return now.revision !== revision || now.text !== text;
}
