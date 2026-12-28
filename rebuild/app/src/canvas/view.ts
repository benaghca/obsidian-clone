// Plain DOM/SVG board. Detached, read-only editor contexts reuse Reading's
// renderer and local embeds; embedded note editors use the shared note save path.
import { markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { api } from "../api";
import { pageOwnsDisk } from "../vaultRoot";
import { keepCanvasCopy } from "../fileOps";
import { editsFrozen } from "../editGate";
import { commands } from "../commands";
import { IMAGE_EXT, embedPart } from "../editor/embeds";
import { editorHost } from "../editor/host";
import { readingMode, release, render } from "../editor/render";
import { isExternalUrl, isNotePath } from "../links/external";
import { resolveLink } from "../links/internal";
import { isDrawingPath, openDrawingImages, renderDrawing } from "../drawing/render";
import { parseScene } from "../drawing/scene";
import { mediaKind } from "../media";
import { isNoteFile, noteName } from "../paths";
import { h } from "../shell/dom";
import { settings } from "../settings/store";
import type { Group, Tab } from "../tabs";
import { whereFromEvent } from "../tabs";
import type { Workspace } from "../workspace";
import { copyCards, pickCards, placeClip } from "./clip";
import { canvasReadOnly } from "./controls";
import { canvasCards, editTextCard, type TextCardStop } from "./cards";
import { canvasNavigation } from "./navigation";
import { editCanvas, rebaseCanvas } from "./document";
import { canvasEditing } from "./editing";
import { fitCardText, opensWithName, spaceCardBody } from "./spacing";
import { groupBackground } from "./groups";
import { editNoteCard } from "./note";
import { editCanvasLabel } from "./labels";
import { canvasTitle, edgeCurve, readCanvas, type CanvasEdge, type CanvasNode } from "./model";
import { attachPresentation, registerPresentation } from "./presentSession";
import type { Guide } from "./align";
import { canvasWork } from "./work";
import { canvasBodies } from "./bodies";
import { linkFrameBody } from "./linkFrame";
import { mediaBody } from "./mediaCard";
import { canvasEdges } from "./edges";
import { attachCanvas, checkBoard, holdCanvasWrite, readBoard, trackCanvas, useCanvasCopies } from "./pending";

const NS = "http://www.w3.org/2000/svg";
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>, ...children: SVGElement[]) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}
function arrowMarker(id: string, fill: string) {
  return svg("marker", { id, viewBox: "0 0 10 10", refX: "10", refY: "5", markerWidth: "10", markerHeight: "10", markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" },
    svg("path", { d: "M0,0 L10,5 L0,10 Z", fill, stroke: fill, "stroke-width": "2" }));
}
const presets = ["red", "orange", "yellow", "green", "cyan", "purple"];
function color(value?: string) {
  return value && /^[1-6]$/.test(value) ? `var(--color-${presets[Number(value) - 1]})` : value && CSS.supports("color", value) ? value : "var(--background-modifier-border-focus)";
}
// Hide block metadata in the displayed copy, retaining literal IDs in code.
function withoutBlockIds(text: string) {
  if (!text.includes("^")) return text;
  const tree = markdownLanguage.parser.parse(text);
  return text.replace(/(?:^|[ \t]+)\^[a-zA-Z0-9-]+[ \t]*$/gm, (mark, at: number) => {
    for (let node = tree.resolveInner(at + mark.indexOf("^"), 1); node; node = node.parent!) {
      if (["FencedCode", "CodeBlock", "InlineCode", "HTMLBlock"].includes(node.name)) return mark;
    }
    return "";
  });
}
export function createCanvasView(ws: Workspace, path: string, group: Group, tab: Tab) {
  useCanvasCopies((file, text) => keepCanvasCopy(ws, file, text));
  const host = ws.editors.viewOf(group).state.facet(editorHost)!;
  const world = h("div", { class: "canvas-world" });
  const el = h("div", { class: "view-content canvas-view", "aria-label": "Canvas", tabindex: "0" }, world);
  let gone = false, generation = 0, loading = 0, source = "";
  // Files moved while this view was open. Each undo or redo step records how many it has already
  // seen, and takes only the later ones when it is used (S1208 SK review r2, r3).
  const moves: ((text: string) => string | null)[] = [];
  interface Step { text: string; seen: number }
  const step = (text = source): Step => ({ text, seen: moves.length });
  const stepText = (item: Step) => moves.slice(item.seen).reduce((text, change) => change(text) ?? text, item.text);
  let undo: Step[] = [], redo: Step[] = [];
  // Each card and edge as the last draw showed it or this view last committed it. An edit saves only
  // the fields it changed since, so a newer board under an open editor or a gesture keeps its other
  // fields (S1208 SK review r3).
  let drawnNodes = new Map<string, CanvasNode>(), drawnEdges = new Map<string, CanvasEdge>();
  const patch = <T extends { id: string }>(item: T, drawn: Map<string, T>): T => {
    const was = drawn.get(item.id);
    if (!was) { drawn.set(item.id, structuredClone(item)); return item; }
    const out: Record<string, unknown> = { id: item.id };
    for (const [key, value] of Object.entries(item)) if (key !== "id" && JSON.stringify(value) !== JSON.stringify((was as Record<string, unknown>)[key])) out[key] = value;
    for (const key of Object.keys(was)) if (!(key in item)) out[key] = undefined;
    // What this view now holds for it: a later commit that sets a field back is still a change.
    drawn.set(item.id, structuredClone(item));
    return out as T;
  };
  const nodePatch = (node: CanvasNode) => patch(node, drawnNodes), edgePatch = (edge: CanvasEdge) => patch(edge, drawnEdges);
  let stopText: TextCardStop | undefined;
  // The input an open editor holds (S1208 SK review r4): the card or edge and field it edits, what
  // that field held when it began, and what it holds now. Detached: another writer changed that
  // field or removed its target, so the input goes on no board, only into a conflicted copy.
  interface Input { id: string; edge: boolean; field: "text" | "label"; start: string; value(): string; stop(): void; detached: boolean }
  let input: Input | null = null, rebasing = false;
  let selectAfterDraw: readonly string[] | undefined, editAfterDraw: string | undefined, building = false, cancelAutoEdit = 0;
  const owned = attachCanvas(path, {
    onWrote: () => { ws.vault.written(owned.path()); },
    // A sibling pane adopts the saved board. It does not drop, and it does not become dirty. An
    // open editor whose card or field the sibling changed keeps its input first (S1208 SK r5).
    adopt: (text) => {
      if (text === source) return;
      const before = source;
      source = text;
      undo = [];
      redo = [];
      keepLostInput(text, before);
      redraw();
    },
  });
  function save() { return owned.flush(); }
  function changed(next: string, drawNow = false, removedEdges?: ReadonlySet<string>) {
    if (next === source) return;
    // A closing window takes no edit (a card dropped, a card's text committed): the board goes
    // back to what was accepted, as it would after a refused change (S1208 RA review r8).
    if (editsFrozen()) { void draw(); return; }
    // Another split of this board has an unsaved edit (S1208 SK review r5): the page's board is
    // the shared text, not this view's. The edit goes on it, only what it changed; an open editor
    // whose card or field that split changed keeps its input in a copy, and leaves the field.
    const shared = owned.dirty ? owned.text() : source;
    const rebased = shared !== source;
    if (rebased) {
      const before = source;
      rebasing = true;
      let lost: Input | null;
      try { lost = keepLostInput(shared, before); } finally { rebasing = false; }
      next = rebaseCanvas(before, next, shared, removedEdges);
      if (lost) next = withField(next, lost, shared);
      takeShared(before, shared);
    }
    source = next;
    historyButtons();
    owned.setText(next);
    owned.touch();
    if (drawNow) draw();
    else if (rebased) redraw();
  }
  function history(forward: boolean) {
    if (canvasReadOnly.has(el)) return;
    stopText?.();
    const from = forward ? redo : undo, to = forward ? undo : redo;
    let item = from.pop(), next = item && stepText(item);
    while (item && next === source) { item = from.pop(); next = item && stepText(item); }
    if (next === undefined) return;
    to.push(step()); changed(next, true); el.focus({ preventScroll: true });
  }
  let refreshFrames = () => {};
  const stopEmbeds = settings.on((file, key) => {
    if (file !== null && file !== "app.json") return;
    if (key !== null && key !== "webEmbeds") return;
    refreshFrames();
  });
  let cleanups: (() => void)[] = [];
  let live: { nodes: CanvasNode[]; edges: CanvasEdge[]; present(ids: readonly string[]): void } | null = null;
  let presentation: Pick<ReturnType<typeof attachPresentation>, "start" | "redrawn" | "dispose"> = { start() {}, redrawn() {}, dispose() {} };
  const clear = () => { live = null; refreshFrames = () => {}; cardActions.reset(); stopText?.(false); cleanups.splice(0).reverse().forEach(fn => fn()); world.replaceChildren(); };
  const navigation = canvasNavigation(el, world, tab, path, history, () => draw(), () => presentation.start());
  const addCards = (node: CanvasNode | CanvasNode[], edge?: CanvasEdge | CanvasEdge[]) => {
    if (gone || canvasReadOnly.has(el)) return;
    stopText?.();
    const nodes = Array.isArray(node) ? node : [node];
    if (!nodes.length) return;
    undo.push(step()); redo = [];
    // Pasted cards (their edges come as a list) are all selected, and none is opened for typing.
    const pasted = Array.isArray(edge), typing = !pasted && nodes.length === 1 && nodes[0].type === "text" && !nodes[0].text;
    selectAfterDraw = pasted ? nodes.map(n => n.id) : [nodes[0].id]; editAfterDraw = typing ? nodes[0].id : undefined;
    changed(editCanvas(source, [], undefined, nodes, pasted ? edge : edge ? [edge] : []), true);
    if (!typing) el.focus({ preventScroll: true });
  };
  const cardActions = canvasCards(el, world, ws, path, addCards, () => live?.nodes ?? []);
  /** Copies of the cards `ids`, moved by (dx, dy), with the edges between them. */
  const cloneCards = (ids: Set<string>, dx: number, dy: number) => {
    const picked = pickCards(board(), ids);
    if (!picked) return;
    const { nodes, edges } = placeClip(picked, { x: Math.min(...picked.nodes.map(n => n.x)) + dx, y: Math.min(...picked.nodes.map(n => n.y)) + dy, atStart: true }, []);
    addCards(nodes, edges);
  };
  /** "Convert to file...": the text card shows the note made of it, in its place and with its edges. */
  const cardToFile = async ({ id }: CanvasNode) => {
    stopText?.();
    const text = () => readCanvas(board()).nodes.find(n => n.id === id && n.type === "text")?.text;
    const was = text();
    if (was === undefined) return;
    const file = await cardActions.noteOf(was, () => text() === was);
    if (!file || gone || canvasReadOnly.has(el) || text() !== was) return;
    undo.push(step()); redo = [];
    selectAfterDraw = [id];
    changed(editCanvas(source, [{ id, type: "file", file } as CanvasNode]), true);
    el.focus({ preventScroll: true });
  };
  // The page's board: another split's unsaved edit is on it before this view draws it, and a cut
  // takes away what the page has.
  const board = () => owned.dirty ? owned.text() : source;
  const selected = () => [...el.querySelectorAll<HTMLElement>(".canvas-node.is-selected")].flatMap(node => node.dataset.nodeId ? [node.dataset.nodeId] : []);
  presentation = attachPresentation({
    el,
    nodes: () => live?.nodes ?? [],
    edges: () => live?.edges ?? [],
    selected,
    reveal: ids => live?.present(ids),
    clearReveal: () => live?.present([]),
    camera: () => navigation.camera(),
    reflow: () => navigation.reflow(),
    jump: camera => navigation.jump(camera),
    glide: (camera, ms) => navigation.glide(camera, ms),
    cancelGlide: () => navigation.cancelGlide(),
    hold: value => navigation.hold(value),
    onHeldResize: fn => navigation.onHeldResize(fn),
    stopEditing: () => stopText?.(false),
    keysBlocked: () => commands.suspended(),
  });
  const unregisterPresentation = registerPresentation(el, () => presentation.start());
  const openBoardMenu = (x: number, y: number) => cardActions.boardMenu(x, y, {
    undo: undo.some(item => item.text !== source),
    redo: redo.some(item => item.text !== source),
    apply: history,
  }, () => draw());
  const openCreateMenu = (box: { x: number; y: number; width: number; height: number }, at: { x: number; y: number }) =>
    cardActions.createMenu({ ...box, atStart: true }, at);
  async function load() {
    if (owned.dirty) {
      source = owned.text(); undo = []; redo = [];
      draw();
      return;
    }
    const mine = ++loading;
    // The page's guarded read (S1208 SK review r6, r7): it answers with the latest read of the
    // board, read again if a save of this page landed while it was out.
    const text = await new Promise<string>((resolve) => readBoard(owned.path(), resolve, () => resolve("")));
    if (gone || mine !== loading) return;
    if (owned.dirty) return;
    owned.setBase(text);
    if (text === source && world.childElementCount) return;
    owned.drop();
    source = text; undo = []; redo = [];
    draw();
  }
  async function draw() {
    clear();
    const mine = ++generation; building = true;
    const selectedIds = selectAfterDraw ?? [], editId = editAfterDraw;
    selectAfterDraw = editAfterDraw = undefined;
    let startEditor: (() => void) | undefined;
    const { nodes, edges } = readCanvas(source);
    drawnNodes = new Map(nodes.map(n => [n.id, structuredClone(n)]));
    drawnEdges = new Map(edges.map(e => [e.id, structuredClone(e)]));
    const bounds = boundsOf();
    const work = canvasWork(), bodies = canvasBodies(nodes, work, () => navigation.snapshot());
    refreshFrames = () => { if (!gone && mine === generation) bodies.recheck(); };
    let built = false;
    const contexts = new Map<string, { view: EditorView; refs: number }>();
    const hosts = new Map<string, typeof host>();
    cleanups.push(() => { work.dispose(); bodies.dispose(); for (const context of contexts.values()) context.view.destroy(); contexts.clear(); });
    navigation.loaded(bounds, nodes);
    const drawing = svg("svg", { class: "canvas-edges", overflow: "visible" });
    // Alignment guides while a card is dragged: lines in board units, dots sized for the zoom.
    const guideLayer = svg("svg", { class: "canvas-guides", overflow: "visible" });
    world.append(drawing, guideLayer);
    const showGuides = (guides: Guide[], radius: number) => guideLayer.replaceChildren(...guides.flatMap(g => {
      const point = (along: number) => g.axis === "y" ? [along, g.at] : [g.at, along];
      const [x1, y1] = point(g.from), [x2, y2] = point(g.to);
      return [svg("line", { x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2) }),
        ...g.dots.map(dot => { const [cx, cy] = point(dot); return svg("circle", { cx: String(cx), cy: String(cy), r: String(radius) }); })];
    }));
    const edits = new Map<string, (line?: number, refresh?: () => void) => void>();
    const backgrounds = new Map<string, () => void>();
    const fits = new Map<string, () => void>();
    const byId = new Map(nodes.map(n => [n.id, n]));
    const edgeDrawing = canvasEdges(world, drawing, edges, byId, work, color);
    cleanups.push(() => edgeDrawing.dispose());
    navigation.watch(() => {
      if (gone || mine !== generation) return;
      const view = navigation.snapshot(); if (!view) return;
      bodies.update(); edgeDrawing.mode(view.titles, view.band, view);
      if (built) work.resume();
    }, () => work.pause());
    let chunk = performance.now();
    const shells = document.createDocumentFragment(), shellCards = new Map<string, HTMLElement>();
    let earlyEditor: HTMLElement | undefined;
    const preview = svg("path", { fill: "none", "stroke-width": "2" });
    const previewArrow = arrowMarker(`canvas-preview-${group.id}-${mine}`, color());
    const previewGroup = svg("g", { class: "canvas-edge-preview" }, previewArrow, preview);
    previewGroup.style.display = "none"; drawing.append(previewGroup);
    function previewEdge(edge?: CanvasEdge, free?: { end: "from" | "to"; x: number; y: number }) {
      previewGroup.style.display = edge ? "" : "none";
      if (!edge) return;
      const a = byId.get(edge.fromNode)!, b = byId.get(edge.toNode)!;
      const point = free ? { ...a, x: free.x, y: free.y, width: 0, height: 0 } : null;
      preview.setAttribute("d", edgeCurve(free?.end === "from" ? point! : a, free?.end === "to" ? point! : b, edge).path);
      preview.setAttribute("stroke", color(edge.color));
      for (const key of ["fill", "stroke"]) previewArrow.firstElementChild!.setAttribute(key, color(edge.color));
      preview.setAttribute("marker-start", edge.fromEnd === "arrow" ? `url(#${previewArrow.id})` : "none");
      preview.setAttribute("marker-end", edge.toEnd !== "none" ? `url(#${previewArrow.id})` : "none");
    }
    const buildOrder = editId ? [...nodes.filter(n => n.id === editId), ...nodes.filter(n => n.id !== editId)] : nodes;
    for (const node of buildOrder) {
      if (performance.now() - chunk > 4) {
        await new Promise<void>(resolve => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve(); }; channel.port2.postMessage(null); });
        if (gone || mine !== generation) return;
        chunk = performance.now();
      }
      const card = h("div", { class: `canvas-node canvas-node-${node.type}`, "data-node-id": node.id });
      // Hover resolves links from this note, or from the canvas file for a text card.
      if (node.type === "text") card.dataset.path = path;
      else if (node.type === "file" && isNoteFile(node.file ?? "")) card.dataset.path = node.file!;
      Object.assign(card.style, { left: `${node.x}px`, top: `${node.y}px`, width: `${node.width}px`, height: `${node.height}px` });
      if (node.color) card.classList.add("is-colored");
      card.style.setProperty("--canvas-color", color(node.color));
      // The zoom bands size this ring, not the card, so a band change never restyles a card.
      card.append(h("div", { class: "canvas-node-ring" }));
      shells.append(card); shellCards.set(node.id, card);
      let refreshFile = () => {};
      if (node.type === "group") {
        const backdrop = h("div", { class: "canvas-group-background" }); card.append(backdrop);
        let held: ReturnType<typeof ws.embeds.image> | undefined, heldPath: string | undefined;
        let unwatchBackground = () => {};
        const background = () => {
          backdrop.style.backgroundSize = node.backgroundStyle === "repeat" ? "auto" : "cover";
          backdrop.style.backgroundRepeat = node.backgroundStyle === "repeat" ? "repeat" : "no-repeat";
          const found = typeof node.background === "string" ? ws.vault.entry(node.background) : undefined;
          const file = found && !found.is_dir && IMAGE_EXT.test(found.path) ? found : undefined;
          if (heldPath === file?.path) return;
          unwatchBackground(); held?.release(); held = undefined; heldPath = file?.path; backdrop.style.backgroundImage = "";
          if (!file) return;
          unwatchBackground = ws.embeds.watch(file.path, () => queueMicrotask(() => { if (!gone && mine === generation) { heldPath = undefined; background(); } }));
          const current = held = ws.embeds.image(file.path);
          void current.url.then(url => { if (!gone && mine === generation && held === current) backdrop.style.backgroundImage = `url(${JSON.stringify(url)})`; }, () => {});
        };
        backgrounds.set(node.id, background); background(); cleanups.push(() => { unwatchBackground(); held?.release(); });
        const label = h("div", { class: "canvas-group-label", "aria-label": "Group label" }, node.label ?? ""); card.append(label);
        const edit = (_line?: number, refresh?: () => void) => {
          if (canvasReadOnly.has(el) || card.classList.contains("is-editing")) return;
          stopText?.(); card.classList.add("is-editing");
          const session: Input = { id: node.id, edge: false, field: "label", start: node.label ?? "", value: () => label.textContent ?? "", stop: () => stopText?.(false), detached: false };
          input = session;
          stopText = editCanvasLabel(label, (value, save) => {
            stopText = undefined; card.classList.remove("is-editing");
            if (endInput(session)) return;
            if (save && value !== node.label) { node.label = value; undo.push(step()); redo = []; changed(editCanvas(source, [nodePatch(node)])); }
            if (save) { label.textContent = node.label ?? ""; refresh?.(); }
          });
        };
        edits.set(node.id, edit); if (node.id === editId) startEditor = edit;
        bodies.add(node, card);
        continue;
      }
      if (node.type === "file" || node.type === "link") card.append(h("div", { class: "canvas-file-label" }, node.type === "link" ? node.url ?? "" : canvasTitle(node)));
      const content = h("div", { class: "canvas-node-content markdown-rendered is-reading-mode" });
      card.append(content);
      // Title mode shows an image itself; every other card shows this instead of its body.
      const image = node.type === "file" && IMAGE_EXT.test(node.file ?? "");
      const title = h("div", { class: "canvas-node-title" }, image ? "" : canvasTitle(node));
      if (image) card.classList.add("is-image"); else card.append(title);
      if (node.type === "link") {
        bodies.add(node, card, linkFrameBody(node, content, {
          slotted: id => bodies.slotted(id),
          ready: item => bodies.ready(item),
          recheck: id => bodies.recheck(id),
        }));
        continue;
      }
      if (image) {
        const img = h("img", { alt: node.file ?? "" });
        content.append(img);
        let held: ReturnType<typeof ws.embeds.image> | undefined;
        refreshFile = () => {
          held?.release(); const current = held = ws.embeds.image(node.file!);
          void current.url.then(url => { if (!gone && mine === generation && held === current) img.src = url; }, () => { if (!gone && mine === generation && held === current) img.removeAttribute("src"); });
        };
        let unwatchImage = () => {};
        const drop = () => { unwatchImage(); unwatchImage = () => {}; held?.release(); held = undefined; img.removeAttribute("src"); };
        bodies.add(node, card, { element: content, ensure() { if (!held) { unwatchImage = ws.embeds.watch(node.file!, () => work.add(img, () => { if (bodies.wanted(node)) refreshFile(); else drop(); })); refreshFile(); } }, release: drop, ready: () => !!held });
        cleanups.push(drop);
        continue;
      }
      if (node.type === "file" && node.file && isDrawingPath(node.file)) {
        const file = node.file;
        card.classList.add("is-drawing");
        const preview = h("div", { class: "drawing-preview" });
        content.append(preview);
        let images: ReturnType<typeof openDrawingImages> | null = null;
        let text = "";
        let dark = document.documentElement.classList.contains("theme-dark");
        let requested = false;
        let painted = false;
        let request = 0;
        let unwatch = () => {};
        const theme = new MutationObserver(() => {
          const next = document.documentElement.classList.contains("theme-dark");
          if (next === dark) return;
          dark = next;
          if (text && painted && preview.dataset.failed !== "1") paint();
        });
        const drop = () => {
          request++;
          requested = false;
          painted = false;
          unwatch();
          unwatch = () => {};
          theme.disconnect();
          images?.revoke();
          images = null;
          text = "";
          preview.replaceChildren();
          delete preview.dataset.failed;
        };
        function paint() {
          images?.revoke();
          images = null;
          const parsed = parseScene(text);
          if (!parsed.ok) {
            preview.replaceChildren();
            preview.textContent = parsed.error;
            preview.dataset.failed = "1";
            painted = true;
            bodies.ready(node);
            return;
          }
          delete preview.dataset.failed;
          images = openDrawingImages(parsed.scene);
          preview.innerHTML = renderDrawing(parsed.scene, {
            dark,
            images: (id) => images?.href(id),
            idPrefix: `card${node.id}`,
            paper: true,
          }).markup;
          painted = true;
          bodies.ready(node);
        }
        function ensure() {
          if (requested || painted) return;
          requested = true;
          const token = ++request;
          theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
          unwatch = ws.embeds.watch(file, () => queueMicrotask(() => {
            if (gone || mine !== generation) return;
            if (!bodies.wanted(node)) { drop(); return; }
            drop();
            ensure();
          }));
          void ws.embeds.read(file).then((next) => work.add(preview, () => {
            if (gone || mine !== generation || token !== request) return;
            text = next;
            if (bodies.wanted(node)) paint();
            else drop();
          }), () => work.add(preview, () => {
            if (gone || mine !== generation || token !== request) return;
            requested = false;
            painted = true;
            preview.textContent = `File not found: ${file}`;
            preview.dataset.failed = "1";
            bodies.ready(node);
          }));
        }
        card.addEventListener("dblclick", (event) => {
          if (!event.isTrusted || world.classList.contains("is-zoomed-out")) return;
          if ((event.target as Element).closest(".canvas-node-resizer, .canvas-node-connection-point")) return;
          event.stopPropagation();
          void ws.open(file, { where: whereFromEvent(event), group });
        });
        bodies.add(node, card, { element: content, ensure, release: drop, ready: () => painted });
        cleanups.push(drop);
        continue;
      }
      // A Base is a normal file node. Its view is the tab's view, mounted only while this card is wanted.
      if (node.type === "file" && node.file && /\.base$/i.test(node.file)) {
        const file = node.file;
        const viewName = node.subpath?.replace(/^#/, "") || undefined;
        card.classList.add("is-base");
        let mounted: { el: HTMLElement; reload(): void; dispose(): void } | undefined;
        let request = 0, pending = false, hidden = false;
        const parentWatch = new MutationObserver(() => { if (!content.isConnected) hidden = true; });
        // Blur is the cell's commit. Removal itself does not blur a focused field.
        const commitEdit = () => {
          const active = document.activeElement;
          if (!(active instanceof HTMLElement) || !content.contains(active)) return;
          if (active.matches("input, textarea, select, [contenteditable]")) active.blur();
        };
        const drop = () => {
          commitEdit();
          request++;
          pending = false;
          hidden = false;
          parentWatch.disconnect();
          mounted?.dispose();
          mounted = undefined;
          content.replaceChildren();
        };
        function ensure() {
          parentWatch.observe(card, { childList: true });
          if (mounted) {
            if (hidden) { hidden = false; mounted.reload(); }
            return;
          }
          if (pending) return;
          const token = ++request;
          pending = true;
          void import("../bases/view").then(({ createBase, baseFile }) => {
            pending = false;
            if (gone || mine !== generation || token !== request || !bodies.wanted(node)) return;
            const base = createBase(ws, {
              group,
              file: baseFile(ws, file),
              watch: file,
              host: file,
              viewIndex: 0,
              viewName,
              shown: () => bodies.wanted(node),
            });
            if (gone || mine !== generation || token !== request || !bodies.wanted(node)) { base.dispose(); return; }
            mounted = base;
            hidden = false;
            content.replaceChildren(base.el);
            bodies.ready(node);
          }, () => {
            pending = false;
            if (gone || mine !== generation || token !== request) return;
            content.textContent = `File not found: ${file}`;
            bodies.ready(node);
          });
        }
        bodies.add(node, card, { element: content, ensure, release: drop, ready: () => !!mounted || !!content.textContent, beforeHide: commitEdit });
        cleanups.push(drop);
        continue;
      }
      const media = node.type === "file" && ws.vault.entry(node.file ?? "") ? mediaKind(node.file!) : null;
      if (media) {
        const body = mediaBody(ws, node, media, content, { slotted: id => bodies.slotted(id), ready: item => bodies.ready(item) });
        card.classList.add("is-media");
        bodies.add(node, card, body);
        cleanups.push(() => body.release());
        continue;
      }
      if (node.type === "file" && !isNoteFile(node.file ?? "")) {
        bodies.add(node, card, { element: content, ensure() { content.textContent = node.file ? `Unsupported file: ${node.file}` : "File not found"; }, release() { content.replaceChildren(); }, ready: () => !!content.textContent });
        continue;
      }
      const origin = node.type === "file" ? node.file! : path;
      const resolve = (href: string) => resolveLink(href, origin, ws.vault.fileRefs());
      const cardHost = hosts.get(origin) ?? {
        ...host, contextMenu: undefined, properties: undefined,
        formatLink: (target: string, _view: EditorView, display?: string, subpath?: string) => ws.linkTo(target, origin, display, subpath),
        linkExists: (href: string) => !!resolve(href),
        // Resolved once, from the note the link is written in: the card's, or a page preview's (`from`).
        openLink: (href: string, where: false | "tab" | "right", _view?: EditorView, from?: string) => void ws.openLink(href, where, group, from ?? origin),
        embeds: { ...ws.embeds, pathOf: () => origin, resolve: (href: string) => resolve(href), toggleTask: () => {} },
      };
      hosts.set(origin, cardHost);
      let context: { view: EditorView; refs: number } | undefined;
      const contextView = () => {
        if (!context) {
          context = contexts.get(origin);
          if (!context) { context = { view: new EditorView({ state: EditorState.create({ extensions: [EditorState.readOnly.of(true), readingMode.of(true), editorHost.of(cardHost)] }) }), refs: 0 }; contexts.set(origin, context); }
          context.refs++;
        }
        return context.view;
      };
      content.addEventListener("click", event => {
        const link = (event.target as Element).closest<HTMLElement>("[data-href]");
        if (!event.isTrusted || !link || card.classList.contains("is-editing")) return;
        event.preventDefault();
        const href = link.dataset.href!;
        if (isNotePath(href) || href.startsWith("#")) cardHost.openLink(href, whereFromEvent(event));
        else if (isExternalUrl(href)) void api.openExternal(href).catch(console.warn);
      });
      let painted: ReturnType<typeof render> | undefined, prepared = false;
      let requested = false, request = 0, unwatch = () => {};
      const drop = () => {
        request++; requested = false; prepared = false; unwatch(); unwatch = () => {};
        if (painted) { release(painted); painted = undefined; }
        if (context && --context.refs === 0) { context.view.destroy(); contexts.delete(origin); }
        context = undefined;
        if (content.firstChild && !card.classList.contains("is-editing")) content.replaceChildren();
      };
      cleanups.push(drop);
      const paint = (source: string) => {
        if (gone || mine !== generation || card.classList.contains("is-editing")) return;
        if (painted) { release(painted); painted = undefined; }
        const shown = embedPart(source, node.type === "file" ? node.subpath?.replace(/^#/, "") ?? "" : "");
        if (!shown) { content.textContent = `Unable to find “${node.subpath}” in “${node.file}”.`; prepared = true; bodies.ready(node); return; }
        content.replaceChildren(); content.classList.add("is-reading-mode");
        painted = render(content, node.type === "file" ? withoutBlockIds(shown.text) : shown.text, contextView(), [origin], () => {});
        spaceCardBody(content, painted.state);
        if (node.type === "file" && !opensWithName(painted.state, noteName(node.file!))) content.prepend(h("div", { class: "canvas-note-title" }, noteName(node.file!)));
        content.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach(input => input.disabled = true);
        prepared = true; bodies.ready(node);
        if (node.type === "text") fitCardText(card, content, node);
      };
      if (node.type === "text") {
        fits.set(node.id, () => { if (prepared && !card.classList.contains("is-editing")) fitCardText(card, content, node); });
        const edit = () => {
          if (canvasReadOnly.has(el) || card.classList.contains("is-editing")) return;
          stopText?.();
          if (content.parentElement !== card) card.append(content);
          if (painted) { release(painted); painted = undefined; }
          let checkpoint = false;
          const session: Input = { id: node.id, edge: false, field: "text", start: node.text ?? "", value: () => node.text ?? "", stop: () => stopText?.(false), detached: false };
          input = session;
          stopText = editTextCard(card, content, node.text ?? "", cardHost, (text, external) => {
            node.text = text;
            // A rename wrote the new link into the open card. The board's own undo already
            // replays that, so this keystroke must not add a step or write the card again.
            if (external || session.detached) return;
            if (!checkpoint) { undo.push(step()); redo = []; checkpoint = true; }
            changed(editCanvas(source, [nodePatch(node)]));
          }, repaint => { stopText = undefined; if (endInput(session)) return; title.textContent = canvasTitle(node); if (repaint) paint(node.text ?? ""); });
        };
        edits.set(node.id, edit);
        card.addEventListener("dblclick", event => {
          if (!event.isTrusted || (event.target as Element).closest("a, [data-href], input, .cm-editor, .canvas-node-resizer, .canvas-node-connection-point")) return;
          event.stopPropagation(); edit();
        });
        if (node.id === editId) startEditor = edit;
      }
      else {
        const edit = (line = 1) => {
          if (canvasReadOnly.has(el) || card.classList.contains("is-editing")) return;
          stopText?.();
          if (content.parentElement !== card) card.append(content);
          if (painted) { release(painted); painted = undefined; }
          stopText = editNoteCard(card, content, ws, group, origin, node.subpath, line, repaint => {
            stopText = undefined; if (repaint) refreshFile();
          });
        };
        edits.set(node.id, edit);
        card.addEventListener("dblclick", event => {
          if (!event.isTrusted || (event.target as Element).closest("a, [data-href], input, .cm-editor, .canvas-note-title, .canvas-node-resizer, .canvas-node-connection-point")) return;
          const line = Number((event.target as Element).closest<HTMLElement>("[data-line]")?.dataset.line) || 1;
          event.stopPropagation(); edit(line);
        });
        refreshFile = () => {
          if (card.classList.contains("is-editing")) return;
          drop(); if (bodies.wanted(node)) ensure();
        };
      }
      const ensure = () => {
        if (prepared || requested || card.classList.contains("is-editing")) return;
        requested = true;
        if (node.type === "text") { paint(node.text ?? ""); return; }
        const token = ++request;
        unwatch = ws.embeds.watch(origin, () => queueMicrotask(() => { if (!gone && mine === generation) refreshFile(); }));
        void ws.embeds.read(origin).then(text => work.add(content, () => {
          if (gone || mine !== generation || token !== request) return;
          requested = false;
          if (bodies.wanted(node)) paint(text); else drop();
        }), () => work.add(content, () => {
          if (!gone && mine === generation && token === request) { requested = false; prepared = true; content.textContent = `File not found: ${origin}`; bodies.ready(node); }
        }));
      };
      bodies.add(node, card, { element: content, ensure, release: drop, ready: () => prepared });
      if (node.id === editId && startEditor && cancelAutoEdit !== mine) { earlyEditor = card; world.append(card); bodies.update(); startEditor(); startEditor = undefined; }
    }
    // Construct off-DOM, then expose bounded chunks across rendering frames.
    // fonts.ready is read only by the few lazily acquired shared contexts.
    for (let i = 0; i < nodes.length; i += 512) {
      const fragment = document.createDocumentFragment();
      for (const node of nodes.slice(i, i + 512)) { bodies.prepare(node); const card = shellCards.get(node.id)!; if (card.parentNode === shells) fragment.append(card); }
      world.insertBefore(fragment, earlyEditor?.parentNode === world ? earlyEditor : null);
      if (nodes.length > 512) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (gone || mine !== generation) return;
    }
    const cards = shellCards;
    cleanups.push(canvasEditing(el, world, nodes, edges, changed => {
      const ids = new Set(changed.map(n => n.id));
      for (const n of changed) {
        const card = cards.get(n.id)!, sized = card.style.width !== `${n.width}px` || card.style.height !== `${n.height}px`;
        Object.assign(card.style, { left: `${n.x}px`, top: `${n.y}px`, width: `${n.width}px`, height: `${n.height}px` });
        if (sized) fits.get(n.id)?.();
        card.classList.toggle("is-colored", !!n.color); card.style.setProperty("--canvas-color", color(n.color)); backgrounds.get(n.id)?.();
      }
      bodies.changed(changed); edgeDrawing.changed(ids);
      navigation.loaded(boundsOf(), nodes);
    }, (nodes, deleted, changedEdges, deletedEdges, added = []) => {
      // A new edge or a reconnect to a card another writer deleted meanwhile is not saved (editCanvas).
      const next = editCanvas(source, nodes.map(nodePatch), deleted, added, changedEdges?.map(edgePatch), deletedEdges);
      // An edge left out that way is drawn no more.
      let cards: Set<string> | null = null;
      try { const list = JSON.parse(next)?.nodes; if (Array.isArray(list)) cards = new Set<string>(list.flatMap((n: CanvasNode | null) => n?.id ? [n.id] : [])); } catch { cards = null; }
      const left = !!cards && (changedEdges ?? []).some(edge => !cards!.has(edge.fromNode) || !cards!.has(edge.toNode));
      if (next === source) { if (left) redraw(); return; }
      undo.push(step()); redo = [];
      if (nodes.length) edgeDrawing.settle();
      for (const edge of changedEdges ?? []) {
        const existing = edges.find(item => item.id === edge.id);
        if (existing) Object.assign(existing, edge); else edges.push(edge);
        edgeDrawing.update(existing ?? edge);
      }
      if (added.length) { selectAfterDraw = [added[0].id]; editAfterDraw = added[0].id; }
      changed(next, !!deleted?.size || !!deletedEdges?.size || !!added.length || left, deletedEdges && new Set(deletedEdges));
    }, previewEdge, cardActions.connect, history, nodes => navigation.zoomTo(nodes), (item, refresh) => {
      if (!("fromNode" in item)) { edits.get(item.id)?.(undefined, refresh); return; }
      if (canvasReadOnly.has(el)) return;
      const record = edgeDrawing.get(item.id); if (!record) return;
      if (record.label?.classList.contains("is-editing")) return;
      stopText?.();
      const label = record.label ?? h("div", { class: "canvas-edge-label", "data-edge-id": item.id });
      record.label = label; world.append(label); edgeDrawing.place(record);
      label.textContent = item.label ?? "";
      label.setAttribute("aria-label", "Edge label");
      const session: Input = { id: item.id, edge: true, field: "label", start: item.label ?? "", value: () => label.textContent ?? "", stop: () => stopText?.(false), detached: false };
      input = session;
      stopText = editCanvasLabel(label, (value, save) => {
        stopText = undefined;
        if (endInput(session)) return;
        if (save) {
          if (value !== item.label) {
            item.label = value; undo.push(step()); redo = [];
            changed(editCanvas(source, [], undefined, [], [edgePatch(item)]));
          }
          edgeDrawing.update(item); refresh();
        }
      });
    }, selectedIds, (node, anchor, apply) => groupBackground(ws, node, anchor, apply, () => !gone && mine === generation && !canvasReadOnly.has(el)), showGuides, openBoardMenu, openCreateMenu, ids => edgeDrawing.select(ids), { board, copy: ids => copyCards(board(), ids), paste: () => cardActions.paste(), clone: cloneCards }, node => void cardToFile(node)));
    live = { nodes, edges, present: ids => bodies.present(ids) };
    built = true; building = false;
    const view = navigation.snapshot(); if (view) { bodies.update(); edgeDrawing.mode(view.titles, view.band, view); }
    work.resume();
    presentation.redrawn();
    if (import.meta.env.DEV) {
      const dev = window as unknown as { __canvasProbe?: () => unknown }, probe = () => ({ contexts: contexts.size, ...bodies.stats(), ...work.stats(), built });
      dev.__canvasProbe = probe; cleanups.push(() => { if (dev.__canvasProbe === probe) delete dev.__canvasProbe; });
    }
    if (cancelAutoEdit !== mine) startEditor?.();
    function boundsOf() { return nodes.length ? { left: Math.min(...nodes.map(n => n.x)), top: Math.min(...nodes.map(n => n.y)), right: Math.max(...nodes.map(n => n.x + n.width)), bottom: Math.max(...nodes.map(n => n.y + n.height)) } : { left: 0, top: 0, right: 0, bottom: 0 }; }
    navigation.loaded(bounds, nodes);
    navigation.updateHistory(undo.some(item => item.text !== source), redo.some(item => item.text !== source));
  }
  // Large-board construction yields, but Escape/board Undo must not disappear
  // into that interval. A new empty card's editor is installed before yielding.
  el.addEventListener("keydown", event => {
    if (!building || (event.target as Element).closest(".cm-editor,input,textarea,[contenteditable=true]")) return;
    if (event.key === "Escape") { cancelAutoEdit = generation; event.preventDefault(); event.stopPropagation(); }
    else if ((event.ctrlKey || event.metaKey) && ["z","y"].includes(event.key.toLowerCase())) { event.preventDefault(); event.stopPropagation(); history(event.shiftKey || event.key.toLowerCase() === "y"); }
  }, true);
  const flush = () => { void save(); };
  window.addEventListener("beforeunload", flush);
  // A file or folder moved: the board's file cards follow it, undo and redo included (S1208 SK).
  // The shared unsaved text is changed once, by the move (pending.ts); this view only follows in
  // its own model, in the same turn, so it never edits for the move. Under an open card editor or
  // a pointer gesture the model changes at once and the board is redrawn once it ends: an edit
  // made meanwhile saves only its own fields onto the moved board.
  let pointing = false, redrawLater = false;
  const busy = () => pointing || !!stopText;
  function redraw() { if (busy()) redrawLater = true; else void draw(); }
  const idle = new AbortController();
  const settle = () => queueMicrotask(() => { if (redrawLater && !busy() && !gone) { redrawLater = false; void draw(); } });
  el.addEventListener("pointerdown", () => { pointing = true; }, { capture: true, signal: idle.signal });
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => { pointing = false; settle(); }, { capture: true, signal: idle.signal });
  for (const type of ["keyup", "focusout"]) el.addEventListener(type, settle, { capture: true, signal: idle.signal });
  function historyButtons() { navigation.updateHistory(undo.some(item => item.text !== source), redo.some(item => item.text !== source)); }
  /** The text of one text card, or undefined when the board has no such card. */
  const cardMarkdown = (board: string, id: string): string | undefined => {
    try {
      const nodes = JSON.parse(board)?.nodes;
      if (!Array.isArray(nodes)) return undefined;
      const node = nodes.find((item: { id?: string; type?: string; text?: unknown }) => item?.id === id && item.type === "text");
      return node && typeof node.text === "string" ? node.text : undefined;
    } catch { return undefined; }
  };
  // The board and its steps take a move now; a step taken later already has it.
  // A link update also writes the open text card, so the next keystroke cannot put the old link back.
  const follow = (change: (text: string) => string | null) => {
    moves.push(change);
    const next = change(source);
    if (next === null || next === source) return;
    const markdown = (change as { markdown?: (text: string) => string }).markdown;
    if (markdown && input && !input.detached && !input.edge && input.field === "text" && stopText?.replace) {
      const was = cardMarkdown(source, input.id);
      const now = cardMarkdown(next, input.id);
      const live = input.value();
      if (was !== undefined && now !== undefined && was !== now) {
        const rewritten = live === was ? now : markdown(live);
        if (rewritten !== live) stopText.replace(rewritten);
      }
    }
    source = next;
    historyButtons();
    redraw();
  };
  const untrack = trackCanvas({
    get path() { return owned.path(); },
    save: async () => { await save(); },
    move: follow,
    replace(text, before) {
      if (text === source) return;
      source = text; undo = []; redo = [];
      keepLostInput(text, before);
      historyButtons();
      redraw();
    },
  });
  // The board changed under an open editor (from disk, a sibling's save or a sibling's unsaved
  // edit): when its card or field changed, the input is kept and the editor closes. Returns the
  // editor it closed.
  function keepLostInput(text: string, before: string | null): Input | null {
    const session = input;
    if (!session || session.detached || !inputLost(session, text, before)) return null;
    keepInput(session, text);
    return session;
  }
  // `text` with the editor's field as `from` has it: a field another split changed stays theirs.
  function withField(text: string, session: Input, from: string): string {
    let value: unknown;
    try { value = (JSON.parse(from)?.[session.edge ? "edges" : "nodes"] ?? []).find((item: { id?: string } | null) => item?.id === session.id)?.[session.field]; } catch { return text; }
    if (value === undefined && !session.edge && session.field === "text") return text;
    const patch = { id: session.id, [session.field]: typeof value === "string" ? value : "" };
    return session.edge ? editCanvas(text, [], undefined, [], [patch as unknown as CanvasEdge]) : editCanvas(text, [patch as unknown as CanvasNode]);
  }
  // An open editor's field on the board from disk (S1208 SK review r4): lost when its card or edge
  // is gone, or when the other writer changed that field (compared with the board before).
  function inputLost(session: Input, text: string, before: string | null): boolean {
    const find = (board: string | null) => {
      if (board === null) return undefined;
      try { const list = JSON.parse(board)?.[session.edge ? "edges" : "nodes"]; return Array.isArray(list) ? list.find((item: { id?: string } | null) => item?.id === session.id) ?? null : null; }
      catch { return null; }
    };
    const now = find(text);
    if (!now) return true;
    const was = find(before);
    return (now[session.field] ?? "") !== (was ? was[session.field] ?? "" : session.start);
  }
  // The board from disk with the editor's input put back on its card or edge (re-added, with any
  // card an edge needs, when another writer removed it): what the conflicted copy keeps.
  function withInput(session: Input, text: string): string {
    const value = session.value();
    const has = (id: string) => { try { return (JSON.parse(text)?.nodes ?? []).some((n: CanvasNode | null) => n?.id === id); } catch { return false; } };
    if (!session.edge) {
      if (has(session.id)) return editCanvas(text, [{ id: session.id, [session.field]: value } as unknown as CanvasNode]);
      const node = drawnNodes.get(session.id);
      return node ? editCanvas(text, [], undefined, [{ ...structuredClone(node), [session.field]: value }]) : text;
    }
    const edge = drawnEdges.get(session.id);
    if (!edge) return text;
    const ends = [...new Set([edge.fromNode, edge.toNode])].filter(id => !has(id)).map(id => drawnNodes.get(id)).filter((n): n is CanvasNode => !!n).map(n => structuredClone(n));
    return editCanvas(ends.length ? editCanvas(text, [], undefined, ends) : text, [], undefined, [], [{ ...structuredClone(edge), label: value }]);
  }
  // Keep what the editor holds in a copy, then close it at once (S1208 SK review r6), so nothing
  // typed later is outside the copy. Nothing typed: it just closes, and the board shows the other
  // writer's version. A copy whose record storage refused is held like an unsaved write until
  // its create lands.
  function keepInput(session: Input, text: string) {
    if (session.value() === session.start) { session.stop(); return; }
    session.detached = true;
    const kept = keepCanvasCopy(ws, owned.path(), withInput(session, text));
    if (kept !== true) holdKept(kept);
    session.stop();
  }
  // A copy of an editor's input that is not journaled is held like an unsaved write until its
  // create lands (S1208 SK review r5): a quit or a vault switch waits for it, and a failed one
  // stops them, as a failed save does.
  function holdKept(kept: Promise<boolean>) {
    const at = owned.path();
    void holdCanvasWrite(at, kept.then((ok) => { if (!ok) throw new Error(`Could not keep the edits of ${at} in a copy`); })).catch((err) => console.warn(err));
  }
  // An editor closed: true when its input went into a copy, not onto the board; the caller then
  // commits nothing. Before a commit, the editor is checked against the page's board, which
  // another split's unsaved edit may have changed since this view drew (S1208 SK review r6): a
  // label whose card or edge that split removed, or whose label it changed, is kept as a copy,
  // and this view takes the page's board.
  function endInput(session: Input): boolean {
    if (input === session) input = null;
    if (session.detached) { redraw(); return true; }
    const shared = !rebasing && owned.dirty ? owned.text() : source;
    if (shared === source || !inputLost(session, shared, source)) return false;
    session.detached = true;
    if (session.value() !== session.start) {
      const kept = keepCanvasCopy(ws, owned.path(), withInput(session, shared));
      if (kept !== true) holdKept(kept);
    }
    const before = source;
    source = shared;
    takeShared(before, shared);
    redraw();
    return true;
  }
  // This view's history takes another split's unsaved edit too (S1208 SK review r6): an undo or
  // redo then reverses only what this view did, not that split's work.
  function takeShared(before: string, shared: string) {
    for (const item of [...undo, ...redo]) { item.text = rebaseCanvas(before, shared, stepText(item)); item.seen = moves.length; }
    historyButtons();
  }
  // Another writer changed the board: read it and compare (pending.ts checkBoard).
  const unwatch = ws.vault.onModified(changedPath => {
    if (changedPath !== owned.path() || owned.echoing || !pageOwnsDisk()) return;
    checkBoard(changedPath);
  });
  void load();
  return { el, dispose() { gone = true; untrack(); idle.abort(); presentation.dispose(); unregisterPresentation(); flush(); owned.detach(); window.removeEventListener("beforeunload", flush); navigation.dispose(); cardActions.dispose(); unwatch(); stopEmbeds(); clear(); el.remove(); } };
}
