import { copyOrCut } from "../editor/clipboard";
import { isNoteFile } from "../paths";
import { dragPointer, h } from "../shell/dom";
import { isMac } from "../shell/keys";
import { settings } from "../settings/store";
import { closeMenu, showMenu, SEPARATOR } from "../shell/menu";
import { canvasReadOnly, selectionMenu } from "./controls";
import type { BackgroundPicker } from "./groups";
import { alignTargets, guidesFor, snapOffset, type Guide } from "./align";
import { cardTextHeight } from "./spacing";
import { closestSide, type CanvasEdge, type CanvasNode, type Side } from "./model";

const geometry = ["x", "y", "width", "height"] as const;
const sides = ["top", "right", "bottom", "left", "topright", "bottomright", "bottomleft", "topleft"];
export function canvasEditing(el: HTMLElement, world: HTMLElement, nodes: CanvasNode[], edges: CanvasEdge[],
  paint: (changed: CanvasNode[]) => void,
  commit: (changed: CanvasNode[], deleted?: Set<string>, changedEdges?: CanvasEdge[], deletedEdges?: Set<string>, added?: CanvasNode[]) => void,
  preview: (edge?: CanvasEdge, free?: { end: "from" | "to"; x: number; y: number }) => void,
  connect: (edge: CanvasEdge, at: { x: number; y: number }, finished: () => void) => void,
  history: (redo: boolean) => void, zoom: (nodes: Pick<CanvasNode, "x" | "y" | "width" | "height">[]) => void, edit: (item: CanvasNode | CanvasEdge, refresh: () => void) => void, selectedIds: readonly string[], background: BackgroundPicker,
  guides: (list: Guide[], radius: number) => void, openBoardMenu: (x: number, y: number) => void,
  openCreateMenu: (box: { x: number; y: number; width: number; height: number }, at: { x: number; y: number }) => void,
  edgeSelection: (ids: Set<string>) => void,
  clipboard: { board: () => string; copy: (ids: Set<string>) => { text: string; forget(): void } | null; paste: () => void; clone: (ids: Set<string>, dx: number, dy: number) => void },
  toFile: (node: CanvasNode) => void) {
  const selected = new Set<string>(selectedIds);
  const selectedEdges = new Set<string>();
  const cards = new Map([...world.querySelectorAll<HTMLElement>(".canvas-node")].map(card => [card.dataset.nodeId!, card]));
  const edgeElements = () => world.querySelectorAll<HTMLElement | SVGElement>("[data-edge-id]");
  // Connection dots show only on a hovered or selected card, so they are made then:
  // four per card up front would be restyled by every zoom-band change.
  const dotted = new WeakSet<HTMLElement>();
  const dots = (card: HTMLElement) => {
    if (dotted.has(card)) return;
    dotted.add(card);
    for (const side of sides.slice(0, 4)) card.append(h("div", { class: "canvas-node-connection-point canvas-band", "data-canvas-band": world.dataset.zoomBand ?? "0", "data-side": side, "aria-label": `Connect ${side}` }));
  };
  const events = new AbortController();
  world.addEventListener("pointerover", e => { const card = (e.target as Element).closest<HTMLElement>(".canvas-node"); if (card && cards.get(card.dataset.nodeId!) === card) dots(card); }, { signal: events.signal });
  let cancel: (() => void) | undefined, suppress = false, pressedLabel: string | undefined;
  // Labels are drawn over cards and always take the pointer. Where one covers a
  // control the pointer would reach without it (the topmost card's connection point,
  // or its resize handle when selected), a drag that starts on the label works that
  // control (pointerdown); a click, double-click or right-click stays the label's.
  const inside = (r: DOMRect, x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  function controlAt(x: number, y: number): { card: HTMLElement; dot?: HTMLElement; resize?: HTMLElement } | undefined {
    if (canvasReadOnly.has(el) || el.classList.contains("is-presenting")) return;
    // What the pointer would hit without the labels, in paint order.
    const under = document.elementsFromPoint(x, y).find(e => !e.closest(".canvas-edge-label"));
    const card = under?.closest<HTMLElement>(".canvas-node");
    if (!under || !card || cards.get(card.dataset.nodeId!) !== card || card.classList.contains("is-editing")) return;
    const resize = under.closest<HTMLElement>(".canvas-node-resizer");
    if (resize) return { card, resize };
    // A dot is at most 22px on screen (20px scaled by its zoom band), centred on a side:
    // farther than that from every side's middle, there is none to measure.
    const r = card.getBoundingClientRect(), mx = r.left + r.width / 2, my = r.top + r.height / 2;
    if (!(Math.abs(x - mx) < 12 && (Math.abs(y - r.top) < 12 || Math.abs(y - r.bottom) < 12)
      || Math.abs(y - my) < 12 && (Math.abs(x - r.left) < 12 || Math.abs(x - r.right) < 12))) return;
    // Dots show only on a hovered card: show this one's to measure them as drawn.
    dots(card);
    const shown = card.classList.contains("is-pointed");
    card.classList.add("is-pointed");
    const dot = [...card.querySelectorAll<HTMLElement>(":scope > .canvas-node-connection-point")].find(d => inside(d.getBoundingClientRect(), x, y));
    if (!shown) card.classList.remove("is-pointed");
    return dot ? { card, dot } : undefined;
  }
  // On hover, a label over such a control shows it: the control's cursor and, over a
  // dot, a hole with the dot in it. Any press, wheel, key or leaving clears this.
  let hovered: { label: HTMLElement; card: HTMLElement; dot?: HTMLElement } | undefined;
  const unhover = () => {
    if (!hovered) return;
    hovered.label.classList.remove("has-hole"); hovered.label.style.removeProperty("cursor");
    hovered.card.classList.remove("is-pointed"); hovered.dot?.classList.remove("is-pointed");
    hovered = undefined;
  };
  el.addEventListener("pointermove", e => {
    const label = e.buttons ? null : (e.target as Element).closest<HTMLElement>(".canvas-edge-label:not(.is-editing)");
    const control = label ? controlAt(e.clientX, e.clientY) : undefined;
    if (hovered && (hovered.label !== label || hovered.card !== control?.card || hovered.dot !== control?.dot)) unhover();
    if (!label || !control) return;
    label.style.cursor = getComputedStyle(control.dot ?? control.resize!).cursor;
    hovered = { label, card: control.card, dot: control.dot };
    if (!control.dot) return;
    control.card.classList.add("is-pointed"); control.dot.classList.add("is-pointed");
    // The label is scaled (canvas.css): place the hole in its own pixels.
    const r = label.getBoundingClientRect(), d = control.dot.getBoundingClientRect(), k = label.offsetWidth / r.width;
    label.style.setProperty("--hole-x", `${(d.left + d.width / 2 - r.left) * k}px`);
    label.style.setProperty("--hole-y", `${(d.top + d.height / 2 - r.top) * k}px`);
    label.style.setProperty("--hole-r", `${d.width / 2 * k}px`);
    label.classList.add("has-hole");
  }, { signal: events.signal });
  for (const type of ["pointerdown", "pointerleave", "wheel", "keydown"]) el.addEventListener(type, unhover, { capture: true, passive: true, signal: events.signal });
  let createBox: HTMLElement | undefined, createWatch: MutationObserver | undefined;
  // The box is placed from the pointerdown transform. Ctrl is held, so a wheel
  // would zoom (a plain wheel would pan) and the new card would miss that box.
  let blockWheel: ((event: WheelEvent) => void) | undefined;
  const unblockWheel = () => { if (!blockWheel) return; el.removeEventListener("wheel", blockWheel, true); blockWheel = undefined; };
  const clearCreate = () => { unblockWheel(); createWatch?.disconnect(); createWatch = undefined; createBox?.remove(); createBox = undefined; };
  // Ctrl (Cmd on macOS) on empty canvas. The box is one screen-space element:
  // reading card geometry here would lay out the whole board on every move.
  function startCreate(e: PointerEvent) {
    const box = createBox = h("div", { class: "canvas-create" });
    el.append(box);
    blockWheel = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    el.addEventListener("wheel", blockWheel, { capture: true, passive: false });
    const rect = el.getBoundingClientRect();
    const matrix = new DOMMatrix(getComputedStyle(world).transform);
    const toBoard = (x: number, y: number) => ({ x: (x - rect.left - matrix.e) / matrix.a, y: (y - rect.top - matrix.f) / matrix.a });
    let drawn = { x: 0, y: 0, width: 0, height: 0, sw: 0, sh: 0, cx: e.clientX, cy: e.clientY };
    const paint = (move: PointerEvent) => {
      const step = move.altKey || !settings.get("canvas.json").snapToGrid ? 0 : 20;
      const snap = (v: number) => step ? Math.round(v / step) * step : v;
      const a = toBoard(e.clientX, e.clientY), b = toBoard(move.clientX, move.clientY);
      const x0 = snap(a.x), y0 = snap(a.y), x1 = snap(b.x), y1 = snap(b.y);
      const x = Math.min(x0, x1), y = Math.min(y0, y1), width = Math.abs(x1 - x0), height = Math.abs(y1 - y0);
      drawn = { x, y, width, height, sw: width * matrix.a, sh: height * matrix.a, cx: rect.left + x1 * matrix.a + matrix.e, cy: rect.top + y1 * matrix.a + matrix.f };
      box.style.left = `${x * matrix.a + matrix.e}px`;
      box.style.top = `${y * matrix.a + matrix.f}px`;
      box.style.width = `${drawn.sw}px`;
      box.style.height = `${drawn.sh}px`;
    };
    cancel = dragPointer(e, el, paint, cancelled => {
      cancel = undefined;
      if (cancelled || drawn.sw < 10 || drawn.sh < 10) { clearCreate(); return; }
      openCreateMenu(drawn, { x: drawn.cx, y: drawn.cy });
      const menu = document.querySelector(".canvas-create-menu");
      if (!menu) { clearCreate(); return; }
      createWatch = new MutationObserver(() => { if (!menu.isConnected) clearCreate(); });
      createWatch.observe(document.body, { childList: true });
    }, false);
  }
  const chosen = () => nodes.filter(n => selected.has(n.id));
  let context: Element | null = null;
  const createGroup = () => {
    const items = chosen();
    if (!items.length || canvasReadOnly.has(el)) return;
    const x = Math.min(...items.map(n => n.x)) - 20, y = Math.min(...items.map(n => n.y)) - 20;
    commit([], undefined, undefined, undefined, [{ id: crypto.randomUUID().replaceAll("-", "").slice(0, 16), x, y,
      width: Math.max(...items.map(n => n.x + n.width)) + 20 - x, height: Math.max(...items.map(n => n.y + n.height)) + 20 - y, type: "group", label: "Untitled group" }]);
  };
  const removeSelected = () => { if ((selected.size || selectedEdges.size) && !canvasReadOnly.has(el)) { commit([], selected, undefined, selectedEdges); el.focus({ preventScroll: true }); } };
  const menu = selectionMenu(world, nodes, removeSelected, zoom, item => edit(item, selection), changed => {
    const cards = changed.filter((item): item is CanvasNode => !("fromNode" in item));
    paint(cards); commit(cards, undefined, changed.filter((item): item is CanvasEdge => "fromNode" in item));
    menu.update(chosen(), edges.filter(edge => selectedEdges.has(edge.id)));
    if (!world.querySelector(".canvas-node.is-editing")) el.focus({ preventScroll: true });
  }, createGroup, background);
  const repaint = (changed: CanvasNode[]) => { paint(changed); menu.update(chosen(), edges.filter(edge => selectedEdges.has(edge.id))); };
  function selection() {
    edgeSelection(selectedEdges);
    menu.update(chosen(), edges.filter(edge => selectedEdges.has(edge.id)));
    for (const el of edgeElements()) el.classList.toggle("is-selected", selectedEdges.has(el.dataset.edgeId!));
    for (const [id, card] of cards) {
      if (card.classList.contains("is-selected") === selected.has(id)) continue;
      card.classList.toggle("is-selected", selected.has(id));
      card.querySelectorAll(".canvas-node-resizer").forEach(handle => handle.remove());
      if (selected.has(id)) { dots(card); for (const side of sides) card.append(h("div", { class: "canvas-node-resizer", "data-resize": side })); }
    }
  }
  function moving() {
    const groups = nodes.filter(n => selected.has(n.id) && n.type === "group");
    return nodes.filter(n => selected.has(n.id) || groups.some(g => n.x >= g.x && n.y >= g.y && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height));
  }
  function finish(before: CanvasNode[], cancelled: boolean) {
    cancel = undefined;
    if (cancelled) {
      for (const old of before) Object.assign(nodes.find(n => n.id === old.id)!, old);
      repaint(before);
    } else {
      const changed = before.flatMap(old => { const n = nodes.find(n => n.id === old.id)!; return geometry.some(k => n[k] !== old[k]) ? [n] : []; });
      if (changed.length) commit(changed);
    }
  }
  el.addEventListener("pointerdown", e => {
    if (el.classList.contains("is-presenting")) return;
    clearCreate();
    suppress = false; pressedLabel = undefined;
    if (e.defaultPrevented || e.button !== 0 || el.classList.contains("is-grabbable")) return;
    const target = e.target as Element;
    // A selected card's player owns the press: its seek and volume sliders are dragged, not the card (canvas.css).
    // A Base cell owns the click that focuses its text, tag, or list field. The label, card background, and resize handles still drag.
    if (target.closest(".canvas-controls, .canvas-card-menu, .canvas-selection-menu, .is-editing, a, [data-href], input, button, audio, video, .canvas-node.is-base td.property, .canvas-node.is-base [contenteditable]")) return;
    // Reconnect handles are drawn over labels, and labels over cards. A press on a
    // handle reconnects; it also remembers the label drawn beneath it (the topmost
    // one), so a double-click there still edits that label.
    const handle = target.closest(".canvas-edge-end");
    const label = handle ? document.elementsFromPoint(e.clientX, e.clientY).find(e => e.closest(".canvas-edge-label, .canvas-node"))?.closest<HTMLElement>(".canvas-edge-label")
      : target.closest<HTMLElement>(".canvas-edge-label");
    pressedLabel = label?.dataset.edgeId;
    // A label over a card's control: a drag works the control, a click selects the edge.
    const control = label && !handle && !e.shiftKey ? controlAt(e.clientX, e.clientY) : undefined;
    const card = control?.card ?? target.closest<HTMLElement>(".canvas-node");
    const node = nodes.find(n => n.id === card?.dataset.nodeId);
    const side = control ? control.resize?.dataset.resize : target.closest<HTMLElement>("[data-resize]")?.dataset.resize;
    const edge = edges.find(edge => edge.id === target.closest<HTMLElement>("[data-edge-id]")?.dataset.edgeId);
    const dot = control ? control.dot : target.closest<HTMLElement>(".canvas-node-connection-point");
    // The edge a handle drag moves; a drag from a dot makes a new one.
    const reconnect = dot ? undefined : edge;
    let end = label && !handle ? undefined : target.closest<HTMLElement>("[data-edge-end]")?.dataset.edgeEnd as "from" | "to" | undefined;
    if (!label && !end && edge && selectedEdges.has(edge.id) && !e.shiftKey) {
      let distance = 24;
      for (const point of edgeElements()) if (point.dataset.edgeId === edge.id && point.dataset.edgeEnd) {
        const r = point.getBoundingClientRect(), gap = Math.hypot(e.clientX - r.x - r.width / 2, e.clientY - r.y - r.height / 2);
        if (gap < distance) { distance = gap; end = point.dataset.edgeEnd as "from" | "to"; }
      }
    }
    e.preventDefault(); el.focus({ preventScroll: true });
    // This press may select a card with a player under the pointer. The player would keep the release to
    // itself, and the card would follow the pointer from then on: it takes the pointer after the press.
    world.classList.add("is-pressed");
    const press = new AbortController();
    for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, () => { world.classList.remove("is-pressed"); press.abort(); }, { capture: true, signal: press.signal });
    if (dot || end) {
      if (canvasReadOnly.has(el)) return;
      selected.clear(); selectedEdges.clear();
      // A press on a label over a dot selects that label's edge, as a click on it does.
      if (edge) selectedEdges.add(edge.id); else selected.add(node!.id);
      selection();
      const next: CanvasEdge = reconnect ? { ...reconnect } : { id: crypto.randomUUID().replaceAll("-", "").slice(0, 16), fromNode: node!.id, fromSide: dot!.dataset.side as Side, toNode: node!.id, toSide: "top" };
      const movingEnd = end ?? "to", nodeKey = movingEnd === "from" ? "fromNode" : "toNode", sideKey = movingEnd === "from" ? "fromSide" : "toSide";
      const matrix = new DOMMatrix(getComputedStyle(world).transform), rect = el.getBoundingClientRect();
      let drop: CanvasNode | undefined, endPoint = e;
      world.classList.add("is-connecting");
      for (const el of edgeElements()) if (el.dataset.edgeId === reconnect?.id) el.classList.add("is-reconnecting");
      cancel = dragPointer(e, el, move => {
        endPoint = move;
        suppress ||= Math.hypot(move.clientX - e.clientX, move.clientY - e.clientY) >= 3;
        const x = (move.clientX - rect.left - matrix.e) / matrix.a, y = (move.clientY - rect.top - matrix.f) / matrix.a;
        // Dots are 20 screen pixels, centered inside the card's 1px border.
        const radius = 10 / matrix.a;
        const hit = (n: CanvasNode) => x >= n.x && x <= n.x + n.width && y >= n.y && y <= n.y + n.height
          || Math.abs(y - n.y - n.height / 2) < radius && (Math.abs(x - n.x - 1) < radius || Math.abs(x - n.x - n.width + 1) < radius)
          || Math.abs(x - n.x - n.width / 2) < radius && (Math.abs(y - n.y - 1) < radius || Math.abs(y - n.y - n.height + 1) < radius);
        drop = nodes.findLast(n => n.type !== "group" && hit(n)) ?? nodes.findLast(hit);
        if (drop?.id === next[movingEnd === "from" ? "toNode" : "fromNode"]) drop = undefined;
        for (const [id, card] of cards) card.classList.toggle("is-connection-target", id === drop?.id);
        if (drop) { next[nodeKey] = drop.id; next[sideKey] = closestSide(drop, x, y); }
        preview(next, drop ? undefined : { end: movingEnd, x, y });
      }, cancelled => {
        cancel = undefined; world.classList.remove("is-connecting");
        for (const el of edgeElements()) el.classList.remove("is-reconnecting");
        for (const card of cards.values()) card.classList.remove("is-connection-target");
        if (!cancelled && suppress && drop && (!reconnect || next[nodeKey] !== reconnect[nodeKey] || next[sideKey] !== reconnect[sideKey])) {
          commit([], undefined, [next]); selected.clear(); selectedEdges.clear(); selectedEdges.add(next.id); selection();
        }
        const over = document.elementFromPoint(endPoint.clientX, endPoint.clientY);
        if (!cancelled && suppress && !reconnect && !drop && el.contains(over) && !over?.closest(".canvas-node, [data-edge-id], .canvas-controls, .canvas-card-menu, .canvas-selection-menu"))
          connect(next, { x: endPoint.clientX, y: endPoint.clientY }, () => preview());
        else preview();
      });
      return;
    }
    if (edge && !control) {
      const remove = e.shiftKey && selectedEdges.has(edge.id);
      if (!e.shiftKey) { selected.clear(); selectedEdges.clear(); }
      if (remove) selectedEdges.delete(edge.id); else selectedEdges.add(edge.id);
      selection(); return;
    }
    if (node) {
      const removeOnClick = !side && e.shiftKey && selected.has(node.id);
      if (!side && e.shiftKey) selected.add(node.id);
      else if (!selected.has(node.id)) { selected.clear(); selectedEdges.clear(); selected.add(node.id); }
      selection();
      if (canvasReadOnly.has(el)) return;
      // Ctrl held at the press drags copies, as in Obsidian; so does Alt (on macOS Ctrl+click is the right button).
      // The cards stay, and copies of their boxes move until the drop.
      const cloning = !side && !e.shiftKey && (e.altKey || !isMac && e.ctrlKey);
      const affected = side ? [node] : cloning ? moving().map(n => ({ ...n })) : moving();
      const before = affected.map(n => ({ ...n }));
      let copies: HTMLElement[] = [];
      let moved = { dx: 0, dy: 0 };
      const origin = before.find(n => n.id === node.id)!;
      const scale = new DOMMatrix(getComputedStyle(world).transform).a;
      // Alignment: the other cards' edges and centers, sorted once for the whole drag.
      const targets = alignTargets(nodes.filter(n => !affected.includes(n)));
      const within = 6 / scale;
      const left0 = Math.min(...before.map(n => n.x)), top0 = Math.min(...before.map(n => n.y));
      const span = { width: Math.max(...before.map(n => n.x + n.width)) - left0, height: Math.max(...before.map(n => n.y + n.height)) - top0 };
      let shown = "";
      const show = (list: Guide[]) => { const key = JSON.stringify(list); if (key !== shown) { shown = key; guides(list, 3 / scale); } };
      cancel = dragPointer(e, el, move => {
        let dx = (move.clientX - e.clientX) / scale, dy = (move.clientY - e.clientY) / scale;
        if (!suppress && Math.hypot(move.clientX - e.clientX, move.clientY - e.clientY) < 3) return;
        if (cloning && !suppress) {
          copies = before.map(n => {
            const copy = cards.get(n.id)!.cloneNode(true) as HTMLElement;
            copy.removeAttribute("data-node-id");
            copy.classList.remove("is-selected");
            copy.classList.add("is-copy");
            copy.querySelectorAll(".canvas-node-resizer, .canvas-node-connection-point, iframe, audio, video").forEach(part => part.remove());
            return copy;
          });
          world.append(...copies);
          el.classList.add("is-copying-cards");
        }
        // The moving cards are their own layers only while they move (canvas.css).
        if (!suppress && !cloning) world.classList.add("is-dragging-cards");
        suppress = true;
        if (!side && move.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
        const step = move.altKey || !settings.get("canvas.json").snapToGrid ? 1 : 20;
        const snap = (v: number) => Math.round(v / step) * step;
        const align = !move.altKey && settings.get("canvas.json").snapToObjects;
        const found: Guide[] = [];
        if (side) {
          const old = before[0];
          const edge = { left: old.x, top: old.y, right: old.x + old.width, bottom: old.y + old.height };
          if (side.includes("left")) edge.left = snap(old.x + dx);
          if (side.includes("right")) edge.right = snap(old.x + old.width + dx);
          if (side.includes("top")) edge.top = snap(old.y + dy);
          if (side.includes("bottom")) edge.bottom = snap(old.y + old.height + dy);
          // Only the dragged edges align: 0 is the start edge, 1 the end edge.
          const stops = (start: string, end: string) => [...side.includes(start) ? [0] : [], ...side.includes(end) ? [1] : []];
          const box = () => ({ x: edge.left, y: edge.top, width: edge.right - edge.left, height: edge.bottom - edge.top });
          if (align) for (const [axis, start, end] of [["x", "left", "right"], ["y", "top", "bottom"]] as const) {
            const offset = snapOffset(box(), axis, targets, within, stops(start, end));
            if (side.includes(start)) edge[start] += offset; else if (side.includes(end)) edge[end] += offset;
          }
          if (side.includes("left")) edge.left = Math.min(edge.right - 50, edge.left);
          if (side.includes("right")) edge.right = Math.max(edge.left + 50, edge.right);
          if (side.includes("top")) edge.top = Math.min(edge.bottom - 50, edge.top);
          if (side.includes("bottom")) edge.bottom = Math.max(edge.top + 50, edge.bottom);
          if (align) found.push(...guidesFor(box(), "x", targets, stops("left", "right")), ...guidesFor(box(), "y", targets, stops("top", "bottom")));
          Object.assign(node, box());
        } else {
          dx = dx === 0 ? 0 : snap(origin.x + dx) - origin.x;
          dy = dy === 0 ? 0 : snap(origin.y + dy) - origin.y;
          if (align) {
            // The whole moving selection (a group with its cards) aligns as one box.
            const box = { x: left0 + dx, y: top0 + dy, ...span };
            for (const axis of ["x", "y"] as const) {
              if (move.shiftKey && (axis === "x" ? dx === 0 : dy === 0)) continue;
              const offset = snapOffset(box, axis, targets, within);
              box[axis] += offset;
              if (axis === "x") dx += offset; else dy += offset;
            }
            found.push(...guidesFor(box, "x", targets), ...guidesFor(box, "y", targets));
          }
          for (const [i, n] of affected.entries()) { n.x = before[i].x + dx; n.y = before[i].y + dy; }
          moved = { dx, dy };
        }
        show(found);
        if (cloning) {
          for (const [i, copy] of copies.entries()) Object.assign(copy.style, { left: `${affected[i].x}px`, top: `${affected[i].y}px` });
          return;
        }
        // The selection is the same while it moves: only reposition its menu.
        paint(affected); menu.place();
      }, cancelled => {
        show([]); world.classList.remove("is-dragging-cards");
        if (cloning) {
          cancel = undefined;
          for (const copy of copies) copy.remove();
          el.classList.remove("is-copying-cards");
          if (!cancelled && (moved.dx || moved.dy)) clipboard.clone(new Set(before.map(n => n.id)), moved.dx, moved.dy);
          if (cancelled || suppress) return;
        }
        if (!cancelled && !suppress && removeOnClick) { selected.delete(node.id); selection(); }
        // A click (no drag) on a label over a resize handle selects the label's edge.
        if (!cancelled && !suppress && control && edge) { selected.clear(); selectedEdges.clear(); selectedEdges.add(edge.id); selection(); }
        finish(before, cancelled);
      }, false);
    } else if (!canvasReadOnly.has(el) && (isMac ? e.metaKey : e.ctrlKey)) {
      startCreate(e);
    } else {
      const initial = e.shiftKey ? new Set(selected) : new Set<string>();
      if (!e.shiftKey) selectedEdges.clear();
      selected.clear(); initial.forEach(id => selected.add(id)); selection();
      const box = h("div", { class: "canvas-selection" });
      el.append(box);
      const rect = el.getBoundingClientRect();
      cancel = dragPointer(e, el, move => {
        const left = Math.min(e.clientX, move.clientX), top = Math.min(e.clientY, move.clientY);
        const right = Math.max(e.clientX, move.clientX), bottom = Math.max(e.clientY, move.clientY);
        suppress = Math.hypot(right - left, bottom - top) >= 3;
        Object.assign(box.style, { left: `${left - rect.left}px`, top: `${top - rect.top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
        selected.clear(); initial.forEach(id => selected.add(id));
        if (suppress) for (const [id, card] of cards) { const r = card.getBoundingClientRect(); if (r.left < right && r.right > left && r.top < bottom && r.bottom > top) selected.add(id); }
        selection();
      }, () => { box.remove(); cancel = undefined; }, false);
    }
  }, { signal: events.signal });
  // The card a title-mode double-click just framed, when that zoom stayed zoomed out.
  let titleZoom: { id: string; scale: number } | undefined;
  el.addEventListener("dblclick", e => {
    if (el.classList.contains("is-presenting")) return;
    if (!e.isTrusted || (e.target as Element).closest(".is-editing, .canvas-selection-menu")) return;
    // Zoomed out, a double-click zooms to the card instead of opening a tiny editor.
    // The next one, still on that framing, edits. A card too large to pass 55% never
    // leaves title mode, so the scale is what tells the second click from the first.
    // A group's label still edits.
    const card = nodes.find(n => n.type !== "group" && n.id === (e.target as Element).closest<HTMLElement>(".canvas-node")?.dataset.nodeId);
    if (card && world.classList.contains("is-zoomed-out")) {
      e.preventDefault(); e.stopPropagation();
      const scale = new DOMMatrix(getComputedStyle(world).transform).a;
      if (titleZoom?.id === card.id && Math.abs(titleZoom.scale - scale) < 1e-4 && !canvasReadOnly.has(el)) { titleZoom = undefined; edit(card, selection); return; }
      zoom([card]);
      const next = new DOMMatrix(getComputedStyle(world).transform).a;
      titleZoom = world.classList.contains("is-zoomed-out") ? { id: card.id, scale: next } : undefined;
      return;
    }
    titleZoom = undefined;
    if (canvasReadOnly.has(el)) return;
    // A double-click on a text card's top or bottom edge fits its height to its text, as in Obsidian.
    // The press on the connection dot in the middle of an edge is captured by the board, which then
    // gets the double-click: it is still the card's, and adds no card on top of it.
    const at = e.target === el ? document.elementFromPoint(e.clientX, e.clientY) : e.target as Element;
    const dot = at?.closest<HTMLElement>(".canvas-node-connection-point");
    const edged = at?.closest<HTMLElement>("[data-resize]") ?? dot, side = edged?.dataset.resize ?? edged?.dataset.side;
    const text = nodes.find(n => n.type === "text" && n.id === edged?.closest<HTMLElement>(".canvas-node")?.dataset.nodeId);
    if (dot) { e.preventDefault(); e.stopPropagation(); }
    if (text && !pressedLabel && (side === "top" || side === "bottom")) {
      const card = text;
      e.preventDefault(); e.stopPropagation();
      const dom = cards.get(card.id)!, content = dom.querySelector<HTMLElement>(":scope > .canvas-node-content");
      const height = content ? Math.max(60, cardTextHeight(dom, content)) : card.height;
      if (height === card.height) return;
      if (side === "top") card.y += card.height - height;
      card.height = height;
      repaint([card]); commit([card]);
      return;
    }
    const edge = edges.find(edge => edge.id === (pressedLabel ?? (e.target as Element).closest<HTMLElement>("[data-edge-id]")?.dataset.edgeId));
    if (edge) { e.preventDefault(); e.stopPropagation(); edit(edge, selection); }
    const label = (e.target as Element).closest<HTMLElement>(".canvas-group-label");
    const group = nodes.find(n => n.type === "group" && n.id === label?.parentElement?.dataset.nodeId);
    if (group) { e.preventDefault(); e.stopPropagation(); edit(group, selection); }
  }, { capture: true, signal: events.signal });
  el.addEventListener("contextmenu", e => {
    if (el.classList.contains("is-presenting")) return;
    if ((e.target as Element).closest(".is-editing, .canvas-controls, .canvas-card-menu, .canvas-selection-menu")) return;
    const target = e.target as Element;
    const node = nodes.find(n => n.id === target.closest<HTMLElement>(".canvas-node")?.dataset.nodeId);
    // Empty board, including a click that merely has a selection. Edges and labels keep the selection menu.
    if (!node && !target.closest("[data-edge-id]")) {
      e.preventDefault(); e.stopPropagation();
      openBoardMenu(e.clientX, e.clientY);
      context = document.querySelector(".canvas-context-menu");
      return;
    }
    // The menu acts on what was clicked: an unselected card or edge (its line, label or
    // handle) becomes the selection first.
    const edgeId = node ? undefined : target.closest<HTMLElement>("[data-edge-id]")?.dataset.edgeId;
    if (node && !selected.has(node.id)) { selected.clear(); selectedEdges.clear(); selected.add(node.id); selection(); }
    if (edgeId && !selectedEdges.has(edgeId)) { selected.clear(); selectedEdges.clear(); selectedEdges.add(edgeId); selection(); }
    if (!selected.size && !selectedEdges.size) return;
    e.preventDefault(); e.stopPropagation();
    const editable = node && (node.type === "group" || node.type === "text" || node.type === "file" && isNoteFile(node.file ?? ""));
    const writable = !canvasReadOnly.has(el);
    showMenu([
      { title: "Zoom to selection", icon: "scan-search", action: menu.zoom },
      !node && writable && selected.size > 0 && { title: "Create group", icon: "group", action: createGroup },
      editable && writable && { title: node.type === "group" ? "Edit label" : "Edit", icon: "square-pen", action: () => edit(node, selection) },
      node?.type === "text" && writable && selected.size === 1 && { title: "Convert to file...", icon: "file-plus", action: () => toFile(node) },
      SEPARATOR, writable && { title: node ? "Remove" : "Delete", icon: "trash-2", action: removeSelected },
    ], { x: e.clientX, y: e.clientY }, { className: "canvas-context-menu" });
    context = document.querySelector(".canvas-context-menu");
  }, { signal: events.signal });
  el.addEventListener("click", e => { if (suppress) { e.preventDefault(); e.stopImmediatePropagation(); } }, { capture: true, signal: events.signal });
  el.addEventListener("keydown", e => {
    if ((e.target as Element).closest("input, textarea, [contenteditable=true], [contenteditable=plaintext-only], .canvas-node.is-base .bases-view")) return;
    if (el.classList.contains("is-presenting")) return;
    if (e.shiftKey && e.code === "Digit2") { e.preventDefault(); menu.zoom(); return; }
    const undo = (e.ctrlKey || e.metaKey) && ["z", "y"].includes(e.key.toLowerCase());
    const remove = e.key === "Delete" || e.key === "Backspace";
    const direction = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
    if (direction && (e.altKey || e.ctrlKey || e.metaKey)) return;
    // In a player, the arrows seek and change the volume.
    if (direction && (e.target as Element).closest("audio, video")) return;
    // Ctrl+A selects every card and no edge, as in Obsidian, instead of the page's text (S1208 SV).
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
      e.preventDefault(); e.stopPropagation();
      if (cancel) return;
      selectedEdges.clear(); for (const n of nodes) selected.add(n.id); selection();
      return;
    }
    // Ctrl+C, X and V work on cards, as in Obsidian: a group goes with the cards in it, and the edges
    // between the copied cards with them (clip.ts). Text selected on the page is left to the browser.
    const clip = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && ["c", "x", "v"].includes(e.key.toLowerCase()) ? e.key.toLowerCase() : "";
    if (clip) {
      const text = document.getSelection();
      if (clip !== "v" && (!selected.size || text && !text.isCollapsed && el.contains(text.anchorNode))) return;
      e.stopPropagation();
      // The paste itself is the browser's (clipboard.ts readKeyPaste).
      if (clip === "v" && !cancel) { clipboard.paste(); return; }
      e.preventDefault();
      if (cancel) return;
      const ids = new Set(moving().map(n => n.id));
      const copied = clipboard.copy(ids);
      if (!copied) return;
      const picked = () => JSON.stringify([[...selected].sort(), [...selectedEdges].sort()]);
      const board = clipboard.board(), was = picked();
      void copyOrCut(copied.text, clip === "x" && !canvasReadOnly.has(el) ? {
        // Drawn again, edited, or picked differently since: what is on the board is not what was cut.
        same: () => !events.signal.aborted && !cancel && !canvasReadOnly.has(el) && !el.classList.contains("is-presenting")
          && !world.querySelector(".is-editing") && clipboard.board() === board && picked() === was,
        // The cards and the edges on them. An edge selected beside them is not on the clipboard, so it stays.
        remove: () => {
          const focused = el.contains(document.activeElement);
          commit([], ids);
          if (focused) el.focus({ preventScroll: true });
        },
      } : undefined).then(ok => { if (!ok) copied.forget(); });
      return;
    }
    if (!undo && !remove && !direction && e.key !== "Escape") return;
    e.preventDefault(); e.stopPropagation();
    if (cancel) { cancel(); return; }
    if (undo) history(e.shiftKey || e.key.toLowerCase() === "y");
    else if (canvasReadOnly.has(el) && e.key !== "Escape") return;
    else if (remove) removeSelected();
    else if (direction && chosen().length) {
      const affected = moving(), step = e.shiftKey ? 100 : 5;
      affected.forEach(n => { n.x += direction[0] * step; n.y += direction[1] * step; }); repaint(affected); commit(affected);
    } else if (e.key === "Escape") { selected.clear(); selectedEdges.clear(); selection(); }
  }, { signal: events.signal });
  selection();
  return () => {
    cancel?.();
    const open = document.querySelector(".canvas-create-menu");
    clearCreate();
    events.abort();
    unhover();
    if (open?.isConnected) closeMenu();
    if (context?.isConnected) closeMenu();
    menu.dispose();
  };
}
