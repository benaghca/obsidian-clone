// A note's own windows ("Open in new window") as part of the session (S1208 TJ), as Obsidian's
// pop-outs are: the main window's close closes them too, and the next start brings them back with
// their tabs. Each keeps its layout in the webview's storage, which all windows share, with the
// rest of Grove's saved layout. One the user closed is marked, and forgotten at the next start.

import { api } from "./api";
import { readStored, store } from "./storage";

export interface NoteWindow {
  vault: string;
  /** What it opened on, for a layout that can't be put back. */
  note: string;
  layout: unknown;
  closed: boolean;
}

const PREFIX = "grove.noteWindow:";
const OPENED = "grove.noteWindowsOpened";

/** A window's record, or null. */
export function readNoteWindow(id: string): NoteWindow | null {
  const saved = readStored(PREFIX + id) as Partial<NoteWindow> | null;
  if (!saved || typeof saved.vault !== "string" || typeof saved.note !== "string") return null;
  return { vault: saved.vault, note: saved.note, layout: saved.layout ?? null, closed: saved.closed === true };
}

export const saveNoteWindow = (id: string, saved: NoteWindow) => store(PREFIX + id, saved);

/** The windows on record for a vault, by id. */
function windowsOf(vault: string): [string, NoteWindow][] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(PREFIX)).sort().flatMap((key) => {
      const id = key.slice(PREFIX.length), saved = readNoteWindow(id);
      return saved?.vault === vault ? [[id, saved] as [string, NoteWindow]] : [];
    });
  } catch {
    return [];
  }
}

/**
 * The main window started on `vault`: open the windows that were open when Grove last closed (or
 * left the vault). Once for each time the vault is opened: a page that only loads again still has them.
 * A window whose note is gone does not come back.
 */
export async function reopenNoteWindows(vault: string, exists: (note: string) => boolean): Promise<void> {
  try {
    if (sessionStorage.getItem(OPENED) === vault) return;
    sessionStorage.setItem(OPENED, vault);
  } catch {
    return;
  }
  for (const [id, saved] of windowsOf(vault)) {
    if (saved.closed || !exists(saved.note)) {
      try { localStorage.removeItem(PREFIX + id); } catch { /* it stays marked */ }
    } else await api.openNoteWindow(saved.note, id).catch((err) => console.warn(`Could not open ${saved.note} in its window again`, err));
  }
}

export interface OtherWindow {
  label: string;
  close(): Promise<void>;
}

/** After this long, a second close of the main window goes ahead without a window that does not go. */
const STUCK_MS = 5_000;

/**
 * What the main window does first when it is closed: ask the notes' windows to close, each with its own
 * saves, and wait until they are gone. One can stay, to ask about text that can't be saved: then this
 * waits with it, and the main window can still be used. Resolves false for a second close meanwhile,
 * unless a window has been stuck for a while.
 */
export function noteWindowCloser(list: () => Promise<OtherWindow[]>, vault: () => string): () => Promise<boolean> {
  let since = 0;
  let given = false;
  const others = async () => (await list()).filter((win) => win.label.startsWith("note-"));
  return async () => {
    if (since) {
      if (Date.now() - since < STUCK_MS) return false;
      return given = true;
    }
    since = Date.now();
    given = false;
    try {
      // They were not closed one by one: they come back with the main window.
      const open = windowsOf(vault()).filter(([, saved]) => !saved.closed).map(([id]) => id);
      const asked = new Set<string>();
      for (let left = await others(); left.length; left = await others()) {
        if (given) return false; // The second close took over.
        for (const win of left) if (!asked.has(win.label)) { asked.add(win.label); await win.close(); }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      if (given) return false;
      for (const id of open) {
        const saved = readNoteWindow(id);
        if (saved) saveNoteWindow(id, { ...saved, closed: false });
      }
      return true;
    } catch (err) {
      console.warn("Could not close the notes' windows first", err);
      return true;
    } finally {
      since = 0;
    }
  };
}
