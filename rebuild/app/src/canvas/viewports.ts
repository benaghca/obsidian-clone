// The camera of each canvas or drawing tab. Kept off those modules so the startup bundle can
// save and restore a tab's camera without loading the board.
import type { Tab } from "../tabs";

export interface CanvasTabViewport {
  path: string;
  cx: number;
  cy: number;
  scale: number;
}

/** Where each tab's board was left. The saved layout keeps it, as Obsidian's does (S1208 TF). */
export const canvasViewports = new WeakMap<Tab, CanvasTabViewport>();

/** The same for drawings. A board's place goes when its tab shows something else (pane.ts); a drawing's stays. */
export const drawingViewports = new WeakMap<Tab, CanvasTabViewport>();

/** The places of tabs of this `type`, or undefined for a tab without one. */
export const viewportsOf = (type: Tab["type"]) => (type === "canvas" ? canvasViewports : type === "drawing" ? drawingViewports : undefined);
