// Quit and every window-close path wait for pending note, canvas, drawing
// and settings writes, then destroy the window. A failed save is retried
// with backoff until it lands or the deadline passes. A hung write must not
// pin the window open, so the wait gives up after a short timeout. Whatever
// is still unsaved then is put in the durable handoff record (as a vault
// switch does) and written when the vault next opens (local main 0163ba8). If
// that cannot keep it, or accepted work such as a rename's link updates is
// still running, the user is asked before anything is discarded (S1208 RA
// review r5, r9); otherwise the window stays open.

import { saveCanvases } from "./canvas/pending";
import { saveDrawings } from "./drawing/pending";
import { retryDelay } from "./fileSave";
import { settings } from "./settings/store";
import { backendRoot, pageVault } from "./vaultRoot";
import { flushHandoff, handoffInFlight, preserveAccepted } from "./vaultWrite";

import { cancelGestures, failedSaves, freezeEdits, freezeInSteps, pendingWork, retryFailedSaves, workPending, workSettled } from "./editGate";

export { editsFrozen, failedSaves, freezeEdits, freezeInSteps, installInputGuard, pendingWork, trackWork, workPending } from "./editGate";
export { handoffInFlight } from "./vaultWrite";

/**
 * The close's warning about accepted work still running, each kind with its consequence: a rename's
 * (its link updates, tabs and bookmarks; S1208 RA review r9) can leave the old name, and a save of an
 * edit (a Bases cell's write; S1208 RY review r24) can be lost. Empty when none runs.
 */
export function stillRunning(): string {
  const renames = pendingWork("rename"), saves = pendingWork("save");
  return (renames.length ? `Grove is still updating ${renames.join(", ")}; closing now can leave links, tabs or bookmarks with the old name. ` : "")
    + (saves.length ? `Grove is still saving ${saves.join(", ")}; closing now can lose those changes. ` : "");
}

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
 * that the window is destroyed only if everything is saved, kept in the durable handoff record,
 * or the user chose to discard what is not; otherwise it stays open.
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
 * (S1208 RA review r9), or while a replay an earlier flush sent is still waiting for the backend
 * (review r15): this flush did not see it, so its clean result does not cover it. The close's
 * deadline bounds the wait. A failed save that nothing else holds (a Bases cell's) is tried again
 * first, and the flush isn't clean while one is left (S1208 RY integration review int3).
 */
export async function flushForClose(notes: () => Promise<unknown>): Promise<boolean> {
  await workSettled();
  await retryFailedSaves();
  const ok = await flushOpenSaves(notes);
  return ok && !workPending() && !handoffInFlight() && !failedSaves().length;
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
 * When the deadline passes with a save still failing or unfinished, and it cannot be kept for
 * the next open (below), `confirmUnsaved` is asked (S1208 RA review r5). A save the backend
 * refuses every time (a file system Grove cannot write safely, a note name too long for its
 * safe save) would otherwise lose the typing on close. Unless it answers true, the window stays
 * open, the saves keep retrying, and a later close asks again.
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
 *
 * Not saved by the deadline is not lost (local main 0163ba8): with the gate shut and no tracked
 * work running, `preserve` puts what is unsaved in the durable handoff record, written when the
 * vault next opens, and the window goes without asking. The gate stops the user's ordinary
 * edits; it does not make the record complete. Tracked work and replays still waiting for the
 * backend are accounted for separately (review r14): while either is running, nothing is
 * claimed kept. Only when that fails, or such work is still running, is `confirmUnsaved` asked;
 * without it the window stays open.
 */
export async function bindCloseFlush(
  win: CloseWindow,
  flush: () => Promise<unknown>,
  timeoutMs = QUIT_FLUSH_MS,
  remember?: () => void,
  confirmUnsaved?: () => Promise<boolean>,
  stillPending?: () => boolean,
  freeze?: () => () => void,
  preserve: () => boolean = keepForNextOpen,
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
        // A replay still waiting for the backend is pending too, whatever the caller counts: a
        // later flush can finish clean without it (S1208 RA review r15). So is a failed save nothing
        // else holds (S1208 RY integration review int3).
        const pending = () => (stillPending?.() ?? false) || handoffInFlight() || failedSaves().length > 0;
        for (let round = 0; clean && pending() && round < 3; round++) clean = await flushUntilClean(flush, deadline);
        if (clean && pending()) clean = false;
        // Local main (0163ba8): what is still unsaved goes in the durable handoff record and is
        // written when the vault next opens, so the window can go without asking. The gate stops
        // the user's ordinary edits only. Accepted work (a rename, its link updates) and replays
        // still waiting for the backend can change things after the last check, so the record
        // has to account for them separately: not while tracked work runs (S1208 RA review r9;
        // the record holds text, not the steps left), and the default keep refuses while a
        // replay is in flight (keepForNextOpen, review r14). Then the close asks. A close is
        // clean, and neither keeps nor asks, only when the last check found no unsaved change,
        // no tracked work and no replay in flight (review r15). A stored record goes when its own
        // payload's write is acknowledged, or once a newer replacement of the same file is
        // stored; a new file's write is never superseded (review r16-r19). A move writes the new
        // record, on a key no other payload holds, and reads it back before the old record goes.
        // The old record is removed, or rewritten in place with the new path when only the new
        // key is refused, only while it still holds what this job owns: one another window
        // changed stays as it is. A record that replaced another (a move, a superseding
        // replacement, a newer note releasing another page's older one, a legacy row) names it
        // until it is gone, through later commits, its acknowledgement (a tombstone) and further
        // moves; a load skips what is named, and a record that still names a live source is not
        // removed before it (review r18-r20). A note or a replacement that landed is done only
        // once nothing it leaves can replay: its own record, an older text under its key, and
        // what its key names (gone, or named by a tombstone or a later payload there). Until
        // then it is owed: pending, and the keep fails (review r20, r21). A replacement of the
        // file submitted while it is owed, or already queued when it became owed, takes the
        // obligation over and is not done before it (review r21, r22). A legacy row it came
        // from must be gone too (review r22). Settled that way, an older record may still
        // be in storage, but no load reads it. A commit whose note could not be stored naming
        // an older record it releases is not kept; where two records of a note load, the newer
        // one's key names the older (review r21). Where storage refused the newer record and
        // nothing landed, the older record stays, with its old path or bytes, and the keep
        // reports that it could not keep the newer one; in each case the close asks.
        // A failed save the record can't hold is never claimed kept either (S1208 RY int3): asked about.
        if (!clean && frozen.ok && !workPending() && !failedSaves().length && tryPreserve(preserve)) clean = true;
        if (!clean && !confirmUnsaved) {
          // Not kept and no one to ask: the window stays, with the edits, and can be closed again.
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

/**
 * Local main's keep: the page's vault's unsaved work into the durable handoff record. No vault
 * open: nothing to keep. Not while a replay is still waiting for the backend (S1208 RA review
 * r14): the flush took it out of the queue, so the commit would sweep its stored record as stale
 * and report the work kept. If that write then failed, nothing would be left to replay. The
 * close asks instead, and the record stays until the write settles.
 */
export function keepForNextOpen(): boolean {
  const vault = pageVault() || backendRoot();
  if (!vault) return true;
  if (handoffInFlight()) return false;
  return preserveAccepted(vault);
}

/** `preserve`, where a throw counts as "could not keep". */
function tryPreserve(preserve: () => boolean): boolean {
  try {
    return preserve();
  } catch (err) {
    console.error("Could not keep unsaved changes for the next open", err);
    return false;
  }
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
