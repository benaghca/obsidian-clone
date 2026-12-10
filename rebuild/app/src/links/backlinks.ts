// Share targeted reads between the status bar and visible backlink panes.
// A new file/link snapshot invalidates them; older replies stay with their
// own promises and cannot repopulate the current cache. Reads belong to one
// backend vault: none starts while a switch holds the page, and a reply from
// before the backend moved is dropped rather than shown or cached.
import { api, type Backlink } from "../api";
import { kept, perWorkspace } from "../memo";
import { backendRoot, pageOwnsDisk } from "../vaultRoot";
import type { Workspace } from "../workspace";

/** The page does not own the backend (a vault switch is under way): nothing was read or kept. */
export class VaultMoved extends Error {
  constructor() {
    super("vault-moved");
  }
}

export const noteBacklinks = perWorkspace((ws: Workspace) => {
  const cache = new Map<string, Promise<Backlink[]>>();
  let files = ws.vault.files, links = ws.vault.links, vault = backendRoot();
  return (path: string): Promise<Backlink[]> => {
    if (!pageOwnsDisk()) return Promise.reject(new VaultMoved());
    if (files !== ws.vault.files || links !== ws.vault.links || vault !== backendRoot()) {
      cache.clear();
      files = ws.vault.files;
      links = ws.vault.links;
      vault = backendRoot();
    }
    const from = vault;
    return kept(cache, path, () => {
      const pending: Promise<Backlink[]> = api.backlinks([path]).then((found) => {
        if (backendRoot() !== from || !pageOwnsDisk()) throw new VaultMoved();
        return found[path] ?? [];
      }).catch((err) => {
        if (cache.get(path) === pending) cache.delete(path);
        throw err;
      });
      return pending;
    });
  };
});
