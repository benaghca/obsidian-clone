// Quit and every window-close path wait for pending note, canvas, drawing
// and settings writes, then destroy the window. A failed save is retried
// with backoff until it lands or the deadline passes. A hung write must not
// pin the window open, so the wait gives up after a short timeout. If saves
// are still failing or unfinished then, the user is asked before anything is
// discarded (S1208 RA review r5).

import { saveCanvases } from "./canvas/pending";
import { saveDrawings } from "./drawing/pending";
import { retryDelay } from "./fileSave";
import { settings } from "./settings/store";
import { flushHandoff } from "./vaultWrite";

/**
 * How long a close drains pending saves on its own, all passes together (one deadline). After
 * that the window is destroyed only if everything is saved, or the user chose to discard what is
 * not; otherwise it stays open.
 */
export const QUIT_FLUSH_MS = 2_000;

export async function flushOpenSaves(notes: () => Promise<unknown>): Promise<boolean> {
  const [note, canvas, drawing, pref] = await Promise.all([
    Promise.resolve()
      .then(notes)
      .then((ok) => ok !== false, () => false),
    saveCanvases().then((ok) => ok !== false, () => false),
    saveDrawings().then((ok) => ok !== false, () => false),
    settings.flush().then((ok) => ok !== false, () => false),
  ]);
  // After the editors, so an older queued snapshot cannot overwrite a newer edit.
  const hand = await flushHandoff().then((ok) => ok !== false, () => false);
  return note && canvas && drawing && pref && hand;
}

export interface CloseWindow {
  onCloseRequested(handler: (event: { preventDefault(): void }) => void | Promise<void>): Promise<unknown>;
  destroy(): Promise<void>;
}

/**
 * Tauri keeps the window alive while a JS close listener exists, then this
 * handler flushes and destroys it. That is the compositor and Alt+F4 path,
 * and Grove's own close button, which asks the window to close.
 * preventDefault runs before the first await so the page is not torn down
 * while the writes are still in flight. `remember` runs first, once.
 *
 * When the deadline passes with a save still failing or unfinished, `confirmUnsaved` is asked
 * (S1208 RA review r5). A save the backend refuses every time (a file system Grove cannot write
 * safely, a note name too long for its safe save) would otherwise lose the typing on close.
 * Unless it answers true, the window stays open, the saves keep retrying, and a later close
 * asks again. Without `confirmUnsaved` the window is destroyed as before.
 *
 * The editors stay editable while the close drains, so a key typed after the note flush finished
 * (while a canvas, drawing, settings or handoff write still held the close) is not in that
 * flush's result. `stillPending` is asked right before the window is destroyed: anything still
 * waiting is flushed again, and asked about if that does not finish clean (S1208 RA review r6).
 *
 * `destroy()` only sends a request; the window goes away later, natively, and the page takes
 * input until then. So editing is frozen (`freeze`) before that last check and stays frozen
 * through the destruction. It thaws for the dialog and when `destroy()` fails (review r7). All
 * passes of the drain share one deadline of `timeoutMs` from the close request.
 */
export async function bindCloseFlush(
  win: CloseWindow,
  flush: () => Promise<unknown>,
  timeoutMs = QUIT_FLUSH_MS,
  remember?: () => void,
  confirmUnsaved?: () => Promise<boolean>,
  stillPending?: () => boolean,
  freeze?: () => () => void,
): Promise<void> {
  let closing: Promise<void> | null = null;
  await win.onCloseRequested((event) => {
    event.preventDefault();
    closing ??= (async () => {
      // What is kept only in memory until a tab or pane changes (the carets, the scroll, the
      // layout): the page gets no beforeunload when the window is destroyed (S1208 RA).
      try {
        remember?.();
      } catch (err) {
        console.error("Could not remember the workspace", err);
      }
      const deadline = Date.now() + timeoutMs;
      let clean = await flushUntilClean(flush, deadline);
      // Nothing can be edited from here until the window is gone, so the passes converge.
      let thaw = freezeSafely(freeze);
      for (let round = 0; clean && stillPending?.() && round < 3; round++) clean = await flushUntilClean(flush, deadline);
      if (clean && stillPending?.()) clean = false;
      if (!clean && confirmUnsaved) {
        thaw();
        let discard = false;
        try {
          discard = await confirmUnsaved();
        } catch (err) {
          console.error("Could not ask about unsaved changes", err);
        }
        if (!discard) {
          closing = null;
          return;
        }
        thaw = freezeSafely(freeze);
      }
      try {
        await win.destroy();
      } catch (err) {
        // The window is still open: a later close starts over instead of reusing this failure.
        thaw();
        closing = null;
        throw err;
      }
    })();
    return closing;
  });
}

/** Grove's X. close() runs the handler above, which owns the deadline. */
export function requestClose(win: { close(): Promise<void> | void }): void {
  void win.close();
}

function freezeSafely(freeze?: () => () => void): () => void {
  try {
    return freeze?.() ?? (() => {});
  } catch (err) {
    console.error("Could not freeze editing for the close", err);
    return () => {};
  }
}

/**
 * Stop the page's own input until the returned function is called: keys, text input, paste,
 * drop and pointer presses are cancelled before any handler sees them, so a canvas, drawing or
 * settings field takes no edit while a closing window waits to be destroyed (S1208 RA review r7).
 */
export function blockInput(target: Pick<EventTarget, "addEventListener" | "removeEventListener">): () => void {
  const types = ["keydown", "keypress", "beforeinput", "paste", "cut", "drop", "pointerdown", "mousedown", "contextmenu"];
  const block = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of types) target.addEventListener(type, block, true);
  let open = true;
  return () => {
    if (open) for (const type of types) target.removeEventListener(type, block, true);
    open = false;
  };
}

/**
 * Try the flush, and when something is still dirty wait out the backoff and
 * try again, until every save is clean or the `deadline` (a `Date.now()` time). The deadline
 * is not reset when a retry starts. A flush that never settles still loses
 * to the deadline. True only when a flush finished clean.
 */
async function flushUntilClean(flush: () => Promise<unknown>, deadline: number): Promise<boolean> {
  let attempt = 0;
  while (true) {
    const remain = deadline - Date.now();
    if (remain <= 0) return false;
    const ok = await raceTimeout(flush(), remain);
    if (ok) return true;
    if (ok === null) return false;
    const gap = Math.min(retryDelay(attempt), deadline - Date.now());
    attempt += 1;
    if (gap <= 0) return false;
    await sleep(gap);
  }
}

/** True when the flush finished clean, false when it failed, null when the deadline won. */
function raceTimeout(work: Promise<unknown>, timeoutMs: number): Promise<boolean | null> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    const finish = (ok: boolean) => { clearTimeout(timer); resolve(ok); };
    work.then((value) => finish(value !== false), () => finish(false));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}
