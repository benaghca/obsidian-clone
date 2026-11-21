// Pointer input on the graph's canvas, as in Obsidian: drag empty space to
// pan, drag a node to move it, click a node to open it (a middle click or
// Ctrl/Cmd opens a new tab), the wheel or a pinch to zoom around the pointer,
// right-click a node for its menu; hovering a node lights it. Positions are
// in canvas CSS pixels. What each gesture does is up to the view (view.ts).

import { type OpenWhere, whereFromEvent } from "../tabs";

const CLICK_SLOP = 4;

interface GraphGestures {
  /** The node under a point, or -1. */
  nodeAt(x: number, y: number): number;
  /** Identity of a hit from `nodeAt`, or "" when that index is not a node. */
  nodeId(node: number): string;
  hover(node: number): void;
  /** The pressed node is dragged to a point (`first`: it just started moving). */
  dragNode(id: string, x: number, y: number, first: boolean): void;
  /** A node that was dragged is let go. */
  dropNode(id: string): void;
  click(id: string, where: OpenWhere): void;
  /** Empty space is pressed (a pan starts), then dragged by a distance. */
  panStart(): void;
  panBy(dx: number, dy: number): void;
  /** The pan ended: the last frame is drawn at full resolution. */
  panEnd(): void;
  wheel(x: number, y: number, e: WheelEvent): void;
  menu(node: number, at: { x: number; y: number }): void;
}

interface GraphInput {
  /** The node being dragged (`moved` once past the click slop), or null. */
  readonly drag: { id: string; moved: boolean } | null;
  readonly panning: boolean;
  /** Where the pointer is over the canvas, or null when it is outside. */
  readonly pointer: { x: number; y: number } | null;
  /** The press is over: a rebuild dropped its node. No click and no drop follow. */
  cancel(): void;
  /** The canvas was replaced (a transferred one could not be drawn). */
  retarget(canvas: HTMLCanvasElement): void;
}

export function graphInput(canvas: HTMLCanvasElement, g: GraphGestures): GraphInput {
  let target = canvas;
  // The id from pointer-down, not the index. A filter can renumber the graph before release.
  let drag: { id: string; pointerId: number; startX: number; startY: number; moved: boolean; button: number } | null = null;
  let pan: { pointerId: number; x: number; y: number } | null = null;
  let pointer: { x: number; y: number } | null = null;
  const listen: Array<[string, EventListener, AddEventListenerOptions | undefined]> = [];
  const on = (type: string, fn: (e: PointerEvent) => void, opts?: AddEventListenerOptions) => {
    const listener = fn as EventListener;
    listen.push([type, listener, opts]);
    target.addEventListener(type, listener, opts);
  };

  const local = (e: { clientX: number; clientY: number }) => {
    const rect = target.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  on("pointerdown", (e) => {
    if (e.button === 1) e.preventDefault(); // no autoscroll
    if (e.button !== 0 && e.button !== 1) return;
    const p = local(e);
    const node = g.nodeAt(p.x, p.y);
    try {
      target.setPointerCapture((e as PointerEvent).pointerId);
    } catch {
      // a synthetic event: moves still arrive while over the canvas
    }
    if (node >= 0) {
      const id = g.nodeId(node);
      if (id) drag = { id, pointerId: e.pointerId, startX: p.x, startY: p.y, moved: false, button: e.button };
      g.hover(node);
    } else if (e.button === 0) {
      pan = { pointerId: e.pointerId, x: p.x, y: p.y };
      g.panStart();
    }
  });

  on("pointermove", (e) => {
    const p = local(e);
    pointer = p;
    if (drag && e.pointerId === drag.pointerId) {
      if (!drag.moved && Math.hypot(p.x - drag.startX, p.y - drag.startY) < CLICK_SLOP) return;
      g.dragNode(drag.id, p.x, p.y, !drag.moved);
      if (!drag) return;
      drag.moved = true;
      return;
    }
    if (pan && e.pointerId === pan.pointerId) {
      g.panBy(p.x - pan.x, p.y - pan.y);
      pan.x = p.x;
      pan.y = p.y;
      return;
    }
    // Hover: one cheap pass over the nodes; a frame is drawn only if it changed.
    g.hover(g.nodeAt(p.x, p.y));
  });

  const endPointer = (e: PointerEvent, cancelled: boolean) => {
    if (drag && e.pointerId === drag.pointerId) {
      const d = drag;
      drag = null;
      if (d.moved) g.dropNode(d.id);
      else if (!cancelled) g.click(d.id, d.button === 1 ? "tab" : whereFromEvent(e)); // middle or Ctrl/Cmd: a new tab
    }
    if (pan && e.pointerId === pan.pointerId) {
      pan = null;
      g.panEnd();
    }
  };
  on("pointerup", (e) => endPointer(e as PointerEvent, false));
  on("pointercancel", (e) => endPointer(e as PointerEvent, true));
  on("pointerleave", () => {
    pointer = null;
    if (!drag) g.hover(-1);
  });
  on("mousedown", (e) => {
    if ((e as MouseEvent).button === 1) e.preventDefault();
  });
  on("contextmenu", (e) => {
    e.preventDefault();
    const p = local(e as MouseEvent);
    g.menu(g.nodeAt(p.x, p.y), { x: (e as MouseEvent).clientX, y: (e as MouseEvent).clientY });
  });
  on(
    "wheel",
    (e) => {
      const wheel = e as unknown as WheelEvent;
      wheel.preventDefault();
      const p = local(wheel);
      g.wheel(p.x, p.y, wheel);
    },
    { passive: false },
  );

  return {
    get drag() {
      return drag;
    },
    get panning() {
      return pan !== null;
    },
    get pointer() {
      return pointer;
    },
    cancel() {
      drag = null;
    },
    retarget(next) {
      if (next === target) return;
      for (const [type, fn] of listen) target.removeEventListener(type, fn);
      target = next;
      for (const [type, fn, opts] of listen) target.addEventListener(type, fn, opts);
    },
  };
}
