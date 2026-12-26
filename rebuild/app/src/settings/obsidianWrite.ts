// Write Grove's changes into one of Obsidian's settings files, which Obsidian
// and Obsidian Sync change too. Each attempt reads the file now, with its
// version, merges the changes onto it (settings/obsidian.ts) and writes only if
// the file still holds what was read at that version: the backend refuses a
// write whose base or version no longer matches (config-changed-on-disk), and
// then it is read and merged again. When the file already holds the changes,
// the backend is asked to confirm that, at that version, instead of nothing
// being checked: another window's write merged onto the same read is then
// refused, and a read that came back stale is caught. A file that can't be
// read, or that the merge refuses, is never written.

import { api } from "../api";
import { type Changes, mergeObsidian, type SharedFile } from "./obsidian";

/** The backend's refusal of a write whose base is no longer on disk (config_io::CHANGED_ON_DISK). */
export const CHANGED_ON_DISK = "config-changed-on-disk";
/** config_io::NO_SAFE_REPLACE: the drive can't swap two files in one step, so an existing file isn't replaced. */
export const NO_SAFE_REPLACE = "config-no-safe-replace";
/** config_io::KEPT_COPY: another writer's version couldn't be put back and is kept beside the file. */
export const KEPT_COPY = "config-kept-copy";

export type Committed =
  /** On disk now (`wrote` false: the file already said so); `text` is what the file holds, when it was looked at. */
  | { ok: true; wrote: boolean; text?: string }
  /** Nothing written. `broken`: the file can't take the change safely; the rest may pass on a retry. */
  | { ok: false; reason: "read" | "write" | "broken" | "busy"; error: string };

const message = (err: unknown) => String(err instanceof Error ? err.message : err);

/**
 * `changes` may be a function, called again on every attempt: the edits to apply are read
 * afresh each time (vaultWrite.ts), so an edit another window wrote between attempts is not
 * applied a second time over a newer one.
 */
export async function commitObsidian(file: SharedFile, changes: Changes | (() => Changes)): Promise<Committed> {
  const name = `obsidian/${file}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    let base: string | null;
    let version: number;
    try {
      ({ text: base, version } = await api.readConfigVersioned(name));
    } catch (err) {
      return { ok: false, reason: "read", error: message(err) };
    }
    const merged = mergeObsidian(file, base, typeof changes === "function" ? changes() : changes);
    if ("error" in merged) return { ok: false, reason: "broken", error: merged.error };
    try {
      if (merged.changed) await api.writeConfig(name, merged.text, { text: base, version });
      else await api.confirmConfig(name, { text: base, version });
      return { ok: true, wrote: merged.changed, text: merged.text };
    } catch (err) {
      if (!message(err).includes(CHANGED_ON_DISK)) return { ok: false, reason: "write", error: message(err) };
    }
  }
  return { ok: false, reason: "busy", error: `.obsidian/${file} kept changing while Grove wrote it` };
}
