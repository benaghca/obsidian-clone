// Share targeted reads between the status bar and visible backlink panes.
// A new file/link snapshot invalidates them; older replies stay with their
// own promises and cannot repopulate the current cache. Reads belong to one
// backend root generation: none starts while a switch holds the page, and a
// reply that lands after any root change (even a round trip back) is dropped
// rather than shown or cached.
import { api, type Backlink } from "../api";
import { kept, perWorkspace } from "../memo";
import { pageOwnsDisk, pageRead, rootGeneration, VaultMoved } from "../vaultRoot";
import type { Workspace } from "../workspace";

export { VaultMoved };

export const noteBacklinks = perWorkspace((ws: Workspace) => {
  const cache = new Map<string, Promise<Backlink[]>>();
  let files = ws.vault.files, links = ws.vault.links, generation = rootGeneration();
  return (path: string): Promise<Backlink[]> => {
    if (!pageOwnsDisk()) return Promise.reject(new VaultMoved());
    if (files !== ws.vault.files || links !== ws.vault.links || generation !== rootGeneration()) {
      cache.clear();
      files = ws.vault.files;
      links = ws.vault.links;
      generation = rootGeneration();
    }
    return kept(cache, path, () => {
      const pending: Promise<Backlink[]> = pageRead(() => api.backlinks([path])).then((found) => found[path] ?? []).catch((err) => {
        if (cache.get(path) === pending) cache.delete(path);
        throw err;
      });
      return pending;
    });
  };
});
