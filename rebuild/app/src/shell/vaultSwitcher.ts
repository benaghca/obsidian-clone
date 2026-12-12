// The vault name at the bottom of the left sidebar. A click opens the recent
// vaults and "Manage vaults...". That item opens the same open/create choices.
// The path is typed into the shared folder prompt, or picked with its Browse
// button (the system's folder chooser), then the existing open_vault command
// (or create_vault for a new folder). The window reloads so every view follows
// the new vault.

import { api } from "../api";
import { commitVaultSwitch, savesPending } from "../vaultSwitch";
import type { Workspace } from "../workspace";
import { h } from "./dom";
import { icon } from "./icons";
import { type MenuItems, SEPARATOR, showMenu } from "./menu";
import { notice } from "./notice";
import { openFolderPrompt, parentFolder } from "./folderPrompt";
import { addRecent, readRecents, rememberVault, type VaultRef } from "./recentVaults";

export function mountVaultSwitcher(ws: Workspace) {
  const name = h("div", { class: "workspace-drawer-vault-name" });
  const button = h(
    "div",
    {
      class: "vault-switcher",
      role: "button",
      "aria-label": "Manage vaults",
      onclick: (e: MouseEvent) => openMenu(ws, button, e),
    },
    icon("chevrons-up-down", 16),
    name,
  );

  function sync() {
    name.textContent = ws.vault.name;
  }

  sync();
  return { el: button, sync };
}

function current(ws: Workspace): VaultRef {
  return { path: ws.vault.path, name: ws.vault.name };
}

function openMenu(ws: Workspace, anchor: HTMLElement, event: MouseEvent) {
  const here = current(ws);
  const recents = here.path ? addRecent(readRecents(), here) : readRecents();
  const items: MenuItems = [
    ...recents.map((vault) => ({
      title: vault.name,
      checked: vault.path === here.path,
      action: () => {
        // A recent vault's path is the one the backend gave back: open exactly that folder.
        if (vault.path !== here.path) void useVault(ws, vault.path, false, true);
      },
    })),
    SEPARATOR,
    { title: "Manage vaults...", icon: "vault", action: () => showManage(ws, anchor) },
  ];
  showMenu(items, anchor, { point: { x: event.clientX, y: event.clientY } });
}

/** Open and create: the folder prompt, typed or browsed. The chooser starts beside the current vault. */
function showManage(ws: Workspace, anchor: HTMLElement) {
  const start = parentFolder(ws.vault.path);
  showMenu(
    [
      {
        title: "Open another vault...",
        action: () =>
          openFolderPrompt({ placeholder: "Folder to open", enter: "to open", mode: "open", title: "Open vault folder", start, choose: (path, exact) => void useVault(ws, path, false, exact) }),
      },
      {
        title: "Create new vault...",
        action: () =>
          openFolderPrompt({ placeholder: "Folder for the new vault", enter: "to create", mode: "create", title: "Choose where to create the vault", start, choose: (path) => void useVault(ws, path, true, false) }),
      },
    ],
    anchor,
  );
}

/** What a refused switch tells the user: `message`, then the backend's reason if there is one. */
export function switchProblem(message: string, err?: unknown): string {
  const reason = err === undefined || err === null ? "" : String(err instanceof Error ? err.message : err).trim();
  if (!reason) return `${message}.`;
  return `${message}: ${reason}${/[.!?]$/.test(reason) ? "" : "."}`;
}

/** `exact`: open `path` as given (browsed or recent), never a trimmed sibling. */
async function useVault(ws: Workspace, path: string, create: boolean, exact: boolean) {
  await commitVaultSwitch(path, create, {
    flushNotes: () => ws.editors.flush(),
    dirty: () => savesPending(ws.editors),
    vault: () => ws.vault.path ?? "",
    reload: () => location.reload(),
    // The switch did not happen: say why where the user can see it (S1208 RA review r10), with
    // the backend's reason when it gave one (S1208 SI review r10: for a refused Create it says
    // where the path now resolves and what may have been left there).
    warn: (message, err) => {
      console.warn(message, err ?? "");
      notice([switchProblem(message, err)]);
    },
    ...vaultOpeners(exact),
  });
}

/**
 * How a switch reaches the backend. `open` is the request: created, or opened exactly or
 * trimmed as the prompt said. `restore` puts the old vault back after a rejected switch: the
 * backend's own path, always exactly, whatever the request was.
 */
export function vaultOpeners(exact: boolean) {
  return {
    open: async (folder: string, creating: boolean) => {
      const info = creating ? await api.createVault(folder) : await api.openVault(folder, exact);
      rememberVault(info);
      return info;
    },
    restore: async (folder: string) => {
      const info = await api.openVault(folder, true);
      rememberVault(info);
      return info;
    },
  };
}
