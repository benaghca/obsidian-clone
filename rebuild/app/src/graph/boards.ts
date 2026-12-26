// What the vault's canvases link to, for the graph: their file cards, and the [[links]] in their text
// cards. The backend's link index has notes only, so the boards are read here, once each and again when
// one is changed.

import { api } from "../api";
import { readCanvas } from "../canvas/model";
import type { LinkEntry } from "../links/linkDelta";
import { perWorkspace } from "../memo";
import { wikilinkTargets } from "../shell/linksTags";
import { pageVault } from "../vaultRoot";
import type { Workspace } from "../workspace";

interface Board { mtime: number; files: string[]; links: string[] }

/** The files a board's cards show and the link targets its text cards write. */
export function boardTargets(text: string): { files: string[]; links: string[] } {
  const { nodes } = readCanvas(text);
  return {
    files: [...new Set(nodes.flatMap((n) => (n.type === "file" && n.file ? [n.file] : [])))],
    links: [...new Set(nodes.flatMap((n) => (n.type === "text" ? wikilinkTargets(n.text ?? "") : [])))],
  };
}

export const boardLinks = perWorkspace((ws: Workspace) => {
  const boards = new Map<string, Board>();
  let version = 0;
  let last: Promise<unknown> = Promise.resolve();
  async function read(): Promise<number> {
    const files = ws.vault.files.filter((f) => !f.is_dir && /\.canvas$/i.test(f.path));
    const now = new Set(files.map((f) => f.path));
    for (const path of boards.keys()) if (!now.has(path)) boards.delete(path);
    let changed = false;
    for (const { path, mtime_ms: mtime } of files) {
      const had = boards.get(path);
      if (had?.mtime === mtime) continue;
      let targets: ReturnType<typeof boardTargets>;
      try {
        targets = boardTargets(await api.readNote(path, pageVault() || undefined));
      } catch {
        continue; // gone meanwhile, or not readable: it is asked for again next time
      }
      boards.set(path, { mtime, ...targets });
      changed ||= JSON.stringify([had?.files ?? [], had?.links ?? []]) !== JSON.stringify([targets.files, targets.links]);
    }
    if (changed) version++;
    return version;
  }
  return {
    /** Grows whenever some board's links changed. */
    version: () => version,
    /** Read the boards that are new or changed, after a read already under way. Resolves to `version`. */
    refresh(): Promise<number> {
      const next = last.then(read);
      last = next.catch(() => {});
      return next;
    },
    /** A board's links, as last read; undefined for any other file. */
    entry(path: string): LinkEntry | undefined {
      const board = boards.get(path);
      if (!board) return undefined;
      const outgoing = board.files.filter((file) => ws.vault.entry(file)), unresolved: string[] = [];
      for (const target of board.links) {
        const to = ws.resolve(target, path);
        if (to) outgoing.push(to);
        else unresolved.push(target);
      }
      return { outgoing, unresolved };
    },
  };
});
