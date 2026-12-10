// A vault switch seals every save so a timer cannot write the old vault's
// text after the backend root has changed. Rename and delete use a per-file
// hold instead; this flag is only the whole-window barrier.

import { registerSeal } from "./vaultRoot";

let sealed = false;

const sealChanged = registerSeal(() => sealed);

export function sealWrites(): void {
  sealed = true;
  sealChanged();
}

export function unsealWrites(): void {
  sealed = false;
  sealChanged();
}

export function writesSealed(): boolean {
  return sealed;
}
