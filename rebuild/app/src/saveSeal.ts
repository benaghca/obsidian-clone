// A vault switch seals every save so a timer cannot write the old vault's
// text after the backend root has changed. Rename and delete use a per-file
// hold instead; this flag is only the whole-window barrier.

import { registerSeal } from "./vaultRoot";

let sealed = false;
let lifted: Array<() => void> = [];

registerSeal(() => sealed);

export function sealWrites(): void {
  sealed = true;
}

export function unsealWrites(): void {
  sealed = false;
  const waiting = lifted;
  lifted = [];
  for (const resume of waiting) resume();
}

export function writesSealed(): boolean {
  return sealed;
}

/**
 * Resolves once no switch has this window sealed: at once when none does. A sealed window may be
 * reloaded at any moment, so work that must not stop half done waits here before it starts
 * (S1208 RA review r11). If the reload comes first, it never resolves, and none of that work ran.
 */
export function sealLifted(): Promise<void> {
  return sealed ? new Promise<void>((resolve) => { lifted.push(resolve); }) : Promise.resolve();
}
