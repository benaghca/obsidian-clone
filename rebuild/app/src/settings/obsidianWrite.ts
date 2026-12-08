// Write Grove's changes into one of Obsidian's settings files, which Obsidian
// and Obsidian Sync change too. Each attempt reads the file now, merges the
// changes onto it (settings/obsidian.ts) and writes only if the file still
// holds what was read: the backend refuses a write whose base no longer
// matches (config-changed-on-disk), and then it is read and merged again. A
// file that can't be read, or that the merge refuses, is never written.

import { api } from "../api";
import { type Changes, mergeObsidian, type SharedFile } from "./obsidian";

/** The backend's refusal of a write whose base is no longer on disk (config_io::CHANGED_ON_DISK). */
export const CHANGED_ON_DISK = "config-changed-on-disk";

export type Committed =
  /** On disk now (`wrote` false: the file already said so). */
  | { ok: true; wrote: boolean }
  /** Nothing written. `broken`: the file can't take the change safely; the rest may pass on a retry. */
  | { ok: false; reason: "read" | "write" | "broken" | "busy"; error: string };

const message = (err: unknown) => String(err instanceof Error ? err.message : err);

export async function commitObsidian(file: SharedFile, changes: Changes): Promise<Committed> {
  const name = `obsidian/${file}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    let base: string | null;
    try {
      base = await api.readConfig(name);
    } catch (err) {
      return { ok: false, reason: "read", error: message(err) };
    }
    const merged = mergeObsidian(file, base, changes);
    if ("error" in merged) return { ok: false, reason: "broken", error: merged.error };
    if (!merged.changed) return { ok: true, wrote: false };
    try {
      await api.writeConfig(name, merged.text, { text: base });
      return { ok: true, wrote: true };
    } catch (err) {
      if (!message(err).includes(CHANGED_ON_DISK)) return { ok: false, reason: "write", error: message(err) };
    }
  }
  return { ok: false, reason: "busy", error: `.obsidian/${file} kept changing while Grove wrote it` };
}
