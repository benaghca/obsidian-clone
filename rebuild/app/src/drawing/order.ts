// Stacking order: a drawing paints its elements in the order of the file's list, so bringing one
// to the front moves its record to the end. Excalidraw takes the list's order too when it opens a file,
// and gives an element without an `index` a new one that fits its place.

import type { DrawingElement } from "./scene";

export type Restack = "front" | "forward" | "backward" | "back";

/**
 * `list` with the elements `moving` moved up or down, keeping their own order; null when nothing would
 * change. One step passes the next element that isn't deleted, together with its label (`ownerOf` gives
 * the shape or arrow a label belongs to).
 */
export function restacked(list: readonly DrawingElement[], moving: ReadonlySet<string>, to: Restack, ownerOf: (e: DrawingElement) => string | null): DrawingElement[] | null {
  const mine = list.filter((e) => moving.has(e.id)), rest = list.filter((e) => !moving.has(e.id));
  if (!mine.length) return null;
  const up = to === "front" || to === "forward";
  let at = up ? rest.length : 0;
  if (to === "forward" || to === "backward") {
    const edge = up ? list.lastIndexOf(mine[mine.length - 1]) : list.indexOf(mine[0]);
    const beyond = (up ? list.slice(edge + 1) : list.slice(0, edge).reverse()).filter((e) => !e.isDeleted);
    if (!beyond.length) return null;
    const unitOf = (e: DrawingElement) => ownerOf(e) ?? e.id;
    const unit = unitOf(beyond[0]);
    let past = beyond[0];
    for (const e of beyond) if (unitOf(e) === unit) past = e; else break;
    at = rest.indexOf(past) + (up ? 1 : 0);
  }
  const next = [...rest.slice(0, at), ...mine, ...rest.slice(at)];
  return next.every((e, i) => e === list[i]) ? null : next;
}
