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

import { cancelGestures, freezeEdits, freezeInSteps, workPending, workSettled } from "./editGate";

export { editsFrozen, freezeEdits, freezeInSteps, installInputGuard, pendingWork, trackWork, workPending } from "./editGate";

/**
 * Editing stops while a closing window waits for its native destruction (S1208 RA review r7, r8).
 * First the focused field is blurred, which ends an IME composition there and commits its text
 * while edits are still taken, so the close's last check sees it. Then the edit gate shuts: note
 * editors, canvases, drawings, settings and commands refuse edits, and the input guard that
 * main.ts installs first on window stops every input event. Last, drags in progress are
 * cancelled, not dropped. A step that throws undoes the ones before it.
 */
export function freezeForClose(): () => void {
  return freezeInSteps([
    () => { (globalThis.document?.activeElement as HTMLElement | null | undefined)?.blur?.(); },
    freezeEdits,
    () => { cancelGestures(); },
  ]);
}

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

/**
 * The close's flush: first the tracked work the user accepted (a rename's link updates), then
 * every save, including what that work wrote. False while tracked work is still running
 * (S1208 RA review r9). The close's deadline bounds the wait.
 */
export async function flushForClose(notes: () => Promise<unknown>): Promise<boolean> {
  await workSettled();
  const ok = await flushOpenSaves(notes);
  return ok && !workPending();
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
 *
 * A close attempt fails closed (review r8). A freeze that throws is taken as "not known to be
 * saved": the user is asked, and without `confirmUnsaved` nothing is destroyed. Anything else
 * that throws after the freeze thaws it and clears the latch, so a later close starts over.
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
      let thaw = () => {};
      try {
        let clean = await flushUntilClean(flush, deadline);
        // From here until the window is gone the user cannot edit. Edits still apply from a
        // disk reload and from tracked work (a rename's link updates, which pass the gate), so
        // each pass checks again, and stillPending counts that work (S1208 RA review r10).
        const frozen = tryFreeze(freeze);
        thaw = frozen.thaw;
        if (!frozen.ok) clean = false;
        for (let round = 0; clean && stillPending?.() && round < 3; round++) clean = await flushUntilClean(flush, deadline);
        if (clean && stillPending?.()) clean = false;
        if (!clean && !frozen.ok && !confirmUnsaved) {
          // Not known to be saved and no one to ask: the window stays.
          thaw();
          closing = null;
          return;
        }
        if (!clean && confirmUnsaved) {
          thaw();
          thaw = () => {};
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
          // Discarding was chosen; a freeze that fails now changes nothing about that.
          thaw = tryFreeze(freeze).thaw;
        }
        await win.destroy();
      } catch (err) {
        // The window is still open: thaw, and a later close starts over instead of reusing this failure.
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

/** Freeze for the close. `ok` is false when the freeze threw (it undid its own steps). */
function tryFreeze(freeze?: () => () => void): { ok: boolean; thaw: () => void } {
  if (!freeze) return { ok: true, thaw: () => {} };
  try {
    return { ok: true, thaw: freeze() };
  } catch (err) {
    console.error("Could not freeze editing for the close", err);
    return { ok: false, thaw: () => {} };
  }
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
