// The main workspace: the split tree of tab groups (layout.ts), drawn like
// Obsidian's. Each group has its own tab strip (tabStrip.ts; the top ones
// double as the title bar), a sub-header with back/forward and breadcrumb,
// and the scrolling note view with its inline title above the editor in a
// centred readable column, or a graph. Splits get thin draggable dividers;
// tabs can be dragged between groups or onto a pane's edge (tabDrag.ts).
//
// DOM is kept per group and per split and only moved when the tree changes,
// so a split, a close or a tab move never rebuilds an editor.

import { canvasViewports } from "../canvas/viewports";
import { commands } from "../commands";
import type { Direction, LayoutNode, Split } from "../layout";
import { duration, easing } from "../motion";
import type { GraphView } from "../graph/view";
import { baseViews, canvasViews, drawingViews, graphViews, preloadKinds } from "../viewLoad";
import { renameError, renameFile } from "../fileOps";
import { sourceVault } from "../vaultRoot";
import { trackWork } from "../editGate";
import { EditorView } from "@codemirror/view";
import { editAt, readingMode } from "../editor/render";
import { canPlayMedia, keepHotkeys, MEDIA_PLAY_FAIL, mediaFailText, NO_PLAYER } from "../media";
import { fileName, isNoteFile, isUnder, noteName, parentDir, viewFileExt } from "../paths";
import { createPdfFrame, showPdf } from "../pdfFrame";
import { pdfAt } from "../pdfPlace";
import { type Group, type Tab, tabTitle, type ViewType } from "../tabs";
import type { Workspace } from "../workspace";
import { dragPointer, fieldError, h, iconButton } from "./dom";
import { icon, type IconName } from "./icons";
import { showMenu } from "./menu";
import { notice } from "./notice";
import type { Menus } from "./menus";
import { createBacklinksView } from "./backlinksView";
import { scrollbarHit } from "./scrollbar";
import type { SideView } from "./sideView";
import { createTabStrip, type TabStrip } from "./tabStrip";
import { isModalOpen } from "./prompt";

// A grace period for the disk watcher's report of a change to arrive: its burst limit
// (src-tauri/src/watch.rs). Not a guarantee: the report is sent and delivered after it.
const WATCH_GRACE_MS = 400;

export type Panes = ReturnType<typeof createPanes>;

/**
 * No pane can be dragged smaller than this (px), across or down. 200px
 * across is Obsidian 1.14.4's (measured by dragging a divider as far as it
 * goes); below about that, words start breaking in the text column.
 */
const MIN_PANE_WIDTH = 200;
const MIN_PANE_HEIGHT = 120;
const minFor = (direction: Direction) => (direction === "vertical" ? MIN_PANE_WIDTH : MIN_PANE_HEIGHT);

/**
 * Give a board or drawing that was just drawn the keyboard. A quick switcher or other modal opened
 * meanwhile (Ctrl+O pressed right after "New canvas") keeps it: the board takes it once the modal is
 * gone, if `wanted` still holds and nothing else has the focus by then (S1208 SS).
 */
function focusDrawn(el: HTMLElement, wanted: () => boolean) {
  if (!isModalOpen()) { el.focus({ preventScroll: true }); return; }
  const watch = new MutationObserver(() => {
    if (isModalOpen()) return;
    watch.disconnect();
    queueMicrotask(() => {
      const at = document.activeElement;
      if ((!at || at === document.body) && el.isConnected && wanted()) el.focus({ preventScroll: true });
    });
  });
  watch.observe(document.body, { childList: true });
}

interface GroupView {
  group: Group;
  el: HTMLElement;
  strip: TabStrip;
  scroller: HTMLElement;
  render(): void;
  renderMode(): void;
  renderBacklinks(): void;
  holdColumn(delta: number, dock?: Animation): void;
  focusTitle(selectAll: boolean): void;
  dispose(): void;
}

/** What panes need from the rest of the app. */
interface PaneExtras {
  /** Search the vault for a tag (a tag node was clicked). */
  searchTag(tag: string): void;
}

/** `menus` is read when a menu opens (it is built after the panes). */
export function createPanes(ws: Workspace, menus: () => Menus, extras: PaneExtras) {
  const root = h("div", { class: "workspace-split mod-vertical mod-root" });
  const views = new Map<Group, GroupView>();
  let pressedTag: HTMLElement | null = null;
  let tagPress = { x: 0, y: 0 };
  root.addEventListener("mousedown", (event) => {
    pressedTag = null;
    const tag = (event.target as Element).closest<HTMLElement>(".cm-tag");
    const view = tag && EditorView.findFromDOM(tag);
    if (event.button !== 0 || !tag || !view) return;
    const from = view.posAtDOM(tag);
    const to = from + (tag.textContent?.length ?? 0);
    if (!view.state.facet(readingMode) && view.state.selection.ranges.some((r) => r.from <= to && r.to >= from)) return;
    pressedTag = tag;
    tagPress = { x: event.clientX, y: event.clientY };
  }, true);
  root.addEventListener("mousemove", (event) => {
    if (pressedTag && Math.hypot(event.clientX - tagPress.x, event.clientY - tagPress.y) > 3) pressedTag = null;
  });
  root.addEventListener("click", (event) => {
    const tag = (event.target as Element).closest<HTMLElement>(".cm-tag");
    const pressed = pressedTag;
    pressedTag = null;
    if (event.button !== 0 || !event.isTrusted || !tag || tag !== pressed) return;
    event.preventDefault();
    extras.searchTag(tag.textContent ?? "");
  });

  // ----- graph tabs -----

  // One graph view per graph tab, kept while the tab shows it (so switching
  // back to it is instant, zoom and layout as they were), and working only
  // while it is the active tab of its pane.
  const graphs = new Map<Tab, { view: GraphView; type: ViewType; file: string | null }>();
  /** The pane that last showed a note while active: a local graph tab opens notes there. */
  let notePane: Group | null = null;

  function graphFor(tab: Tab): GraphView | null {
    let g = graphs.get(tab);
    if (g && g.type !== tab.type) {
      g.view.dispose();
      graphs.delete(tab);
      g = undefined;
    }
    if (!g) {
      const mod = graphViews.get();
      if (!mod) return null;
      const local = tab.type === "localgraph";
      const view = mod.createGraphView({
        ws,
        local,
        file: () => tab.viewFile ?? null,
        open: (path, where) => {
          const own = ws.groupOf(tab);
          const target = local && notePane && notePane !== own && ws.groups().includes(notePane) ? notePane : own;
          void ws.open(path, { where: local && target === own && !where ? "tab" : where, group: target });
        },
        openMissing: (name, where) => void ws.openLink(name, where || (local ? "tab" : false), ws.groupOf(tab)),
        searchTag: (tag) => extras.searchTag(tag),
        // A canvas or a base has its file's menu: "Merge" is for notes.
        menu: (path, at) => showMenu(isNoteFile(path) ? menus().graphNode(path) : menus().link(path, true), at),
      });
      g = { view, type: tab.type!, file: tab.viewFile ?? null };
      graphs.set(tab, g);
    }
    return g.view;
  }

  /** Drop the views of closed graph tabs, and wake only the ones on screen. */
  function syncGraphs() {
    const live = new Set(ws.layout.tabs());
    for (const [tab, g] of graphs) {
      if (live.has(tab) && tab.type === g.type) continue;
      g.view.dispose();
      graphs.delete(tab);
    }
    const shown = new Set(ws.groups().map((g) => g.active));
    for (const [tab, g] of graphs) {
      if (g.file !== (tab.viewFile ?? null)) {
        g.file = tab.viewFile ?? null;
        g.view.refresh();
      }
      g.view.setActive(shown.has(tab) && g.view.el.isConnected);
    }
  }
  let backlinksAllowed = true;
  const splitEls = new Map<number, HTMLElement>();

  /** Group views made since the last layout pass; they get their scroll position once attached. */
  const fresh = new Set<GroupView>();
  const viewFor = (group: Group) => {
    let v = views.get(group);
    if (!v) {
      views.set(group, (v = createGroupView(ws, group, menus)));
      fresh.add(v);
    }
    return v;
  };

  // ----- the split tree -----

  // The top split is drawn by the root element itself, so splitting a lone
  // pane (or adding to the top row) never moves the panes already there.
  // Moving an element in the DOM resets its scroll, so whatever does move is
  // noted and gets its scroll position back.
  const splitIds = new WeakMap<HTMLElement, number>();
  let moved: HTMLElement[] = [];

  /** Put `wanted` in `parent` in order, moving only what is out of place. */
  function arrange(parent: HTMLElement, wanted: HTMLElement[]) {
    wanted.forEach((el, i) => {
      const at = parent.children[i] ?? null;
      if (at === el) return;
      if (el.isConnected) moved.push(el);
      parent.insertBefore(el, at);
    });
    while (parent.children.length > wanted.length) parent.lastElementChild!.remove();
  }

  function nodeEl(node: LayoutNode<Tab>, size: number): HTMLElement {
    const el = node.kind === "group" ? viewFor(node).el : splitEl(node);
    el.style.flexGrow = String(size);
    return el;
  }

  function splitEl(split: Split<Tab>, el = splitEls.get(split.id)): HTMLElement {
    if (!el) splitEls.set(split.id, (el = h("div", { class: "workspace-split" })));
    splitIds.set(el, split.id);
    el.classList.toggle("mod-vertical", split.direction === "vertical");
    el.classList.toggle("mod-horizontal", split.direction === "horizontal");
    const kids = split.children.map((c, i) => nodeEl(c, split.sizes[i]));
    const handles = split.children.slice(0, -1).map((_, i) => resizeHandle(i, el!));
    arrange(el, [...kids, ...handles]);
    placeHandles(split, handles);
    return el;
  }

  /** Dividers sit on the boundaries between children, at their fractional offsets. */
  function placeHandles(split: Split<Tab>, handles: HTMLElement[]) {
    let at = 0;
    handles.forEach((handle, i) => {
      at += split.sizes[i];
      handle.style.setProperty("--at", `${at * 100}%`);
    });
  }

  const handleEls = new WeakMap<HTMLElement, HTMLElement[]>();

  function resizeHandle(index: number, container: HTMLElement): HTMLElement {
    const list = handleEls.get(container) ?? [];
    handleEls.set(container, list);
    let handle = list[index];
    if (!handle) {
      handle = list[index] = h("div", { class: "workspace-leaf-resize-handle mod-split" });
      handle.addEventListener("pointerdown", (e) => onResizeStart(e, container, index));
    }
    return handle;
  }

  // The split a container element draws (looked up at drag time, so a
  // handle always resizes the tree as it is now).
  function splitOf(container: HTMLElement): Split<Tab> | null {
    const id = splitIds.get(container);
    const find = (n: LayoutNode<Tab>): Split<Tab> | null =>
      n.kind === "group" ? null : n.id === id ? n : n.children.reduce<Split<Tab> | null>((f, c) => f ?? find(c), null);
    return id === undefined ? null : find(ws.layout.root);
  }

  // Dragging a divider: the container's size is read once; each frame then
  // only writes the two neighbours' flex-grow and the divider's offset.
  function onResizeStart(down: PointerEvent, container: HTMLElement, index: number) {
    const split = splitOf(container);
    if (down.button !== 0 || !split) return;
    down.preventDefault();
    const handle = down.currentTarget as HTMLElement;
    const vertical = split.direction === "vertical";
    const rect = container.getBoundingClientRect();
    const total = vertical ? rect.width : rect.height;
    const start = [...split.sizes];
    const from = vertical ? down.clientX : down.clientY;
    const kids = split.children.map((c) => (c.kind === "group" ? viewFor(c).el : (splitEls.get(c.id) ?? container)));
    const handles = handleEls.get(container) ?? [];
    document.body.classList.add(vertical ? "is-resizing-x" : "is-resizing-y");
    handle.classList.add("is-dragging");
    const apply = (e: PointerEvent) => {
      split.sizes = [...start];
      const sizes = ws.layout.resize(split, index, (vertical ? e.clientX : e.clientY) - from, total, minFor(split.direction));
      kids[index].style.flexGrow = String(sizes[index]);
      kids[index + 1].style.flexGrow = String(sizes[index + 1]);
      placeHandles(split, handles.slice(0, split.children.length - 1));
    };
    dragPointer(down, handle, apply, () => {
      handle.classList.remove("is-dragging");
      document.body.classList.remove("is-resizing-x", "is-resizing-y");
      ws.resized();
    });
  }

  function renderLayout() {
    // Scroll positions are read before anything moves (cheap: nothing has
    // changed the layout since it was last computed).
    const scrolls = new Map<GroupView, number>();
    for (const v of views.values()) if (v.scroller.scrollTop) scrolls.set(v, v.scroller.scrollTop);
    moved = [];
    const top = ws.layout.root;
    if (top.kind === "split") {
      splitEls.set(top.id, root);
      splitEl(top, root);
    } else {
      root.classList.add("mod-vertical");
      root.classList.remove("mod-horizontal");
      arrange(root, [nodeEl(top, 1)]);
    }
    root.classList.add("workspace-split", "mod-root");
    const live = new Set(ws.groups());
    for (const [group, v] of views) {
      if (live.has(group)) continue;
      v.dispose();
      views.delete(group);
    }
    for (const [id, el] of splitEls) if (!el.isConnected || splitIds.get(el) !== id) splitEls.delete(id);
    for (const [v, top] of scrolls) {
      if (views.get(v.group) === v && moved.some((el) => el.contains(v.el))) v.scroller.scrollTop = top;
    }
    moved = [];
    for (const v of fresh) if (views.get(v.group) === v) ws.editors.setScroller(v.group, v.scroller);
    fresh.clear();
    renderPlaces();
  }

  /**
   * Which groups touch the top of the window (their tab strips are the
   * title bar), and which one is in the top-right corner (it holds the
   * right-sidebar button and leaves room for the window buttons).
   */
  function renderPlaces() {
    const rects = ws.layout.rects();
    let corner: Group | null = null;
    for (const [group, r] of rects) {
      const v = viewFor(group);
      const top = r.y < 1e-6;
      v.el.classList.toggle("mod-top", top);
      if (top && r.x + r.w > 1 - 1e-6) corner = group;
      // The empty parts of a top strip move the window. Tauri only drags on a
      // press on an element that carries the attribute itself (not on its
      // children), so it goes on each empty part: the strip, the band above
      // and between the tabs (the tab row's own box), and the spacer.
      for (const el of [v.strip.el, v.strip.tabList, v.strip.el.querySelector(".workspace-tab-header-spacer")!]) el.toggleAttribute("data-tauri-drag-region", top);
    }
    for (const [group, v] of views) v.el.classList.toggle("mod-top-right-space", group === corner);
  }

  function renderActive() {
    for (const [group, v] of views) v.el.classList.toggle("mod-active", group === ws.activeGroup);
    root.classList.toggle("mod-has-splits", views.size > 1);
  }

  ws.on((change) => {
    if (change === "layout") renderLayout();
    if (change === "mode") for (const v of views.values()) v.renderMode();
    if (change === "tabs" || change === "pane") for (const v of views.values()) v.renderBacklinks();
    if (change === "tabs" || change === "files" || change === "layout") {
      for (const v of views.values()) v.render();
      renderActive();
    }
    if (change === "tabs" || change === "layout" || change === "pane") syncGraphs();
    // Local graph tabs follow the note open in the active pane.
    if (change === "show" && ws.active.path) {
      notePane = ws.activeGroup;
      for (const tab of graphs.keys()) if (tab.type === "localgraph") ws.setGraphFile(tab, ws.active.path);
    }
  });
  renderLayout();
  for (const v of views.values()) v.render();
  renderActive();

  // The empty state's hotkey hints follow Settings → Hotkeys.
  commands.onChange(() => {
    for (const v of views.values()) v.render();
  });

  return {
    el: root,
    /** Whether backlinks may show under notes (the Backlinks core plugin is on). */
    setBacklinksAllowed(allowed: boolean) {
      backlinksAllowed = allowed;
      for (const v of views.values()) v.renderBacklinks();
    },
    /** Focus the active pane's inline title, selecting it for a rename. */
    focusTitle: (selectAll: boolean) => viewFor(ws.activeGroup).focusTitle(selectAll),
    /**
     * The panes are about to change width by `delta` px, following `dock`'s
     * width transition: keep the note columns from re-wrapping on the way.
     * Every pane's width scales with the workspace's (sizes are fractions),
     * so each holds its own column for its share of the change.
     */
    holdColumn(delta: number, dock?: Animation) {
      const rects = ws.layout.rects();
      for (const [group, r] of rects) viewFor(group).holdColumn(delta * r.w, dock);
    },
  };

  // ----- one tab group -----

  function createGroupView(ws: Workspace, group: Group, menus: () => Menus): GroupView {
    const strip = createTabStrip(ws, group, menus, () => [...views.values()]);

    // ----- sub-header -----
    const back = iconButton(icon("arrow-left"), "Navigate back", () => commands.run("app:go-back"));
    const forward = iconButton(icon("arrow-right"), "Navigate forward", () => commands.run("app:go-forward"));
    const breadcrumb = h("div", { class: "view-header-title-container" });
    // Obsidian's mode button shows where a click takes you: the book while
    // editing, the pen while reading. Ctrl/Cmd+click opens that view of the
    // note to the right instead.
    const modeButton = iconButton(icon("book-open"), "", (e) => {
      if (!(e.ctrlKey || e.metaKey)) return void commands.run("markdown:toggle-preview");
      const tab = group.active;
      if (!tab.path) return;
      ws.split(tab, "right");
      ws.setMode(tab.mode === "reading" ? "live" : "reading");
    });
    const more = iconButton(icon("ellipsis-vertical"), "More options", () =>
      showMenu(menus().moreOptions(), more, { align: "right" }),
    );
    const actions = h("div", { class: "view-actions" }, modeButton, more);
    const header = h(
      "div",
      { class: "view-header" },
      h("div", { class: "view-header-nav-buttons" }, back, forward),
      breadcrumb,
      actions,
    );

    let shownMode = "";
    function renderMode() {
      const reading = group.active.mode === "reading";
      const mode = reading ? "reading" : "editing";
      if (mode === shownMode) return;
      shownMode = mode;
      modeButton.replaceChildren(icon(reading ? "pen-line" : "book-open"));
      const label = `Current view: ${reading ? "reading\nClick to edit" : "editing\nClick to read"}\nCtrl+Click to open to the right`;
      modeButton.setAttribute("aria-label", label);
    }

    let shownCrumb = "";
    function renderHeader() {
      const tab = group.active;
      const fileView = tab.type === "canvas" || tab.type === "base" || tab.type === "drawing";
      const path = fileView ? tab.viewFile : tab.path;
      back.classList.toggle("is-disabled", tab.back.length === 0);
      forward.classList.toggle("is-disabled", tab.forward.length === 0);
      actions.hidden = !path && !tab.type;
      modeButton.hidden = !!tab.type;
      renderMode();
      const crumb = tab.type && !fileView ? `\0${tab.type}\0${tab.viewFile ?? ""}` : (path ?? "\0new-tab");
      if (crumb === shownCrumb) return;
      shownCrumb = crumb;
      breadcrumb.replaceChildren();
      if (tab.type && !fileView) {
        const title = tab.type === "image" || tab.type === "audio" || tab.type === "video" || tab.type === "pdf" || tab.type === "backlinks" ? tabTitle(tab) : tab.type === "graph" ? "Graph view" : "Local graph";
        breadcrumb.append(h("span", { class: "view-header-title" }, title));
        return;
      }
      if (!path) {
        breadcrumb.append(h("span", { class: "view-header-title" }, "New tab"));
        return;
      }
      const dir = parentDir(path);
      for (const part of dir ? dir.split("/") : []) {
        breadcrumb.append(
          h("span", { class: "view-header-breadcrumb" }, part),
          h("span", { class: "view-header-breadcrumb-separator" }, "/"),
        );
      }
      breadcrumb.append(h("span", { class: "view-header-title" }, fileView ? tabTitle(tab) : noteName(path)));
    }

    // ----- note view -----
    const title = h("div", { class: "inline-title", contenteditable: "plaintext-only", spellcheck: "false", "aria-label": "Note title" });
    let titlePath: string | null = null;
    // Whether the title has been typed in since it last took focus or was shown again: untouched,
    // it only reads the note's name, and a blur asks for nothing.
    let titleEdited = false;
    // A rename asked for from the title: bound to the note and vault it was typed for. Its path
    // follows that note's moves as the workspace is told of them (its own rename, a folder above it
    // moving), the same moves that carry the note's tab. It ends when the note is gone or is not
    // that note any more as far as the pane can tell: deleted here, in another window or on disk,
    // or renamed again from elsewhere. A save of the note (a modify, or a create or a move onto its
    // path, as editors and sync save) never ends it. `accepted`: asked for with Enter.
    type TitleRename = { tab: Tab; path: string; vault: string; text: string; accepted: boolean };
    const titleRenames = new Set<TitleRename>();
    // Why a request ended before its rename ran, for the notice.
    const endedWhy = new WeakMap<TitleRename, string>();
    const RENAMED = "The note was renamed elsewhere meanwhile.";
    const GONE = "The note was deleted or replaced meanwhile.";
    const MOVED = "The note was moved on disk meanwhile; it keeps its name.";
    const UNVERIFIED = "The note was moved, and it could not be verified as the same note; the name was skipped.";
    // Requests whose note the watcher saw moved (a folder above it, or into another folder) before
    // the workspace moved them. They stay so even once the workspace moves them: the disk may have
    // changed at the new path in between (a remove reported before the move matched only the old
    // path), so the pane can't tell that what is there is still the note. One so when its turn comes
    // does not run, and an accepted name is told. A move made in this window usually reaches the
    // workspace before its watcher report and is then not marked; its post-move save waits can put
    // the report first, and then it is.
    const unsettled = new WeakSet<TitleRename>();
    // Paths the watcher reported removed while requests wait. A move the workspace then applies,
    // carrying a waiting request onto or under one, ends it: the pane can't tell whether the
    // removal came before the move (an old file cleared away) or after it (the moved note itself,
    // and what is there now may be another note), so the name is skipped and told. This holds for
    // this pane's own rename too: its exact mapping says where the note went, not when.
    // Cleared when no request waits.
    const removedOnDisk = new Set<string>();
    let latestRename: TitleRename | null = null;
    // The rename this pane is running: its request, the move it asks for (as renameFile makes it),
    // and whether that move has landed on disk (its own watcher report or the workspace's move
    // came). Until it lands, the note is at `from`; after, at `to`.
    let running: { r: TitleRename; from: string; to: string; landed: boolean; moved: boolean } | null = null;
    let disposed = false;
    const endRename = (r: TitleRename, why: string) => {
      if (titleRenames.delete(r)) endedWhy.set(r, why);
    };
    const stopRenameMoves = ws.onMove((swap) => {
      // This move is the running rename's own when it moves its note to exactly the name asked for.
      const ours = !!running && !running.moved && swap(running.from) === running.to;
      if (ours) running!.moved = running!.landed = true;
      for (const r of titleRenames) {
        const next = swap(r.path);
        if (next === r.path) continue;
        // Any other move that renames a waiting request's note (not only a folder above it): that
        // later name wins, and this one ends as if the watcher had reported it first.
        if (!ours && r !== running?.r && fileName(next) !== fileName(r.path)) endRename(r, RENAMED);
        else {
          r.path = next;
          // The running rename itself has already moved its note; only the requests it carries end.
          if ((!ours || r !== running?.r) && [...removedOnDisk].some((gone) => isUnder(next, gone))) endRename(r, UNVERIFIED);
        }
      }
      // The note shown moved (its title's own rename, say) while its title is typed in again: it
      // is still the same note, so the newer draft, its caret and its check stay.
      if (titlePath && document.activeElement === title) {
        const was = titlePath;
        titlePath = swap(titlePath);
        // An untouched title (F2, a click in) still reads the old name: it reads the new one,
        // selected as it was.
        if (!titleEdited && titlePath !== was && title.textContent === noteName(was)) {
          const all = getSelection()?.toString() === title.textContent;
          title.textContent = noteName(titlePath);
          const range = document.createRange();
          range.selectNodeContents(title);
          if (!all) range.collapse(false);
          getSelection()?.removeAllRanges();
          getSelection()?.addRange(range);
        }
      }
    });
    const stopRenameForgets = ws.onForget((gone) => {
      for (const r of titleRenames) if (gone(r.path)) endRename(r, GONE);
    });
    // The watcher's reports, as they arrive. A remove of the note or a folder above it ends a
    // request; a move that renames the note itself ends it as a rename from elsewhere does; a move
    // keeping its name (a folder above it, the note into another folder) seen here before the
    // workspace moved the request leaves it unsettled. Between the running rename's move landing
    // (its exact report) and the workspace following it, a request still at its source is judged
    // at its destination.
    const stopRenameDisk = ws.vault.onDiskChange((kind, paths) => {
      if (kind !== "remove" && kind !== "rename") return;
      if (kind === "remove" && titleRenames.size) for (const gone of paths) removedOnDisk.add(gone);
      const [from, to] = paths;
      if (kind === "rename" && running && from === running.from && to === running.to) {
        running.landed = true;
        return;
      }
      for (const r of titleRenames) {
        const p = running?.landed && !running.moved && r.path === running.from ? running.to : r.path;
        if (kind === "remove") {
          if (paths.some((gone) => isUnder(p, gone))) endRename(r, GONE);
        } else if (from && to && r !== running?.r && isUnder(p, from)) {
          if (p === from && fileName(to) !== fileName(from)) endRename(r, RENAMED);
          else unsettled.add(r);
        }
      }
    });
    const sizer = h("div", { class: "markdown-sizer" }, title, ws.editors.viewOf(group).dom);
    const scroller = h("div", { class: "view-content" }, sizer);

    const emptyActions: { el: HTMLElement; id: string; hotkey: HTMLElement }[] = [];
    const emptyAction = (label: string, id: string, iconName: IconName) => {
      const hotkey = h("span", { class: "empty-state-hotkey" });
      const el = h(
        "div",
        { class: "empty-state-action", onclick: () => commands.run(id) },
        icon(iconName, 16),
        h("span", { class: "empty-state-action-label" }, label),
        hotkey,
      );
      emptyActions.push({ el, id, hotkey });
      return el;
    };
    // The shortcut is its own muted span. A command whose core plugin is off is left out.
    function renderEmpty() {
      for (const { el, id, hotkey } of emptyActions) {
        const text = commands.hotkey(id) ?? "";
        if (hotkey.textContent !== text) hotkey.textContent = text;
        hotkey.hidden = !text;
        el.hidden = !commands.isEnabled(id);
      }
      fitEmptyLabels();
    }
    const empty = h(
      "div",
      { class: "empty-state" },
      h(
        "div",
        { class: "empty-state-actions" },
        emptyAction("New note", "file-explorer:new-file", "square-pen"),
        emptyAction("New canvas", "canvas:new-file", "layout-dashboard"),
        emptyAction("New base", "bases:new-file", "table"),
        emptyAction("Go to file", "switcher:open", "search"),
      ),
    );
    // A short label that is a fraction of a pixel over its slot is widened to
    // its text. Only a label that is more than a pixel over ellipsizes.
    function fitEmptyLabels() {
      if (empty.hidden) return;
      for (const label of empty.querySelectorAll<HTMLElement>(".empty-state-action-label")) {
        label.classList.remove("is-ellipsized");
        const over = label.scrollWidth - label.clientWidth;
        if (over > 1) {
          label.style.minWidth = "";
          label.classList.add("is-ellipsized");
        } else if (over > 0) label.style.minWidth = `${label.scrollWidth}px`;
      }
    }
    new ResizeObserver(() => fitEmptyLabels()).observe(empty);
    new MutationObserver(() => fitEmptyLabels()).observe(empty, { subtree: true, characterData: true, childList: true });

    // An image tab: the picture at its own size, centred, through the same blob: URLs as embeds. Read again when the
    // file changes, and a file that is gone says so: the tab went on showing the old picture (S1208 TH).
    const picture = h("img", { alt: "" });
    const imageView = h("div", { class: "view-content image-container" }, picture);
    let shownImage: { path: string; stop(): void } | null = null;
    function renderImage(path: string | null) {
      if (shownImage?.path === path) return;
      shownImage?.stop();
      shownImage = null;
      picture.removeAttribute("src");
      if (!path) return;
      let held: ReturnType<typeof ws.embeds.image> | null = null;
      const load = () => {
        held?.release();
        const mine = (held = ws.embeds.image(path));
        mine.url.then(
          (url) => {
            if (held !== mine) return;
            picture.src = url;
            imageView.replaceChildren(picture);
          },
          () => held === mine && imageView.replaceChildren(h("p", { class: "media-fail" }, `“${fileName(path)}” can't be shown. It may have been moved or deleted.`)),
        );
      };
      const unwatch = ws.embeds.watch(path, load);
      shownImage = { path, stop: () => { unwatch(); held?.release(); held = null; } };
      load();
    }

    // A recording: one player a tab, from the same blob: URLs as an embed. Over the size cap, a short message.
    // A vault change drops the holder and reads again, including after a failed read. The player stays while its tab
    // is open: it plays on, and keeps its place, while the pane shows another tab (S1208 TH).
    const mediaView = h("div", { class: "view-content media-view" });
    mediaView.hidden = true;
    const players = new Map<Tab, { path: string; kind: "audio" | "video"; box: HTMLElement; stop(): void }>();
    function mediaPlayer(path: string, kind: "audio" | "video") {
      const box = h("div", { class: "media-player" });
      const fail = (text: string) => box.replaceChildren(h("p", { class: "media-fail" }, text));
      if (!canPlayMedia()) {
        fail(NO_PLAYER);
        return { path, kind, box, stop: () => {} };
      }
      const el = document.createElement(kind);
      el.controls = true;
      el.preload = "metadata";
      keepHotkeys(el);
      if (el instanceof HTMLVideoElement) el.playsInline = true;
      let held: ReturnType<typeof ws.embeds.media> | null = null;
      let armed = false;
      el.addEventListener("error", () => armed && fail(MEDIA_PLAY_FAIL));
      const drop = () => {
        armed = false;
        el.pause();
        el.removeAttribute("src");
        el.load();
        held?.release();
        held = null;
      };
      const load = () => {
        drop();
        box.replaceChildren(el);
        const mine = (held = ws.embeds.media(path));
        mine.url.then(
          (url) => {
            if (held !== mine) return;
            armed = true;
            el.src = url;
          },
          (err) => held === mine && fail(mediaFailText(err, kind)),
        );
      };
      load();
      const unwatch = ws.embeds.watch(path, load);
      return { path, kind, box, stop: () => { unwatch(); drop(); } };
    }
    function renderMedia(tab: Tab | null, path: string | null, kind: "audio" | "video" | null) {
      for (const [t, p] of players) {
        if (tab && group.tabs.includes(t) && t.type === p.kind && t.viewFile === p.path) continue;
        p.stop();
        p.box.remove();
        players.delete(t);
      }
      if (tab && path && kind && !players.has(tab)) {
        const p = mediaPlayer(path, kind);
        players.set(tab, p);
        mediaView.append(p.box);
      }
      for (const [t, p] of players) p.box.hidden = t !== tab;
    }

    // A PDF: the iframe is attached only after the bytes succeed, so a failed read never navigates.
    // Closing the pane, and a vault change, clear it and release the blob.
    const pdfView = h("div", { class: "view-content pdf-view" });
    pdfView.hidden = true;
    const pdfFrame = createPdfFrame();
    let shownPdf: { path: string; held: ReturnType<typeof ws.embeds.media> } | null = null;
    let pdfWatch: (() => void) | null = null;
    function stopPdf() {
      pdfWatch?.();
      pdfWatch = null;
      pdfFrame.removeAttribute("src");
      shownPdf?.held.release();
      shownPdf = null;
      pdfView.replaceChildren();
    }
    /** `page`: the page to open at. Without one the viewer goes back to where that file was left. */
    function renderPdf(path: string | null, page?: number) {
      if (shownPdf?.path === path && !page) return;
      stopPdf();
      if (!path) return;
      const show = (held: ReturnType<typeof ws.embeds.media>) => {
        shownPdf = { path, held };
        void held.url.then(
          (url) => {
            if (shownPdf?.held !== held) return;
            pdfFrame.title = fileName(path);
            pdfView.replaceChildren(pdfFrame);
            showPdf(pdfFrame, pdfAt(url, page));
            page = undefined;
          },
          (err) => {
            if (shownPdf?.held !== held) return;
            pdfFrame.removeAttribute("src");
            pdfView.replaceChildren(h("p", { class: "media-fail" }, mediaFailText(err, "pdf")));
          },
        );
      };
      show(ws.embeds.media(path));
      pdfWatch = ws.embeds.watch(path, () => {
        if (!shownPdf || shownPdf.path !== path) return;
        pdfFrame.removeAttribute("src");
        shownPdf.held.release();
        pdfView.replaceChildren();
        show(ws.embeds.media(path));
      });
    }

    let canvas: { el: HTMLElement; dispose(): void } | null = null;
    let canvasPath: string | null = null;
    let canvasTab: Tab | null = null;
    let drawing: { el: HTMLElement; dispose(): void } | null = null;
    let drawingPath: string | null = null;
    let drawingTab: Tab | null = null;
    function renderView() {
      const tab = group.active;
      const path = tab.path;
      const image = tab.type === "image" ? (tab.viewFile ?? null) : null;
      const mediaKindNow = tab.type === "audio" || tab.type === "video" ? tab.type : null;
      const mediaPath = mediaKindNow ? tab.viewFile || null : null;
      const pdfPath = tab.type === "pdf" ? tab.viewFile || null : null;
      const board = tab.type === "canvas" || tab.type === "base" ? tab.viewFile ?? null : null;
      const drawingFile = tab.type === "drawing" ? tab.viewFile ?? null : null;
      // The chunk is not in memory yet. Leave whatever is on screen; the
      // workspace normally waits for the chunk before this tab is shown.
      const waiting =
        (tab.type === "canvas" && !!board && !canvasViews.ready()) ||
        (tab.type === "base" && !!board && !baseViews.ready()) ||
        (tab.type === "drawing" && !!drawingFile && !drawingViews.ready()) ||
        ((tab.type === "graph" || tab.type === "localgraph") && !graphViews.ready());
      if (waiting) {
        void preloadKinds([tab.type]).then(() => {
          if (group.active === tab) render();
        });
        return;
      }
      if (tab.type !== "canvas") canvasViewports.delete(tab);
      if (board !== canvasPath || tab !== canvasTab) {
        canvas?.dispose();
        canvasPath = board;
        canvasTab = tab;
        canvas = board
          ? tab.type === "base"
            ? baseViews.get()!.createBaseView(ws, board, group)
            : canvasViews.get()!.createCanvasView(ws, board, group, tab)
          : null;
        // Only the active pane's board takes the keyboard. Drawn in another pane (a restored split),
        // its focus would make that pane the active one and take the keys from the note (S1208 RA).
        if (canvas) { const shown = canvas; leaf.append(shown.el); if (group === ws.activeGroup) focusDrawn(shown.el, () => canvas === shown && group === ws.activeGroup); }
      }
      if (drawingFile !== drawingPath || tab !== drawingTab) {
        drawing?.dispose();
        drawingPath = drawingFile;
        drawingTab = tab;
        drawing = drawingFile ? drawingViews.get()!.createDrawingView(ws, drawingFile, tab) : null;
        if (drawing) { const shown = drawing; leaf.append(shown.el); if (group === ws.activeGroup) focusDrawn(shown.el, () => drawing === shown && group === ws.activeGroup); }
      }
      // A board, base or drawing already drawn here when this pane becomes the active one because the
      // focused pane beside it closed: focus fell to the page, and the view takes the keyboard back, as
      // in Obsidian (S1208 ST). Focus anywhere else is left alone.
      const held = canvas ?? drawing;
      if (held && group === ws.activeGroup && (!document.activeElement || document.activeElement === document.body)) held.el.focus({ preventScroll: true });
      const graph = tab.type === "graph" || tab.type === "localgraph" ? graphFor(tab) : null;
      const links = tab.type === "backlinks" ? (tab.viewFile ?? null) : undefined;
      showBacklinksTab(links);
      scroller.hidden = !path || !!graph || links !== undefined;
      empty.hidden = !!path || !!graph || !!image || !!board || !!drawingFile || links !== undefined || !!mediaPath || !!pdfPath;
      imageView.hidden = !image;
      mediaView.hidden = !mediaPath;
      pdfView.hidden = !pdfPath;
      renderImage(image);
      renderMedia(tab, mediaPath, mediaKindNow);
      renderPdf(pdfPath, pdfPath ? ws.takePdfPage(tab) : undefined);
      for (const child of [...leaf.children]) if (child.classList.contains("graph-view") && child !== graph?.el) child.remove();
      if (graph && graph.el.parentElement !== leaf) leaf.append(graph.el);
      const pathChanged = path !== titlePath;
      if (pathChanged) { titlePath = path; fieldError(title, ""); }
      // A focused title is a draft of the note this pane was showing. A new
      // path has its own name: keeping the draft would select the previous
      // name and rename the new note onto it.
      // The same name again is left alone: setting it moves a focused title's caret to its start.
      if (path && (pathChanged || document.activeElement !== title) && !title.hasAttribute("aria-invalid") && title.textContent !== noteName(path)) {
        title.textContent = noteName(path);
        titleEdited = false;
      }
      // The editor may have moved here from another group (a tab dragged out).
      const dom = ws.editors.viewOf(group).dom;
      if (dom.parentElement !== sizer) sizer.insertBefore(dom, backlinksBox);
    }

    function render() {
      strip.render();
      renderHeader();
      renderView();
      if (empty.hidden === false) renderEmpty();
    }

    // A backlinks tab is pinned to the note it was opened for, unlike the sidebar.
    let linksTab: SideView | null = null;
    let linksBox: HTMLElement | null = null;
    let linksFile: string | null = null;
    let linksOn = false;
    function showBacklinksTab(file: string | null | undefined) {
      if (file === undefined) {
        linksOn = false;
        if (linksBox) linksBox.hidden = true;
        linksTab?.setActive(false);
        return;
      }
      if (!linksTab) {
        linksTab = createBacklinksView(ws, menus, () => linksFile);
        linksBox = h("div", { class: "view-content backlinks-tab" }, linksTab.el);
        leaf.append(linksBox);
      }
      linksBox!.hidden = false;
      const changed = !linksOn || linksFile !== file;
      linksOn = true;
      linksFile = file;
      if (!changed) linksTab.setActive(true);
      else {
        linksTab.setActive(false);
        linksTab.setActive(true);
      }
    }

    // Backlinks under the note (Obsidian's "Backlinks in document"): built
    // the first time a tab here asks for them; only works while shown.
    let backlinks: SideView | null = null;
    let backlinksBox: HTMLElement | null = null;
    function renderBacklinks() {
      const tab = group.active;
      const want = backlinksAllowed && !!tab.path && tab.backlinks;
      if (want && !backlinks) {
        backlinks = createBacklinksView(ws, menus, () => group.active.path);
        backlinksBox = h("div", { class: "embedded-backlinks" }, backlinks.el);
        sizer.append(backlinksBox);
      }
      if (!backlinks || !backlinksBox) return;
      backlinksBox.hidden = !want;
      backlinks.setActive(want);
    }

    // While a side dock opens or closes, the column keeps the narrower of its
    // start and end widths, so the text never re-wraps mid-move, and its left
    // margin eases from where it is to its final centred value in step with
    // the dock (same timing, same start time). Margin and pane edge then move
    // on the same curve, so the column's left edge travels straight from its
    // old place to its new one, and the one re-wrap at the end (or start) only
    // moves line ends.
    let hold: Animation | null = null;
    function holdColumn(delta: number, dock?: Animation) {
      hold?.cancel();
      hold = null;
      sizer.style.width = "";
      sizer.style.marginLeft = "";
      const timing = dock?.effect?.getComputedTiming();
      const ms = typeof timing?.duration === "number" ? timing.duration : duration("sidebar");
      if (scroller.hidden || ms <= 0) return;
      const style = getComputedStyle(scroller);
      const padLeft = parseFloat(style.paddingLeft);
      const avail = scroller.clientWidth - padLeft - parseFloat(style.paddingRight);
      const rect = sizer.getBoundingClientRect();
      const fromMargin = rect.left - scroller.getBoundingClientRect().left - padLeft;
      const endWidth = Math.min(parseFloat(getComputedStyle(sizer).maxWidth) || Infinity, avail + delta);
      const toMargin = Math.max(0, (avail + delta - endWidth) / 2);
      sizer.style.width = `${Math.min(rect.width, endWidth)}px`;
      sizer.style.marginLeft = `${toMargin}px`;
      const anim = sizer.animate([{ marginLeft: `${fromMargin}px` }, { marginLeft: `${toMargin}px` }], {
        duration: ms,
        easing: (dock?.effect?.getTiming().easing as string | undefined) ?? easing("out"),
      });
      if (dock?.startTime != null) anim.startTime = dock.startTime;
      hold = anim;
      anim.finished.then(
        () => {
          if (hold !== anim) return;
          hold = null;
          sizer.style.width = "";
          sizer.style.marginLeft = "";
        },
        () => {},
      );
    }

    function focusTitle(selectAll: boolean) {
      // With the inline title turned off, it shows just for the rename.
      const path = group.active.path;
      if (path) title.textContent = noteName(path);
      titleEdited = false;
      fieldError(title, "");
      title.classList.add("is-renaming");
      title.focus();
      const range = document.createRange();
      range.selectNodeContents(title);
      if (!selectAll) range.collapse(false);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    }

    // Renames run one after another, each with the name as it was when asked for. A blur (the window
    // losing focus, an input method's window, another keyboard) starts one while the title is still
    // focused, and Enter must not wait for it. Each runs only while its note exists, as the same
    // note, in the same vault. A draft left by a blur also needs this pane open and its tab here,
    // active and showing the note: a tab reused for another note, closed, or left in a closed split
    // drops it. A name accepted with Enter is the user's: it is kept wherever the note is shown, and
    // a failure is told (on the title if the note is still shown, else in a notice).
    let committing: Promise<unknown> = Promise.resolve();
    let queued = 0;
    const showing = (r: TitleRename) => !disposed && group.active === r.tab && r.tab.path === r.path;
    function commitTitle(text = title.textContent ?? "", accepted = false) {
      const tab = group.active;
      if (!tab.path) return Promise.resolve(false);
      const r: TitleRename = { tab, path: tab.path, vault: sourceVault(), text, accepted };
      titleRenames.add(r);
      latestRename = r;
      // A name accepted with Enter is work the user accepted from now: a close waits for it, and a
      // vault switch waits or names it.
      const untrack = accepted ? trackWork(`the name “${text.trim()}”`) : null;
      const waited = queued++ > 0;
      const run = committing.then(async () => {
        // A request that waited behind another rename gives the watcher a grace period too, so a
        // remove made meanwhile has most likely been reported before it starts.
        if (waited && titleRenames.has(r)) await new Promise((done) => setTimeout(done, WATCH_GRACE_MS));
        const from = r.path;
        // Whether the result may still be shown: the request is live and its note is on this title.
        const own = () => titleRenames.has(r) && showing(r);
        const failed = (message: string) => {
          // The name that failed goes back on the title with the reason, unless a newer draft is there.
          if (own() && latestRename === r && (document.activeElement !== title || title.textContent === text)) {
            if (document.activeElement !== title) title.textContent = text;
            fieldError(title, message, cancelTitle);
          } else if (accepted) notice([`Couldn't rename "${noteName(from)}" to "${text.trim()}".`, message]);
          return false;
        };
        try {
          if (!titleRenames.has(r)) return accepted ? failed(endedWhy.get(r) ?? GONE) : false;
          if (sourceVault() !== r.vault) return accepted ? failed("The vault changed meanwhile.") : false;
          if (unsettled.has(r)) {
            // Ended first: the tab may show another note at the old path now, so this goes to a notice.
            titleRenames.delete(r);
            return accepted ? failed(MOVED) : false;
          }
          if (!accepted && (!showing(r) || ws.layout.groupOf(tab) !== group)) return false;
          // The destination as renameFile makes it: a note's extension is ".md" whatever its case.
          const dir = parentDir(r.path), ext = viewFileExt(r.path) || ".md";
          const op = running = { r, from: r.path, to: `${dir ? dir + "/" : ""}${text.trim()}${ext}`, landed: false, moved: false };
          await renameFile(ws, r.path, text);
          // Done only if this rename's own move was made (or the name was already this one). It can
          // stop without an error: another window holding the note, a vault switch.
          if (!op.moved && noteName(op.from) !== text.trim()) return failed(endedWhy.get(r) ?? "Another window or a vault switch held the note; it keeps its name.");
          // Only the latest rename asked for here sets the title: a newer one still to run keeps
          // its draft, and a title being typed in again keeps its text, caret and check. The same
          // text again would drop a selection a newer rename just made.
          if (!own() || latestRename !== r) return true;
          const name = noteName(r.path);
          if (document.activeElement !== title) {
            if (title.textContent !== name) title.textContent = name;
            fieldError(title, "");
          } else if (title.textContent === text) fieldError(title, "");
          return true;
        } catch (err) {
          return failed(String(err instanceof Error ? err.message : err));
        } finally {
          if (running?.r === r) running = null;
          titleRenames.delete(r);
          if (--queued === 0) removedOnDisk.clear();
          untrack?.();
        }
      });
      committing = run;
      return run;
    }

    function cancelTitle() {
      title.textContent = group.active.path ? noteName(group.active.path) : "";
      titleEdited = false;
      title.classList.remove("is-renaming");
      fieldError(title, "");
      // The blur this focus change makes is a cancel, not a draft.
      cancelling = true;
      try {
        ws.editors.viewOf(group).focus();
      } finally {
        cancelling = false;
      }
    }
    title.addEventListener("keydown", (e) => {
      const view = ws.editors.viewOf(group);
      if (e.key === "Enter" || e.key === "ArrowDown") {
        e.preventDefault();
        // A name that can't be used keeps the caret here to fix it (the rename shows why).
        const path = group.active.path, text = title.textContent ?? "";
        if (!path || renameError(ws, path, text, true)) return void commitTitle(text);
        // The body takes the next key at once; the blur renames meanwhile, as a name accepted.
        // Waiting for the rename left the caret in the title, where the next keys went into the name.
        enterAccepts = true;
        title.blur();
        enterAccepts = false;
        view.focus();
        view.dispatch({ selection: { anchor: 0 } });
      } else if (e.key === "Escape") {
        cancelTitle();
      }
    });
    let enterAccepts = false;
    let cancelling = false;
    title.addEventListener("blur", () => {
      // Nothing to ask for when the title was cancelled, or not typed in since it took focus (F2 and
      // away, a click in and out): queued behind a rename still running, or after it landed, the
      // name it read would rename the note back. A name that failed and is shown again with its
      // error is asked for again; a name typed in is asked for, even the note's name before.
      const path = group.active.path;
      if (cancelling || (path && !titleEdited && !title.hasAttribute("aria-invalid"))) {
        // It shows the note's name as it is now. The same text again is left alone: the window
        // losing focus blurs the title while it stays focused, and setting it would drop F2's
        // selection, so the next keys would go in before the name.
        if (path && title.textContent !== noteName(path)) title.textContent = noteName(path);
        if (document.activeElement !== title) title.classList.remove("is-renaming");
        return;
      }
      void commitTitle(undefined, enterAccepts).then((ok) => {
        // A create or rename may have focused the title again while this commit finished.
        if (ok && document.activeElement !== title) title.classList.remove("is-renaming");
      });
    });
    // Focus back on a title reading the note's name starts it untouched; a draft still in it (the
    // window blurred and focused again) stays typed in.
    title.addEventListener("focus", () => {
      const path = group.active.path;
      if (path && title.textContent === noteName(path)) titleEdited = false;
    });
    title.addEventListener("input", () => {
      titleEdited = true;
      const path = group.active.path;
      fieldError(title, path ? renameError(ws, path, title.textContent ?? "") : "");
    });
    // Margins place the caret beside the line; only space below the text goes to the end. A press on the
    // scrollbar (which WebKitGTK also gives the scroller as target) leaves the caret alone, as does any press but
    // the primary one: a right-click below a table that ends the note must not start a line (S1208 SU review r1).
    scroller.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const view = ws.editors.viewOf(group);
      // (The editor's own box reaches into the left margin, for the fold chevron.)
      if ((e.target === scroller && !scrollbarHit(scroller, e)) || e.target === sizer || e.target === view.dom) {
        e.preventDefault();
        editAt(view, { x: e.clientX, y: e.clientY });
      }
    });

    const leaf = h("div", { class: "workspace-leaf" }, header, scroller, empty, imageView, mediaView, pdfView);
    // A link in a base (a row's name, a link property) gets its file's menu, as in Obsidian (S1208 SV).
    leaf.addEventListener("contextmenu", (e) => {
      const link = (e.target as Element).closest<HTMLElement>(".bases-view a.internal-link:not(.is-unresolved)");
      if (!link || e.defaultPrevented) return;
      const path = baseLinkPath(ws, link);
      if (!path) return;
      e.preventDefault();
      showMenu(menus().link(path, !!link.closest('td[data-property="file.name"], .bases-list-name')), { x: e.clientX, y: e.clientY });
    });
    const el = h("div", { class: "workspace-tabs" }, strip.el, leaf);
    // A press or focus anywhere in a pane makes it the active one.
    const activate = () => ws.focusGroup(group);
    el.addEventListener("pointerdown", (e) => {
      if (group === ws.activeGroup) return;
      const target = e.target as Element;
      // Closing a tab here (its button, a middle click), or unpinning or unlinking it, leaves the pane being
      // worked in as it is, as in Obsidian.
      if (target.closest(".workspace-tab-header") && (e.button === 1 || target.closest(".workspace-tab-header-inner-close-button, .workspace-tab-header-status-icon"))) return;
      activate();
      // A press on the tabs or the header keeps the focus where it is. Left in the pane that is no longer the
      // active one, typing went there while every command acted on this one.
      if (!target.closest(".workspace-tab-header-container, .view-header")) return;
      const typing = document.activeElement?.closest(".workspace-tabs");
      if (!typing || typing === el) return;
      if (ws.active.path) ws.view.focus();
      else (document.activeElement as HTMLElement).blur();
    }, true);
    el.addEventListener("focusin", activate);

    return {
      group,
      el,
      strip,
      scroller,
      render,
      renderMode,
      renderBacklinks,
      holdColumn,
      focusTitle,
      dispose() {
        disposed = true;
        // Drafts left by a blur go with the pane; names accepted with Enter still run, following
        // their notes until the queue is done.
        for (const r of titleRenames) if (!r.accepted) titleRenames.delete(r);
        void committing.then(() => { stopRenameMoves(); stopRenameForgets(); stopRenameDisk(); titleRenames.clear(); });
        fieldError(title, "");
        hold?.cancel();
        backlinks?.setActive(false);
        linksTab?.setActive(false);
        renderImage(null);
        renderMedia(null, null, null);
        renderPdf(null);
        canvas?.dispose();
        drawing?.dispose();
        el.remove();
      },
    };
  }
}

/**
 * The file a base's link points at. A link property keeps it escaped in `data-preview-path`, maybe with a
 * `#heading` (bases/linkText.ts); a row's name and a cell's link have it as their address.
 */
function baseLinkPath(ws: Workspace, link: HTMLElement): string | null {
  const preview = link.dataset.previewPath;
  const path = preview !== undefined ? preview.replace(/#.*$/s, "").replace(/%23/g, "#").replace(/%25/g, "%") : link.getAttribute("href");
  return path && ws.vault.entry(path) ? path : null;
}

export type { GroupView };
