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
  /** Disk identity the following save must still match, or null when the file is gone. */
  version(path: string): Promise<string | null>;
  /**
   * Put `text` in the editor as its own undo step and save it.
   * Throws an error containing `note-changed-on-disk` when the file on disk
   * is no longer `version`. `couldn't preserve` means that file was not kept.
   */
  commit(path: string, text: string, version: string): Promise<void>;
  /** Show the text now on disk and drop the unsaved restore. */
  refresh(path: string): Promise<void>;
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
  if (status.text !== text) await commitSnapshot(host, path, text, vault);
  return "editor";
}

async function commitSnapshot(host: RestoreHost, path: string, text: string, vault: string): Promise<void> {
  if (!host.sameVault(vault)) throw new Error("File recovery is for a different vault.");
  let version = await host.version(path);
  if (version === null) throw new Error("The note changed.");
  let retried = false;
  for (;;) {
    if (!host.sameVault(vault)) throw new Error("File recovery is for a different vault.");
    try {
      await host.commit(path, text, version);
      return;
    } catch (err) {
      if (!isDiskConflict(err) || couldNotPreserve(err) || retried) throw new Error("The note changed.");
      retried = true;
      await host.refresh(path);
      if (!(await host.confirmOverwrite(path))) throw new Error("Restore cancelled.");
      version = await host.version(path);
      if (version === null) throw new Error("The note changed.");
    }
  }
}

function changedAgain(host: RestoreHost, path: string, revision: number, text: string): boolean {
  const now = host.inspect(path);
  return now.revision !== revision || now.text !== text;
}

function isDiskConflict(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("note-changed-on-disk");
}

function couldNotPreserve(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("couldn't preserve");
}
