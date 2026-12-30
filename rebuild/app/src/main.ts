// First: the close's input guard must be the first listener on window (S1208 RA review r8).
import "./inputGuard";
import { installHitchMeter } from "./shell/hitchMeter";
import "./styles/theme.css";
import "./styles/base.css";
import "./styles/sidedock.css";
import "./styles/fileTree.css";
import "./styles/sideViews.css";
import "./styles/panes.css";
import "./styles/tabs.css";
import "./styles/noteView.css";
import "./styles/menu.css";
import "./styles/prompt.css";
import "./styles/editor.css";
import "./styles/blocks.css";
import "./styles/properties.css";
import "./styles/motion.css";
import "./styles/settings.css";
import "./styles/graph.css";
import "./styles/canvas.css";
import "./styles/bases.css";
import "./styles/drawing.css";
import "./styles/fileRecovery.css";
import { isTauri } from "./api";
import { type AppParts, registerAppCommands } from "./appCommands";
import { Bookmarks } from "./bookmarks";
import { commands, fromStored } from "./commands";
import { setEditorConfig } from "./editor/config";
import { countsField, selectionCounts } from "./editor/counts";
import { frontmatterField } from "./editor/frontmatter";
import { openDailyNote } from "./editorHost";
import { closeNews, noteWindowCloser, onCloseNews, readNoteWindow, reopenNoteWindows, saveNoteWindow } from "./noteWindows";
import { filesChanged } from "./editor/livePreview";
import { refreshEmbeddedQueries } from "./editor/queryBlock";
import { docNeedsFileRefresh } from "./listPatch";
import { leaveDate, refreshPropertyTypes } from "./editor/properties";
import { fileSettings, followBoardMove, followOutside, holdOutside, keepCanvasCopy, keepConflictCopy, newNote, NO_VAULT } from "./fileOps";
import { bindCloseFlush, failedSaves, flushForClose, flushOpenSaves, freezeForClose, pendingWork, QUIT_FLUSH_MS, requestClose, stillRunning, workPending } from "./quitFlush";
import { discardCanvases, holdCanvases, releaseCanvases, retargetCanvases, saveCanvases, snapshotCanvases } from "./canvas/pending";
import { discardDrawings, holdDrawings, releaseDrawings, retargetDrawings, saveDrawings, snapshotDrawings } from "./drawing/pending";
import { surfaceEdits } from "./surfaceSaves";
import { installPathBarrier } from "./pathBarrier";
import { installVaultSwitch, savesPending } from "./vaultSwitch";
import { onPageRegainsDisk, pageOwnsDisk, setBackendRoot, setPageVault, sourceVault } from "./vaultRoot";
import { discardHandoff, keepSettingsInMemory, replayHandoff, retargetHandoff, setBoardCopier, setConfigCapture, setConflictCopier, setDirtyCapture } from "./vaultWrite";
import { boardSnapshots, peerBoardLinks, linkCancelLines, linkFailureLines, linkUpdateBlocked, updateLinks } from "./links/update";
import { noteBacklinks, VaultMoved } from "./links/backlinks";
import { applyAppearance, applyPageSettings } from "./settings/appearance";
import { listenToPdfFrames } from "./pdfPlace";
import { existingDailyNote } from "./settings/dateFormat";
import { excluder } from "./settings/exclude";
import { importForeignSettings } from "./settings/importSettings";
import { bindSettings, isSettingsOpen, openSettings } from "./settings/gate";
import type { PluginId } from "./settings/schema";
import { type SettingsFile, settings } from "./settings/store";
import { preloadKinds, warmHeavyViews } from "./viewLoad";
import { isRecoveryOpen } from "./fileRecovery/modal";
import { confirmDialog, isConfirmOpen } from "./shell/confirm";
import { askFirstVault } from "./shell/folderPrompt";
import { installTooltips, h, iconButton } from "./shell/dom";
import { icon, type IconName } from "./shell/icons";
import { installHoverPreviews } from "./shell/hoverPreview";
import { installOutsideDrops } from "./editor/outsideFiles";
import { type MenuItems, showMenu } from "./shell/menu";
import { createMenus } from "./shell/menus";
import { createTabLinks } from "./shell/tabLinks";
import { openMergePrompt } from "./shell/mergePrompt";
import { openMovePrompt } from "./shell/movePrompt";
import { createPanes } from "./shell/pane";
import { propertyIndex } from "./shell/propertyIndex";
import { warmUpPromptGlyphs } from "./shell/prompt";
import { loadLayout, loadWorkspace, saveLayout, saveWorkspace } from "./shell/prefs";
import { pathQuery } from "./shell/searchQuery";
import { createRightSidebar } from "./shell/rightSidebar";
import { rememberVault } from "./shell/recentVaults";
import { createSidebar } from "./shell/sidebar";
import { saveBarrier } from "./shell/vaultSwitcher";
import { notice } from "./shell/notice";
import { createSidedocks } from "./shell/sidedock";
import { fileName, isNoteFile, noteName, parentDir, trimSlashes } from "./paths";
import { tabTitle } from "./tabs";
import { readStored, store } from "./storage";
import type { NoteVersion } from "./noteEditors";
import { Workspace } from "./workspace";

const ws = new Workspace();
setDirtyCapture(() => [...ws.editors.snapshot(), ...snapshotCanvases(), ...snapshotDrawings()]);
setConfigCapture(() => settings.pendingText());
setBoardCopier((path, text) => keepCanvasCopy(ws, path, text));
// A queued save or a link update that met a newer version on disk with the same lines changed:
// the other version is kept as a copy the explorer shows, and the user is told where.
setConflictCopier(async (path, text) => {
  const copy = await keepConflictCopy(ws, path, text);
  notice([
    `${fileName(path)} changed on disk before Grove's save reached it, and both changed the same lines.`,
    `Grove's lines were kept. The version from disk is in ${fileName(copy)}.`,
  ], 12000);
  return copy;
});
installHoverPreviews(ws);
void installOutsideDrops().catch((err) => console.warn("Could not listen for dropped files", err));
const bookmarks = new Bookmarks(ws);
ws.propertyHost = propertyIndex(ws).host;

// Commands first: the views show their hotkeys. The views are filled into
// `parts` below; commands only read them when they run.
const parts = {
  ws,
  bookmarks,
  openSettings: (section?: string) => openSettings(section),
  toggleBacklinksInDocument: () => ws.toggleBacklinks(),
  editorMenuAtCaret: () => {
    const view = ws.view;
    const head = view.state.selection.main.head;
    const at = view.coordsAtPos(head);
    if (at) showMenu(menus.editor(view, head), { x: at.left, y: at.bottom }, { keyboard: true });
  },
} as AppParts;
registerAppCommands(parts);
commands.hold();
installHitchMeter();
// Modals (settings, confirmations) have the keyboard too: hotkeys wait.
const suspended = commands.suspended;
commands.suspended = () => suspended() || isSettingsOpen() || isConfirmOpen() || isRecoveryOpen();
commands.pluginEnabled = (plugin) => settings.get("core-plugins.json")[plugin as PluginId] ?? true;
if (import.meta.env.DEV) Object.assign(window, { ws, grove: commands, settings }); // for poking at from devtools

const tabLinks = createTabLinks(ws);
const menus = createMenus({
  ws,
  bookmarks,
  renameInTree: (path) => {
    docks.setCollapsed("left", false);
    sidebar.renameInTree(path);
  },
  renameActive: () => panes.focusTitle(true),
  newNoteIn: (folder) =>
    void newNote(ws, folder)
      .then(() => panes.focusTitle(true))
      .catch((err) => console.warn("Could not create a note", err)),
  newFolderIn: (folder) => {
    docks.setCollapsed("left", false);
    sidebar.newFolderIn(folder);
  },
  moveFile: (path) => openMovePrompt(ws, path),
  mergeFile: (path) => openMergePrompt(ws, path),
  linkTab: (tab) => tabLinks.start(tab),
  searchInFolder: (folder) => searchVault(pathQuery(folder)),
  revealInTree: (path) => {
    sidebar.select("files");
    docks.setCollapsed("left", false);
    sidebar.reveal(path);
  },
});
ws.editorMenu = (view, at, pos, keyboard, image) => showMenu(image ? menus.image(view, image) : menus.editor(view, pos), at, { keyboard });

const searchVault = (query: string) => {
  // Read before the dock opens, so opening it doesn't read the last query; focused once it is open.
  sidebar.searchFor(query);
  docks.setCollapsed("left", false);
  sidebar.select("search");
};
const panes = createPanes(ws, () => menus, { searchTag: (tag) => searchVault(`tag:${tag}`) });
const sidebar = createSidebar(ws, bookmarks, () => menus, () => !docks.isCollapsed("left"));
const rightSidebar = createRightSidebar(
  ws,
  () => !docks.isCollapsed("right"),
  searchVault,
  (path, at) => showMenu(isNoteFile(path) ? menus.graphNode(path) : menus.link(path, true), at),
  () => menus,
);

// ----- ribbon -----

// Obsidian's ribbon: its actions are commands, and right-clicking it lists
// them with a check to show or hide each one. These are Obsidian's, in its
// order and with its glyphs, where Grove has the feature. A core plugin that
// is off takes its button away too (Bases and Canvas have no switch here).
const RIBBON: { id: string; label: string; icon: IconName; plugin?: PluginId }[] = [
  { id: "switcher:open", label: "Open quick switcher", icon: "file-search", plugin: "switcher" },
  { id: "graph:open", label: "Open graph view", icon: "git-fork", plugin: "graph" },
  { id: "canvas:new-file", label: "Create new canvas", icon: "layout-dashboard" },
  { id: "bases:new-file", label: "Create new base", icon: "table" },
  { id: "daily-notes", label: "Open today's daily note", icon: "calendar", plugin: "daily-notes" },
  { id: "templates:insert-template", label: "Insert template", icon: "files", plugin: "templates" },
  { id: "command-palette:open", label: "Open command palette", icon: "terminal", plugin: "command-palette" },
  // Not Obsidian's own: a plugin's button (the Excalidraw plugin's here) comes after the core ones.
  { id: "drawing:new-file", label: "Create new drawing", icon: "pencil" },
];
const RIBBON_HIDDEN = "grove.ribbon.hidden";
const savedHidden = readStored(RIBBON_HIDDEN, []);
const ribbonHidden = new Set<string>(Array.isArray(savedHidden) ? savedHidden.map(String) : []);
const ribbonActions = RIBBON.map((a) => iconButton(icon(a.icon), a.label, () => commands.run(a.id), "side-dock-ribbon-action"));
const ribbonPluginOn = (a: (typeof RIBBON)[number]) => !a.plugin || commands.pluginEnabled(a.plugin);
function renderRibbon() {
  RIBBON.forEach((a, i) => (ribbonActions[i].hidden = ribbonHidden.has(a.id) || !ribbonPluginOn(a)));
}
function setRibbonShown(id: string, shown: boolean) {
  if (shown) ribbonHidden.delete(id);
  else ribbonHidden.add(id);
  renderRibbon();
  store(RIBBON_HIDDEN, [...ribbonHidden]);
}
function ribbonMenu(e: MouseEvent) {
  e.preventDefault();
  const items: MenuItems = RIBBON.filter(ribbonPluginOn).map((a) => ({
    title: a.label,
    icon: a.icon,
    checked: !ribbonHidden.has(a.id),
    action: () => setRibbonShown(a.id, ribbonHidden.has(a.id)),
  }));
  showMenu(items, { x: e.clientX, y: e.clientY });
}
// Settings: Obsidian's gear sits at the right of the vault footer under the
// left sidebar; while that sidebar is closed, at the foot of the ribbon.
const settingsButton = () => iconButton(icon("settings"), "Settings", () => commands.run("app:open-settings"), "side-dock-settings-button");
const ribbon = h(
  "div",
  { class: "workspace-ribbon mod-left", oncontextmenu: ribbonMenu },
  iconButton(icon("panel-left"), "Toggle left sidebar", () => commands.run("app:toggle-left-sidebar"), "sidebar-toggle-button"),
  h("div", { class: "side-dock-actions" }, ...ribbonActions),
  h("div", { class: "side-dock-settings" }, settingsButton()),
);
sidebar.footer.querySelector(".workspace-drawer-vault-actions")!.append(settingsButton());

installTooltips();

// ----- status bar: backlinks, word and character counts for the open note -----

// Clicking the backlink count opens the Backlinks view, like Obsidian.
// Text only: Obsidian's status bar does not put an icon on this count.
const backlinkCount = h("span");
const backlinks = h(
  "div",
  { class: "status-bar-item mod-clickable", "aria-label": "Show backlinks", onclick: () => commands.run("backlink:open") },
  backlinkCount,
);
// "N properties": the open note's, as in Obsidian (not shown without
// frontmatter); a click shows them in the File properties view.
const propertyCount = h("div", { class: "status-bar-item mod-clickable", onclick: () => commands.run("properties:open-local") });
propertyCount.hidden = true;
// Words and characters share one item, as Obsidian's word-count plugin draws
// them (two segments inside the one status-bar item).
const words = h("span", { class: "status-bar-item-segment" });
const chars = h("span", { class: "status-bar-item-segment" });
const wordCount = h("div", { class: "status-bar-item plugin-word-count" }, words, chars);
// The editing mode (Settings → Editor → Show editing mode in status bar).
// The installed Obsidian editor-status menu lists Reading, then Source mode,
// then Live Preview, so Reading stays.
const MODES: { mode: "reading" | "source" | "live"; title: string; icon: IconName }[] = [
  { mode: "reading", title: "Reading", icon: "book-open" },
  { mode: "source", title: "Source mode", icon: "code-xml" },
  { mode: "live", title: "Live Preview", icon: "pen-line" },
];
const editorStatus = h("div", { class: "status-bar-item mod-clickable plugin-editor-status" });
editorStatus.addEventListener("click", () => {
  const tab = ws.active;
  showMenu(
    MODES.map((m) => ({ title: m.title, icon: m.icon, checked: tab.mode === m.mode, action: () => ws.setMode(m.mode, tab) })),
    editorStatus,
  );
});
let shownMode = "";
function renderEditorStatus() {
  const mode = ws.active.path ? ws.active.mode : "";
  editorStatus.hidden = !mode || !commands.pluginEnabled("editor-status");
  if (mode === shownMode || !mode) return;
  shownMode = mode;
  const m = MODES.find((x) => x.mode === mode)!;
  editorStatus.replaceChildren(icon(m.icon, 14));
  editorStatus.setAttribute("aria-label", m.title);
}
// Backlinks, then properties (hidden when the note has none), then the
// editing-mode icon, then words and characters together. No sync item.
const statusBar = h("div", { class: "status-bar" }, backlinks, propertyCount, editorStatus, wordCount);
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/** Whether the counts shown are the selection's. */
let countedSelection = false;
function renderCounts() {
  const path = ws.active.path;
  // A tab whose note is still loading shows no counts until it is on screen.
  const counts = path ? ws.view.state.field(countsField, false) : undefined;
  if (!counts) {
    statusBar.hidden = !path || [backlinks, propertyCount, editorStatus, wordCount].every((el) => el.hidden);
    return;
  }
  const selection = selectionCounts(ws.view.state);
  countedSelection = !!selection;
  const { words: w, chars: c } = selection ?? counts;
  words.textContent = plural(w, "word");
  chars.textContent = plural(c, "character");
  const props = ws.view.state.field(frontmatterField, false)?.props?.length ?? 0;
  propertyCount.hidden = !props || !commands.pluginEnabled("properties");
  propertyCount.textContent = `${props.toLocaleString()} ${props === 1 ? "property" : "properties"}`;
  statusBar.hidden = !path || [backlinks, propertyCount, editorStatus, wordCount].every((el) => el.hidden);
}
// Once a frame: a drag over a long note sets the selection many times.
let countingSelection = 0;
ws.onSelection((view) => {
  if (view !== ws.view || countingSelection) return;
  const selected = view.state.selection.ranges.some((r) => !r.empty);
  // Plain typing and caret moves change nothing here ("doc" has the note's counts).
  if (!selected && !countedSelection) return;
  countingSelection = requestAnimationFrame(() => {
    countingSelection = 0;
    renderCounts();
  });
});
let backlinkRequest = 0;
let countAgain = 0;
// A switch that rolls back leaves the page on this vault: read the count again.
onPageRegainsDisk(() => void renderBacklinks());
async function renderBacklinks() {
  const mine = ++backlinkRequest;
  const path = ws.active.path;
  if (!path) return;
  const mentions = await noteBacklinks(ws)(path).catch((err) => {
    // A vault switch is under way: keep the count. A rollback asks again (below);
    // if the page already owns its vault again, ask again now.
    if (err instanceof VaultMoved) {
      if (pageOwnsDisk()) countAgain ||= window.setTimeout(() => { countAgain = 0; void renderBacklinks(); }, 0);
      return null;
    }
    console.warn("Could not read backlink count", err);
    return [];
  });
  if (mentions && mine === backlinkRequest && ws.active.path === path) backlinkCount.textContent = plural(mentions.length, "backlink");
}
ws.on((change) => {
  // Links to notes that were just created (or deleted) are drawn again.
  // A pane whose text cannot name the path keeps the decorations it has.
  if (change === "files") {
    const tokens = ws.vault.fileTouch();
    for (const g of ws.groups()) {
      const text = g.active.path ? ws.editors.doc(g.active.path)?.toString() : undefined;
      if (text !== undefined && !docNeedsFileRefresh(text, tokens)) continue;
      ws.editors.viewOf(g).dispatch({ effects: filesChanged.of(null) });
    }
  }
  if (change === "doc" || change === "tabs" || change === "show") renderCounts();
  if (change === "links" || change === "tabs" || change === "show") renderBacklinks();
  if (change === "links" || change === "files") refreshEmbeddedQueries();
  if (change === "tabs" || change === "show" || change === "mode") renderEditorStatus();
});

// ----- layout -----

// A note's own window (Open in new window): just its tabs, and nothing it does is saved over the
// main window's layout. It has the sidebars too, closed until a command needs one: Search or a new
// folder with nowhere to type would leave the keyboard in the note (S1208 TJ).
const popoutNote = new URLSearchParams(location.search).get("note");
/** This window's name over a restart (noteWindows.ts). */
const windowId = new URLSearchParams(location.search).get("window");

// The right sidebar starts closed; the vault's saved layout is applied once it is open.
const app = h(
  "div",
  { class: "app-container is-right-sidebar-collapsed" },
  ribbon,
  sidebar.el,
  panes.el,
  rightSidebar.el,
  statusBar,
);
document.getElementById("app")!.replaceWith(app);
if (popoutNote) {
  app.classList.add("is-popout", "is-left-sidebar-collapsed");
  // The ribbon, with the button for the left sidebar, isn't shown here.
  sidebar.el.querySelector(".workspace-tab-header-container")!.append(
    iconButton(icon("panel-left"), "Close sidebar", () => docks.setCollapsed("left", true), "popout-sidebar-close"),
  );
}

const docks = createSidedocks(app, panes);
sidebar.el.append(docks.resizeHandle("left"));
rightSidebar.el.append(docks.resizeHandle("right"));
Object.assign(parts, { panes, docks, left: sidebar, right: rightSidebar });

// ----- settings -----

bindSettings(() => ({
  ws,
  ribbon: { actions: RIBBON.filter(ribbonPluginOn), isShown: (id) => !ribbonHidden.has(id), setShown: setRibbonShown },
}), () => {
  if (ws.active.path) ws.view.focus();
});

const appSettings = () => settings.get("app.json");
ws.newTabMode = () => (appSettings().defaultViewMode === "preview" ? "reading" : appSettings().livePreview ? "live" : "source");
fileSettings.editingMode = () => (appSettings().livePreview ? "live" : "source");
ws.newTabBacklinks = () => commands.pluginEnabled("backlink") && settings.get("backlink.json").backlinkInDocument;
fileSettings.newNoteFolder = () => {
  const a = appSettings();
  if (a.newFileLocation === "current") return parentDir(ws.active.path ?? ws.active.viewFile ?? "");
  if (a.newFileLocation === "folder") return trimSlashes(a.newFileFolderPath);
  return "";
};
fileSettings.permanentDelete = () => appSettings().trashOption === "none";
ws.linkStyle = () => ({ format: appSettings().newLinkFormat, wikilinks: !appSettings().useMarkdownLinks });
fileSettings.confirmDelete = async (path) => {
  if (!appSettings().promptDelete) return true;
  const folder = ws.vault.isFolder(path);
  const name = fileName(path);
  const where = fileSettings.permanentDelete() ? "It will be permanently deleted." : "It will be moved to the vault's .trash folder.";
  const r = await confirmDialog({
    title: folder ? "Delete folder" : "Delete file",
    message: h(
      "div",
      null,
      h("p", null, `Are you sure you want to delete “${name}”${folder ? " and everything in it" : ""}?`),
      h("p", null, where),
    ),
    confirm: "Delete",
    warning: true,
    dontAskAgain: true,
  });
  if (r.dontAskAgain) settings.set("app.json", "promptDelete", false);
  return r.ok;
};
fileSettings.confirmMerge = async (from, into) => {
  if (!settings.get("note-composer.json").askBeforeMerging) return true;
  const r = await confirmDialog({
    title: "Merge file",
    message: `Merge “${noteName(from)}” into “${noteName(into)}”? Its text is added to the end of “${noteName(into)}”, and “${noteName(from)}” is deleted.`,
    confirm: "Merge",
    dontAskAgain: true,
  });
  if (r.dontAskAgain) settings.set("note-composer.json", "askBeforeMerging", false);
  return r.ok;
};
ws.vault.onDiskChange((kind, paths) => holdOutside(ws, kind, paths));
ws.vault.onOutside((batch, coming) => followOutside(ws, batch, coming));
fileSettings.renamed = (from, to, before, sources, copies) => {
  const ask = appSettings().alwaysUpdateLinks
    ? null
    : async (links: number, notes: number) => {
        const r = await confirmDialog({
          title: "Update links?",
          message: `Update ${links} ${links === 1 ? "link" : "links"} in ${notes} ${notes === 1 ? "file" : "files"} to point at the new name?`,
          confirm: "Update",
          cancel: "Don't update",
          dontAskAgain: true,
          // While a vault switch has this window sealed, "Update" is refused and the question
          // stays open, with the reason in a notice (S1208 RA review r12).
          accept: () => {
            const blocked = linkUpdateBlocked();
            if (blocked) notice([blocked], 8000);
            return !blocked;
          },
        });
        if (r.dontAskAgain) settings.set("app.json", "alwaysUpdateLinks", true);
        return r.ok;
      };
  // A note the accepted update could not change is named in a notice, not only in the console.
  const failed = (paths: string[]) => notice(linkFailureLines(from, to, paths), 12000);
  const cancelled = () => notice(linkCancelLines(from, to), 12000);
  void updateLinks(ws, from, to, before, sources, ws.linkStyle(), ask, failed, cancelled, copies).catch((err) => {
    console.warn("Could not update links", err);
    notice([`Grove could not update the links to “${noteName(to)}”.`, "Some links may still use the old name."], 12000);
  });
};

/** A core plugin turned on or off: its views, ribbon buttons, status bar items and hints follow. */
function applyPlugins() {
  const on = (id: PluginId) => commands.pluginEnabled(id);
  renderRibbon();
  let anyRight = false;
  for (const [view, plugin] of [["backlinks", "backlink"], ["outgoing", "outgoing-link"], ["tags", "tag-pane"], ["properties", "properties"], ["outline", "outline"], ["fileprops", "properties"], ["calendar", "daily-notes"], ["localgraph", "graph"]] as const) {
    anyRight = rightSidebar.setEnabled(view, on(plugin));
  }
  // Graph view off: its tabs close, as Obsidian closes the plugin's views.
  if (!on("graph")) {
    const graphTabs = ws.layout.tabs().filter((t) => t.type);
    if (graphTabs.length) ws.closeTabs(graphTabs);
  }
  if (!anyRight) docks.setCollapsed("right", true);
  app.classList.toggle("is-right-sidebar-empty", !anyRight);
  sidebar.setBookmarksEnabled(on("bookmarks"));
  backlinks.hidden = !on("backlink");
  wordCount.hidden = !on("word-count");
  renderEditorStatus();
  panes.setBacklinksAllowed(on("backlink"));
  renderCounts();
  commands.changed();
}

let shownMetrics = "";

/** Apply one settings file (or all of them, after loading): each change lands in this frame. */
function applySettings(file: SettingsFile | null) {
  const all = file === null;
  if (all || file === "appearance.json") {
    const a = settings.get("appearance.json");
    applyAppearance(a);
    // Text size and fonts change line heights, which CodeMirror re-measures
    // when asked; a colour change (the scheme, the accent) needs nothing.
    const metrics = [a.baseFontSize, a.textFontFamily, a.interfaceFontFamily, a.monospaceFontFamily].join("|");
    if (metrics !== shownMetrics) {
      shownMetrics = metrics;
      for (const g of ws.groups()) ws.editors.viewOf(g).requestMeasure();
    }
  }
  if (all || file === "app.json") {
    const a = appSettings();
    applyPageSettings(a);
    if (setEditorConfig(a)) ws.editors.reconfigure();
    const test = excluder(a.userIgnoreFilters);
    if (ws.vault.isExcluded !== test) ws.vault.isExcluded = test;
  }
  if (all || file === "hotkeys.json") {
    commands.setCustomHotkeys(Object.fromEntries(Object.entries(settings.hotkeys).map(([id, list]) => [id, list.map(fromStored)])));
  }
  if (all || file === "core-plugins.json") applyPlugins();
  if (all || file === "types.json") refreshPropertyTypes(ws.groups().map((g) => ws.editors.viewOf(g)));
}
settings.on((file) => applySettings(file));
applySettings(null);

function rememberLayout() {
  if (!ws.vault.path || popoutNote || !restored) return;
  saveLayout(ws.vault.path, {
    leftOpen: !docks.isCollapsed("left"),
    leftView: sidebar.view,
    search: sidebar.query,
    rightOpen: !docks.isCollapsed("right"),
    leftWidth: docks.width("left"),
    rightWidth: docks.width("right"),
    rightView: rightSidebar.view,
    fileSort: sidebar.sortOrder,
  });
}
docks.onChange((side) => {
  if (side === "right") rightSidebar.sync();
  else sidebar.sync();
  rememberLayout();
});
rightSidebar.onSelect(rememberLayout);
sidebar.onSortChange(rememberLayout);
sidebar.onChange(rememberLayout);

// Frameless window: the controls float over the top-right corner, above
// whichever header is rightmost (the tab strip, or the open right sidebar).
if (isTauri) void addWindowControls();
async function addWindowControls() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  app.classList.add("is-frameless");
  app.append(
    h(
      "div",
      { class: "titlebar-buttons" },
      iconButton(icon("minus"), "Minimize", () => void win.minimize(), "titlebar-button"),
      iconButton(icon("square"), "Maximize", () => void win.toggleMaximize(), "titlebar-button mod-maximize"),
      // close() runs the close-requested handler, which flushes, retries, and enforces the deadline.
      iconButton(icon("x"), "Close", () => requestClose(win), "titlebar-button mod-close"),
    ),
  );
  // The headers under the buttons leave exactly their width free (it varies
  // with the platform's fonts: 98px in WebKitGTK, where 92 was assumed).
  const buttons = app.querySelector<HTMLElement>(".titlebar-buttons")!;
  requestAnimationFrame(() => app.style.setProperty("--titlebar-buttons-width", `${Math.ceil(buttons.getBoundingClientRect().width)}px`));
}

// Hotkeys go through the command registry. Capture phase, so a command's
// hotkey wins over the editor's own binding for the same keys (Ctrl+I is
// italics, as in Obsidian, not CodeMirror's select-parent). Plain typing
// returns at the first check inside.
window.addEventListener("keydown", (e) => commands.handleKeydown(e), true);
listenToPdfFrames();
// No browser context menu anywhere in the app chrome; text fields keep theirs.
document.addEventListener("contextmenu", (e) => {
  const target = e.target as HTMLElement;
  if (!e.defaultPrevented && !target.closest("input, textarea")) e.preventDefault();
});
// The panes (split tree, sizes, tabs, active pane) are saved per vault a
// moment after they change, and when the window closes.
let workspaceTimer = 0;
let restored = false;
const rememberWorkspace = () => {
  clearTimeout(workspaceTimer);
  if (!restored || !ws.vault.path) return;
  if (popoutNote) rememberNoteWindow(windowClosed);
  else saveWorkspace(ws.vault.path, ws.saveLayout());
};
/** A note's own window, for the next start; `closed` when it goes for good (unless a tab changes after all). */
let windowClosed = false;
const rememberNoteWindow = (closed = false) => {
  clearTimeout(workspaceTimer);
  windowClosed = closed;
  if (windowId && restored) saveNoteWindow(windowId, { vault: ws.vault.path, note: ws.active.path ?? popoutNote!, layout: ws.saveLayout(), closed });
};
const getThisWindow = async () => (await import("@tauri-apps/api/window")).getCurrentWindow();
const tauriWindow = isTauri ? getThisWindow() : null;

/** "Note - vault - Grove", for the browser tab and the Tauri window. */
function syncTitle() {
  const title = [tabTitle(ws.active), ws.vault.name, "Grove"].filter(Boolean).join(" - ");
  document.title = title;
  void tauriWindow?.then((win) => win.setTitle(title));
}

ws.on((change) => {
  if (change === "show" || change === "tabs") syncTitle();
  if (!restored || (change !== "tabs" && change !== "layout" && change !== "mode")) return;
  clearTimeout(workspaceTimer);
  windowClosed = false;
  workspaceTimer = window.setTimeout(rememberWorkspace, 500);
});
// A close that ends with saves still failing (a file system Grove cannot write safely, a name
// too long for its safe save) first keeps them in the durable handoff record for the next open
// (local main 0163ba8). It asks before discarding only when that could not keep them, or when
// accepted work (a rename's link updates) is still running; the window stays open otherwise.
async function confirmCloseUnsaved(): Promise<boolean> {
  const notes = [...ws.editors.unsavedPaths().map(fileName), ...failedSaves()];
  const work = pendingWork();
  const what = notes.length ? notes.join(", ") : work.length ? "" : "some changes";
  // Accepted work still running, each kind with its consequence (quitFlush.ts).
  const still = stillRunning();
  const { ok } = await confirmDialog({
    title: "Close without saving?",
    message: `${still}${what ? `Grove could not save ${what}, or keep it to save the next time this vault opens. ` : ""}If you close now, those changes are lost. Keep Grove open to copy the text somewhere safe, or to try again.`,
    confirm: "Close without saving",
    cancel: "Keep open",
    warning: true,
  });
  return ok;
}
// Compositor close, Alt+F4, and Grove's own close button all emit close-requested.
// The handler prevents the immediate destroy, writes everything still waiting, then destroys.
if (isTauri) {
  void (async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      // This branch's close (S1208 RA): one deadline, the workspace remembered, the edit gate shut
      // before the last check (it stops the user's ordinary edits), accepted work (a rename, its
      // link updates) waited for. Main's durable keep (0163ba8) is bindCloseFlush's default: what
      // is still unsaved then goes in the handoff record for the next open. It is not tried while
      // accepted work runs, and refuses while a replay is still in flight (review r14), since the
      // record cannot account for those; confirmCloseUnsaved is asked then, or when it fails.
      // The main window takes the notes' own windows with it, first: alone, they had no way back to
      // the vault, and Grove went on running (S1208 TJ).
      // A date typed in a property and not yet left is written (or dropped, if unfinished) before the
      // editors flush: destroying the window sends no blur and no beforeunload (S1208 RY review r22).
      const win = getCurrentWindow();
      const others = noteWindowCloser(async () => (await import("@tauri-apps/api/window")).getAllWindows(), () => ws.vault.path);
      if (!popoutNote) onCloseNews(others.heard);
      const tell = popoutNote ? closeNews() : null;
      let destroyed = false;
      const closing: Parameters<typeof bindCloseFlush>[0] = {
        // Only here is a note's own window sure to go: until now the user could keep it open.
        async destroy() {
          if (popoutNote) rememberNoteWindow(true);
          await win.destroy();
          destroyed = true;
        },
        onCloseRequested: (handler) => win.onCloseRequested(async (event) => {
          event.preventDefault();
          tell?.({ label: win.label, state: "closing" });
          if (!popoutNote && !(await others.close())) return;
          try {
            await handler(event);
          } finally {
            if (!destroyed) {
              if (popoutNote) rememberNoteWindow();
              else await others.undo();
              tell?.({ label: win.label, state: "stayed" });
            }
          }
        }),
      };
      await bindCloseFlush(closing, () => flushForClose(() => (leaveDate(), ws.editors.flush())), QUIT_FLUSH_MS, rememberWorkspace, confirmCloseUnsaved, () => savesPending(ws.editors) || workPending(), freezeForClose);
    } catch (err) {
      console.error("Could not keep saves on close", err);
    }
  })();
  // Pop-outs share the backend vault. A switch in either window waits for both.
  void installVaultSwitch({
    ...saveBarrier(ws),
    // A note's own window belongs to the vault it was opened in: it goes, and is there again when that vault is.
    reload() {
      if (!popoutNote) return location.reload();
      rememberNoteWindow();
      void getThisWindow().then((win) => win.destroy());
    },
  }).catch((err) => console.error("Could not coordinate vault switches", err));
  void installPathBarrier({
    surfaces: () => boardSnapshots(ws),
    watchSurfaces: surfaceEdits.on,
    links: request => peerBoardLinks(ws, request),
    hold(under) {
      ws.editors.hold(under);
      holdCanvases(under);
      holdDrawings(under);
    },
    release(under) {
      ws.editors.release(under);
      releaseCanvases(under);
      releaseDrawings(under);
    },
    async flush(under) {
      const [notes, canvases, drawings] = await Promise.all([
        ws.editors.flush(under),
        saveCanvases(under),
        saveDrawings(under),
      ]);
      return notes !== false && canvases !== false && drawings !== false;
    },
    retarget(under, swap) {
      ws.editors.move(under, swap);
      retargetCanvases(under, swap);
      retargetDrawings(under, swap);
      retargetHandoff(sourceVault(), under, swap);
    },
    discard(under) {
      ws.editors.forget(under);
      discardCanvases(under);
      discardDrawings(under);
      discardHandoff(sourceVault(), under);
    },
    epoch: () => ws.vault.fileEpoch(),
    async moved(from, to, swap, epoch) {
      followBoardMove(from, to);
      await ws.followMove(swap, epoch);
    },
    async removed(under, epoch) {
      await ws.forget(under, epoch);
    },
  }).catch((err) => console.error("Could not coordinate renames", err));
}
window.addEventListener("beforeunload", () => {
  rememberWorkspace();
  // A date typed in a property and not yet left is written first, so the flush takes it.
  leaveDate();
  void flushOpenSaves(() => ws.editors.flush());
});
// What was just typed is saved as the window loses the keyboard, not a second later: the same note in another of
// Grove's windows has it before typing goes on there (S1208 TJ), and so has another program.
// The save can take its time, though, so the other windows are told of the text itself first.
const noteChannel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("grove-notes");
let otherWindows = false;
if (noteChannel) {
  noteChannel.onmessage = ({ data }: MessageEvent<"hello" | "here" | (NoteVersion & { vault: string })>) => {
    otherWindows = true;
    if (data === "hello") noteChannel.postMessage("here");
    else if (data !== "here" && data.vault === ws.vault.path) ws.editors.hear(data);
  };
  noteChannel.postMessage("hello");
  ws.editors.tell = (version) => {
    if (otherWindows) noteChannel.postMessage({ ...version, vault: ws.vault.path });
    return otherWindows;
  };
}
window.addEventListener("blur", () => {
  ws.editors.shareUnsaved();
  if (savesPending(ws.editors)) void flushOpenSaves(() => ws.editors.flush());
});

try {
  await ws.vault.open(!!popoutNote, askFirstVault);
  if (ws.vault.path) {
    setBackendRoot(ws.vault.path);
    setPageVault(ws.vault.path);
    rememberVault({ path: ws.vault.path, name: ws.vault.name });
  } else if (isTauri) {
    // Every "new note" would fail without a word (S1208 TE).
    sidebar.showNoVault();
    fileSettings.noVault = () => notice(["No vault is open, so there is nowhere to put a new file.", "Open or create a vault from “Open a vault” at the bottom of the sidebar."]);
    // Said there, so it is not an error nobody handled.
    window.addEventListener("unhandledrejection", (e) => { if (e.reason === NO_VAULT) e.preventDefault(); });
    // No vault (the first launch was dismissed): settings live in this window's memory only.
    keepSettingsInMemory(() => notice(["No vault is open, so this setting applies to this window only and is not saved. Settings are kept in a vault: open or create one from the vault menu at the bottom of the sidebar."]));
  }
  await replayHandoff();
  // The vault's own settings (its .grove folder) before the first note shows.
  settings.shareWithWindows();
  await settings.load();
  // A vault Grove hasn't set up yet takes Cinder's folders (once, in the main window); an Obsidian vault is read live.
  if (!popoutNote) await importForeignSettings();
  bookmarks.load();
  if (popoutNote) {
    const layout = loadLayout(ws.vault.path);
    if (layout.leftWidth !== null) docks.setWidth("left", layout.leftWidth);
    docks.setWidth("right", layout.rightWidth);
    sidebar.setSortOrder(layout.fileSort);
    const saved = windowId ? readNoteWindow(windowId) : null;
    if (saved?.vault !== ws.vault.path || !(await ws.restoreLayout(saved.layout))) await ws.open(popoutNote);
    // Closing its last tab closes the window, as in Obsidian.
    if (isTauri) ws.emptied = () => void getThisWindow().then(requestClose);
    restored = true;
    rememberNoteWindow();
  } else {
    await restoreLayout();
    await openDailyOnStartup();
  }
} finally {
  // Also when something above failed: the window is not left without commands.
  commands.start();
}
syncTitle();
if (isTauri && !popoutNote && ws.vault.path) void reopenNoteWindows(ws.vault.path, (path) => !!ws.vault.entry(path));
warmHeavyViews();
warmUpPromptGlyphs();

/** Settings → Daily notes → Open daily note on startup: today's note, once per window, after the layout is back. */
async function openDailyOnStartup() {
  if (!commands.pluginEnabled("daily-notes") || !settings.get("daily-notes.json").autorun || !ws.vault.path) return;
  // Already in a tab (restored, or the vault was last closed on it): show that tab.
  // A padded name ("03" where the format writes "3") is still today's note.
  const today = new Date();
  const daily = settings.get("daily-notes.json");
  const path = existingDailyNote(ws.vault.notes.map((n) => n.path), today, daily)?.toLowerCase();
  const shown = path ? ws.groups().flatMap((g) => g.tabs).find((t) => !t.type && t.path?.toLowerCase() === path) : undefined;
  if (shown) ws.activate(shown);
  else await openDailyNote(ws, today).catch((err) => console.error("Could not open today's daily note", err));
}

async function restoreLayout() {
  const layout = loadLayout(ws.vault.path);
  if (layout.leftWidth !== null) docks.setWidth("left", layout.leftWidth);
  docks.setWidth("right", layout.rightWidth);
  if (layout.rightOpen && layout.rightView === "localgraph") await preloadKinds(["localgraph"]);
  rightSidebar.select(layout.rightView);
  docks.setCollapsed("right", !layout.rightOpen, false);
  sidebar.setSortOrder(layout.fileSort);
  // Before the view: a search in a closed sidebar is read when it is opened.
  docks.setCollapsed("left", !layout.leftOpen, false);
  sidebar.restore(layout.leftView, layout.search);
  // Nothing saved: Welcome.md if the vault has one, or else an empty tab, as Obsidian opens a vault
  // the first time (its first note in sorted order would be an arbitrary pick).
  if (!(await ws.restoreLayout(loadWorkspace(ws.vault.path)))) {
    const welcome = ws.resolve("Welcome");
    if (welcome) await ws.open(welcome);
  }
  restored = true;
  rememberLayout();
}
