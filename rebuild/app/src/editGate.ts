// The close's edit gate (S1208 RA review r8, r9). A closing window asks for its destruction and
// the page keeps running until the native window is gone. From the close's last check for
// unsaved work until then, the gate is shut: the places where an edit becomes a pending save
// (note editors, canvases, drawings, settings, commands) refuse edits, and the listed input
// events are stopped before any other handler sees them. It opens again only if the window stays.
//
// What it does not stop by itself: work that was already running resumes without an input
// event. Work the user accepted that the page must still finish in steps (a rename's link
// updates) is tracked here (`trackWork`); the close waits for it and saves what it wrote. Work
// already handed to the backend (an attachment copy) finishes there on its own, or not, as on
// any close.

let shut = 0;

/**
 * The CodeMirror user event of an edit made by tracked work (below). The gate lets it through:
 * the close waits for that work and saves what it wrote (S1208 RA review r9).
 */
export const TRACKED_EDIT = "tracked";

/** Work the user accepted that is still running, with a label for the close's dialog. */
const work = new Map<symbol, { label: string; kind: WorkKind; done: Promise<void>; finish: () => void }>();

/**
 * What the work is, for the close's warning: a rename's (its links, tabs and bookmarks would keep
 * the old name), or a save of an edit (a Bases cell's write, S1208 RY review r24), which would be lost.
 */
export type WorkKind = "rename" | "save";

/**
 * Track work the user has accepted and the page still has to finish, such as the link updates
 * of a rename. A close waits for it before its last check and counts it as unsaved until it
 * ends, and its editor edits (user event `TRACKED_EDIT`) pass the shut gate. Call the returned
 * function when the work ends, however it ends.
 */
export function trackWork(label: string, kind: WorkKind = "rename"): () => void {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const key = Symbol(label);
  work.set(key, { label, kind, done, finish });
  return () => {
    if (work.delete(key)) finish();
  };
}

/** True while tracked work is running. */
export function workPending(): boolean {
  return work.size > 0;
}

/** The labels of the tracked work still running (of one kind, if given). */
export function pendingWork(kind?: WorkKind): string[] {
  return [...work.values()].filter((entry) => !kind || entry.kind === kind).map((entry) => entry.label);
}

/** Resolves once no tracked work is running (work started meanwhile is waited for too). */
export async function workSettled(): Promise<void> {
  while (work.size) await Promise.all([...work.values()].map((entry) => entry.done));
}

/**
 * A save of an accepted edit that failed and that nothing else holds (S1208 RY integration review
 * int3): a Bases cell's write to a note that isn't open has no editor to stay unsaved in, and no
 * record in the handoff queue. Until it is saved, replaced or dropped, a close is not clean and
 * nothing is claimed kept: it tries again, then asks, and so does a vault switch, whose reload would
 * drop it. `retry` is left out for one that trying again can't save (the property was changed
 * elsewhere meanwhile); `reason` then says why (review int4).
 */
export interface FailedSave { label(): string; reason?: string; retry?(): Promise<unknown> }
const failures = new Map<FailedSave, Promise<void> | null>();

/** Keep a failed save; the returned function ends it (saved, replaced by a newer edit, or its note deleted). */
export function keepFailedSave(failure: FailedSave): () => void {
  failures.set(failure, null);
  return () => { failures.delete(failure); };
}

/** The labels of the failed saves kept. */
export function failedSaves(): string[] {
  return [...failures.keys()].map((failure) => failure.label());
}

/** The failed saves themselves: a switch's question covers the ones it named, not one kept since. */
export function keptFailures(): FailedSave[] {
  return [...failures.keys()];
}

/** Try every failed save again, once each at a time. One that fails again stays (or is kept anew). */
export async function retryFailedSaves(): Promise<void> {
  await Promise.all([...failures].map(([failure, running]) => {
    if (running || !failure.retry) return running;
    // Started a step later, once it is recorded: a retry that ends the failure at once stays ended.
    const run = Promise.resolve().then(() => failure.retry?.()).then(() => {}, () => {}).finally(() => { if (failures.has(failure)) failures.set(failure, null); });
    failures.set(failure, run);
    return run;
  }));
}

/** True while a closing window has shut the gate. */
export function editsFrozen(): boolean {
  return shut > 0;
}

/** Shut the gate until the returned function is called (once; later calls do nothing). */
export function freezeEdits(): () => void {
  shut += 1;
  let open = true;
  return () => {
    if (open) shut -= 1;
    open = false;
  };
}

/** Tests: a test whose window was destroyed leaves its gate shut, as the app does. Open it. */
export function resetEditGateForTests(): void {
  shut = 0;
  // Work a test left running (a peer that never sends DONE) ends with it (S1208 RA review r15).
  for (const entry of work.values()) entry.finish();
  work.clear();
  failures.clear();
}

/** The cancel of every pointer drag in progress. */
const gestures = new Set<() => void>();

/** Register a drag's cancel while it is in progress; call the returned function when it ends. */
export function trackGesture(cancel: () => void): () => void {
  gestures.add(cancel);
  return () => { gestures.delete(cancel); };
}

/** Cancel every drag in progress, as a pointercancel would: nothing is dropped. */
export function cancelGestures(): void {
  for (const cancel of [...gestures]) cancel();
}

/** Every kind of input event that can start, continue or finish an edit. */
export const GUARDED_EVENTS = [
  "keydown", "keyup", "keypress", "beforeinput", "input",
  "compositionstart", "compositionupdate", "compositionend",
  "paste", "cut", "drop", "dragstart", "dragenter", "dragover",
  "pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu",
  "wheel", "touchstart", "touchmove", "touchend",
] as const;

/**
 * A capture listener on `target` for every guarded event, for the life of the page. It does
 * nothing while the gate is open; while it is shut, it cancels the event and stops it before any
 * other listener. It must be the first listener on `target`: listeners on one target run in the
 * order they were added, so main.ts installs it from its first import, before the command
 * registry and every view.
 */
export function installInputGuard(target: Pick<EventTarget, "addEventListener" | "removeEventListener">): () => void {
  // Wheel and touch stay passive, so scrolling never waits for script; stopping them still keeps
  // them from every later handler (Ctrl+wheel zoom), and a scroll is not an edit.
  const passive = new Set<string>(["wheel", "touchstart", "touchmove", "touchend"]);
  const guard = (event: Event) => {
    if (!shut) return;
    if (event.cancelable && !passive.has(event.type)) event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of GUARDED_EVENTS) target.addEventListener(type, guard, { capture: true, passive: passive.has(type) });
  return () => {
    for (const type of GUARDED_EVENTS) target.removeEventListener(type, guard, { capture: true });
  };
}

/**
 * Run the steps of a freeze in order and return one function that undoes them in reverse.
 * When a step throws, the steps already taken are undone before the error goes on, so a failed
 * freeze leaves nothing half shut.
 */
export function freezeInSteps(steps: ReadonlyArray<() => (() => void) | void>): () => void {
  const undo: Array<() => void> = [];
  const thaw = () => {
    while (undo.length) {
      try {
        undo.pop()!();
      } catch (err) {
        console.error("Could not undo a step of the close freeze", err);
      }
    }
  };
  try {
    for (const step of steps) {
      const back = step();
      if (back) undo.push(back);
    }
  } catch (err) {
    thaw();
    throw err;
  }
  return thaw;
}
