import { isNoteFile } from "../paths";
import { confirmDialog } from "../shell/confirm";
import { h, keyButton } from "../shell/dom";
import { icon } from "../shell/icons";
import { closeMenu, showMenu, type MenuItems } from "../shell/menu";
import { settings } from "../settings/store";
import { groupAlign, type BackgroundPicker } from "./groups";
import { edgeBounds, type CanvasEdge, type CanvasNode } from "./model";

export const isCardControl = (target: EventTarget | null) => target instanceof Element && !!target.closest(".canvas-selection-menu, .canvas-color-menu");
export const canvasReadOnly = new WeakSet<HTMLElement>();
/** Gear menu and the empty-canvas menu. One list, so the two cannot drift. */
export function canvasSettingsItems(el: HTMLElement, refresh: () => void): MenuItems {
  const opts = settings.get("canvas.json");
  return [
    ...([["snapToGrid", "Snap to grid", "grid-2x2"], ["snapToObjects", "Snap to objects", "scan-line"]] as const).map(([key, title, icon]) => ({
      title, icon, checked: opts[key], action: () => { settings.set("canvas.json", key, !opts[key]); },
    })),
    { title: "Read-only", icon: "lock", checked: canvasReadOnly.has(el), action: () => {
      if (canvasReadOnly.has(el)) canvasReadOnly.delete(el); else canvasReadOnly.add(el);
      el.classList.toggle("is-readonly", canvasReadOnly.has(el)); refresh();
    } },
  ];
}
export function canvasSettings(el: HTMLElement, anchor: HTMLElement, refresh: () => void) {
  showMenu(canvasSettingsItems(el, refresh), anchor, { align: "right" });
}
export function canvasHelp() {
  const rows = [
    ["Pan", "Space + Drag", "Scroll"], ["Pan horizontally", "Shift + Scroll"], ["Zoom", "Space + Scroll", "Ctrl + Scroll"],
    ["Zoom to fit", "Shift + 1"], ["Zoom to selection", "Shift + 2"],
    ["Add to / remove from selection", "Shift + Click", "Shift + Drag to select"],
    ["Select all", "Ctrl + A"], ["Create a card with specific size", "Ctrl + Drag"],
    ["Duplicate cards", "Ctrl + Drag a card", "Alt + Drag a card"],
    ["Constrain card movement to axis", "Shift + Drag"], ["Disable snapping while dragging", "Alt, once moving"],
    ["Canvas menu", "Right-click"],
    ["Present", "F5"],
    ["Next slide", "→", "Space", "Click"],
    ["Previous slide", "←", "Right-click"],
    ["Leave presentation", "Esc"],
    ["Copy, cut, paste cards", "Ctrl + C", "Ctrl + X", "Ctrl + V"],
    ["Remove card", "Backspace", "Delete"], ["Undo", "Ctrl + Z"], ["Redo", "Ctrl + Y", "Ctrl + Shift + Z"],
  ];
  void confirmDialog({ title: "Canvas help", confirm: "Close", cancel: false,
    message: h("div", { class: "canvas-help" }, ...rows.map(([label, ...keys]) => h("div", null, label,
      h("span", null, ...keys.map(key => h("kbd", null, key)))))),
  });
}
export function selectionMenu(world: HTMLElement, allNodes: CanvasNode[], remove: () => void, zoom: (items: Pick<CanvasNode, "x" | "y" | "width" | "height">[]) => void,
  edit: (item: CanvasNode | CanvasEdge) => void, recolor: (items: (CanvasNode | CanvasEdge)[]) => void, createGroup: () => void, background: BackgroundPicker) {
  let selected: (CanvasNode | CanvasEdge)[] = [], edges: CanvasEdge[] = [], disposed = false;
  let positions: Pick<CanvasNode, "x" | "y" | "width" | "height">[] = [];
  // Selected labels: a card label's offset inside its card (fixed while it moves), or an edge label.
  let labels: { node?: CanvasNode; top: number; edge?: HTMLElement }[] = [];
  const zoomSelection = () => { closeMenu(); zoom(positions); };
  const toolbar = h("div", { class: "canvas-selection-menu", tabindex: "-1", role: "toolbar", "aria-label": "Selection" });
  toolbar.addEventListener("mousedown", e => e.preventDefault());
  const colorButton = keyButton(icon("palette"), "Set color", () => {
    const choose = (color?: string) => {
      if (disposed) return;
      const changed = selected.filter(node => node.color !== color);
      if (changed.length) { changed.forEach(node => { node.color = color; }); recolor(changed); }
    };
    const custom = h("input", { type: "color", "aria-label": "Custom color" });
    custom.value = /^#[0-9a-f]{6}$/i.test(selected[0]?.color ?? "") ? selected[0].color! : "#000000";
    custom.addEventListener("change", () => { choose(custom.value); closeMenu(); });
    showMenu([
      ...["Default", "Red", "Orange", "Yellow", "Green", "Cyan", "Purple"].map((title, i) => ({
        title, checked: selected.every(node => (node.color ?? "0") === String(i)), content: h("span", { class: "canvas-swatch", style: `background:${i ? `var(--color-${title.toLowerCase()})` : "var(--background-modifier-border-focus)"}` }),
        action: () => choose(i ? String(i) : undefined),
      })),
      { title: "Custom color", content: h("span", { class: "canvas-swatch mod-custom" }, custom) },
    ], toolbar, { className: "canvas-color-menu", align: "center" });
  });
  const editButton = keyButton(icon("square-pen"), "Edit", e => { if (e.type === "click" && (e as MouseEvent).detail > 1) return; closeMenu(); if (selected.length === 1) edit(selected[0]); });
  const groupButton = keyButton(icon("group"), "Create group", () => { closeMenu(); createGroup(); });
  const alignButton = keyButton(icon("align-start-vertical"), "Align", () => {
    const node = selected[0] as CanvasNode; groupAlign(node, allNodes, alignButton, recolor);
  });
  const backgroundButton = keyButton(icon("image"), "Set background", () => background(selected[0] as CanvasNode, backgroundButton, () => recolor([selected[0]])));
  const direction = keyButton(icon("arrow-right"), "Line direction", () => {
    showMenu((["Nondirectional", "Unidirectional", "Bidirectional"] as const).map((title, i) => ({
      title, icon: (["minus", "arrow-right", "move-horizontal"] as const)[i],
      checked: edges.every(edge => (edge.fromEnd === "arrow" ? 1 : 0) + (edge.toEnd !== "none" ? 1 : 0) === i),
      action: () => {
        const changed = edges.filter(edge => edge.fromEnd !== (i === 2 ? "arrow" : undefined) || edge.toEnd !== (i === 0 ? "none" : undefined));
        changed.forEach(edge => { edge.fromEnd = i === 2 ? "arrow" : undefined; edge.toEnd = i === 0 ? "none" : undefined; });
        if (changed.length) recolor(changed);
      },
    })), direction);
  });
  const removeLabel = keyButton(icon("square-x"), "Remove label", () => {
    closeMenu(); const changed = edges.filter(edge => edge.label);
    changed.forEach(edge => { edge.label = undefined; }); if (changed.length) recolor(changed);
  });
  toolbar.append(keyButton(icon("trash-2"), "Remove", () => { closeMenu(); remove(); }), colorButton,
    keyButton(icon("scan-search"), "Zoom to selection\n(Shift + 2)", zoomSelection), editButton);
  world.append(toolbar);
  // One edge: above it, as in Obsidian, unless that covers a card. An edge between two stacked cards
  // has one right above it, so the menu goes to whichever side of the edge's middle covers least.
  function besideEdge(box: Pick<CanvasNode, "x" | "y" | "width" | "height">) {
    const inverse = Number(toolbar.style.getPropertyValue("--canvas-inverse-scale")) || 1;
    const width = toolbar.offsetWidth, height = toolbar.offsetHeight, x = box.x + box.width / 2, y = box.y + box.height / 2;
    // Offsets in screen pixels: the menu keeps its size and its distance from the edge at any zoom.
    // Its bottom is drawn 10px above its y (canvas.css).
    const spots = [{ x, y: box.y, dx: 0, dy: 0 }, ...[1, -1].map(side => ({ x, y, dx: side * (width / 2 + 14), dy: height / 2 + 10 }))];
    const covered = spots.map(spot => {
      const cx = spot.x + spot.dx * inverse, bottom = spot.y + (spot.dy - 10) * inverse;
      const l = cx - width / 2 * inverse, r = cx + width / 2 * inverse, t = bottom - height * inverse;
      return allNodes.reduce((sum, n) => n.type === "group" ? sum : sum + Math.max(0, Math.min(r, n.x + n.width) - Math.max(l, n.x)) * Math.max(0, Math.min(bottom, n.y + n.height) - Math.max(t, n.y)), 0);
    });
    const best = spots[covered.indexOf(Math.min(...covered))];
    toolbar.style.setProperty("--canvas-menu-x", `calc(${best.x}px + var(--canvas-inverse-scale, 1) * ${best.dx}px)`);
    toolbar.style.setProperty("--canvas-menu-y", `calc(${best.y}px + var(--canvas-inverse-scale, 1) * ${best.dy}px)`);
  }
  /** Follow the selection as it moves: only the menu's position changes. */
  function place() {
    if (!selected.length) return;
    positions = [...selected.filter((item): item is CanvasNode => !("fromNode" in item)), ...edges.map(edge => edgeBounds(allNodes.find(n => n.id === edge.fromNode)!, allNodes.find(n => n.id === edge.toNode)!, edge))];
    if (!labels.length && selected.length === 1 && edges.length === 1) { besideEdge(positions[0]); return; }
    const left = Math.min(...positions.map(n => n.x)), right = Math.max(...positions.map(n => n.x + n.width));
    toolbar.style.setProperty("--canvas-menu-x", `${(left + right) / 2}px`);
    toolbar.style.setProperty("--canvas-menu-y", `${Math.min(...positions.map(n => n.y), ...labels.map(l => l.edge ? l.edge.offsetTop - l.edge.offsetHeight / 2 : l.node!.y + l.top))}px`);
  }
  return {
    zoom: zoomSelection,
    update(nodes: CanvasNode[], chosenEdges: CanvasEdge[] = []) {
      edges = chosenEdges; selected = [...nodes, ...edges]; toolbar.hidden = !selected.length;
      direction.remove(); removeLabel.remove(); groupButton.remove(); alignButton.remove(); backgroundButton.remove();
      if (selected.length === 1 && nodes[0]?.type === "group") { toolbar.insertBefore(alignButton, editButton); toolbar.append(backgroundButton); backgroundButton.setAttribute("aria-label", nodes[0].background ? "Edit background" : "Set background"); }
      if (nodes.length > 1) toolbar.insertBefore(groupButton, editButton);
      if (edges.length) toolbar.insertBefore(direction, editButton);
      const heads = edges.length ? Number(edges[0].fromEnd === "arrow") + Number(edges[0].toEnd !== "none") : 1;
      direction.replaceChildren(icon((["minus", "arrow-right", "move-horizontal"] as const)[heads]));
      if (edges.some(edge => edge.label)) toolbar.insertBefore(removeLabel, editButton);
      editButton.hidden = selected.length !== 1 || !!nodes.length && !["text", "group"].includes(nodes[0].type) && !(nodes[0].type === "file" && isNoteFile(nodes[0].file ?? ""));
      editButton.setAttribute("aria-label", edges.length || nodes[0]?.type === "group" ? "Edit label" : "Edit");
      labels = [...world.querySelectorAll<HTMLElement>(".canvas-group-label, .canvas-file-label, .canvas-edge-label")].flatMap((label): typeof labels => {
        if (label.dataset.edgeId) return edges.some(e => e.id === label.dataset.edgeId) ? [{ top: 0, edge: label }] : [];
        const node = nodes.find(n => n.id === label.parentElement!.dataset.nodeId);
        return node ? [{ node, top: label.offsetTop }] : [];
      });
      place();
    },
    place,
    dispose() { disposed = true; if (toolbar.matches(".has-active-menu") || toolbar.querySelector(".has-active-menu")) closeMenu(); toolbar.remove(); },
  };
}
