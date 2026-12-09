// The close's edit gate (S1208 RA review r8). A closing window asks for its destruction and
// the page keeps running until the native window is gone. From the close's last check for
// unsaved work until then, the gate is shut: the places where an edit becomes a pending save
// (note editors, canvases, drawings, settings, commands) refuse edits, and the page's input is
// stopped before any other handler sees it. It opens again only if the window stays.

let shut = 0;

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
