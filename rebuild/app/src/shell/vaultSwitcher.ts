// The vault name at the bottom of the left sidebar. A click opens the recent
// vaults and "Manage vaults...". That item opens the same open/create choices.
// The path is typed into the shared folder prompt, or picked with its Browse
// button (the system's folder chooser), then the existing open_vault command
// (or create_vault for a new folder). The window reloads so every view follows
// the new vault.

import { EditorView } from "@codemirror/view";
import { api } from "../api";
import { leaveDate } from "../editor/properties";
import { freezeForClose } from "../quitFlush";
import { commitVaultSwitch, type SaveBarrier, savesPending } from "../vaultSwitch";
import type { Workspace } from "../workspace";
import { confirmDialog } from "./confirm";
import { h } from "./dom";
import { icon } from "./icons";
import { isMenuOpen, type MenuItems, SEPARATOR, showMenu } from "./menu";
import { closeNotice, notice } from "./notice";
import { openFolderPrompt, parentFolder } from "./folderPrompt";
import { addRecent, forgetVault, placeAmong, readRecents, rememberVault, type VaultRef } from "./recentVaults";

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

  let noVault = false;
  function sync() {
    // Startup has no name yet either: only a window known to have no vault says so.
    name.textContent = ws.vault.name || (noVault ? "Open a vault" : "");
  }

  sync();
  return {
    el: button,
    sync,
    /** This window started without a vault: the footer offers to open one. */
    showNoVault() {
      noVault = true;
      sync();
    },
  };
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
      // Two vaults of one name are told apart by where they are.
      hotkey: recents.some((other) => other !== vault && other.name === vault.name) ? placeAmong(vault, recents) : undefined,
      checked: vault.path === here.path,
      action: () => {
        // A recent vault's path is the one the backend gave back: open exactly that folder.
        if (vault.path !== here.path) void useVault(ws, vault.path, false, true, (problem) => offerForget(vault, problem));
      },
    })),
    SEPARATOR,
    { title: "Manage vaults...", icon: "vault", action: () => showManage(ws, anchor, pressedFrom) },
  ];
  showMenu(items, anchor, { point: { x: event.clientX, y: event.clientY } });
}

/** A vault on the list that did not open: why, and the way to take it off the list if it is gone for good. */
function offerForget(vault: VaultRef, problem: string) {
  notice(
    [problem, "Its folder may have been moved or renamed, or its drive may not be connected."],
    15000,
    // Only the button: a click elsewhere just dismisses the notice.
    (e) => {
      if ((e.target as Element).closest(".notice-action")) forgetVault(vault.path);
    },
    "Remove from list",
  );
}

/** An edit in a note this recently means the user is writing there: a refusal does not take the keyboard. */
const TYPING_MS = 1500;
/** Keys that write, besides printable ones: deletions, Enter, and the keys IMEs and dead keys report. */
const WRITING_KEYS = new Set(["Backspace", "Delete", "Enter", "Process", "Unidentified", "Dead"]);

/**
 * Writing in notes while a request runs (S1208 SP reviews r5, r6): per note, the last key or input
 * there, and which notes have a composition (IME) open. Keyed by the note an editor shows (`noteOf`),
 * not the editor: a pane's one editor swaps notes when its tab changes. `writingIn(el)` says
 * whether the note holding `el` is being written in now.
 */
function watchWriting(noteOf: (el: Element | null) => string | null) {
  const last = new Map<string, number>();
  const composing = new Set<string>();
  const stamp = (e: Event) => {
    const note = noteOf(e.target as Element | null);
    if (note) last.set(note, performance.now());
  };
  const key = (e: Event) => {
    const k = e as KeyboardEvent;
    if (!k.ctrlKey && !k.metaKey && !k.altKey && (k.isComposing || k.key.length === 1 || WRITING_KEYS.has(k.key))) stamp(e);
  };
  const compose = (open: boolean) => (e: Event) => {
    const note = noteOf(e.target as Element | null);
    if (!note) return;
    if (open) composing.add(note);
    else composing.delete(note);
    stamp(e);
  };
  const events: [string, (e: Event) => void][] = [["keydown", key], ["beforeinput", stamp], ["compositionstart", compose(true)], ["compositionupdate", stamp], ["compositionend", compose(false)]];
  for (const [type, listener] of events) document.addEventListener(type, listener, true);
  return {
    writingIn(el: Element | null) {
      const note = noteOf(el);
      return !!note && (composing.has(note) || performance.now() - (last.get(note) ?? -Infinity) < TYPING_MS);
    },
    stop() {
      for (const [type, listener] of events) document.removeEventListener(type, listener, true);
    },
  };
}

/** The one retry notice waiting for a click (S1208 SP review r6): a newer refusal replaces it. */
let pendingRetry: HTMLElement | null = null;

/** Open and create: the folder prompt, typed or browsed. The chooser starts beside the current vault. */
function showManage(ws: Workspace, anchor: HTMLElement, pressedFrom: HTMLElement | null) {
  const start = parentFolder(ws.vault.path || readRecents()[0]?.path);
  // Obsidian's vault manager lists each vault with its folder and "Remove from list".
  const others = readRecents().filter((vault) => vault.path !== ws.vault.path);
  // A path the backend refuses (S1208 SP): the prompt comes back with that path, as typed or
  // browsed, and the reason under it, so a typo is fixed in place instead of typed again.
  // Escape gives focus back to what had it when the vault name was pressed, or to what the user
  // focused while the request ran (a click into another note: review r2). The first prompt's input
  // is gone by the retry, so a page with nothing focused keeps the earlier target, unless the
  // active pane or note changed meanwhile: then the target is the active note (review r4). If the
  // target is gone or hidden by the time of Escape, the active pane's note gets the keyboard.
  // When the prompt cannot come back now (the user is writing in that note, another modal is up,
  // or a menu is open: reviews r1, r4, r6), the reason is a notice with a "Fix the path" button
  // that stays until it is dismissed or opens the prompt; the target is worked out again then
  // (review r5). Only the newest such notice is kept (review r6).
  const activeNote = () => (ws.active.path && !ws.active.type ? ws.view.contentDOM : null);
  const where = () => ({ view: ws.view, path: ws.active.path });
  let back: HTMLElement | null = pressedFrom && pressedFrom !== document.body ? pressedFrom : null;
  /** The note an element is in: the one its editor shows now. */
  const noteOf = (el: Element | null) => {
    const dom = el?.closest?.(".cm-editor");
    const view = dom ? EditorView.findFromDOM(dom as HTMLElement) : null;
    return view ? ws.editors.pathOf(view) : null;
  };
  /**
   * The keyboard's way back: what has focus now (not the retry notice's own button), else the
   * active note if the user moved since `from`.
   */
  const retarget = (from: ReturnType<typeof where>) => {
    const now = document.activeElement as HTMLElement | null;
    if (now && now !== document.body && !now.closest(".notice")) back = now;
    else if (ws.view !== from.view || ws.active.path !== from.path) back = activeNote();
  };
  const ask = (create: boolean, query?: string, exact?: boolean, problem?: string): boolean =>
    openFolderPrompt({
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
        const from = where();
        const writing = watchWriting(noteOf);
        void useVault(ws, path, create, create ? false : exact, (why) => {
          retarget(from);
          // A menu still open owns Escape (review r6): the retry waits in the notice like a modal.
          if (!isMenuOpen() && !writing.writingIn(document.activeElement) && ask(create, path, exact, why)) return;
          const at = where();
          if (pendingRetry) closeNotice(pendingRetry);
          const shown = notice([why], 0, () => {
            retarget(at);
            const opened = ask(create, path, exact, why);
            if (opened && pendingRetry === shown) pendingRetry = null;
            return opened;
          }, "Fix the path");
          pendingRetry = shown;
        }).finally(() => writing.stop());
      },
    });
  showMenu(
    [
      { title: "Open another vault...", action: () => ask(false) },
      { title: "Create new vault...", action: () => ask(true) },
      ...(others.length
        ? [
            SEPARATOR,
            {
              title: "Remove from list",
              submenu: others.map((vault) => ({ title: vault.name, hotkey: placeAmong(vault, others), action: () => forgetVault(vault.path) })),
            },
          ]
        : []),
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

/** This window's part in a vault switch, started here or in another window (main.ts). */
export function saveBarrier(ws: Workspace): SaveBarrier {
  return {
    flushNotes: () => ws.editors.flush(),
    dirty: () => savesPending(ws.editors),
    reload: () => location.reload(),
    warn: (message, err) => {
      console.warn(message, err ?? "");
      notice([switchProblem(message, err)], 0);
    },
    finishDates: () => leaveDate(),
    // As for a close. A switch refused after all gives the keyboard back.
    freeze: () => {
      const from = document.activeElement as HTMLElement | null;
      const thaw = freezeForClose();
      return () => {
        thaw();
        if (from?.isConnected && (!document.activeElement || document.activeElement === document.body)) from.focus({ preventScroll: true });
      };
    },
  };
}

/** Failed saves a switch would lose (a Bases cell's, S1208 RY integration review int4): the user's to give up. */
export async function askDiscard(problems: string[]): Promise<boolean> {
  const { ok } = await confirmDialog({
    title: "Switch vault without saving?",
    message: `${problems.join(". ")}. If you switch now, your change is lost; the note keeps what it has. Stay in this vault to set it again.`,
    confirm: "Switch without saving",
    cancel: "Stay in this vault",
    warning: true,
  });
  return ok;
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
    ...saveBarrier(ws),
    vault: () => ws.vault.path ?? "",
    discard: askDiscard,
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
