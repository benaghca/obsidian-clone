// Restore one snapshot through the editor when the note is still in the vault,
// so the change is undoable and saved on the normal path. A missing note is
// created, then opened. Text that differs from the snapshot is stored first,
// including a clean note and text that was only dirty or in flight before the
// flush that prepared the restore.

import { isolateHistory } from "@codemirror/commands";
import type { TransactionSpec } from "@codemirror/state";

export interface RestoreStatus {
  text: string | null;
  dirty: boolean;
  inFlight: boolean;
  revision: number;
}

/** Identity and text read from one descriptor. `version` is the JSON form of that identity. */
export interface DiskView {
  version: string;
  text: string | null;
}

export interface RestoreHost {
  exists(path: string): boolean;
  /** The restore is still aimed at the vault that opened it. */
  sameVault(vault: string): boolean;
  inspect(path: string): RestoreStatus;
  /** Wait until an in-flight save settles, then look again. */
  settle(path: string): Promise<RestoreStatus>;
  confirmOverwrite(path: string): Promise<boolean>;
  /** Durably keep `text` before the editor is replaced. Throws if it did not land. */
  preserve(path: string, text: string, revision: number): Promise<void>;
  open(path: string): Promise<void>;
  /** Text and identity from one read, or null when the file is gone. */
  disk(path: string): Promise<DiskView | null>;
  /**
   * Put `text` in the editor as its own undo step and save it, bound to
   * `revision` and `editorText`. Recheck that pair before the edit.
   * Throws an error containing `note-changed-on-disk` when the file on disk
   * is no longer `version`. `couldn't preserve` means that file was not kept.
   * A conflict that kept the file continues with a JSON line `{ version, text }`.
   */
  commit(path: string, text: string, version: string, revision: number, editorText: string, approved: string[]): Promise<void>;
  /**
   * Show `text` when it was preserved with the conflict. Otherwise read the
   * vault that opened the restore. Apply it only while the editor is still `revision`.
   */
  refresh(path: string, text: string | null, revision: number): Promise<void>;
  create(path: string, text: string): Promise<void>;
}

/** One editor step: undo returns to the document from before this replacement. */
export function restoreEdit(length: number, text: string): TransactionSpec {
  return { changes: { from: 0, to: length, insert: text }, annotations: isolateHistory.of("full") };
}

/**
 * Put `text` back into `path` for `vault`.
 * A note that was dirty or saving when this started, or a document that no
 * longer matches `preview`, asks first. Every version that differs from the
 * snapshot is stored before the editor changes. If the document changes again
 * while that is happening, the restore stops. The save checks the disk version
 * it captured; a newer file is kept, the editor refreshes, and the question is
 * asked once more.
 */
export async function restoreSnapshot(
  host: RestoreHost,
  path: string,
  text: string,
  preview: string,
  vault: string,
): Promise<"editor" | "create"> {
  if (!host.sameVault(vault)) throw new Error("File recovery is for a different vault.");
  if (!host.exists(path)) {
    await host.create(path, text);
    await host.open(path);
    return "create";
  }
  await host.open(path);
  const started = host.inspect(path);
  if (started.text === null) throw new Error(`Couldn't open ${path}`);
  let status = started;
  if (started.inFlight) {
    status = await host.settle(path);
    if (status.text === null) throw new Error(`Couldn't open ${path}`);
    if (status.text !== started.text) throw new Error("The note changed.");
  }
  if (!host.sameVault(vault)) throw new Error("File recovery is for a different vault.");
  const unsaved = started.dirty || started.inFlight || status.dirty || status.inFlight;
  const keep = status.text ?? "";
  if (unsaved || keep !== preview) {
    if (!(await host.confirmOverwrite(path))) throw new Error("Restore cancelled.");
  }
  if (changedAgain(host, path, status.revision, keep)) throw new Error("The note changed.");
  if (keep !== text) {
    await host.preserve(path, keep, status.revision);
    if (changedAgain(host, path, status.revision, keep)) throw new Error("The note changed.");
  }
  status = host.inspect(path);
  if (status.text !== text) await commitSnapshot(host, path, text, preview, vault);
  return "editor";
}

async function commitSnapshot(host: RestoreHost, path: string, text: string, preview: string, vault: string): Promise<void> {
  if (!host.sameVault(vault)) throw new Error("File recovery is for a different vault.");
  const bound = host.inspect(path);
  if (bound.text === null) throw new Error("The note changed.");
  let editorText = bound.text;
  const revision = bound.revision;
  const disk = await host.disk(path);
  if (!host.sameVault(vault) || changedAgain(host, path, revision, editorText)) throw new Error("The note changed.");
  if (disk === null || disk.text === null) throw new Error("The note changed.");
  const approved = [editorText, preview, text, disk.text].filter((item, index, all) => all.indexOf(item) === index);
  if (disk.text !== editorText && disk.text !== preview && disk.text !== text) {
    if (!(await host.confirmOverwrite(path))) throw new Error("Restore cancelled.");
    if (!host.sameVault(vault) || changedAgain(host, path, revision, editorText)) throw new Error("The note changed.");
    await host.preserve(path, disk.text, revision);
    if (!host.sameVault(vault) || changedAgain(host, path, revision, editorText)) throw new Error("The note changed.");
  }
  let version = disk.version;
  let retried = false;
  for (;;) {
    if (!host.sameVault(vault) || changedAgain(host, path, revision, editorText)) throw new Error("The note changed.");
    try {
      await host.commit(path, text, version, revision, editorText, approved);
      return;
    } catch (err) {
      if (!isDiskConflict(err) || couldNotPreserve(err) || retried) throw new Error("The note changed.");
      const payload = conflictDisk(err);
      if (!payload) throw new Error("The note changed.");
      retried = true;
      const during = host.inspect(path);
      if (during.dirty || during.inFlight || during.revision !== revision) throw new Error("The note changed.");
      await host.refresh(path, payload.text, revision);
      editorText = payload.text;
      if (!host.sameVault(vault) || changedAgain(host, path, revision, editorText)) throw new Error("The note changed.");
      if (!(await host.confirmOverwrite(path))) throw new Error("Restore cancelled.");
      if (!host.sameVault(vault) || changedAgain(host, path, revision, editorText)) throw new Error("The note changed.");
      version = payload.version;
      if (!approved.includes(payload.text)) approved.push(payload.text);
    }
  }
}

function changedAgain(host: RestoreHost, path: string, revision: number, text: string): boolean {
  const now = host.inspect(path);
  return now.revision !== revision || now.text !== text;
}

function isDiskConflict(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.startsWith("note-changed-on-disk");
}

function couldNotPreserve(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  // The first line only: the preserved note's text follows it.
  return message.split("\n", 1)[0].includes("couldn't preserve");
}

/** The identity and text preserved with a `note-changed-on-disk` conflict. */
function conflictDisk(err: unknown): { version: string; text: string } | null {
  const message = err instanceof Error ? err.message : String(err);
  const split = message.indexOf("\n");
  if (split < 0) return null;
  try {
    const parsed = JSON.parse(message.slice(split + 1)) as { version?: { ino?: unknown }; text?: unknown };
    if (!parsed.version || typeof parsed.version.ino !== "number" || typeof parsed.text !== "string") return null;
    return { version: JSON.stringify(parsed.version), text: parsed.text };
  } catch {
    return null;
  }
}
