// Write pasted or dropped files into the vault. The note embed and the canvas
// card are the callers' job; both share this so the name, the folder and the
// 20 MB cap stay one path.

import { sourceVault } from "../vaultRoot";
import { queuedBytes, reservedPaths, submitBytes } from "../vaultWrite";
import { settings } from "../settings/store";
import type { Workspace } from "../workspace";
import { attachmentPaths } from "./attachments";
import { notice } from "../shell/notice";

/** One file that was not added, and why. */
export const skipped = (name: string, why: string) => notice([`“${name}” was not added: ${why}.`], 10000);

const ATTACHMENT_MAX = 20 * 1024 * 1024;

/**
 * Save `files` under the attachment folder and return the paths that landed.
 * `pasted` stamps a nameless clipboard image; a drop keeps the file's name.
 * One refresh after the writes. A file over 20 MB is skipped, and a notice says so.
 */
export async function writeAttachments(ws: Workspace, from: string | null, files: File[], pasted = true): Promise<string[]> {
  const source = sourceVault();
  if (!files.length) return [];
  const incoming: { name: string; type: string; bytes: Uint8Array }[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength > ATTACHMENT_MAX) {
      skipped(file.name, "it is larger than 20 MB");
      continue;
    }
    incoming.push({ name: file.name, type: file.type, bytes });
  }
  if (!incoming.length) return [];
  // Paths a queued or unfinished write has taken count as taken (S1208 RA review r18), and every
  // file is submitted before any is awaited, so another drop meanwhile sees these too.
  // A new file that landed counts until the list shows it (review r19).
  const listed = ws.vault.files.map((f) => f.path);
  const taken = [...listed, ...reservedPaths(source, listed)];
  const paths = attachmentPaths(from, settings.get("app.json").attachmentFolderPath, incoming, taken, new Date(), pasted);
  const saved: string[] = [];
  let deferred = false;
  const pending = incoming.map((file, i) => {
    try {
      const work = submitBytes(source, paths[i], file.bytes, "write");
      // Every submission is handled as it starts (review r19): a later one can fail while an
      // earlier one is still awaited. Awaiting it below still reports its own failure.
      work.catch(() => {});
      // Queued: accepted, saved under its path and replayed later; not awaited.
      const queued = queuedBytes(source, paths[i]) !== undefined;
      if (queued) deferred = true;
      return { work, queued };
    } catch (err) {
      // Thrown before it started: handled now too (review r20), reported in its turn below.
      const work = Promise.reject(err);
      work.catch(() => {});
      return { work, queued: false };
    }
  });
  for (let i = 0; i < incoming.length; i++) {
    try {
      if (!pending[i].queued) await pending[i].work;
      saved.push(paths[i]);
    } catch (err) {
      console.warn("Grove could not save an attachment", paths[i], err);
      skipped(incoming[i].name || paths[i], "it could not be saved");
    }
  }
  if (saved.length && !deferred) await ws.vault.refreshFiles();
  return saved;
}
