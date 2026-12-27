// App state: the open vault (vault.ts: its files and link index), and the
// layout of tab groups (splits, see layout.ts) with their tabs (tabs.ts).
// This module changes the layout (opening, closing, splitting, moving,
// navigating, following renames and deletes) and tells the views through
// change events. The editors that show the notes are noteEditors.ts; the
// saved form of the layout is savedLayout.ts.

import { EditorView } from "@codemirror/view";
import { api } from "./api";
import { writeVaultNote } from "./vaultWrite";
import type { ViewMode } from "./editor/editor";
import { headingPos, isBlockTarget } from "./editor/headings";
import type { EditorHost, EmbedHost, PropertyHost } from "./editor/host";
import { isDrawingPath } from "./drawing/render";
import { IMAGE_EXT } from "./editor/embeds";
import { mediaKind } from "./media";
import { pdfPlace } from "./pdfPlace";
import { kindReady, notesReady, preloadKinds } from "./viewLoad";
import { createEditorHost } from "./editorHost";
import { type Edge, Layout, type LayoutNode } from "./layout";
import { formatLink, type LinkStyle, newNoteTarget, resolveLink } from "./links/internal";
import { listeners } from "./listeners";
import { createNote, fileSettings, keepConflictCopy } from "./fileOps";
import { NoteEditors } from "./noteEditors";
import { loadTab, savedTarget, type SavedTab, type SavedWorkspace, saveTab } from "./savedLayout";
import { adoptLinks, type CaretPlace, dropStep, entryFile, entryFollowsMove, type Group, linkTabs, type OpenWhere, parseViewEntry, pushBack, stepHistory, type Tab, tabFollowsMove, tabForgets, unlinkTab, type ViewType } from "./tabs";
import { Vault } from "./vault";

/**
 * - "files": the vault's file list changed.
 * - "tabs": a tab bar or view header needs redrawing (tabs, titles, pins, history, active pane).
 * - "layout": tab groups were added, removed or moved (the split tree changed).
 * - "pane": a pane swapped to a different note or tab (listeners get the group).
 * - "show": the active pane now shows a different note, or another pane became active.
 * - "doc": a note's text changed. "links": the link index refreshed.
 * - "mode": a tab switched between editing and reading.
 */
export type Change = "files" | "tabs" | "layout" | "pane" | "show" | "doc" | "links" | "mode";

/** The file a history step's view shows (a recording or PDF may be stored as its bare path); null for a note or a graph. */
const fileViewOf = (step: string) => (parseViewEntry(step) || mediaKind(step) ? entryFile(step) : null);

interface ClosedTab {
  saved: SavedTab;
  group: Group;
  index: number;
  /**
   * When its group closed with it: the node that took its place (a group, or a split of several), the
   * group nearest to where it was, and the edge of that node the group was on.
   */
  beside?: { group: Group; node: LayoutNode<Tab>; edge: Edge };
}

const CLOSED_MAX = 20;

export class Workspace {
  readonly vault = new Vault(
    (change) => this.emit(change),
    (path) => this.editors.reload(path),
  );
  layout: Layout<Tab>;
  /** Recently shown notes, most recent first. */
  recent: string[] = [];
  /** Shows the editor's right-click menu (set by the app). */
  editorMenu: EditorHost["contextMenu"];
  /** The mode a new tab starts in (Settings → Editor: default view and editing mode). */
  newTabMode: () => ViewMode = () => "live";
  /** Whether a new tab shows backlinks under its note (Settings → Backlinks). */
  newTabBacklinks: () => boolean = () => false;
  /** How new links are written (Settings → Files and links). */
  linkStyle: () => LinkStyle = () => ({ format: "shortest", wikilinks: true });
  /** The vault's properties, for the Properties block (set by the app). */
  propertyHost: PropertyHost | null = null;
  /** Each tab group's editor, and the notes they show. */
  readonly editors: NoteEditors;
  /** What embeds and image tabs read: notes' text and images' blob: URLs. */
  readonly embeds: EmbedHost;

  private nextTabId = 1;
  private opens = new WeakMap<Group, symbol>();
  private changes = listeners<[Change, Group?]>();
  private moves = listeners<[(path: string) => string]>();
  private forgets = listeners<[(path: string) => boolean]>();
  private headingJumps = listeners<[EditorView, number]>();
  private selections = listeners<[EditorView]>();
  private shownKey = "";
  private closed: ClosedTab[] = [];
  /** A closed pane's successor: the group that took its place, then the pane Undo close tab made for it. */
  private replaced = new WeakMap<Group, Group>();
  /** A new empty tab's tab it was opened from: closing it while still empty goes back there. */
  private origins = new WeakMap<Tab, Tab>();

  constructor() {
    const host = createEditorHost(this);
    this.embeds = host.embeds;
    this.editors = new NoteEditors(host, {
      shown: (group, path) => {
        if (path) this.recent = [path, ...this.recent.filter((p) => p !== path)].slice(0, 50);
        this.emit("pane", group);
      },
      loaded: () => this.settle(),
      changed: () => this.emit("doc"),
      selected: (view) => this.selections.emit(view),
      saved: (path) => this.vault.written(path),
      keepCopy: (path, text) => keepConflictCopy(this, path, text),
      copied: () => void this.vault.refreshFiles(),
    });
    this.layout = new Layout(this.blankTab());
    this.editors.viewOf(this.layout.activeGroup);
  }

  /** Listen for changes; returns a function that stops listening. */
  on(fn: (change: Change, group?: Group) => void): () => void {
    return this.changes.on(fn);
  }

  private emit(change: Change, group?: Group) {
    this.changes.emit(change, group);
  }

  // ----- the active pane -----

  get activeGroup(): Group {
    return this.layout.activeGroup;
  }

  /** The active pane's tab. */
  get active(): Tab {
    return this.layout.activeGroup.active;
  }

  /** The active pane's tabs. */
  get tabs(): Tab[] {
    return this.layout.activeGroup.tabs;
  }

  /** The active pane's editor. */
  get view(): EditorView {
    return this.editors.viewOf(this.layout.activeGroup);
  }

  groups(): Group[] {
    return this.layout.groups();
  }

  groupOf(tab: Tab): Group | undefined {
    return this.layout.groupOf(tab);
  }

  /** Make a pane the active one (a click or focus inside it). */
  focusGroup(group: Group) {
    if (group === this.layout.activeGroup || !this.editors.has(group)) return;
    this.layout.activeGroup = group;
    this.settle();
  }

  /**
   * After any change to tabs or panes: redraw the tab bars, and tell the
   * views following the active pane if it now shows something else.
   */
  private settle(layoutChanged = false) {
    if (layoutChanged) this.emit("layout");
    this.emit("tabs");
    const group = this.layout.activeGroup;
    const key = `${group.id}:${group.active.id}:${group.active.path}:${group.active.type ?? ""}:${group.active.viewFile ?? ""}`;
    if (key !== this.shownKey) {
      this.shownKey = key;
      this.emit("show");
    }
  }

  // ----- links -----

  /**
   * Resolve a link target the way Obsidian does: a path from the vault
   * folder or from the linking note's folder, or a note name, any case.
   */
  resolve(target: string, from: string | null = this.active.path): string | null {
    return resolveLink(target, from, this.vault.notes) ?? resolveLink(target, from, this.vault.fileRefs());
  }

  /** A new link to `target` from the note at `from`, in the style the settings ask for. */
  linkTo(target: string, from: string | null, display?: string, subpath = ""): string {
    return formatLink(target, from, this.vault.fileRefs(), this.linkStyle(), display, subpath);
  }

  // ----- tabs -----

  private blankTab(): Tab {
    return { id: this.nextTabId++, path: null, back: [], forward: [], mode: this.newTabMode(), pinned: false, backlinks: this.newTabBacklinks(), memory: null };
  }

  newTab(group: Group = this.activeGroup) {
    const tab = this.blankTab();
    // Ctrl+T and the + button land at the end. Opening a file in a new tab
    // still sits just after the current one (layout.addTab's default).
    this.origins.set(tab, group.active);
    this.layout.addTab(group, tab, group.tabs.length);
    this.select(group, tab);
  }

  /** Show a tab: the active tab of its group, in the active pane. */
  activate(tab: Tab) {
    const group = this.layout.groupOf(tab);
    if (group) this.select(group, tab);
  }

  /**
   * A loaded note's document, or null when `path` is a note this host has not
   * loaded. Undefined when there is nothing to read (no path, or a stub editor).
   */
  private loadedDoc(path: string | null): { toString(): string } | null | undefined {
    if (!path) return undefined;
    const read = this.editors.doc;
    if (typeof read !== "function") return undefined;
    return read.call(this.editors, path) ?? null;
  }

  /**
   * Text of a note tab that is already loaded, when this host can read it.
   * Null for a view, an empty note, an unloaded note, or a stub editor.
   */
  private noteText(tab: Tab): string | null {
    if (tab.type) return null;
    const doc = this.loadedDoc(tab.path);
    if (doc == null) return null;
    const text = doc.toString();
    return text ? text : null;
  }

  /** True when committing `tab` would load a note before we know if it embeds a base. */
  private noteUnloaded(tab: Tab): boolean {
    return !tab.type && this.loadedDoc(tab.path) === null;
  }

  /** False when committing `tab` would paint before its chunk, or before a base embed. */
  private tabReady(tab: Tab): boolean {
    if (!kindReady(tab.type)) return false;
    if (this.noteUnloaded(tab)) return false;
    const text = this.noteText(tab);
    return text === null || notesReady([text]);
  }

  /**
   * Load an unloaded note, then the chunks its text needs. A tab that is
   * already ready returns without waiting, so a warm select stays in this turn.
   */
  private async prepareTab(tab: Tab): Promise<void> {
    if (this.noteUnloaded(tab) && tab.path && typeof this.editors.load === "function") {
      await this.editors.load(tab.path);
    }
    if (this.tabReady(tab)) return;
    const text = this.noteText(tab);
    await preloadKinds([tab.type], text ? [text] : []);
  }

  /**
   * The tab left active after `doomed` leave `group`, replaying the same
   * neighbour and empty-tab rules as the close itself. Null when the group
   * would collapse or be given a blank tab (nothing heavy to wait for).
   */
  private successorAfterClose(group: Group, doomed: readonly Tab[]): Tab | null {
    let active = group.active;
    const remaining = group.tabs.slice();
    for (const tab of doomed) {
      const i = remaining.indexOf(tab);
      if (i < 0) continue;
      const origin = this.origins.get(tab);
      const back = active === tab && !tab.path && !tab.type && !tab.back.length && !tab.forward.length;
      remaining.splice(i, 1);
      if (back && origin && remaining.includes(origin)) active = origin;
      else if (active === tab && remaining.length) active = remaining[Math.min(i, remaining.length - 1)];
    }
    return remaining.includes(active) ? active : null;
  }

  private select(group: Group, tab: Tab) {
    if (group.active === tab && this.layout.activeGroup === group && this.editors.shows(group, tab)) {
      this.opens.delete(group);
      return;
    }
    // A warm tab still commits in this turn. A cold view, or a note whose
    // text is not loaded yet, keeps the previous tab on screen until the
    // chunk is in hand. A newer navigation wins.
    if (!this.tabReady(tab)) {
      const mine = Symbol();
      this.opens.set(group, mine);
      void this.prepareTab(tab).then(() => {
        if (!this.layout.groups().includes(group) || !group.tabs.includes(tab) || this.opens.get(group) !== mine) return;
        this.opens.delete(group);
        this.show(group, tab);
        if (tab.path) this.editors.viewOf(group).focus();
      });
      return;
    }
    this.opens.delete(group);
    this.show(group, tab);
    if (tab.path) this.editors.viewOf(group).focus();
  }

  /** The last tab was closed: a note's own window closes with it (main.ts). */
  emptied: (() => void) | null = null;

  /** "Move to new window": the note opens in a window of its own (its unsaved edits saved first) and leaves this one. */
  async moveToWindow(tab: Tab) {
    const path = tab.path;
    if (!path) return;
    // Write directly, not through the autosave (which only logs a failure): a failed save or open keeps the tab.
    const doc = this.editors.doc(path);
    if (doc) {
      // A sealed switch keeps the bytes for the old vault. Opening the window
      // now would show the note against the root that is about to change.
      const status = await writeVaultNote(path, doc.toString(), () => this.vault.written(path));
      if (status === "queued") return;
    }
    await api.openNoteWindow(path);
    // Navigating or typing in the tab during the awaits keeps it here too.
    if (tab.path === path && this.editors.doc(path) === doc && this.groupOf(tab)) this.closeTab(tab);
  }

  closeTab(tab: Tab) {
    this.closeTabs([tab]);
  }

  /**
   * Close tabs, in any groups. In each group the active tab passes to its
   * nearest open neighbour; a group left without tabs collapses and gives
   * its space to its sibling, except the last one, which shows a new empty
   * tab (Obsidian's "New tab").
   */
  closeTabs(close: Tab[], prepared = false) {
    let emptied = false;
    const gone = new Set(close);
    const waits: { group: Group; tab: Tab }[] = [];
    if (!prepared) {
      for (const group of this.layout.groups()) {
        const doomed = group.tabs.filter((t) => gone.has(t));
        if (!doomed.length) continue;
        const next = this.successorAfterClose(group, doomed);
        if (next && !this.tabReady(next)) waits.push({ group, tab: next });
      }
    }
    // Closing onto a cold view, or a note not loaded yet, waits and leaves
    // every tab where it is until that destination can paint. A later
    // navigation replaces the token and cancels this. `prepared` commits one
    // retry after that wait, so a note that failed to load cannot loop.
    if (waits.length) {
      const tokens = waits.map(({ group }) => {
        const mine = Symbol();
        this.opens.set(group, mine);
        return [group, mine] as const;
      });
      void Promise.all(waits.map(({ tab }) => this.prepareTab(tab))).then(() => {
        if (tokens.some(([group, mine]) => !this.layout.groups().includes(group) || this.opens.get(group) !== mine)) return;
        for (const [group] of tokens) this.opens.delete(group);
        const still = close.filter((tab) => this.layout.groupOf(tab));
        if (still.length) this.closeTabs(still, true);
      });
      return;
    }
    let layoutChanged = false;
    const wasActive = this.active;
    for (const group of this.layout.groups()) {
      const doomed = group.tabs.filter((t) => gone.has(t));
      if (!doomed.length) continue;
      const before = group.active;
      for (const tab of doomed) {
        this.rememberClosed(tab, group);
        const origin = this.origins.get(tab), back = group.active === tab && !tab.path && !tab.type && !tab.back.length && !tab.forward.length;
        this.layout.removeTab(tab);
        if (back && origin && group.tabs.includes(origin)) group.active = origin;
      }
      // A close that lands on a new tab is newer than a selection or a
      // replacement still waiting on a chunk. A new tab or split did not
      // take this token, so it is left alone. Dropping it here does not
      // cancel a close that is still waiting: that close returns above,
      // before any tab is removed.
      if (group.tabs.length) {
        if (group.active !== before) this.opens.delete(group);
        continue;
      }
      if (this.layout.groups().length > 1) {
        this.editors.drop(group);
        const split = group.parent!, at = split.children.indexOf(group), after = at > 0;
        const edge: Edge = split.direction === "vertical" ? (after ? "right" : "left") : (after ? "bottom" : "top");
        const node = split.children[after ? at - 1 : at + 1];
        const next = this.layout.removeGroup(group);
        // Undo close tab brings the pane back on that side of its neighbour, as Obsidian does.
        if (next) {
          this.replaced.set(group, next);
          for (const c of this.closed) if (c.group === group) c.beside = { group: next, node, edge };
        }
        layoutChanged = true;
      } else {
        const blank = this.blankTab();
        group.tabs.push(blank);
        group.active = blank;
        this.opens.delete(group);
        emptied = true;
      }
    }
    this.presentAll();
    this.settle(layoutChanged);
    if (emptied) this.emptied?.();
    if (this.active !== wasActive && this.active.path) this.view.focus();
  }

  /** Obsidian's "Close others", "Close tabs after" and "Close all" act within the tab's group and leave pinned tabs open. */
  closeOthers(tab: Tab) {
    this.closeTabs((this.layout.groupOf(tab)?.tabs ?? []).filter((t) => t !== tab && !t.pinned));
  }

  /** "Close all other tabs": every other unpinned tab, in every group. */
  closeAllOthers(tab: Tab) {
    this.closeTabs(this.layout.tabs().filter((t) => t !== tab && !t.pinned));
  }

  closeToRight(tab: Tab) {
    const tabs = this.layout.groupOf(tab)?.tabs ?? [];
    this.closeTabs(tabs.slice(tabs.indexOf(tab) + 1).filter((t) => !t.pinned));
  }

  closeAll(group: Group = this.activeGroup) {
    this.closeTabs(group.tabs.filter((t) => !t.pinned));
  }

  private rememberClosed(tab: Tab, group: Group) {
    if (!tab.path && !tab.type) return;
    this.closed.push({ saved: this.saveTab(tab), group, index: group.tabs.indexOf(tab) });
    if (this.closed.length > CLOSED_MAX) this.closed.shift();
  }

  canUndoClose() {
    const known = this.known();
    return this.closed.some((c) => savedTarget(c.saved, ...known));
  }

  /** Obsidian's "Undo close tab": reopen the last closed tab where it was (or in the active pane). */
  async undoCloseTab() {
    while (this.closed.length) {
      const item = this.closed.pop()!;
      const tab = this.loadTab(item.saved);
      if (!tab) continue;
      const alive = (group: Group) => this.layout.groups().includes(group);
      // Its pane closed with it: it comes back in a pane of its own, beside the one that took its place.
      // A neighbour closed since then is followed to its successor (the pane that took its place, or
      // the one Undo close tab made for it).
      let near: Group | undefined = item.beside?.group;
      for (let hops = 0; near && !alive(near) && hops < CLOSED_MAX * 2; hops++) near = this.replaced.get(near);
      const beside = !alive(item.group) && item.beside && near && alive(near) ? { ...item.beside, group: near } : null;
      const group = alive(item.group) ? item.group : beside?.group ?? this.activeGroup;
      const previous = this.opens.get(group);
      const mine = Symbol();
      if (!tab.type) {
        if (!tab.path) continue;
        this.opens.set(group, mine);
        if (!(await this.editors.load(tab.path))) {
          this.restoreOpen(group, mine, previous);
          continue;
        }
        // A note opened while this read ran is the newer intent. Put the closed tab back.
        if (!this.layout.groups().includes(group) || this.opens.get(group) !== mine) {
          this.closed.push(item);
          return;
        }
      }
      if (beside) {
        // The new pane paints at once, as a split does, so what it needs is loaded first; its neighbour
        // is not navigating, and its open token goes back as it was.
        this.opens.set(group, mine);
        if (!this.tabReady(tab)) await this.prepareTab(tab);
        if (!alive(group) || this.opens.get(group) !== mine) {
          this.closed.push(item);
          return;
        }
        this.restoreOpen(group, mine, previous);
        // Several panes that took its space together (a split) are put back beside it as a whole, when
        // that split is still in the layout as it was; otherwise the nearest group stands in.
        // A split merged away by a later close keeps its parent pointer but is no longer among that
        // parent's children, so every link up to the root is checked.
        const { node } = beside;
        let top: LayoutNode<Tab> = node, attached = true;
        for (; top.parent; top = top.parent) if (!top.parent.children.includes(top)) { attached = false; break; }
        const whole = node.kind === "split" && attached && top === this.layout.root && (node.direction === "vertical") !== (beside.edge === "left" || beside.edge === "right");
        // A whole root split is wrapped: the root object stays the root (the view draws the root by it)
        // and its panes move into a new inner split. Tabs still waiting to come back beside that
        // column of panes are pointed at the inner split, which holds it now.
        const wrapped = whole && !node.parent;
        const added = this.layout.split(whole ? node : group, beside.edge, [tab]);
        if (wrapped && node.kind === "split") {
          const inner = node.children.find((c) => c !== added);
          if (inner) for (const c of this.closed) if (c.beside?.node === node) c.beside.node = inner;
        }
        // The pane's other closed tabs now come back into it, and tabs closed beside it find it.
        for (const c of this.closed) if (c.group === item.group) c.group = added;
        this.replaced.set(item.group, added);
        this.layout.activeGroup = added;
        this.editors.present(added);
        this.settle(true);
        if (tab.path) requestAnimationFrame(() => this.editors.viewOf(added).focus());
        return;
      }
      this.layout.addTab(group, tab, item.index);
      this.select(group, tab);
      return;
    }
  }

  /** Obsidian's "Toggle backlinks in document", per tab. */
  toggleBacklinks(tab: Tab = this.active) {
    tab.backlinks = !tab.backlinks;
    this.emit("tabs");
  }

  /** "Link with tab..." (with `to`), or "Unlink tab" (null). */
  setLink(tab: Tab, to: Tab | null) {
    if (to) linkTabs(tab, to, this.layout.tabs());
    else unlinkTab(tab, this.layout.tabs());
    this.emit("tabs");
  }

  togglePin(tab: Tab = this.active) {
    tab.pinned = !tab.pinned;
    this.emit("tabs");
  }

  /** Switch a tab between Live Preview, Source mode and Reading view. */
  setMode(mode: ViewMode, tab: Tab = this.active) {
    if (tab.mode === mode) return;
    tab.mode = mode;
    this.editors.showMode(tab);
    this.emit("mode");
    if (mode !== "reading" && tab === this.active) this.view.focus();
  }

  cycleTab(dir: 1 | -1) {
    const tabs = this.tabs;
    const i = tabs.indexOf(this.active);
    this.activate(tabs[(i + dir + tabs.length) % tabs.length]);
  }

  /** Obsidian's "Go to tab #n" (1-based; 0 means the last tab), in the active pane. */
  gotoTab(n: number) {
    const tabs = this.tabs;
    const tab = n === 0 ? tabs[tabs.length - 1] : tabs[n - 1];
    if (tab) this.activate(tab);
  }

  /** Every group's editor shows its group's active tab. */
  private presentAll() {
    for (const group of this.layout.groups()) this.editors.present(group);
  }

  // ----- splits -----

  /**
   * Split right / Split down: a new tab group beside or below the tab's
   * group, showing the same note in the same mode and place, made active.
   */
  split(tab: Tab = this.active, edge: Edge = "right") {
    const group = this.layout.groupOf(tab);
    if (!group) return;
    const showing = this.editors.shows(group, tab);
    if (showing) this.editors.remember(group);
    // The new pane is narrower or shorter, so the same scroll offset would
    // show other text: it starts at the line at the top of the old one.
    const topLine = showing ? this.editors.topLine(group) : null;
    const memory = tab.memory ? { ...tab.memory, scrollTop: topLine === null ? tab.memory.scrollTop : null } : null;
    const copy: Tab = { ...this.blankTab(), path: tab.path, mode: tab.mode, backlinks: tab.backlinks, memory, type: tab.type, viewFile: tab.viewFile };
    const added = this.layout.split(group, edge, [copy]);
    this.layout.activeGroup = added;
    this.editors.present(added);
    const view = this.editors.viewOf(added);
    if (topLine !== null) {
      // Both panes keep that line at the top, though both now wrap narrower.
      const keep = EditorView.scrollIntoView(topLine, { y: "start", yMargin: 0 });
      view.dispatch({ effects: keep });
      this.editors.viewOf(group).dispatch({ effects: keep });
    }
    this.settle(true);
    if (copy.path) requestAnimationFrame(() => view.focus());
  }

  /** Move a tab to another group (or elsewhere in its own) at a tab-bar position. */
  moveTab(tab: Tab, to: Group, index: number) {
    const from = this.layout.groupOf(tab);
    if (!from) return;
    if (this.editors.shows(from, tab)) this.editors.remember(from);
    if (!this.layout.moveTab(tab, to, index)) return;
    const collapsed = !this.layout.groups().includes(from);
    if (collapsed) this.editors.drop(from);
    else this.editors.present(from);
    this.editors.present(to);
    this.settle(collapsed);
    const view = this.editors.viewOf(to);
    if (tab.path) requestAnimationFrame(() => view.focus());
  }

  /**
   * Move a tab into a new group on an edge of `target`. When the tab was
   * the only one in its group, that group's editor moves with it, so nothing
   * is rebuilt or re-rendered.
   */
  moveTabToEdge(tab: Tab, target: Group, edge: Edge) {
    const from = this.layout.groupOf(tab);
    if (!from) return;
    if (this.editors.shows(from, tab)) this.editors.remember(from);
    const added = this.layout.moveTabToEdge(tab, target, edge);
    if (!added) return;
    // Hand the editor (already showing this tab) to the new group.
    if (this.layout.groups().includes(from) || !this.editors.rehome(from, added)) this.editors.present(from);
    this.editors.present(added);
    this.settle(true);
    const view = this.editors.viewOf(added);
    if (tab.path) requestAnimationFrame(() => view.focus());
  }

  /** The group beside the active one, if any. */
  neighbour(edge: Edge): Group | null {
    return this.layout.neighbour(this.activeGroup, edge);
  }

  /** Obsidian's "Focus on tab group to the left" and friends. */
  focusNeighbour(edge: Edge) {
    const next = this.neighbour(edge);
    if (!next) return;
    this.focusGroup(next);
    if (next.active.path) this.editors.viewOf(next).focus();
  }

  /** Move the active tab into the group beside its own, at the end of its tabs. */
  moveToNeighbour(edge: Edge) {
    const next = this.neighbour(edge);
    if (next) this.moveTab(this.active, next, next.tabs.length);
  }

  /** The layout changed size (a divider was dragged): settle and save. */
  resized() {
    this.emit("layout");
  }

  /**
   * Where `open` and `openView` put what they open: the group's tab, a new
   * tab (`tab` true), or a new group to the right or below.
   */
  private target(group: Group, where: OpenWhere, tab: boolean): { group: Group; tab: Tab; layoutChanged: boolean } {
    if (where === "right" || where === "down") {
      this.editors.remember(group);
      const blank = this.blankTab();
      return { group: this.layout.split(group, where === "right" ? "right" : "bottom", [blank]), tab: blank, layoutChanged: true };
    }
    if (!tab) return { group, tab: group.active, layoutChanged: false };
    const blank = this.blankTab();
    this.layout.addTab(group, blank);
    return { group, tab: blank, layoutChanged: false };
  }

  /** Show `tab`, now the active tab of `group`, in the active pane. */
  private show(group: Group, tab: Tab, layoutChanged = false) {
    group.active = tab;
    this.layout.activeGroup = group;
    this.editors.present(group);
    this.settle(layoutChanged);
  }

  // ----- navigation -----

  /**
   * Open a note in the active pane's tab (or a new tab, or a new pane to the
   * right or below), optionally at a 1-based line (selecting columns `ch` of
   * it) or at a heading. `group` opens relative to another pane.
   */
  async open(
    path: string,
    opts: { where?: OpenWhere; line?: number; ch?: [number, number]; heading?: string; group?: Group } = {},
  ) {
    const from = opts.group && this.layout.groups().includes(opts.group) ? opts.group : this.activeGroup;
    // Only a pane replacement is ordered with other replacements. A new tab or
    // split must not cancel an open already in flight, and must still be created.
    const replaces = !opts.where;
    const mine = Symbol();
    if (replaces) this.opens.set(from, mine);
    if (IMAGE_EXT.test(path) || /\.(canvas|base)$/i.test(path) || isDrawingPath(path) || mediaKind(path)) {
      const kind = /\.canvas$/i.test(path) ? "canvas" : /\.base$/i.test(path) ? "base" : isDrawingPath(path) ? "drawing" : undefined;
      // Already-loaded chunks stay on this turn. A missing one is fetched
      // before the tab changes, so the pane never shows an empty board.
      if (kind && !kindReady(kind)) {
        await preloadKinds([kind]);
        if (!this.layout.groups().includes(from) || (replaces && this.opens.get(from) !== mine)) return;
      }
      return this.openAttachment(path, opts.where ?? false, from, pdfPlace(`#${opts.heading ?? ""}`).page);
    }
    const state = await this.editors.load(path);
    if (!state || !this.layout.groups().includes(from) || (replaces && this.opens.get(from) !== mine)) return;
    // A real note has a document. Ordering tests resolve a token with none;
    // that note cannot embed a base, so there is nothing to preload.
    const text = state.doc?.toString() ?? "";
    if (!notesReady([text])) {
      await preloadKinds([], [text]);
      if (!this.layout.groups().includes(from) || (replaces && this.opens.get(from) !== mine)) return;
    }
    let where = opts.where ?? false;
    const current = from.active;
    // A pinned tab keeps its note; anything else opened from it gets a new tab.
    if (!where && current.pinned && (current.type || (current.path && current.path !== path))) where = "tab";
    const alreadyShown = !where && current.path === path && from === this.activeGroup;
    const { group, tab, layoutChanged } = this.target(from, where, where === "tab");
    // A graph tab becomes the note (Obsidian's click on a node); Back returns to the graph.
    if (!where && (tab.type || tab.path !== path)) pushBack(tab, this.caretIn(from));
    tab.type = tab.viewFile = undefined;
    tab.path = path;
    this.show(group, tab, layoutChanged);
    const view = this.editors.viewOf(group);
    const doc = view.state.doc;
    const line = opts.line ? doc.line(Math.min(opts.line, doc.lines)) : null;
    const pos = line ? line.from : opts.heading ? headingPos(view.state, opts.heading) : null;
    if (pos === null) {
      view.focus();
      return;
    }
    const clamp = (ch: number) => Math.min(line!.to, line!.from + ch);
    const selection = line && opts.ch ? { anchor: clamp(opts.ch[0]), head: clamp(opts.ch[1]) } : { anchor: pos };
    // Within the note on screen the jump glides; into a just-switched note
    // it lands at once, so the first frame already shows the target.
    // A heading lands at the top of the view (Obsidian); a line, a match or a block (#^id) lands in the middle.
    const y = line || isBlockTarget(opts.heading!) ? "center" : "start";
    if (alreadyShown) this.jumpTo(selection, y);
    else {
      view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.anchor, y === "start" ? { y, yMargin: 0 } : { y }) });
      view.focus();
      if (y === "start") this.headingJumps.emit(view, selection.anchor);
    }
  }

  /** The page a link opened a tab's PDF at, until its pane has shown it there. */
  private pdfPages = new WeakMap<Tab, number>();
  takePdfPage(tab: Tab): number | undefined {
    const page = this.pdfPages.get(tab);
    this.pdfPages.delete(tab);
    return page;
  }

  /** An image, recording, or PDF from the file list, shown in the tab (or where `where` says). */
  private openAttachment(path: string, where: OpenWhere, from = this.activeGroup, page?: number) {
    if (!where && from.active.pinned && from.active.viewFile !== path) where = "tab";
    const { group, tab, layoutChanged } = this.target(from, where, where === "tab");
    pushBack(tab, this.caretIn(from));
    tab.path = null;
    tab.type = /\.canvas$/i.test(path) ? "canvas" : /\.base$/i.test(path) ? "base" : isDrawingPath(path) ? "drawing" : mediaKind(path) ?? "image";
    this.recent = [path, ...this.recent.filter(p => p !== path)].slice(0, 50);
    tab.viewFile = path;
    if (page && tab.type === "pdf") this.pdfPages.set(tab, page);
    this.show(group, tab, layoutChanged);
  }

  /** Put the caret (or a selection) in the active pane's note and glide it into view (a heading: to the top). */
  jumpTo(selection: { anchor: number; head?: number }, y: "center" | "start" = "center") {
    this.view.dispatch({ selection });
    void this.editors.glide(this.activeGroup, selection.anchor, y);
    this.view.focus();
    if (y === "start") this.headingJumps.emit(this.view, selection.anchor);
  }

  /**
   * Called after a jump to a heading (an outline click or a heading link) with the editor and the
   * heading's position, once the caret is on it. The scroll may not change (the outline uses this).
   */
  onHeadingJump(fn: (view: EditorView, pos: number) => void): () => void {
    return this.headingJumps.on(fn);
  }

  /** Called when an editor's selection is set or its text changes, from any source (keys, pointer, commands). */
  onSelection(fn: (view: EditorView) => void): () => void {
    return this.selections.on(fn);
  }

  /**
   * Follow a link target: "Note", "Note#Heading", or "#Heading", written in the note at `from`
   * (by default the pane's note; a Base row's links are written in the row's note).
   */
  async openLink(target: string, where: OpenWhere = false, group: Group = this.activeGroup, from = group.active.path) {
    const hash = target.indexOf("#");
    const name = (hash < 0 ? target : target.slice(0, hash)).trim();
    const heading = hash < 0 ? undefined : target.slice(hash + 1);
    let path = name ? this.resolve(name, from) : from;
    if (!path) {
      if (!name) return;
      // A link to a note that doesn't exist yet: create it where lookup will find it (a bare name
      // goes where new notes go, "./Note" and "../Note" in the linking note's folder).
      const made = newNoteTarget(name, from);
      if (!made) return;
      let file = made.path;
      if (made.bare) {
        const folder = fileSettings.newNoteFolder();
        file = folder ? `${folder}/${file}` : file;
      }
      path = (await createNote(this, `${file}.md`)).path;
    }
    await this.open(path, { where, heading, group });
  }

  /** Put back the pane-replacement token `mine` took, when this navigation did not apply. */
  private restoreOpen(group: Group, mine: symbol, previous: symbol | undefined) {
    if (this.opens.get(group) !== mine) return;
    if (previous === undefined) this.opens.delete(group);
    else this.opens.set(group, previous);
  }

  /** The caret in a pane's note, saved on the history step that leaves it. */
  private caretIn(group: Group): CaretPlace | undefined {
    if (!group.active.path || !this.editors.shows(group, group.active)) return undefined;
    const main = this.editors.viewOf(group).state.selection.main;
    return { anchor: main.anchor, head: main.head, top: this.editors.scrollTop(group) };
  }

  /** Back (-1) and forward (1) walk the active pane's own history: `group`'s, also when another gets the focus on the way. */
  async travel(dir: 1 | -1, group = this.activeGroup): Promise<void> {
    const tab = group.active;
    const steps = () => (dir < 0 ? tab.back : tab.forward);
    // A board, base or picture taken away outside Grove is passed over: its view would come up empty under its name.
    // One still on screen is left alone.
    const gone = (step: string) => {
      const file = fileViewOf(step);
      return !!file && !this.vault.hasFile(file);
    };
    const had = steps().length;
    while (steps().length && gone(steps().at(-1)!)) dropStep(tab, dir);
    if (steps().length !== had) this.emit("tabs");
    const entry = steps().at(-1);
    if (!entry) return;
    const previous = this.opens.get(group);
    const mine = Symbol();
    this.opens.set(group, mine);
    const stale = () => this.opens.get(group) !== mine || group.active !== tab || !this.layout.groups().includes(group);
    // A raw history path for a recording or PDF is that view. A view entry is parsed first,
    // so one that merely ends in ".mp3" is not reclassified.
    const parsed = parseViewEntry(entry) ?? (() => {
      const kind = mediaKind(entry);
      return kind ? { type: kind, file: entry } : null;
    })();
    if (parsed) {
      if (!kindReady(parsed.type)) {
        await preloadKinds([parsed.type]);
        if (stale()) return;
        // Taken away while the view's code loaded.
        if (gone(entry)) {
          this.restoreOpen(group, mine, previous);
          return this.travel(dir, group);
        }
      }
    } else {
      // A note already in memory, with its base chunks warm, steps back in
      // this turn. An unloaded note is read first, and a base fence waits
      // for the Bases chunks before the tab changes. Read the document
      // inline so a stub editor that has no helper methods still awaits load.
      const read = this.editors.doc;
      const doc = typeof read === "function" ? read.call(this.editors, entry) ?? null : null;
      let text = doc ? doc.toString() : null;
      if (text === null) {
        const state = await this.editors.load(entry);
        if (!state) {
          this.restoreOpen(group, mine, previous);
          return;
        }
        if (stale()) return;
        text = state.doc?.toString() ?? "";
      }
      if (text && !notesReady([text])) {
        await preloadKinds([], [text]);
        if (stale()) return;
      }
    }
    if (stale()) return;
    const step = stepHistory(tab, dir, this.caretIn(group));
    if (!step) return;
    tab.type = parsed?.type;
    tab.viewFile = parsed ? parsed.file : undefined;
    tab.path = parsed ? null : step.entry;
    if (group.active === tab) this.editors.present(group);
    this.settle();
    if (!tab.path) return;
    const view = this.editors.viewOf(group);
    const place = step.place;
    if (place) {
      const len = view.state.doc.length;
      view.dispatch({
        selection: { anchor: Math.min(place.anchor, len), head: Math.min(place.head, len) },
        scrollIntoView: place.top === undefined,
      });
    }
    // Not when another pane got the focus on the way.
    if (group === this.activeGroup) view.focus();
    if (place?.top !== undefined) this.editors.scrollTo(group, place.top);
  }

  /**
   * Open the graph (or the local graph of a note) in a tab: the active tab
   * if it is empty, else a new tab, or a new pane to the right or below.
   */
  openView(type: ViewType, where: OpenWhere = false, file: string | null = null) {
    const from = this.activeGroup;
    // A pane replacement, warm or cold, is the newest intent. A new tab or
    // split must not cancel an open already in flight.
    const replaces = !where;
    const mine = Symbol();
    if (replaces) this.opens.set(from, mine);
    const go = () => {
      const active = from.active;
      const { group, tab, layoutChanged } = this.target(from, where, where === "tab" || !!active.path || !!active.type);
      tab.type = type;
      tab.viewFile = type === "localgraph" || type === "backlinks" ? file : undefined;
      this.show(group, tab, layoutChanged);
    };
    // A warm view opens in this turn. A cold one waits, and a newer navigation wins.
    if (kindReady(type)) {
      go();
      return;
    }
    void preloadKinds([type]).then(() => {
      if (!this.layout.groups().includes(from)) return;
      if (replaces && this.opens.get(from) !== mine) return;
      go();
    });
  }

  /** A local graph tab now follows another note. */
  setGraphFile(tab: Tab, file: string | null) {
    if (tab.type !== "localgraph" || tab.viewFile === file) return;
    tab.viewFile = file;
    this.emit("tabs");
  }

  // ----- saving and restoring the layout -----

  private saveTab(tab: Tab): SavedTab {
    this.editors.rememberTab(tab);
    return saveTab(tab);
  }

  /** What a saved tab's note and file are looked up with. */
  private known() {
    return [(path: unknown): path is string => typeof path === "string" && this.vault.hasNote(path), (path: string) => this.vault.hasFile(path)] as const;
  }

  private loadTab(saved: SavedTab): Tab | null {
    return loadTab(saved, () => this.blankTab(), ...this.known());
  }

  /** The split tree, sizes, each group's tabs and active tab, and the active pane. */
  saveLayout(): SavedWorkspace {
    return { v: 1, root: this.layout.toJSON((t) => this.saveTab(t)), active: this.layout.groups().indexOf(this.activeGroup), recent: this.recent.slice(0, 50) };
  }

  /**
   * Put back a saved layout (notes that no longer exist are dropped
   * quietly). Returns false if nothing could be restored.
   */
  async restoreLayout(saved: unknown): Promise<boolean> {
    if (!saved || typeof saved !== "object" || (saved as SavedWorkspace).v !== 1) return false;
    const { root, active, recent } = saved as SavedWorkspace;
    // Recents come back in their saved order, even when no tab does (the switcher lists only those
    // that still exist). Painting the restored panes must not reorder them: put them back after.
    const kept = Array.isArray(recent) ? recent.filter((path): path is string => typeof path === "string") : [];
    const keepRecent = () => { if (kept.length) this.recent = [...new Set([...kept, ...this.recent])].slice(0, 50); };
    keepRecent();
    const layout = Layout.fromJSON<Tab, SavedTab>(root, (s) => this.loadTab(s), active);
    if (!layout || !layout.tabs().some((t) => t.path || t.type)) return false;
    adoptLinks(layout.tabs());
    await Promise.all(layout.groups().map((g) => (g.active.path ? this.editors.load(g.active.path) : null)));
    const types = layout.groups().map((g) => g.active.type);
    const notes: string[] = [];
    for (const g of layout.groups()) {
      const doc = g.active.path ? this.editors.doc(g.active.path) : undefined;
      if (doc) notes.push(doc.toString());
    }
    // The tabs about to be painted load first, so the first frame is the real view.
    if (types.some((t) => !kindReady(t)) || !notesReady(notes)) await preloadKinds(types, notes);
    this.editors.dropAll();
    this.layout = layout;
    this.presentAll();
    keepRecent();
    this.shownKey = "";
    this.settle(true);
    if (this.active.path) this.view.focus();
    return true;
  }

  // ----- what is open follows the files -----

  /** Called with a path-mapping function after anything is renamed or moved; returns a function that stops. */
  onMove(fn: (swap: (path: string) => string) => void): () => void {
    return this.moves.on(fn);
  }

  /** Called with a test for the deleted paths after anything is deleted; returns a function that stops. */
  onForget(fn: (under: (path: string) => boolean) => void): () => void {
    return this.forgets.on(fn);
  }

  /** A file or folder moved (see fileOps.ts): tabs, their history, closed tabs and recents follow. */
  async followMove(swap: (path: string) => string, epoch?: number) {
    for (const tab of this.layout.tabs()) tabFollowsMove(tab, swap);
    for (const { saved } of this.closed) {
      if (saved.path) saved.path = swap(saved.path);
      if (saved.file) saved.file = swap(saved.file);
      saved.back = saved.back.map((e) => entryFollowsMove(e, swap));
      saved.forward = saved.forward.map((e) => entryFollowsMove(e, swap));
    }
    this.recent = this.recent.map(swap);
    this.moves.emit(swap);
    if (!this.vault.adoptMapped?.(swap, epoch)) await this.vault.refreshFiles();
    this.emit("tabs");
    this.shownKey = "";
    this.settle();
    void this.vault.refreshLinks();
  }

  /** Files were deleted: tabs showing them go empty, and they leave every history. */
  async forget(under: (path: string) => boolean, epoch?: number) {
    this.recent = this.recent.filter((p) => !under(p));
    const gone = (file?: string | null) => !!file && under(file);
    this.closed = this.closed.filter(({ saved }) => !gone(saved.path) && !gone(saved.file));
    for (const { saved } of this.closed) {
      saved.back = saved.back.filter((e) => !gone(entryFile(e)));
      saved.forward = saved.forward.filter((e) => !gone(entryFile(e)));
    }
    for (const tab of this.layout.tabs()) tabForgets(tab, under);
    this.forgets.emit(under);
    if (!this.vault.dropPaths?.(under, epoch)) await this.vault.refreshFiles();
    this.presentAll();
    this.settle();
    void this.vault.refreshLinks();
  }

  /** These tabs now show another note, from its top. */
  reopen(tabs: Tab[], path: string) {
    for (const tab of tabs) {
      tab.path = path;
      tab.memory = null;
    }
    this.presentAll();
    this.settle();
  }

  /**
   * Save a note now (Obsidian's "Save current file"), if it has changes waiting.
   * False when that write failed and the note is still dirty.
   */
  async saveNow(path = this.active.path): Promise<boolean> {
    if (!path) return true;
    return this.editors.flush((p) => p === path);
  }
}
