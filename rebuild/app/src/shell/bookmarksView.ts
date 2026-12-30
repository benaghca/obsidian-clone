// The Bookmarks view: the vault's bookmarks as Obsidian lists them, with groups
// that fold, titles, headings, searches, graphs and web pages (bookmarks.ts).
// A click opens one; its menu renames or removes it; a drag puts it elsewhere in
// the list or into a group. Every change goes into bookmarks.json.

import type { BookmarkKind, BookmarkNode, Bookmarks } from "../bookmarks";
import { api } from "../api";
import { commands } from "../commands";
import { isDrawingPath } from "../drawing/render";
import type { BookmarkRef } from "../settings/bookmarkTree";
import { readStored, store } from "../storage";
import { type OpenWhere, whereFromEvent } from "../tabs";
import type { Workspace } from "../workspace";
import { confirmDialog } from "./confirm";
import { dragPointer, editInPlace, h, iconButton } from "./dom";
import { icon, type IconName } from "./icons";
import { type MenuItems, SEPARATOR, showMenu } from "./menu";
import type { Menus } from "./menus";
import { notice } from "./notice";
import { dragGhost, THRESHOLD } from "./tabDrag";
import { treeScrollSpeed } from "./treeDrag";

const ICONS: Record<BookmarkKind, IconName> = {
  file: "file-text", heading: "heading", block: "box", folder: "folder-closed", search: "search", graph: "git-fork", url: "globe", group: "chevron-down",
};
const iconOf = ({ kind, path = "" }: BookmarkNode): IconName =>
  kind !== "file" ? ICONS[kind] : /\.canvas$/i.test(path) ? "layout-dashboard" : /\.base$/i.test(path) ? "table" : isDrawingPath(path) ? "pencil" : "file-text";
const foldKey = (vault: string) => `grove.bookmark-folds:${vault}`;

interface Row {
  node: BookmarkNode;
  parent: BookmarkNode | null;
  /** Its place among its siblings. */
  at: number;
  siblings: BookmarkNode[];
  el: HTMLElement;
}
interface Drop {
  into: BookmarkRef | null;
  before: BookmarkRef | null;
}

/** Where a drop at `part` (0 to 1, down the row) goes. A closed or empty group takes what lands on its middle; an open one also what lands on its lower edge. */
export function bookmarkDrop(row: Pick<Row, "node" | "parent" | "at" | "siblings">, part: number, open: boolean): Drop & { mark: "before" | "into" | "after" } {
  const { node, parent, at, siblings } = row;
  const into = parent?.ref ?? null;
  if (node.children) {
    if (part >= 0.25 && part <= 0.75) return { into: node.ref, before: null, mark: "into" };
    if (part > 0.75 && open && node.children.length) return { into: node.ref, before: node.children[0].ref, mark: "after" };
  }
  if (part < 0.5) return { into, before: node.ref, mark: "before" };
  return { into, before: siblings[at + 1]?.ref ?? null, mark: "after" };
}

const groupsOf = (nodes: readonly BookmarkNode[]): BookmarkNode[] => nodes.flatMap((n) => (n.children ? [n, ...groupsOf(n.children)] : []));

/** What each group's fold is kept by: when the group was made, so a rename or a move keeps it closed. Those made at the same moment, as an import can leave them, are numbered. */
export function foldIds(tree: readonly BookmarkNode[]): Map<BookmarkNode, string> {
  const seen = new Map<string, number>();
  return new Map(groupsOf(tree).map((group) => {
    const made = /\["ctime",(\d+)\]/.exec(group.ref.sig)?.[1] ?? group.ref.sig;
    const nth = seen.get(made) ?? 0;
    seen.set(made, nth + 1);
    return [group, nth ? `${made}#${nth}` : made];
  }));
}

export function createBookmarksView(ws: Workspace, bookmarks: Bookmarks, menus: () => Menus, revealFolder: (path: string) => void, searchFor: (query: string) => void) {
  const list = h("div", { class: "nav-files-container bookmarks-list" });
  const line = h("div", { class: "bookmark-drop-line" });
  let rows: Row[] = [];
  /** Closed groups, by their `foldIds`. */
  let folded = new Set<string>();
  let foldsVault = "";
  let tree: BookmarkNode[] = [];
  /** Ends the rename under way, keeping what was typed. */
  let settle: (() => Promise<void>) | null = null;
  /** A press is on a row (a click or a drag to come). */
  let held = false;
  let redrawLater = false;

  /** By node, those of an older tree too: a group a new one was just made in is one. */
  const ids = new WeakMap<BookmarkNode, string>();
  const foldId = (node: BookmarkNode) => ids.get(node)!;
  const isOpen = (node: BookmarkNode) => !folded.has(foldId(node));
  const saveFolds = () => store(foldKey(ws.vault.path), [...folded]);
  const countShown = (node: BookmarkNode): number => (node.children ?? []).reduce((n, child) => n + 1 + countShown(child), 0);

  /** What the active tab shows, if it is a file. */
  const activeFile = () => ws.active.path ?? ws.active.viewFile ?? null;
  // Like the commands, these wait until the app is up: a bookmark made before the vault's own are
  // read was lost when they were, or written over them (S1208 TE's `whenUp`).
  const markButton = iconButton(icon("bookmark-plus"), "Bookmark the active tab", () => commands.whenUp(() => {
    const path = activeFile();
    if (path && !bookmarks.has(path)) bookmarks.toggle(path);
  }));
  // The start puts the sidebar back as it was left, closed or on another view (S1208 TF): this one is shown first,
  // or the name would be typed into the note.
  const groupButton = iconButton(icon("folder-plus"), "New bookmark group", () => commands.whenUp(() => {
    if (commands.run("bookmarks:open")) newGroup(null);
  }));
  const foldButton = iconButton(icon("chevrons-down-up"), "Collapse all", () => {
    const groups = groupsOf(tree);
    folded = new Set(groups.some(isOpen) ? groups.map(foldId) : []);
    saveFolds();
    render();
  });
  const actions = h("div", { class: "nav-header" }, h("div", { class: "nav-buttons-container" }, markButton, groupButton, foldButton));

  function open(node: BookmarkNode, where: OpenWhere) {
    if (node.children) return toggle(node);
    if (node.kind === "folder") return revealFolder(node.path!);
    if (node.kind === "search") return searchFor(node.query!);
    if (node.kind === "graph") return void commands.run("graph:open");
    if (node.kind === "url") return void api.openExternal(node.url!).catch((err) => console.error(`Could not open ${node.url}`, err));
    void ws.open(node.path!, { where, heading: node.subpath?.replace(/^#/, "") });
  }

  function toggle(node: BookmarkNode) {
    if (!folded.delete(foldId(node))) folded.add(foldId(node));
    saveFolds();
    render();
  }

  function newGroup(into: BookmarkNode | null) {
    const had = new Set(groupsOf(tree).map((g) => g.ref.sig));
    bookmarks.add({ type: "group", items: [], title: "New group" }, into?.ref);
    if (into && !isOpen(into)) toggle(into);
    const made = rows.find((r) => r.node.children && !had.has(r.node.ref.sig));
    if (made) rename(made);
  }

  function rename(row: Row) {
    const label = row.el.querySelector<HTMLElement>(".tree-item-inner")!;
    row.el.scrollIntoView({ block: "nearest" });
    settle = editInPlace(label, (text) => {
      const title = text.trim();
      if (title !== row.node.label) bookmarks.edit({ op: "title", item: row.node.ref, title });
    }, undefined, () => {
      settle = null;
      if (redrawLater) render();
    });
  }

  async function remove(node: BookmarkNode) {
    if (node.holds) {
      const hidden = node.holds - countShown(node);
      const answer = await confirmDialog({
        title: "Remove group",
        message: `Remove “${node.label}” and the bookmarks in it? ${hidden ? `${hidden} of them ${hidden === 1 ? "is" : "are"} not shown here: the file is missing, or Grove does not know the kind. ` : ""}The files they point to are not touched.`,
        confirm: "Remove",
        warning: true,
      });
      if (!answer.ok) return;
    }
    if (!bookmarks.edit({ op: "drop", item: node.ref })) notice([`“${node.label}” changed meanwhile and was not removed.`]);
  }

  function menuFor(row: Row): MenuItems {
    const { node } = row;
    const isFile = node.kind === "file" || node.kind === "heading" || node.kind === "block";
    return [
      ...(isFile ? menus().open(node.path!, node.subpath, (where) => open(node, where)) : []),
      SEPARATOR,
      { title: "Rename...", icon: "pen-line", action: () => rename(row) },
      !!node.children && { title: "New group", icon: "folder-plus", action: () => newGroup(node) },
      SEPARATOR,
      !!node.path && { title: "Reveal file in navigation", icon: "folder-open", action: () => revealFolder(node.path!) },
      SEPARATOR,
      { title: "Remove", icon: "trash-2", danger: true, action: () => void remove(node) },
    ];
  }

  function startDrag(down: PointerEvent, row: Row) {
    let ghost: HTMLElement | null = null;
    let drop: (Drop & { mark: string }) | null = null;
    let over: HTMLElement | null = null;
    let x = down.clientX, y = down.clientY, frame = 0, last = 0;
    const focus = document.activeElement as HTMLElement | null;
    // The keyboard and the note's selection stay where they are.
    down.preventDefault();
    const inside = (r: Row) => { for (let p: Row | undefined = r; p; p = rows.find((o) => o.node === p!.parent)) if (p === row) return true; return false; };

    function paint() {
      ghost!.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
      const box = list.getBoundingClientRect();
      over?.classList.remove("is-drop-into");
      over = null;
      drop = null;
      line.remove();
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return;
      const at = rows.find((r) => y < r.el.getBoundingClientRect().bottom) ?? null;
      const rect = (at ?? rows.at(-1)!).el.getBoundingClientRect();
      if (at && inside(at)) return;
      drop = at ? bookmarkDrop(at, Math.max(0, (y - rect.top) / rect.height), !!at.node.children && isOpen(at.node)) : { into: null, before: null, mark: "after" };
      if (drop.mark === "into") {
        over = at!.el;
        over.classList.add("is-drop-into");
        return;
      }
      const depth = !at ? 0 : Number(at.el.style.getPropertyValue("--depth")) + (drop.into && drop.into === at.node.ref ? 1 : 0);
      line.style.top = `${(drop.mark === "before" ? rect.top : rect.bottom) - box.top + list.scrollTop - 1}px`;
      line.style.setProperty("--depth", String(depth));
      list.append(line);
    }
    /** Near the list's top or bottom edge it scrolls, as the file explorer does. */
    function scroll(now: number) {
      const box = list.getBoundingClientRect();
      const speed = x < box.left || x > box.right ? 0 : y < box.top + 40 ? -treeScrollSpeed(y - box.top) : y > box.bottom - 40 ? treeScrollSpeed(box.bottom - y) : 0;
      const before = list.scrollTop;
      list.scrollTop += (speed * Math.min(50, now - last)) / 1000;
      last = now;
      if (list.scrollTop !== before) paint();
      frame = requestAnimationFrame(scroll);
    }

    const listening = new AbortController();
    const cancel = dragPointer(down, list, (e) => {
      x = e.clientX;
      y = e.clientY;
      if (!ghost) {
        if (Math.hypot(x - down.clientX, y - down.clientY) < THRESHOLD) return;
        ghost = dragGhost(row.node.label, row.node.children ? "folder-closed" : iconOf(row.node));
        document.body.append(ghost);
        document.body.classList.add("is-grabbing");
        row.el.classList.add("is-being-dragged");
        // From here the click that ends the drag goes to the list, not to a row.
        list.setPointerCapture(down.pointerId);
        last = performance.now();
        frame = requestAnimationFrame(scroll);
      }
      paint();
    }, (cancelled) => {
      listening.abort();
      cancelAnimationFrame(frame);
      line.remove();
      over?.classList.remove("is-drop-into");
      row.el.classList.remove("is-being-dragged");
      document.body.classList.remove("is-grabbing");
      if (!ghost) return;
      ghost.remove();
      if (focus?.isConnected) focus.focus({ preventScroll: true });
      if (!cancelled && drop) bookmarks.edit({ op: "place", item: row.node.ref, into: drop.into, before: drop.before });
    }, false);
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !ghost) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }, { capture: true, signal: listening.signal });
  }

  /** A press on a row: the name being typed elsewhere is kept, and the rows stay until the click or drag is over. */
  function hold() {
    held = true;
    void settle?.();
    const listening = new AbortController();
    const release = () => {
      listening.abort();
      // The click comes right after the pointerup, in the same task.
      setTimeout(() => {
        held = false;
        if (redrawLater) render();
      });
    };
    for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, release, listening);
  }

  function render() {
    // A redraw would take away the name being typed, or the row under the pointer.
    if (settle || held) { redrawLater = true; return; }
    redrawLater = false;
    if (foldsVault !== ws.vault.path) {
      foldsVault = ws.vault.path;
      const saved = readStored(foldKey(foldsVault), []);
      folded = new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
    }
    tree = bookmarks.tree();
    for (const [group, id] of foldIds(tree)) ids.set(group, id);
    rows = [];
    const draw = (nodes: BookmarkNode[], parent: BookmarkNode | null, depth: number) => nodes.forEach((node, at) => {
      const row: Row = { node, parent, at, siblings: nodes, el: null! };
      row.el = h(
        "div",
        {
          class: `tree-item-self bookmark${node.children ? " mod-collapsible" : ""}`,
          "data-path": node.path,
          "data-kind": node.kind,
          "data-preview-path": node.kind === "file" ? node.path : undefined, // Ctrl+hover: its page preview
          onclick: (e: MouseEvent) => { if (!(e.target as HTMLElement).isContentEditable) open(node, whereFromEvent(e)); },
          onauxclick: (e: MouseEvent) => { if (e.button === 1 && !node.children) open(node, "tab"); },
          onpointerdown: (e: PointerEvent) => {
            if (e.button > 1 || (e.target as HTMLElement).isContentEditable) return;
            hold();
            if (!e.button) startDrag(e, row);
          },
          oncontextmenu: (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            showMenu(menuFor(row), { x: e.clientX, y: e.clientY }, { highlight: row.el });
          },
        },
        h("div", { class: `tree-item-icon${node.children ? ` collapse-icon${isOpen(node) ? "" : " is-collapsed"}` : ""}` }, icon(iconOf(node), node.children ? 14 : 16)),
        h("div", { class: "tree-item-inner" }, node.label),
      );
      row.el.style.setProperty("--depth", String(depth));
      rows.push(row);
      if (node.children && isOpen(node)) draw(node.children, node, depth + 1);
    });
    draw(tree, null, 0);
    list.replaceChildren(...rows.map((r) => r.el));
    if (!rows.length) list.append(h("div", { class: "pane-empty" }, "No bookmarks yet."));
    const closed = !groupsOf(tree).some(isOpen);
    foldButton.replaceChildren(icon(closed ? "chevrons-up-down" : "chevrons-down-up"));
    foldButton.setAttribute("aria-label", closed ? "Expand all" : "Collapse all");
    markActive();
  }

  function markActive() {
    const path = activeFile();
    for (const { node, el } of rows) el.classList.toggle("is-active", node.kind === "file" && node.path === path);
  }

  bookmarks.onChange(render);
  ws.on((change) => {
    if (change === "files") render();
    if (change === "tabs") markActive();
  });
  return h("div", { class: "nav-files" }, actions, list);
}
