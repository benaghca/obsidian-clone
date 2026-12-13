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
  // What had the keyboard when the vault name was pressed (S1208 SP review r2). The press itself
  // moves focus off the note as before, so a key typed before a prompt takes focus never reaches
  // the note; Escape on Manage vaults' prompt gives the keyboard back to this element.
  let pressedFrom: HTMLElement | null = null;
  const button = h(
    "div",
    {
      class: "vault-switcher",
      role: "button",
      "aria-label": "Manage vaults",
      onmousedown: () => {
        pressedFrom = document.activeElement as HTMLElement | null;
      },
      onclick: (e: MouseEvent) => openMenu(ws, button, e, pressedFrom),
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

function openMenu(ws: Workspace, anchor: HTMLElement, event: MouseEvent, pressedFrom: HTMLElement | null) {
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
    { title: "Manage vaults...", icon: "vault", action: () => showManage(ws, anchor, pressedFrom) },
  ];
  showMenu(items, anchor, { point: { x: event.clientX, y: event.clientY } });
}

/** A key typed into a note this recently means the user is writing there: a refusal does not take the keyboard. */
const TYPING_MS = 1500;

/** Open and create: the folder prompt, typed or browsed. The chooser starts beside the current vault. */
function showManage(ws: Workspace, anchor: HTMLElement, pressedFrom: HTMLElement | null) {
  const start = parentFolder(ws.vault.path);
  // A path the backend refuses (S1208 SP): the prompt comes back with that path, as typed or
  // browsed, and the reason under it, so a typo is fixed in place instead of typed again. If it
  // cannot open (another modal is up) the reason is a notice instead (S1208 SP review r1).
  // Escape gives focus back to what had it when the vault name was pressed, or to what the user
  // focused while the request ran (a click into another note: review r2). The first prompt's input
  // is gone by the retry, so a page with nothing focused keeps the earlier target, unless the
  // active pane or note changed meanwhile: then the target is the active note (review r4). If the
  // target is gone or hidden by the time of Escape, the active pane's note gets the keyboard.
  // A user typing in a note when the refusal comes keeps the keyboard: the reason is a notice, and
  // clicking it asks again (review r4).
  const activeNote = () => (ws.active.path && !ws.active.type ? ws.view.contentDOM : null);
  let back: HTMLElement | null = pressedFrom && pressedFrom !== document.body ? pressedFrom : null;
  const ask = (create: boolean, query?: string, exact?: boolean, problem?: string): boolean => {
    const now = document.activeElement as HTMLElement | null;
    if (now && now !== document.body) back = now;
    return openFolderPrompt({
      ...(create
        ? { placeholder: "Folder for the new vault", enter: "to create", mode: "create" as const, title: "Choose where to create the vault" }
        : { placeholder: "Folder to open", enter: "to open", mode: "open" as const, title: "Open vault folder" }),
      start,
      query,
      exact,
      problem,
      returnFocus: back,
      fallbackFocus: activeNote,
      choose: (path, exact) => {
        const from = { view: ws.view, path: ws.active.path };
        let typedAt = -Infinity;
        const onKey = (e: KeyboardEvent) => {
          if (e.ctrlKey || e.metaKey || e.altKey || !(e.key.length === 1 || e.key === "Backspace" || e.key === "Delete" || e.key === "Enter")) return;
          if ((e.target as Element | null)?.closest?.(".cm-editor")) typedAt = performance.now();
        };
        document.addEventListener("keydown", onKey, true);
        void useVault(ws, path, create, create ? false : exact, (why) => {
          const now = document.activeElement as HTMLElement | null;
          const idle = !now || now === document.body;
          if (idle && (ws.view !== from.view || ws.active.path !== from.path)) back = activeNote();
          if (!idle && now.closest(".cm-editor") && performance.now() - typedAt < TYPING_MS) {
            back = now;
            notice([why, "Click here to fix the path."], 12000, () => {
              if (!ask(create, path, exact, why)) notice([why]);
            });
            return;
          }
          if (!ask(create, path, exact, why)) notice([why]);
        }).finally(() => document.removeEventListener("keydown", onKey, true));
      },
    });
  };
  showMenu(
    [
      { title: "Open another vault...", action: () => ask(false) },
      { title: "Create new vault...", action: () => ask(true) },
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

/**
 * `exact`: open `path` as given (browsed or recent), never a trimmed sibling. `again`: when the
 * backend refuses the path, it is called with the reason after the switch has given up (the
 * folder prompt asks again), and no notice is shown for that refusal.
 */
async function useVault(ws: Workspace, path: string, create: boolean, exact: boolean, again?: (problem: string) => void) {
  const openers = vaultOpeners(exact);
  let refusal: { err: unknown } | null = null;
  let retry = "";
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
      const problem = switchProblem(message, err);
      if (again && refusal && err === refusal.err) retry = problem;
      else notice([problem]);
    },
    ...openers,
    open: async (folder, creating) => {
      try {
        return await openers.open(folder, creating);
      } catch (err) {
        refusal = { err };
        throw err;
      }
    },
  });
  if (retry) again?.(retry);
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
