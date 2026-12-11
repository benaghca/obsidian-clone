// A vault folder path, typed or browsed for. The vault switcher's "Open another
// vault..." and "Create new vault..." and the first launch all use this one
// prompt: the path is typed into the same instant prompt the rest of the app
// uses, and Enter runs it, as before. Browse (beside the input, Tab reaches
// it) opens the system's own folder chooser through the backend's pick_folder
// command. A picked folder fills the path; Cancel leaves it as it was.

import { api } from "../api";
import { h } from "./dom";
import { notice } from "./notice";
import { hints, isModalOpen, openPrompt, suggestionText } from "./prompt";

export interface FolderPromptOptions {
  placeholder: string;
  /** What Enter does, for the footer ("to open"). */
  enter: string;
  /**
   * "open": the picked folder is the path. "create": the picked folder is where the
   * new vault goes; a name already typed (no slash in it) is kept after it, and
   * otherwise the path ends in a separator for the name to be typed.
   */
  mode: "open" | "create";
  /** The chooser's title. */
  title: string;
  /** The text the path starts with. */
  query?: string;
  /** The folder the chooser starts in, if it exists. */
  start?: string;
  choose(path: string): void;
  /** Closed without a path (Escape or a click outside). */
  dismiss?(): void;
}

/** False if another modal is already open (nothing is shown then). */
export function openFolderPrompt(opts: FolderPromptOptions): boolean {
  if (isModalOpen()) return false;
  openPrompt<string>({
    placeholder: opts.placeholder,
    instructions: hints(opts.enter),
    emptyText: "Type a folder path, or Browse",
    query: opts.query,
    items: (query) => {
      const path = query.trim();
      return path ? [path] : [];
    },
    render: (path, row) => suggestionText(row, path, []),
    choose: (path) => opts.choose(path),
    onDismiss: opts.dismiss,
    accessory: (prompt) => {
      let picking = false;
      return h(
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
              if (picked && prompt.isOpen()) prompt.setQuery(opts.mode === "create" ? inFolder(picked, prompt.query()) : picked);
            } catch (err) {
              console.warn("Could not open the folder chooser", err);
              if (prompt.isOpen()) notice(["Could not open the folder chooser. Type the folder path instead."]);
            } finally {
              picking = false;
            }
          },
        },
        "Browse",
      );
    },
  });
  return true;
}

/**
 * The first launch's "Vault folder to open": the folder prompt, starting from `suggested`.
 * The path chosen, or null when it is dismissed (the app then opens with no vault, as before).
 */
export function askFirstVault(suggested: string): Promise<string | null> {
  return new Promise((resolve) => {
    const shown = openFolderPrompt({ placeholder: "Vault folder to open", enter: "to open", mode: "open", title: "Open vault folder", query: suggested, choose: resolve, dismiss: () => resolve(null) });
    if (!shown) resolve(null);
  });
}

/** `folder` with the typed vault name after it (or nothing yet), in the folder's own separator. */
export function inFolder(folder: string, typed: string): string {
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  const name = typed.trim();
  const keep = name && !/[\\/]/.test(name) ? name : "";
  return (folder.endsWith(sep) ? folder : folder + sep) + keep;
}

/** The folder a vault path sits in, for the chooser to start there; undefined at a root. */
export function parentFolder(path: string | null | undefined): string | undefined {
  const trimmed = path?.replace(/[\\/]+$/, "") ?? "";
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (cut <= 0) return cut === 0 ? trimmed.slice(0, 1) : undefined;
  const parent = trimmed.slice(0, cut);
  // "C:" alone is the drive's current folder on Windows, not its root.
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}
