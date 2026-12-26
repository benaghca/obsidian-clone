// Delayed, local page previews, shared by editors, sidebar results and canvas cards.
// Ctrl+hovering a link inside a preview stacks another one on top, with no
// depth limit. `layers` is that chain, root first; a pointer inside layer i
// keeps layers 0..i and lets deeper ones close.
// A detached read-only view supplies NoteEmbedWidget's rendering context;
// no view, file read or syntax lookup is created until an eligible hover.
// Canvas clicks call preventDefault on pointerdown, and WebKitGTK can keep
// suppressing the compatibility mousemove after that. Pointer events are not
// suppressed, so the hover listens to those. The popover is appended to the
// body in viewport coordinates so a canvas world's transform cannot scale or clip it.
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { NoteEmbedWidget, splitSubpath } from "../editor/embeds";
import { footnotePreview, paintFootnote } from "../editor/footnoteView";
import { editorHost } from "../editor/host";
import { linkAt } from "../editor/linkAt";
import { readingMode, release } from "../editor/render";
import { isNotePath } from "../links/external";
import { isNoteFile } from "../paths";
import { resolveLink } from "../links/internal";
import type { Workspace } from "../workspace";
import { h } from "./dom";


/** The editor an element belongs to. CodeMirror's own lookup only knows the editor's lines, marks and widgets, not the
 *  elements inside a widget (a footnote marker's link), so it starts from the editor's root. */
const editorOf = (el: Element) => EditorView.findFromDOM(el.closest<HTMLElement>(".cm-editor") ?? (el as HTMLElement));

export function installHoverPreviews(ws: Workspace) {
  type Layer = { key: string; popup: HTMLElement; origin: string | null; source: EditorView; dispose: () => void };
  const layers: Layer[] = [];
  let pending = 0;
  let pendingKey = "";
  let leaving = 0;
  // Set while anything is pending or open; it also removes the dismissal listeners.
  let unlisten: (() => void) | null = null;
  // Popovers sit side by side under body, so at most one contains a node.
  const layerOf = (node: Node | null) => {
    for (let i = layers.length; i--;) if (layers[i].popup.contains(node)) return i;
    return -1;
  };
  const unpend = () => { clearTimeout(pending); pending = 0; pendingKey = ""; };
  // Close the layers past `keep` now. A pending child of a closed layer goes with it.
  const drop = (keep: number) => {
    if (layers.length <= keep) return;
    unpend();
    while (layers.length > keep) layers.pop()!.dispose();
  };
  const close = () => {
    if (!unlisten) return;
    clearTimeout(leaving);
    unpend();
    drop(0);
    unlisten();
    unlisten = null;
  };
  // The pointer is in layer keep - 1 (or outside every layer for 0) and not on a
  // link that holds a deeper one: close what lies past it after the usual delay.
  const leave = (keep = 0) => {
    if (!unlisten) return;
    unpend();
    clearTimeout(leaving);
    if (keep < layers.length || !layers.length) leaving = window.setTimeout(() => keep ? drop(keep) : close(), 180);
  };

  function show(key: string, target: string, from: string | null, source: EditorView, rect: DOMRect, side?: DOMRect) {
    // A nested preview that cannot open leaves its parents alone.
    const stop = () => { if (!layers.length) close(); };
    const host = source.state.facet(editorHost);
    if (!host) return stop();
    const [name, sub] = splitSubpath(target);
    // No name: the note at `from` itself (a "#Heading" link, or a side panel's row, whose path is not a link).
    const path = name ? ws.resolve(name, from) : from;
    if (path && !isNoteFile(path)) return stop();
    const origin = path ?? from;
    const resolve = (href: string) => resolveLink(href, origin, ws.vault.fileRefs());
    const context = new EditorView({ state: EditorState.create({ extensions: [
      EditorState.readOnly.of(true), readingMode.of(true), editorHost.of({
        ...host,
        contextMenu: undefined,
        openLink: (href, where) => {
          const [note, anchor] = splitSubpath(href);
          // `source` is the chain's root editor, so every depth opens where the first preview would.
          // A missing note is created from the note this preview shows, in the root editor's pane.
          // One found is opened as "this note" from its own path: a "#" or "%" in a file's name is not read as a link's.
          const found = note ? resolve(note) : origin;
          host.openLink(`${found ? "" : note}${anchor ? `#${anchor}` : ""}`, where, source, found ?? origin ?? undefined);
          close();
        },
        linkExists: (href) => !!resolve(href),
        embeds: { ...ws.embeds, pathOf: () => null, resolve: (href) => resolve(href), toggleTask: () => {} },
      }),
    ] }) });
    // Decode Markdown anchors without making malformed percent escapes an error.
    let anchor = sub;
    try { anchor = decodeURIComponent(sub); } catch { /* as written */ }
    // The path goes to the widget as it is; only the anchor is link text.
    target = `${path ? "" : name}${anchor ? `#${anchor}` : ""}`;
    const widget = new NoteEmbedWidget(target, path, [], true);
    const dom = widget.toDOM(context);
    const popup = h("div", { class: "hover-popover is-reading-mode", role: "dialog", "aria-label": "Page preview" }, dom);
    const enter = () => leave(layers.indexOf(layer) + 1);
    const exit = () => leave();
    popup.addEventListener("mouseenter", enter);
    popup.addEventListener("mouseleave", exit);
    popup.addEventListener("pointerenter", enter);
    popup.addEventListener("pointerleave", exit);
    popup.addEventListener("click", (event) => {
      const link = (event.target as Element).closest<HTMLElement>("[data-href]");
      if (!link || !event.isTrusted) return;
      event.preventDefault();
      const href = link.dataset.href!;
      const local = isNotePath(href) || href.startsWith("#");
      if (local) context.state.facet(editorHost)!.openLink(href, event.ctrlKey || event.metaKey ? "tab" : false);
      else { host.openUrl(href); close(); }
    });
    // The title and the padding are not in the preview's scroller: a wheel there scrolls it too.
    popup.addEventListener("wheel", (event) => {
      if (event.ctrlKey || event.defaultPrevented) return;
      const scroller = popup.querySelector<HTMLElement>(":scope > .markdown-embed > .markdown-embed-content");
      if (!scroller || scroller.contains(event.target as Node)) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? scroller.clientHeight : 1;
      scroller.scrollBy({ top: event.deltaY * unit });
    }, { passive: false });
    // Body, not the card: the canvas world is transformed and overflow-hidden.
    document.body.append(popup);
    const toRight = side && innerWidth - side.right >= side.left;
    if (side) popup.style.width = `${Math.max(0, Math.min(popup.offsetWidth, (toRight ? innerWidth - side.right : side.left) - 14))}px`;
    const place = () => {
      const width = popup.offsetWidth, height = popup.offsetHeight;
      const left = side ? (toRight ? side.right + 6 : side.left - width - 6) : rect.left;
      const top = side ? rect.top : rect.bottom + 6 + height <= innerHeight - 8 ? rect.bottom + 6 : rect.top - height - 6;
      popup.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
      popup.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
    };
    // The existing embed fills asynchronously; keep its growing box inside the viewport.
    const size = new ResizeObserver(place);
    size.observe(popup);
    place();
    const layer: Layer = { key, popup, origin, source, dispose: () => {
      popup.remove(); size.disconnect(); widget.destroy(dom); context.destroy();
    } };
    layers.push(layer);
  }

  function showFootnote(key: string, preview: NonNullable<ReturnType<typeof footnotePreview>>, source: EditorView, rect: DOMRect) {
    const popup = h("div", { class: "hover-popover cm-footnote-preview is-reading-mode", role: "dialog", "aria-label": "Footnote" });
    const painted = paintFootnote(popup, source, preview.index, preview.note);
    const enter = () => leave(layers.indexOf(layer) + 1);
    const exit = () => leave();
    popup.addEventListener("mouseenter", enter);
    popup.addEventListener("mouseleave", exit);
    popup.addEventListener("pointerenter", enter);
    popup.addEventListener("pointerleave", exit);
    popup.addEventListener("click", (event) => {
      if ((event.target as Element).closest("a")) event.preventDefault();
    });
    document.body.append(popup);
    const place = () => {
      const width = popup.offsetWidth, height = popup.offsetHeight;
      const left = rect.left;
      const top = rect.bottom + 6 + height <= innerHeight - 8 ? rect.bottom + 6 : rect.top - height - 6;
      popup.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
      popup.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
    };
    const size = new ResizeObserver(place);
    size.observe(popup);
    place();
    const layer: Layer = { key, popup, origin: null, source, dispose: () => {
      popup.remove(); size.disconnect(); release(painted);
    } };
    layers.push(layer);
  }

  const hoverModifier = (event: { ctrlKey: boolean; metaKey: boolean }) =>
    /Mac|iPhone|iPad/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
  let pointerX = 0, pointerY = 0, pointerSeen = false, buttons = 0, scrolled = false;
  // Anything scrolled since the last pointer move (see the move listener below).
  document.addEventListener("scroll", () => { scrolled = true; }, { capture: true, passive: true });
  const rememberButtons = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    buttons = event.buttons;
  };
  document.addEventListener("pointerdown", rememberButtons, { capture: true, passive: true });
  document.addEventListener("pointerup", rememberButtons, { capture: true, passive: true });
  document.addEventListener("pointercancel", rememberButtons, { capture: true, passive: true });

  function listen() {
    if (unlisten) return;
    const controller = new AbortController();
    const { signal } = controller;
    const off = ws.on((change) => { if (change === "show" || change === "mode" || change === "files") close(); });
    // Dismissal listeners exist only during a hover, never during ordinary typing.
    unlisten = () => { controller.abort(); off(); };
    // Outside the chain this closes it all. Inside layer i it closes only the
    // previews stacked above i, whose links it may have just moved or covered.
    const dismiss = (event: Event) => {
      const at = layerOf(event.target as Node);
      if (at < 0) return close();
      drop(at + 1);
      unpend();
    };
    // On the window, in its capture phase: an app shortcut (Ctrl+O, Ctrl+H) is taken there and stopped
    // (commands.handleKeydown), so a listener on the document never saw it, and the preview its Ctrl
    // had started over a link opened behind the quick switcher (S1208 SR). Stopping propagation does
    // not stop other listeners on the same window.
    window.addEventListener("keydown", (event) => {
      if (!["Control", "Meta", "Shift", "Alt"].includes(event.key)) close();
    }, { capture: true, signal });
    document.addEventListener("input", close, { capture: true, signal });
    document.addEventListener("scroll", dismiss, { capture: true, signal });
    document.addEventListener("mousedown", dismiss, { capture: true, signal });
    // A canvas click preventDefault's pointerdown, which can swallow the mousedown that used to dismiss.
    document.addEventListener("pointerdown", dismiss, { capture: true, signal });
    // Ctrl+wheel zooms the canvas without scrolling, so a wheel has to dismiss on its own.
    document.addEventListener("wheel", dismiss, { capture: true, signal });
    window.addEventListener("blur", close, { signal });
    window.addEventListener("resize", close, { signal });
  }

  function inspect(x: number, y: number, modified: boolean, el: HTMLElement | null) {
    if (!el || typeof el.closest !== "function") return leave();
    // Inside layer i, its links can open layer i + 1. A preview has no editor of its own.
    const inside = layerOf(el);
    const parent = layers[inside] as Layer | undefined;
    const depth = inside + 1;
    const view = parent ? null : editorOf(el);
    const allowed = modified || !!view?.state.facet(readingMode);
    if (!allowed && layers.length <= depth) return leave(depth);
    const fnEl = el.closest<HTMLElement>("[data-fn]");
    const preview = fnEl ? footnotePreview(fnEl) : null;
    if (preview && fnEl) {
      const source = parent?.source ?? view;
      if (!allowed || !source) return leave(depth);
      const rect = fnEl.getBoundingClientRect();
      const next = `${depth}\nfn\n${preview.note.n}\n${preview.body}\n${rect.x},${rect.y}`;
      if (layers[depth]?.key === next) return leave(depth + 1);
      if (pendingKey === next) return;
      clearTimeout(leaving);
      drop(depth);
      unpend();
      pendingKey = next;
      listen();
      pending = window.setTimeout(() => {
        pending = 0;
        pendingKey = "";
        showFootnote(next, preview, source, rect);
      }, 350);
      return;
    }
    const sidebar = el.closest<HTMLElement>("[data-preview-path]");
    const link = el.closest<HTMLElement>("[data-href]");
    // A side panel's row names a file, whose path may hold a "#"; a Base's link is escaped link text.
    const exact = sidebar && sidebar.dataset.previewLink === undefined ? sidebar.dataset.previewPath! : null;
    let target = sidebar?.dataset.previewPath ?? link?.dataset.href;
    let rect = (sidebar ?? link)?.getBoundingClientRect();
    if (!target && view) {
      const pos = view.posAtCoords({ x, y });
      const found = pos === null ? null : linkAt(view.state, pos);
      if (found?.kind === "internal") {
        target = found.target;
        const a = view.coordsAtPos(found.from), b = view.coordsAtPos(found.to);
        if (a && b) rect = new DOMRect(a.left, a.top, Math.max(1, b.right - a.left), a.bottom - a.top);
      }
    }
    // Rendered embeds have no data-href. The editor still finds them via linkAt above.
    if (!target) {
      const embed = el.closest<HTMLElement>("[data-embed-href]");
      const href = embed?.dataset.embedHref;
      if (embed && href) { target = href; rect = embed.getBoundingClientRect(); }
    }
    if (!target || !rect || !(exact || isNotePath(target) || target.startsWith("#"))) return leave(depth);
    // A nested link resolves from the note its preview shows and opens through the root editor.
    const source = parent?.source ?? view ?? ws.view;
    // The pane editor is not the card. File cards use the note; text cards use the canvas file.
    const editorFrom = ws.editors.pathOf(source);
    const cardFrom = el.closest<HTMLElement>(".canvas-node")?.dataset.path || null;
    // A Base cell's links are written in its row's note, not the note or base on screen.
    const rowFrom = (link && el.closest<HTMLElement>("[data-link-from]")?.dataset.linkFrom) || null;
    const from = exact ?? (parent ? parent.origin : sidebar ? null : rowFrom || editorFrom || cardFrom);
    const next = `${depth}\n${from}\n${target}\n${rect.x},${rect.y}`;
    // On the link that opened layer `depth`: keep it, and let anything deeper close.
    if (layers[depth]?.key === next) return leave(depth + 1);
    if (pendingKey === next) return;
    if (!allowed) return leave(depth);
    // Another link at this depth replaces that depth's preview, as a new link always has.
    clearTimeout(leaving);
    drop(depth);
    unpend();
    pendingKey = next;
    listen();
    pending = window.setTimeout(() => {
      pending = 0;
      pendingKey = "";
      show(next, exact ? "" : target!, from, source, rect!, sidebar?.closest(".workspace-split.mod-sidedock")?.getBoundingClientRect());
    }, 350);
  }

  document.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    // After a scroll the engine sends a move at the same spot, for whatever now lies under a still
    // pointer. Paging through a note must not open the preview of a link that scrolled under it
    // (S1208 SR). Such a move (same spot, same buttons, no Ctrl, a scroll since the last move) starts
    // nothing; Ctrl on a still pointer still previews (keydown below), and so does a real move.
    const still = scrolled && pointerSeen && event.clientX === pointerX && event.clientY === pointerY && event.buttons === buttons && !hoverModifier(event);
    scrolled = false;
    pointerX = event.clientX;
    pointerY = event.clientY;
    pointerSeen = true;
    buttons = event.buttons;
    if (still) return;
    // A drag or pan owns the pointer. Don't start a preview under it.
    if (event.buttons && !layers.length && !pending) return;
    const raw = event.target as HTMLElement | null;
    inspect(event.clientX, event.clientY, hoverModifier(event), raw && typeof raw.closest === "function" ? raw : null);
  }, { capture: true, passive: true });
  // Ctrl (Cmd on macOS) while the pointer is already still, with no further move.
  document.addEventListener("keydown", (event) => {
    // Same rule as the move path: a drag already owns the pointer.
    if (!pointerSeen || event.repeat || buttons) return;
    const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control";
    if (event.key !== modifier) return;
    inspect(pointerX, pointerY, true, document.elementFromPoint(pointerX, pointerY) as HTMLElement | null);
  });
  // Culling, and a cursor parked outside the layout viewport, make Chrome emit
  // pointerout with no relatedTarget. The event's own coordinates can sit
  // outside the page while the last pointer position is still a link. Leaving
  // on those coordinates cancels the 350ms preview. A miss in the same turn
  // can be the node detaching; check again next frame before leaving.
  const stillPreviewing = (el: Element | null) => {
    if (!el || typeof (el as HTMLElement).closest !== "function") return false;
    if (layerOf(el) >= 0) return true;
    const node = el as HTMLElement;
    if (node.closest("[data-href], [data-preview-path], [data-embed-href], [data-fn]")) return true;
    const view = editorOf(node);
    if (!view) return false;
    const pos = view.posAtCoords({ x: pointerX, y: pointerY });
    const found = pos === null ? null : linkAt(view.state, pos);
    return found?.kind === "internal";
  };
  let recheck = 0;
  document.addEventListener("pointerout", (event) => {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    if (event.relatedTarget) return;
    window.cancelAnimationFrame(recheck);
    recheck = 0;
    if (!pointerSeen) return leave();
    const hit = document.elementFromPoint(pointerX, pointerY);
    if (stillPreviewing(hit)) return;
    if (hit) return leave();
    recheck = window.requestAnimationFrame(() => {
      recheck = 0;
      if (!stillPreviewing(document.elementFromPoint(pointerX, pointerY))) leave();
    });
  }, { capture: true });
}
