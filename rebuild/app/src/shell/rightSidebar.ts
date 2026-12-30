// Right sidebar: Backlinks, Outgoing links, Tags, All properties, Outline, File properties,
// Calendar and Local graph, switched with icon tabs at the top like Obsidian's.
// Only the selected view, and only while the sidebar is open, does any work.

import { listeners } from "../listeners";
import { graphViews } from "../viewLoad";
import type { Workspace } from "../workspace";
import { createBacklinksView } from "./backlinksView";
import { createCalendarView } from "./calendarView";
import { h } from "./dom";
import { createOutgoingView } from "./outgoingView";
import type { Menus } from "./menus";
import { createOutlineView } from "./outlineView";
import { createFilePropertiesView, createPropertiesView } from "./propertiesView";
import { type SideView, viewTabs } from "./sideView";
import { createTagsView } from "./tagsView";

export const RIGHT_VIEWS = ["backlinks", "outgoing", "tags", "properties", "outline", "fileprops", "calendar", "localgraph"] as const;
export type RightView = (typeof RIGHT_VIEWS)[number];

export type RightSidebar = ReturnType<typeof createRightSidebar>;

/**
 * `searchFor` runs a vault search in the left sidebar (a click on a tag);
 * `graphMenu` shows the menu for a note in the local graph.
 */
export function createRightSidebar(
  ws: Workspace,
  isOpen: () => boolean,
  searchFor: (query: string) => void,
  graphMenu: (path: string, at: { x: number; y: number }) => void,
  menus: () => Menus,
) {
  const views: Record<RightView, SideView | null> = {
    backlinks: createBacklinksView(ws, menus),
    outgoing: createOutgoingView(ws, menus),
    tags: createTagsView(ws, searchFor),
    properties: createPropertiesView(ws, searchFor),
    outline: createOutlineView(ws),
    fileprops: createFilePropertiesView(ws),
    calendar: createCalendarView(ws),
    // The graph module installs a window listener when it evaluates, so it
    // stays unloaded until this view is actually shown.
    localgraph: null,
  };
  function localGraph(): SideView {
    return (views.localgraph ??= createLocalGraphView(ws, searchFor, graphMenu));
  }
  const selected = listeners<[RightView]>();
  let current: RightView = "backlinks";
  const tabs = viewTabs(
    [
      ["backlinks", "link", "Backlinks"],
      ["outgoing", "link-2", "Outgoing links"],
      ["tags", "tags", "Tags"],
      ["properties", "archive", "All properties"],
      ["outline", "list", "Outline"],
      ["fileprops", "info", "File properties"],
      ["calendar", "calendar", "Calendar"],
      ["localgraph", "git-fork", "Local graph"],
    ],
    (name: RightView) => (name === "localgraph" ? localGraph() : views[name]!).el,
    select,
  );

  function select(name: RightView) {
    const changed = name !== current;
    current = name;
    // The button and the view change together. Until the graph module is in
    // hand the previous tab stays selected, so the dock never marks Local
    // graph over Backlinks (or flashes empty).
    if (name === "localgraph" && !graphViews.ready()) {
      void graphViews.load().then(() => {
        if (current !== name) return;
        tabs.show(name);
        sync();
      });
      if (changed) selected.emit(name);
      return;
    }
    tabs.show(name);
    sync();
    if (changed) selected.emit(name);
  }

  /** Re-check which view should be working (after the sidebar opens or closes). */
  function sync() {
    const open = isOpen();
    for (const name of RIGHT_VIEWS) views[name]?.setActive(open && name === current);
  }

  // The tab row scrolls sideways with its scrollbar hidden (sidedock.css), so
  // a mouse wheel over it scrolls it: icons past the window buttons stay reachable.
  tabs.header.addEventListener("wheel", (event) => {
    const header = tabs.header;
    if (header.scrollWidth <= header.clientWidth || event.deltaX !== 0) return;
    event.preventDefault();
    header.scrollLeft += event.deltaY;
  }, { passive: false });

  const el = h("div", { class: "workspace-split mod-sidedock mod-right-split" }, tabs.header, tabs.content);
  tabs.show(current); // views start inactive; sync() wakes the selected one once the dock opens

  return {
    el,
    get view() {
      return current;
    },
    select,
    sync,
    onSelect: selected.on,
    /** Show or remove a view (its core plugin turned on or off). Returns whether any view is left. */
    setEnabled(view: RightView, enabled: boolean) {
      tabs.buttons.get(view)!.hidden = !enabled;
      const available = RIGHT_VIEWS.filter((v) => !tabs.buttons.get(v)!.hidden);
      if (!enabled && current === view && available.length) select(available[0]);
      if (!enabled && current === view) views[view]?.setActive(false);
      return available.length > 0;
    },
  };
}

/**
 * The local graph in the sidebar: the neighbourhood of the note open in the
 * active pane (it keeps the last note while a graph or an empty tab is
 * active). Its settings panel starts closed, the sidebar being narrow.
 */
function createLocalGraphView(ws: Workspace, searchFor: (query: string) => void, menu: (path: string, at: { x: number; y: number }) => void): SideView {
  let file: string | null = ws.active.path;
  const mod = graphViews.get();
  if (!mod) throw new Error("The local graph was opened before it loaded.");
  const view = mod.createGraphView({
    ws,
    local: true,
    file: () => file,
    open: (path, where) => void ws.open(path, { where }),
    openMissing: (name, where) => void ws.openLink(name, where),
    searchTag: (tag) => searchFor(`tag:${tag}`),
    menu,
    panelClosed: true,
  });
  ws.on((change) => {
    if (change !== "show" && change !== "files") return;
    const next = ws.active.path ?? (file && ws.vault.hasNote(file) ? file : null);
    if (next === file) return;
    file = next;
    view.refresh();
  });
  // A rename moves the note it shows.
  ws.onMove((swap) => {
    if (file) file = swap(file);
  });
  return { el: view.el, setActive: (active) => view.setActive(active) };
}
