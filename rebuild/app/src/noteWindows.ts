// A note's own windows ("Open in new window") as part of the session (S1208 TJ), as Obsidian's
// pop-outs are: the main window's close closes them too, and the next start brings them back with
// their tabs. Each keeps its layout in the webview's storage, which all windows share, with the
// rest of Grove's saved layout. One the user closed is marked, and forgotten at the next start.

import { api } from "./api";
import { notice } from "./shell/notice";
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

/** What a saved layout's tabs show (savedLayout.ts), wherever they are in its tree. */
function filesIn(layout: unknown): string[] {
  if (Array.isArray(layout)) return layout.flatMap(filesIn);
  if (!layout || typeof layout !== "object") return [];
  const { path, file } = layout as { path?: unknown; file?: unknown };
  return [path, file].filter((at): at is string => typeof at === "string").concat(Object.values(layout).flatMap(filesIn));
}

const reopen = (id: string, note: string) =>
  api.openNoteWindow(note, id).catch((err) => console.warn(`Could not open ${note} in its window again`, err));

/**
 * The main window started on `vault`: open the windows that were open when Grove last closed (or
 * left the vault). Once for each time the vault is opened: a page that only loads again still has them.
 * A window comes back with the tabs whose files are still there; one with none left does not.
 */
export async function reopenNoteWindows(vault: string, exists: (file: string) => boolean): Promise<void> {
  try {
    if (sessionStorage.getItem(OPENED) === vault) return;
    sessionStorage.setItem(OPENED, vault);
  } catch {
    return;
  }
  for (const [id, saved] of windowsOf(vault)) {
    const note = saved.closed ? undefined : [saved.note, ...filesIn(saved.layout)].find(exists);
    if (note) await reopen(id, note);
    else try { localStorage.removeItem(PREFIX + id); } catch { /* it stays marked */ }
  }
}

export interface OtherWindow {
  label: string;
  close(): Promise<void>;
}

/** What a note's own window says of its close: it has begun, or it stays open after all ("Keep open"). */
export interface CloseNews {
  label: string;
  state: "closing" | "stayed";
}
const CHANNEL = "grove-note-windows";

/** Tell the main window how this one's close goes. */
export function closeNews(): (news: CloseNews) => void {
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
  return (news) => channel?.postMessage(news);
}
/** Hear it. */
export function onCloseNews(heard: (news: CloseNews) => void) {
  if (typeof BroadcastChannel !== "undefined") new BroadcastChannel(CHANNEL).onmessage = ({ data }) => heard(data as CloseNews);
}

/** After this long, a second close of the main window goes ahead without a window whose page never answered. */
const STUCK_MS = 5_000;

export interface Closer {
  /**
   * What the main window does first when it is closed: ask the notes' windows to close, each with its own saves, and
   * wait until they are gone. True: go on. False: don't. That is when one stays, because the user kept it open with
   * text that can't be saved: then the quit is off, and those that had gone already are opened again. It is also the
   * answer to a second close meanwhile, unless a window has not answered at all for a while.
   */
  close(): Promise<boolean>;
  heard(news: CloseNews): void;
  /** The main window stays after all: open again those that went for its close. */
  undo(): Promise<void>;
}

export function noteWindowCloser(list: () => Promise<OtherWindow[]>, vault: () => string): Closer {
  interface Quit {
    asked: Map<string, number>;
    /** The windows open when it began, by id: they come back with the main window, or at once if the quit is off. */
    open: string[];
    answered: Set<string>;
    stayed: Set<string>;
    forced: boolean;
  }
  let quit: Quit | null = null;
  /** Those that went for a close of the main window that is not done yet. */
  const gone: (readonly [id: string, note: string])[] = [];
  const others = async () => (await list()).filter((win) => win.label.startsWith("note-"));
  /** Those of `open` that closed are not closed for good. */
  const unmark = ({ open }: Quit) => open.flatMap((id) => {
    const saved = readNoteWindow(id);
    if (!saved?.closed) return [];
    saveNoteWindow(id, { ...saved, closed: false });
    return [[id, saved.note] as const];
  });
  /** Ask each to close; resolves once each is gone or stays (or the quit is forced). */
  async function settle(mine: Quit) {
    const { asked } = mine;
    let off = 0;
    for (;;) {
      const left = (await others()).filter((win) => !mine.stayed.has(win.label));
      if (!left.length || mine.forced) return;
      // The quit is off already: a window still saving may finish that, but nothing waits on one that asks.
      if (mine.stayed.size && Date.now() - (off ||= Date.now()) > STUCK_MS) return;
      for (const win of left) if (!mine.stayed.size && !asked.has(win.label)) { asked.set(win.label, Date.now()); await win.close(); }
      if (mine.stayed.size && left.every((win) => !asked.has(win.label))) return;
      await new Promise((done) => setTimeout(done, 30));
    }
  }
  return {
    heard({ label, state }) {
      quit?.answered.add(label);
      if (state === "stayed") quit?.stayed.add(label);
    },
    async undo() {
      for (const [id, note] of gone.splice(0)) await reopen(id, note);
    },
    async close() {
      if (quit) {
        const now = quit;
        let left: OtherWindow[];
        try { left = await others(); }
        catch (err) {
          console.warn("Could not check remaining note windows", err);
          return false;
        }
        if (quit !== now || now.stayed.size || now.forced) return false;
        const silent = left.every(({ label }) => {
          const since = now.asked.get(label);
          return since !== undefined && !now.answered.has(label) && Date.now() - since >= STUCK_MS;
        });
        if (left.length && silent) {
          now.forced = true;
          gone.push(...unmark(now));
          return true;
        }
        // Its question may be behind another window, or on another workspace.
        notice(["Grove is waiting for a note's own window to close.", "It may be asking about text it could not save."]);
        return false;
      }
      const mine: Quit = quit = {
        asked: new Map(), answered: new Set(), stayed: new Set(), forced: false,
        open: windowsOf(vault()).filter(([, saved]) => !saved.closed).map(([id]) => id),
      };
      try {
        await settle(mine);
        if (mine.forced) return false; // The second close took over.
        gone.push(...unmark(mine));
        if (!mine.stayed.size) return true;
        await this.undo();
        return false;
      } catch (err) {
        console.warn("Could not close the notes' windows first", err);
        gone.push(...unmark(mine));
        await this.undo();
        return false;
      } finally {
        if (quit === mine) quit = null;
      }
    },
  };
}
