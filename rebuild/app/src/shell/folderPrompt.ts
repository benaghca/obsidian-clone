// A vault folder path, typed or browsed for. The vault switcher's "Open another
// vault..." and "Create new vault..." and the first launch all use this one
// prompt: the path is typed into the same instant prompt the rest of the app
// uses, and Enter runs it, as before. Browse (beside the input, Tab reaches
// it) opens the system's own folder chooser through the backend's pick_folder
// command. A picked folder fills the path; Cancel leaves it as it was. Either
// way the keyboard is back in the path field.

import { api } from "../api";
import { h } from "./dom";
import { notice } from "./notice";
import { readRecents, type VaultRef } from "./recentVaults";
import { hints, isModalOpen, openPrompt, suggestionText } from "./prompt";

export interface FolderPromptOptions {
  placeholder: string;
  /** What Enter does, for the footer ("to open"). */
  enter: string;
  /**
   * "open": the picked folder is the path. "create": the picked folder is where the
   * new vault goes; the name in the path (its last part, as typed or from an earlier
   * Browse) is kept after it, and otherwise the path ends in a separator for the name.
   */
  mode: "open" | "create";
  /** The chooser's title. */
  title: string;
  /** The text the path starts with. */
  query?: string;
  /** `query` is a path the system chose (offered again after it failed): kept exactly until an edit. */
  exact?: boolean;
  /**
   * Why the last answer could not be opened. Shown under its row, inside the prompt and wrapped
   * to fit (a notice could sit over Browse), until the path changes.
   */
  problem?: string;
  /** The folder the chooser starts in, if it exists. */
  start?: string;
  /**
   * Vaults offered under the path: all of them until the user types, then those whose path has
   * what is typed, and none under an empty path. Chosen, they open exactly.
   */
  known?: readonly VaultRef[];
  /** Enter on an empty path answers "" (the first launch: start with no vault). Otherwise it does nothing. */
  emptyEnter?: boolean;
  /** Shown under an empty path. */
  emptyText?: string;
  /**
   * `exact`: the path is what Browse put there, untouched since, so it is the chosen folder
   * exactly (open it as given, or fail). Otherwise it was typed or edited, and is trimmed.
   */
  choose(path: string, exact: boolean): void;
  /** Closed without a path (Escape or a click outside). */
  dismiss?(): void;
  /** Where focus goes back to on close (a prompt opened again after a refusal keeps the first one's). */
  returnFocus?: HTMLElement | null;
  /** Focus on close when that element is gone or hidden by then. */
  fallbackFocus?(): HTMLElement | null;
}

/** One chooser per window at a time (the backend refuses a second one across windows too). */
let picking = false;

/** False if another modal is already open (nothing is shown then). */
export function openFolderPrompt(opts: FolderPromptOptions): boolean {
  if (isModalOpen()) return false;
  // What Browse last answered, kept apart from the input's text: the folder the system chose,
  // exactly (a name may end in a space or hold a line break the one-line input cannot show).
  // Any edit by the user drops it, and the path is then the typed text, trimmed as always.
  let browsed: string | null = opts.exact && opts.query ? opts.query : null;
  let problem = opts.problem ?? "";
  let edited = false;
  openPrompt<{ path: string; exact: boolean }>({
    returnFocus: opts.returnFocus,
    fallbackFocus: opts.fallbackFocus,
    placeholder: opts.placeholder,
    instructions: hints(opts.enter),
    emptyText: opts.emptyText ?? "Type a folder path, or Browse",
    query: opts.query,
    items: (query) => {
      const path = browsed ?? query.trim();
      // An emptied path offers no vaults, so Enter on it does what the empty text says.
      if (!path) return [];
      const typed = edited ? path.toLowerCase() : "";
      const known = (opts.known ?? []).filter((vault) => vault.path !== path && vault.path.toLowerCase().includes(typed));
      return [{ path, exact: browsed !== null }, ...known.map((vault) => ({ path: vault.path, exact: true }))];
    },
    render: ({ path }, row) => {
      // Only the path that was tried has the problem, not a vault offered under it.
      if (!problem || path !== (browsed ?? opts.query?.trim())) return suggestionText(row, path, []);
      suggestionText(row, path, [], problem);
      // The reason holds a path and what to do: it wraps, all of it in view (review r8).
      row.querySelector(".suggestion-note")?.classList.add("folder-prompt-problem");
    },
    choose: ({ path, exact }) => opts.choose(path, exact),
    onDismiss: opts.dismiss,
    onEdit: () => {
      browsed = null;
      problem = "";
      edited = true;
    },
    onKey: (e, _selected, query, close) => {
      if (!opts.emptyEnter || e.key !== "Enter" || e.isComposing || browsed !== null || query.trim()) return false;
      close();
      opts.choose("", false);
      return true;
    },
    accessory: (prompt) =>
      h(
        "button",
        {
          type: "button",
          class: "prompt-browse-button",
          "aria-label": "Browse for a folder",
          onclick: async () => {
            if (picking) return;
            picking = true;
            try {
              const picked = await api.pickFolder(opts.title, opts.start);
              if (picked && prompt.isOpen()) {
                const refused = opts.mode === "create" ? createParentProblem(picked) : null;
                if (refused) {
                  notice([refused]);
                } else {
                  browsed = opts.mode === "create" ? inFolder(picked, prompt.query()) : picked;
                  problem = "";
                  edited = true;
                  prompt.setQuery(browsed);
                }
              }
            } catch (err) {
              console.warn("Could not open the folder chooser", err);
              if (prompt.isOpen()) notice([chooserProblem(err)]);
            } finally {
              picking = false;
              // Cancel and errors too: typing goes on in the path, which is unchanged.
              if (prompt.isOpen()) prompt.focus();
            }
          },
        },
        "Browse",
      ),
  });
  return true;
}

/**
 * The first launch's "Vault folder to open": the folder prompt, starting from `suggested`.
 * The path chosen, or null when it is dismissed or confirmed empty (the app then opens with
 * no vault, as Cancel or an empty OK on the old prompt did). `problem`: why the last answer
 * could not be opened, shown under the prompt's row (a notice only if another modal stops the prompt).
 */
export function askFirstVault(suggested: string, problem?: string, exact = false): Promise<{ path: string; exact: boolean } | null> {
  return new Promise((resolve) => {
    const shown = openFolderPrompt({
      placeholder: "Vault folder to open",
      enter: "to open",
      mode: "open",
      title: "Open vault folder",
      query: suggested,
      exact,
      problem,
      start: parentFolder(suggested),
      known: readRecents(),
      emptyEnter: true,
      emptyText: "Type a folder path, or Browse. Enter with no path starts without a vault.",
      // Typed paths arrive trimmed, browsed ones exactly as chosen; "" is an empty Enter.
      choose: (path, exact) => resolve(path ? { path, exact } : null),
      dismiss: () => resolve(null),
    });
    // The reason is under the row; if another modal stops the prompt, it is still said.
    if (!shown) {
      if (problem) notice([problem]);
      resolve(null);
    }
  });
}

/** What to tell the user when Browse failed: the backend's cause where it says one. */
export function chooserProblem(err: unknown): string {
  const reason = String(err instanceof Error ? err.message : err);
  // A name Grove cannot hold as text: typing it would not work either.
  if (/not valid Unicode/.test(reason)) return "That folder's name is not valid Unicode, so Grove cannot open it. Rename it, or choose another folder.";
  if (/already open/.test(reason)) return "A folder chooser is already open in another Grove window. Finish with that one first.";
  return "Could not open the folder chooser. Type the folder path instead.";
}

/**
 * Why Create refuses a browsed parent, or null. The vault's name is typed after the parent, and
 * any edit makes the path the field's text, so the parent must survive as text and as a path:
 * - a line feed or carriage return is dropped by the one-line field, naming another folder;
 * - on Windows a folder name ending in a dot or a space is resolved by Win32 to the name without
 *   it (its sibling), as `open_vault` refuses for an exact path.
 */
export function createParentProblem(picked: string, windows = onWindows): string | null {
  if (/[\r\n]/.test(picked)) return "That folder's name has a line break, which the path field cannot hold. Choose another folder, or rename it first.";
  if (windows && windowsDropsATrailingDotOrSpace(picked)) return "Grove cannot create a vault in a folder whose name ends in a dot or a space on Windows. Choose another folder, or rename it first.";
  return null;
}

/**
 * Whether Win32 would drop a trailing dot or space from a folder name in this ordinary path
 * (the twin of lib.rs `win32_drops_a_trailing_dot_or_space`). A `\\?\` path keeps names as
 * written; a UNC host and share are the root, not folder names; `.` and `..` are not names.
 */
export function windowsDropsATrailingDotOrSpace(path: string): boolean {
  if (path.startsWith("\\\\?\\")) return false;
  const names = path.split(/[\\/]/).filter(Boolean);
  if (/^[\\/]{2}/.test(path)) names.splice(0, 2);
  return names.some((name) => name !== "." && name !== ".." && /[. ]$/.test(name));
}

/**
 * Paths follow the rules of the system Grove runs on, not the look of the path: on Windows
 * `\` and `/` both separate and a root is a drive (`C:\`) or a UNC share (`\\server\share`);
 * elsewhere only `/` separates, `/` is the root, and a backslash or a leading `//` is just
 * part of a POSIX path.
 */
export const onWindows = typeof navigator !== "undefined" && /^Win/.test(navigator.platform);
const separators = (windows: boolean) => (windows ? /[\\/]/ : /\//);

/**
 * `folder` with the vault name after it, in the folder's own separator. The name is the
 * last part of what is typed (so a second Browse keeps the name a first one filled in), or
 * nothing when it ends in a separator.
 */
export function inFolder(folder: string, typed: string, windows = onWindows): string {
  const sep = windows && !(folder.includes("/") && !folder.includes("\\")) ? "\\" : "/";
  let name = typed.trim().split(separators(windows)).pop() ?? "";
  if (name === "." || name === ".." || (windows && name.endsWith(":"))) name = "";
  return (separators(windows).test(folder.slice(-1)) ? folder : folder + sep) + name;
}

/** The folder a vault path sits in, for the chooser to start there; undefined at a root. */
export function parentFolder(path: string | null | undefined, windows = onWindows): string | undefined {
  if (!path) return undefined;
  if (windows) {
    const trimmed = path.replace(/[\\/]+$/, "");
    // The root: `\\server\share` (a share is not inside its server) or `C:`.
    const root = /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.exec(trimmed)?.[0] ?? /^[A-Za-z]:/.exec(trimmed)?.[0];
    if (root === undefined) return undefined;
    const rest = trimmed.slice(root.length);
    if (!rest) return undefined;
    const parent = rest.slice(0, Math.max(rest.lastIndexOf("\\"), rest.lastIndexOf("/")));
    return root + (parent || "\\");
  }
  const trimmed = path.replace(/\/+$/, "");
  const cut = trimmed.lastIndexOf("/");
  if (cut < 0) return undefined;
  return cut === 0 ? (trimmed.length > 1 ? "/" : undefined) : trimmed.slice(0, cut);
}
