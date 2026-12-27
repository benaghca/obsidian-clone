// Every command Grove has, registered once. Names, ids and default hotkeys
// follow Obsidian's own command list (read from Obsidian 1.14.4's registry):
// core actions are plain ("Toggle bold", "Split right"), the views and tools
// are "Group: Action" ("Backlinks: Show backlinks"). Where Obsidian has no
// default hotkey, neither does Grove (the sidebar toggles keep round 3's).

import { startCompletion } from "@codemirror/autocomplete";
import { addCursorAbove, addCursorBelow, deleteLine, moveLineDown, moveLineUp } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { api } from "./api";
import { writeVaultNote } from "./vaultWrite";
import type { Bookmarks } from "./bookmarks";
import { type Command, commands } from "./commands";
import { openFind } from "./editor/editor";
import { writeClipboard } from "./editor/clipboard";
import { foldAllAllowed, toggleFoldAt, unfoldEverything, unfoldForNow } from "./editor/fold";
import { openDailyNote } from "./editorHost";
import { newBase } from "./bases/new";
import { baseNotice } from "./bases/notice";
import { copyNote, createDrawing, deleteFile, newCanvas, newDrawing, newNote } from "./fileOps";
import { openFileRecovery } from "./fileRecovery/modal";
import { copyDrawingPng, exportDrawing } from "./drawing/export";
import { hasWaitingPdf, showWaitingPdfs } from "./editor/embeds";
import { headingsIn, targetOf } from "./editor/headings";
import { linkAt } from "./editor/linkAt";
import { insertMathBlock } from "./editor/mathHelp";
import { addLines, aliasEdit, frontmatterField } from "./editor/frontmatter";
import { mergeTemplate, newNoteTemplate } from "./editor/templateMerge";
import { cellInsertion, editTable, guardEffects, inDrawnTable, type TableOp, tableOps } from "./editor/tables";
import { openAlias, openNewProperty } from "./editor/properties";
import {
  BLOCKS,
  clearFormatting,
  HIGHLIGHT_COLORS,
  type HighlightColor,
  insertBlock,
  indentList,
  insertEmbed,
  insertFootnote,
  insertMarkdownLink,
  insertTag,
  insertText,
  insertWikilink,
  type LineKind,
  setLineKind,
  toggleCheckbox,
  toggleHighlight,
  toggleWrap,
} from "./editor/format";
import type { Edge } from "./layout";
import { openCommandPalette } from "./shell/commandPalette";
import type { IconName } from "./shell/icons";
import { isMenuOpen } from "./shell/menu";
import { openMergePrompt } from "./shell/mergePrompt";
import { openMovePrompt } from "./shell/movePrompt";
import { notice } from "./shell/notice";
import type { Panes } from "./shell/pane";
import { isPromptOpen } from "./shell/prompt";
import { openQuickSwitcher } from "./shell/quickSwitcher";
import { currentTheme } from "./settings/appearance";
import { adjacentDailyNote, dailyNoteList, fillTemplate, formatDate } from "./settings/dateFormat";
import { settings } from "./settings/store";
import { openTemplatePrompt } from "./shell/templatePrompt";
import type { RightSidebar, RightView } from "./shell/rightSidebar";
import type { LeftSidebar, LeftView } from "./shell/sidebar";
import type { Sidedocks } from "./shell/sidedock";
import { noteName, parentDir, systemPath, trimSlashes } from "./paths";
import { FILE_VIEWS, type OpenWhere } from "./tabs";
import type { Workspace } from "./workspace";

export interface AppParts {
  ws: Workspace;
  panes: Panes;
  docks: Sidedocks;
  left: LeftSidebar;
  right: RightSidebar;
  bookmarks: Bookmarks;
  /** Show the editor menu at the caret (as from the Menu key). */
  editorMenuAtCaret(): void;
  /** Open the settings modal (at a section). */
  openSettings(section?: string): void;
  /** Show or hide the backlinks under the active tab's note. */
  toggleBacklinksInDocument(): void;
}

const mod = (key: string, more: { shift?: boolean; alt?: boolean } = {}) => [{ mod: true, key, ...more }];

const templates = () => settings.get("templates.json");
const today = () => formatDate(new Date(), templates().dateFormat || "YYYY-MM-DD");
const nowTime = () => formatDate(new Date(), templates().timeFormat || "HH:mm");

/**
 * Register everything. Only `ws` and `bookmarks` must exist yet: the views
 * are read from `parts` when a command runs, so commands can be registered
 * before the views that show their hotkeys are built.
 */
export function registerAppCommands(parts: AppParts) {
  const { ws, bookmarks } = parts;
  const hasNote = () => !!ws.active.path;
  const file = () => ws.active.path ?? (FILE_VIEWS.has(ws.active.type) ? ws.active.viewFile : null);
  const drawing = () => (ws.active.type === "drawing" ? ws.active.viewFile ?? null : null);
  /** The active .base tab's view, which exports what it shows (bases/view.ts). */
  const baseView = () => ws.active.type === "base"
    ? parts.panes.el.querySelector<HTMLElement & { exportCsv?: () => Promise<unknown> }>(".workspace-tabs.mod-active .bases-view") ?? null
    : null;
  const hasFile = () => !!file();
  const note = () => ws.active.path!;

  // Focus is in some other text field (the inline title, a search box, a
  // field in the Properties block): editor hotkeys leave it alone.
  const typingElsewhere = (el: Element | null = document.activeElement) => {
    // An element gone from the page (a table cell's editor, closed as the palette took the keyboard) is not typing.
    if (!el || !el.isConnected || el === document.body || el === ws.view.contentDOM || (el.closest(".cm-table-cell") && ws.view.dom.contains(el))) return false;
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable;
  };
  const canEdit = (focus?: Element | null) => hasNote() && ws.active.mode !== "reading" && !typingElsewhere(focus);
  // An internal link at the caret, for the "link under cursor" commands.
  const linkUnderCursor = (focus?: Element | null) => {
    if (!hasNote() || typingElsewhere(focus)) return null;
    const link = linkAt(ws.view.state, ws.view.state.selection.main.head);
    return link?.kind === "internal" ? link : null;
  };

  // Opened first: nothing in a closed dock can take the keyboard, which Search does. A command that puts the
  // keyboard in the file list (a rename, a new folder) goes through here too.
  const showLeft = (view: LeftView) => {
    parts.docks.setCollapsed("left", false);
    parts.left.select(view);
  };
  const showRight = (view: RightView) => {
    parts.right.select(view);
    parts.docks.setCollapsed("right", false);
  };

  /**
   * "Create new drawing and embed it here": a drawing in the note's folder,
   * its embed at the caret on a line of its own, then the drawing opens to
   * the right, so the note stays in view.
   */
  async function newDrawingHere() {
    const view = ws.view, from = note();
    const path = await createDrawing(ws, parentDir(from));
    const embed = `!${ws.linkTo(path, from)}`;
    // The note went out of view while the file was made: the embed goes at its end instead.
    if (ws.active.path !== from || ws.view !== view) {
      const doc = ws.editors.doc(from);
      if (doc) ws.editors.change(from, { changes: { from: doc.length, insert: `${doc.length && doc.sliceString(doc.length - 1) !== "\n" ? "\n" : ""}${embed}\n` } });
      await ws.open(path, { where: "right" });
      return;
    }
    const { state } = view;
    const range = state.selection.main;
    const line = state.doc.lineAt(range.from), end = state.doc.lineAt(range.to);
    const before = range.from > line.from ? "\n" : "", after = range.to < end.to ? "\n" : "";
    view.dispatch({
      changes: { from: range.from, to: range.to, insert: before + embed + after },
      selection: { anchor: range.from + before.length + embed.length },
      scrollIntoView: true,
      userEvent: "input",
    });
    await ws.open(path, { where: "right" });
  }

  async function createNewNote(where?: OpenWhere) {
    // The folder from Settings → Files and links → Default location for new notes (Obsidian's newFileLocation).
    await newNote(ws, undefined, where);
    parts.panes.focusTitle(true);
  }

  // ----- daily notes (Settings → Daily notes: date format, folder, template) -----
  const daily = () => settings.get("daily-notes.json");
  // The daily notes in date order, kept until the notes or the folder and format change:
  // the previous/next commands' checks ask for them whenever the palette or a hotkey looks.
  let dailyKept: { notes: typeof ws.vault.notes; folder: string; format: string; list: { path: string; time: number }[] } | null = null;
  const dailyList = () => {
    const { folder, format } = daily();
    const notes = ws.vault.notes;
    if (dailyKept?.notes !== notes || dailyKept.folder !== folder || dailyKept.format !== format)
      dailyKept = { notes, folder, format, list: dailyNoteList(notes.map((n) => n.path), { folder, format }) };
    return dailyKept.list;
  };
  /** The daily note before or after the active one, in date order (folders in the format included). */
  const adjacentDaily = (dir: 1 | -1) => adjacentDailyNote(dailyList(), ws.active.path, dir);
  /** A template note's text with its variables filled in for a note titled `title`. */
  const templateText = async (templatePath: string | null, title: string) => {
    if (!templatePath) return "";
    const text = await ws.editors.text(templatePath).catch(() => "");
    return fillTemplate(text, title, new Date(), templates().dateFormat || "YYYY-MM-DD", templates().timeFormat || "HH:mm");
  };

  // ----- templates -----
  const templateFolder = () => trimSlashes(templates().folder);
  const templateNotes = () => (templateFolder() ? ws.vault.notes.filter((n) => n.path.startsWith(`${templateFolder()}/`)) : []);
  async function insertTemplate(path: string) {
    const view = ws.view;
    const text = await templateText(path, ws.active.path ? noteName(ws.active.path) : "");
    // The body at the cursor, the template's properties merged into the note's: one transaction, one undo step.
    // In a drawn table cell the body goes into the cell, escaped as a cell's text (line breaks as <br>), so the table
    // stays whole, as in Obsidian. Source mode and selections across cells insert it as written (review r1).
    const sel = view.state.selection.main;
    const cell = ws.active.mode === "live" && view.state.selection.ranges.length === 1 ? cellInsertion(view.state, sel) : null;
    let caret = 0;
    let guarded = false;
    const merged = mergeTemplate(view.state.doc.toString(), text, cell ?? sel, cell ? (body) => { const made = cell.text(body); caret = made.insert.length - made.caret; guarded = !!made.guarded; return made.insert; } : undefined);
    if (merged.skipped) baseNotice("The template's properties weren't added: this note's properties can't be edited safely.");
    // A space the cell's text needs before its closing pipe (a body ending in a backslash) goes on the history's
    // record with the change; one the change replaces goes off it by itself (tables.ts, guardEffects).
    const effects = cell && merged.bodyInserted ? guardEffects(guarded ? merged.cursor - 1 : null) : [];
    view.dispatch({ changes: merged.changes, effects, ...(merged.bodyInserted ? { selection: { anchor: merged.cursor - caret } } : {}), scrollIntoView: true, userEvent: "input.template" });
    view.focus();
  }

  // One at a time, so two picks cannot both take the name "Untitled".
  let creatingFromTemplate = Promise.resolve();
  function createFromTemplate(templatePath: string) {
    const next = creatingFromTemplate.then(() => applyNewTemplate(templatePath));
    creatingFromTemplate = next.then(() => {}, () => {});
    return next;
  }
  /** Create Untitled in the new-note folder, fill it from the template, and select the inline title. */
  async function applyNewTemplate(templatePath: string) {
    // Read before creating, so a missing template does not leave a blank note.
    let raw: string;
    try {
      raw = await ws.editors.text(templatePath);
    } catch (err) {
      console.warn("Could not read template", err);
      baseNotice("Couldn't read that template.");
      return;
    }
    // newNote's own default is Settings → Files and links (the new-note folder).
    let path: string;
    try {
      path = await newNote(ws);
    } catch (err) {
      console.warn("Could not create a note", err);
      baseNotice("Couldn't create a note from that template.");
      return;
    }
    const title = noteName(path);
    const now = new Date();
    const spec = templates();
    const dateFormat = spec.dateFormat || "YYYY-MM-DD";
    const timeFormat = spec.timeFormat || "HH:mm";
    const note = ws.editors.doc(path)?.toString() ?? "";
    // Empty unless the new note already has text when it opens.
    const merged = note
      ? mergeTemplate(note, fillTemplate(raw, title, now, dateFormat, timeFormat), { from: 0, to: 0 })
      : newNoteTemplate(raw, title, now, dateFormat, timeFormat);
    if (merged.skipped) baseNotice("The template's properties weren't added: this note's properties can't be edited safely.");
    if (ws.editors.doc(path)) {
      if (merged.changes.length) {
        ws.editors.change(path, {
          changes: merged.changes,
          ...(merged.bodyInserted ? { selection: { anchor: merged.cursor } } : {}),
          userEvent: "input.template",
        });
        await ws.saveNow(path);
      }
    } else if (merged.text) {
      await writeVaultNote(path, merged.text, () => ws.vault.written(path));
    }
    if (ws.active.path === path) parts.panes.focusTitle(true);
  }

  // ----- appearance shortcuts, through the settings (so they are saved per vault) -----
  const appearance = () => settings.get("appearance.json");
  const setFontSize = (delta: number) => settings.set("appearance.json", "baseFontSize", Math.min(30, Math.max(10, appearance().baseFontSize + delta)));
  const setZoom = (level: number) => settings.set("appearance.json", "zoomLevel", Math.min(3, Math.max(-2.5, level)));
  const app = () => settings.get("app.json");

  // Obsidian's "Add file property": a new row in the Properties block with
  // its key field focused. Where the block isn't shown (Source mode, or
  // "Properties in document" set to Source or Hidden): a new, empty line in
  // the YAML (created if missing) with the caret on it.
  const addProperty = (view: EditorView) => {
    const fm = view.state.field(frontmatterField);
    const line = addLines(fm, "");
    view.dispatch({ changes: line, selection: { anchor: line.from + (fm ? 0 : 4) }, scrollIntoView: true, userEvent: "input" });
  };

  // Export to PDF: the note as Reading view shows it (in the light scheme),
  // printed through the webview, whose print dialog writes the PDF ("Print to
  // File", offering "<note name>.pdf"). Only that pane is printed, all of it (base.css, @media print).
  // One export at a time, from its setup until the page is put back: a second one before the first
  // prints would take the print theme and Reading view as the state to return to, and be put back
  // by the first before its own print.
  let exporting = false;
  const exportPdf = () => {
    if (exporting) return;
    const tab = ws.active;
    const { mode } = tab;
    const root = document.documentElement;
    const dark = root.classList.contains("theme-dark");
    const target = ws.view.dom.closest<HTMLElement>(".view-content");
    const path: HTMLElement[] = [];
    for (let el = target?.parentElement; el && el !== document.body; el = el.parentElement) path.push(el);
    if (mode !== "reading") ws.setMode("reading", tab);
    // A folded section is part of the note, and of its PDF.
    const refold = unfoldForNow(ws.view);
    if (dark) root.classList.replace("theme-dark", "theme-light");
    document.body.classList.add("is-printing");
    target?.classList.add("print-target");
    for (const el of path) el.classList.add("print-path");
    exporting = true;
    // WebKitGTK sends no afterprint, so the page is put back when printPdf settles (after Cancel,
    // or once the PDF is written). It runs two frames late: called at once, it froze the last
    // frame, the palette that ran it and the note not yet in Reading view.
    const name = noteName(tab.path!);
    requestAnimationFrame(() => requestAnimationFrame(async () => {
      try {
        await api.printPdf(name);
      } catch (err) {
        console.warn("Could not export to PDF", err);
        baseNotice("Couldn't export this note to PDF.");
      } finally {
        exporting = false;
        document.body.classList.remove("is-printing");
        target?.classList.remove("print-target");
        for (const el of path) el.classList.remove("print-path");
        if (dark) root.classList.replace("theme-light", "theme-dark");
        refold();
        if (mode !== "reading") ws.setMode(mode, tab);
      }
    }));
  };

  const editorCommand = (id: string, name: string, icon: IconName | undefined, run: (view: EditorView) => boolean, hotkeys?: Command["hotkeys"]): Command => ({
    id,
    name,
    icon,
    hotkeys,
    when: canEdit,
    run: () => {
      ws.view.focus();
      run(ws.view);
    },
  });
  // In a drawn table a line is a row: a command that marks lines or puts a block under one took the table apart. As
  // in Obsidian they wait there, and those on a whole line act on the cell or the row (S1208 TH).
  const inCell = () => ws.active.mode === "live" && inDrawnTable(ws.view.state);
  const lineCommand = (...args: Parameters<typeof editorCommand>): Command => ({ ...editorCommand(...args), when: (focus) => canEdit(focus) && !inCell() });
  const orInCell = (run: (view: EditorView) => boolean, op: TableOp) => (view: EditorView) => (inCell() ? editTable(view, op) : run(view));
  const lineKind = (id: string, name: string, icon: IconName, kind: LineKind) => lineCommand(id, name, icon, setLineKind(kind));

  // Pane navigation shares availability and direction handling.
  const paneCommand = (id: string, name: string, edge: Edge, move = false): Command => ({
    id,
    name,
    when: () => !!ws.neighbour(edge),
    run: () => move ? ws.moveToNeighbour(edge) : ws.focusNeighbour(edge),
  });
  const followLink = (id: string, name: string, where: OpenWhere, hotkeys: Command["hotkeys"]): Command => ({
    id,
    name,
    icon: "link",
    hotkeys,
    when: (focus) => !!linkUnderCursor(focus),
    run: () => {
      const link = linkUnderCursor();
      if (link) void ws.openLink(link.target, where);
    },
  });

  // While a menu or a prompt has the keyboard, hotkeys wait.
  commands.suspended = () => isPromptOpen() || isMenuOpen();

  const lineAtCaret = () => ws.view.state.doc.lineAt(ws.view.state.selection.main.head);
  /** The heading of the section the caret is in, if it has a text. */
  const headingAtCaret = () => {
    if (!hasNote()) return null;
    const { state } = ws.view, { head } = state.selection.main;
    const heading = headingsIn(state, state.doc.lineAt(head).to).findLast((it) => it.from <= head);
    return heading?.label ? heading : null;
  };
  const bookmarkHeading = () => {
    const heading = headingAtCaret()!, target = targetOf(ws.view.state, heading);
    if (target) bookmarks.add({ type: "file", path: note(), subpath: `#${target}` });
    else notice([`“${heading.label}” was not bookmarked: the bookmark would open another place in this note that goes by the same name.`, "Change the heading's text to tell them apart."]);
  };

  const action = (id: string, name: string, icon: IconName | undefined, run: Command["run"], hotkeys?: Command["hotkeys"]): Command =>
    ({ id, name, icon, run, hotkeys });
  const conditionalAction = (id: string, name: string, icon: IconName | undefined, run: Command["run"], when: Command["when"] = hasNote, hotkeys?: Command["hotkeys"]): Command =>
    ({ ...action(id, name, icon, run, hotkeys), when });

  const pluginAction = (plugin: string, id: string, name: string, icon: IconName, run: Command["run"], when?: Command["when"], hotkeys?: Command["hotkeys"]): Command =>
    ({ ...action(id, name, icon, run, hotkeys), plugin, when });

  if (import.meta.env.DEV) commands.register({
    id: "canvas:measure-zoom", name: "Canvas: measure zoom", icon: "layout-dashboard",
    when: () => ws.active.type === "canvas",
    run: async () => {
      const tab = ws.active, el = parts.panes.el.querySelector<HTMLElement>(".workspace-tabs.mod-active .canvas-view");
      if (el) return (await import("./canvas/measureZoom")).measureZoom(el, tab, () => ws.active === tab);
    },
  });

  commands.register(
    // ----- app and workspace -----
    action("app:open-settings", "Open settings", "settings", () => parts.openSettings(), mod(",")),
    pluginAction("command-palette", "command-palette:open", "Command palette: Open command palette", "square-terminal",
      () => openCommandPalette(commands), undefined, mod("p")),
    pluginAction("switcher", "switcher:open", "Quick switcher: Open quick switcher", "navigation",
      () => openQuickSwitcher(ws), undefined, mod("o")),
    action("bases:new-file", "Bases: Create new base", "table", () => newBase(ws)),
    action("canvas:new-file", "Create new canvas", "layout-dashboard", () => newCanvas(ws)),
    conditionalAction("canvas:start-presentation", "Canvas: Start presentation", "play", async () => {
      const view = parts.panes.el.querySelector<HTMLElement>(".workspace-tabs.mod-active .canvas-view");
      if (view) (await import("./canvas/presentSession")).startCanvasPresentation(view);
    }, () => ws.active.type === "canvas", [{ key: "f5" }]),
    action("drawing:new-file", "Create new drawing", "pencil", () => newDrawing(ws)),
    conditionalAction("drawing:new-file-embed", "Create new drawing and embed it here", "pencil", () => newDrawingHere(), (focus) => canEdit(focus)),
    conditionalAction("bases:export-csv", "Bases: Export as CSV", "file-down", () => void baseView()?.exportCsv?.(), () => !!baseView()?.exportCsv),
    conditionalAction("drawing:export-svg", "Drawing: Export as SVG", "image-down", () => exportDrawing(ws, drawing()!, "svg"), () => !!drawing()),
    conditionalAction("drawing:export-png", "Drawing: Export as PNG", "image-down", () => exportDrawing(ws, drawing()!, "png"), () => !!drawing()),
    conditionalAction("drawing:copy-png", "Drawing: Copy as PNG", "clipboard-copy", () => copyDrawingPng(drawing()!), () => !!drawing()),
    { id: "file-explorer:new-file", name: "Create new note", icon: "file-plus", hotkeys: mod("n"), run: () => createNewNote() },
    { id: "file-explorer:new-file-in-current-tab", name: "Create new note in current tab", icon: "file-plus", run: () => createNewNote(false) },
    action(
      "file-explorer:new-file-in-new-pane",
      "Create note to the right",
      "file-plus",
      () => createNewNote("right"),
      mod("n", { shift: true }),
    ),
    { id: "file-explorer:new-folder", name: "Files: Create new folder", icon: "folder-plus", run: () => { showLeft("files"); parts.left.newFolderIn(""); } },
    { id: "daily-notes", name: "Daily notes: Open today's daily note", plugin: "daily-notes", icon: "calendar-days", run: () => void openDailyNote(ws, new Date()) },
    pluginAction("daily-notes", "daily-notes:goto-prev", "Daily notes: Open previous daily note", "calendar-minus",
      () => ws.open(adjacentDaily(-1)!), () => !!adjacentDaily(-1)),
    pluginAction("daily-notes", "daily-notes:goto-next", "Daily notes: Open next daily note", "calendar-plus",
      () => ws.open(adjacentDaily(1)!), () => !!adjacentDaily(1)),
    pluginAction("daily-notes", "daily-notes:open-calendar", "Daily notes: Open calendar", "calendar", () => showRight("calendar")),
    pluginAction("random-note", "random-note", "Random note: Open random note", "dices", () => {
        const notes = ws.vault.includedNotes();
        const others = notes.filter((n) => n.path !== ws.active.path);
        const pick = others[Math.floor(Math.random() * others.length)] ?? notes[0];
        void ws.open(pick.path);
      }, () => ws.vault.includedNotes().length > 0),
    { id: "workspace:new-tab", name: "New tab", hotkeys: mod("t"), run: () => ws.newTab() },
    { id: "workspace:close", name: "Close current tab", icon: "x", hotkeys: mod("w"), run: () => ws.closeTab(ws.active) },
    conditionalAction("workspace:close-others", "Close all other tabs", "x",
      () => ws.closeAllOthers(ws.active), () => ws.groups().some((g) => g.tabs.some((t) => t !== ws.active && !t.pinned))),
    conditionalAction("workspace:close-others-tab-group", "Close others in tab group", "x",
      () => ws.closeOthers(ws.active), () => ws.tabs.some((t) => t !== ws.active && !t.pinned)),
    { id: "workspace:close-tab-group", name: "Close this tab group", icon: "x", run: () => ws.closeTabs([...ws.activeGroup.tabs]) },
    conditionalAction("workspace:undo-close-pane", "Undo close tab", "undo-2",
      () => ws.undoCloseTab(), () => ws.canUndoClose(), mod("t", { shift: true })),
    conditionalAction("workspace:next-tab", "Go to next tab", "arrow-right",
      () => ws.cycleTab(1), () => ws.tabs.length > 1, [...mod("tab"), ...mod("pagedown")]),
    conditionalAction("workspace:previous-tab", "Go to previous tab", "arrow-left",
      () => ws.cycleTab(-1), () => ws.tabs.length > 1, [...mod("tab", { shift: true }), ...mod("pageup")]),
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(
      (n): Command => ({
        id: `workspace:goto-tab-${n}`,
        name: `Go to tab #${n}`,
        hotkeys: mod(String(n)),
        when: () => ws.tabs.length >= n,
        run: () => ws.gotoTab(n),
      }),
    ),
    { id: "workspace:goto-last-tab", name: "Go to last tab", hotkeys: mod("9"), run: () => ws.gotoTab(0) },
    { id: "workspace:toggle-pin", name: "Toggle pin", icon: "pin", run: () => ws.togglePin() },
    // Splits. Obsidian has no default hotkeys for these.
    { id: "workspace:split-vertical", name: "Split right", icon: "separator-vertical", run: () => ws.split(ws.active, "right") },
    { id: "workspace:open-in-new-window", name: "Open current tab in new window", icon: "picture-in-picture-2", when: hasNote, run: () => api.openNoteWindow(ws.active.path!) },
    { id: "workspace:move-to-new-window", name: "Move current tab to new window", icon: "picture-in-picture", when: hasNote, run: () => ws.moveToWindow(ws.active) },
    { id: "workspace:export-pdf", name: "Export to PDF...", icon: "file-down", when: hasNote, run: exportPdf },
    { id: "workspace:split-horizontal", name: "Split down", icon: "separator-horizontal", run: () => ws.split(ws.active, "bottom") },
    paneCommand("editor:focus-left", "Focus on tab group to the left", "left"),
    paneCommand("editor:focus-right", "Focus on tab group to the right", "right"),
    paneCommand("editor:focus-top", "Focus on tab group above", "top"),
    paneCommand("editor:focus-bottom", "Focus on tab group below", "bottom"),
    // Grove's own (Obsidian moves tabs between groups only by dragging).
    paneCommand("workspace:move-tab-left", "Move current tab to the tab group to the left", "left", true),
    paneCommand("workspace:move-tab-right", "Move current tab to the tab group to the right", "right", true),
    paneCommand("workspace:move-tab-up", "Move current tab to the tab group above", "top", true),
    paneCommand("workspace:move-tab-down", "Move current tab to the tab group below", "bottom", true),
    conditionalAction("app:go-back", "Navigate back", "arrow-left",
      () => ws.travel(-1), () => ws.active.back.length > 0, mod("arrowleft", { alt: true })),
    conditionalAction("app:go-forward", "Navigate forward", "arrow-right",
      () => ws.travel(1), () => ws.active.forward.length > 0, mod("arrowright", { alt: true })),
    // Obsidian has no default hotkeys for these two; Ctrl+Alt+[ / ] are Grove's.
    action("app:toggle-left-sidebar", "Toggle left sidebar", "panel-left", () => parts.docks.toggle("left"), mod("[", { alt: true })),
    action("app:toggle-right-sidebar", "Toggle right sidebar", "panel-right", () => parts.docks.toggle("right"), mod("]", { alt: true })),
    { id: "app:toggle-ribbon", name: "Toggle ribbon", run: () => settings.set("appearance.json", "showRibbon", !appearance().showRibbon) },
    action(
      "theme:toggle-light-dark",
      "Toggle light/dark mode",
      "sun-moon",
      () => settings.set("appearance.json", "theme", currentTheme() === "dark" ? "light" : "dark"),
    ),
    { id: "window:zoom-in", name: "Zoom in", icon: "zoom-in", hotkeys: [...mod("="), ...mod("+", { shift: true })], run: () => setZoom(appearance().zoomLevel + 0.5) },
    { id: "window:zoom-out", name: "Zoom out", icon: "zoom-out", hotkeys: mod("-"), run: () => setZoom(appearance().zoomLevel - 0.5) },
    { id: "window:reset-zoom", name: "Reset zoom", hotkeys: mod("0"), run: () => setZoom(0) },
    { id: "editor:toggle-line-numbers", name: "Toggle line numbers", icon: "list-ordered", run: () => settings.set("app.json", "showLineNumber", !app().showLineNumber) },
    { id: "editor:toggle-spellcheck", name: "Toggle spellcheck", icon: "type", run: () => settings.set("app.json", "spellcheck", !app().spellcheck) },
    conditionalAction("markdown:toggle-preview", "Toggle reading view", "book-open",
      () => ws.setMode(ws.active.mode === "reading" ? "live" : "reading"), hasNote, mod("e")),
    conditionalAction("editor:toggle-source", "Toggle Live Preview/Source mode", "code-xml",
      () => ws.setMode(ws.active.mode === "source" ? "live" : "source"), () => hasNote() && ws.active.mode !== "reading"),
    // Tab indents in a note, so this is the keyboard's way to the PDF embeds waiting for "Show PDF":
    // those on screen, at once, as a click on each would. Ones out of view keep waiting.
    conditionalAction("editor:show-waiting-pdfs", "Show the waiting PDFs on screen", "file-text",
      () => showWaitingPdfs(ws.view), () => hasNote() && hasWaitingPdf(ws.view)),
    action(
      "editor:toggle-readable-line-length",
      "Toggle readable line length",
      "ruler",
      () => settings.set("app.json", "readableLineLength", !app().readableLineLength),
    ),
    { id: "app:increase-font-size", name: "Increase font size", icon: "a-large-small", run: () => setFontSize(1) },
    { id: "app:decrease-font-size", name: "Decrease font size", icon: "a-large-small", run: () => setFontSize(-1) },

    // ----- the open file -----
    // A board, drawing, base, picture, player or PDF is the current file too: Obsidian offers these for them (S1208 SS, SV, TH).
    conditionalAction("workspace:edit-file-title", "Rename file", "pen-line",
      () => {
        // The file list has the keyboard: F2 renames that row. A note's title stays for when it does not (S1208 TI, TK).
        const row = parts.left.explorerCursor();
        if (row) return parts.left.renameInTree(row);
        if (ws.active.path) return parts.panes.focusTitle(true);
        showLeft("files");
        parts.left.renameInTree(file()!);
      }, () => !!parts.left.explorerCursor() || hasFile(), [{ key: "f2" }]),
    conditionalAction(
      "app:delete-file",
      "Delete current file",
      "trash-2",
      () => deleteFile(ws, file()!).catch((err) => console.warn("Could not delete", err)), hasFile,
    ),
    conditionalAction(
      "file-explorer:duplicate-file",
      "Make a copy of the current file",
      "files",
      () => copyNote(ws, file()!).catch((err) => console.warn("Could not copy", err)), hasFile,
    ),
    conditionalAction("file-explorer:move-file", "Move current file to another folder", "folder-tree", () => openMovePrompt(ws, file()!), hasFile),
    pluginAction("note-composer", "note-composer:merge-file", "Note composer: Merge current file with another file...", "git-merge",
      () => openMergePrompt(ws, note()), () => hasNote() && ws.vault.notes.length > 1),
    {
      id: "file-explorer:reveal-active-file",
      name: "Files: Reveal current file in navigation",
      icon: "navigation",
      when: hasFile,
      run: () => {
        showLeft("files");
        parts.left.reveal(file()!);
      },
    },
    conditionalAction("workspace:copy-path", "Copy current file path from vault folder", "copy", () => writeClipboard(file()!), hasFile),
    conditionalAction("workspace:copy-full-path", "Copy current file path from system root", "hard-drive", () => writeClipboard(systemPath(ws.vault.path, file()!)), hasFile),
    { id: "editor:save-file", name: "Save current file", hotkeys: mod("s"), when: hasNote, run: () => ws.saveNow() },
    pluginAction("bookmarks", "bookmarks:bookmark-current-file", "Bookmarks: Bookmark current file", "bookmark",
      () => bookmarks.toggle(note()), () => hasNote() && !bookmarks.has(note())),
    pluginAction("bookmarks", "bookmarks:unbookmark-current-file", "Bookmarks: Remove bookmark for current file", "bookmark-minus",
      () => bookmarks.toggle(note()), () => bookmarks.has(ws.active.path)),
    pluginAction("bookmarks", "bookmarks:bookmark-all-tabs", "Bookmarks: Bookmark all tabs", "bookmark-plus", () => {
        const paths = new Set(ws.groups().flatMap((g) => g.tabs.flatMap((t) => (t.path ? [t.path] : []))));
        for (const p of paths) if (!bookmarks.has(p)) bookmarks.toggle(p);
      }, () => ws.groups().some((g) => g.tabs.some((t) => t.path && !bookmarks.has(t.path)))),

    pluginAction("bookmarks", "bookmarks:bookmark-current-heading", "Bookmarks: Bookmark heading under cursor", "bookmark-plus",
      bookmarkHeading, () => !!headingAtCaret()),
    pluginAction("bookmarks", "bookmarks:bookmark-current-search", "Bookmarks: Bookmark current search", "bookmark-plus",
      () => bookmarks.add({ type: "search", query: parts.left.query.trim() }), () => !!parts.left.query.trim()),

    // ----- views -----
    { id: "file-explorer:open", name: "Files: Show file explorer", icon: "files", run: () => { showLeft("files"); parts.left.focusFiles(); } },
    { id: "file-explorer:collapse-all", name: "Files: Collapse all", icon: "chevrons-down-up", run: () => parts.left.collapseAll() },
    { id: "file-explorer:expand-all", name: "Files: Expand all", icon: "chevrons-up-down", run: () => parts.left.expandAll() },
    action("global-search:open", "Search: Search in all files", "search", () => showLeft("search"), mod("f", { shift: true })),
    { id: "bookmarks:open", name: "Bookmarks: Show bookmarks",
      plugin: "bookmarks", icon: "bookmark", run: () => showLeft("bookmarks") },
    { id: "backlink:open", name: "Backlinks: Show backlinks", plugin: "backlink", icon: "link", run: () => showRight("backlinks") },
    pluginAction("backlink", "backlink:open-backlinks", "Backlinks: Open backlinks for the current note", "link",
      () => ws.openView("backlinks", "tab", note()), hasNote),
    pluginAction("backlink", "backlink:toggle-backlinks-in-document", "Backlinks: Toggle backlinks in document", "link",
      () => parts.toggleBacklinksInDocument(), hasNote),
    { id: "outgoing-links:open", name: "Outgoing links: Show outgoing links", plugin: "outgoing-link", icon: "link-2", run: () => showRight("outgoing") },
    { id: "tag-pane:open", name: "Tags view: Show tags", plugin: "tag-pane", icon: "tags", run: () => showRight("tags") },
    { id: "properties:open", name: "Properties view: Show all properties", plugin: "properties", icon: "archive", run: () => showRight("properties") },
    { id: "properties:open-local", name: "Properties view: Show file properties", plugin: "properties", icon: "info", run: () => showRight("fileprops") },
    { id: "outline:open", name: "Outline: Show outline", plugin: "outline", icon: "list", run: () => showRight("outline") },
    // Graph view: the global graph in a tab (Obsidian's Ctrl/Cmd+G), and the
    // open note's local graph to the right (as Obsidian opens it).
    { id: "graph:open", name: "Graph view: Open graph view", plugin: "graph", icon: "git-fork", hotkeys: mod("g"), run: () => ws.openView("graph") },
    pluginAction("graph", "graph:open-local", "Graph view: Open local graph", "git-fork",
      () => ws.openView("localgraph", "right", note()), hasNote),
    { id: "graph:show-local", name: "Graph view: Show local graph in sidebar", plugin: "graph", icon: "git-fork", run: () => showRight("localgraph") },

    // ----- editing -----
    editorCommand("editor:toggle-bold", "Toggle bold", "bold", toggleWrap("**"), mod("b")),
    editorCommand("editor:toggle-italics", "Toggle italic", "italic", toggleWrap("*"), mod("i")),
    editorCommand("editor:toggle-strikethrough", "Toggle strikethrough", "strikethrough", toggleWrap("~~")),
    editorCommand("editor:toggle-highlight", "Toggle highlight", "highlighter", toggleHighlight(null)),
    ...(Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map((c) =>
      editorCommand(`editor:toggle-highlight-${c}`, `Toggle ${c} highlight`, "highlighter", toggleHighlight(c)),
    ),
    editorCommand("editor:toggle-code", "Toggle code", "code-xml", toggleWrap("`")),
    editorCommand("editor:toggle-inline-math", "Toggle inline math", "sigma", toggleWrap("$"), mod("m")),
    editorCommand("editor:toggle-comments", "Toggle comment", "percent", toggleWrap("%%"), mod("/")),
    {
      ...editorCommand("editor:clear-formatting", "Clear formatting", "eraser", clearFormatting),
      when: (focus) => canEdit(focus) && ws.view.state.selection.ranges.some((r) => !r.empty),
    },
    editorCommand("editor:insert-link", "Insert Markdown link", "link", insertMarkdownLink, mod("k")),
    {
      ...editorCommand("editor:insert-wikilink", "Add internal link", "link", insertWikilink),
      run: () => {
        const empty = ws.view.state.selection.main.empty;
        insertWikilink(ws.view);
        ws.view.focus();
        if (empty) startCompletion(ws.view);
      },
    },
    {
      ...editorCommand("editor:insert-embed", "Add embed", "link", insertEmbed),
      run: () => {
        const empty = ws.view.state.selection.main.empty;
        insertEmbed(ws.view);
        ws.view.focus();
        if (empty) startCompletion(ws.view);
      },
    },
    editorCommand("editor:insert-tag", "Add tag", "tags", insertTag),
    lineKind("editor:toggle-bullet-list", "Toggle bullet list", "list", "bullet"),
    lineKind("editor:toggle-numbered-list", "Toggle numbered list", "list-ordered", "numbered"),
    lineKind("editor:toggle-task-list", "Toggle task list", "list-checks", "task"),
    lineCommand("editor:toggle-checklist-status", "Toggle checkbox status", "square-check-big", toggleCheckbox, mod("l")),
    lineKind("editor:toggle-blockquote", "Toggle blockquote", "quote", "quote"),
    ...([1, 2, 3, 4, 5, 6] as const).map((n) =>
      lineKind(`editor:set-heading-${n}`, `Set as heading ${n}`, `heading-${n}`, `h${n}`),
    ),
    lineKind("editor:set-heading-0", "Remove heading", "pilcrow", "body"),
    editorCommand("editor:insert-footnote", "Insert footnote", "file-signature", insertFootnote),
    lineCommand("editor:insert-table", "Insert table", "table", insertBlock(BLOCKS.table.text, BLOCKS.table.caret)),
    lineCommand("editor:insert-callout", "Insert callout", "message-square-quote", insertBlock(BLOCKS.callout.text, BLOCKS.callout.caret)),
    lineCommand("editor:insert-codeblock", "Insert code block", "square-code", insertBlock(BLOCKS.codeBlock.text, BLOCKS.codeBlock.caret)),
    lineCommand("editor:insert-mathblock", "Insert math block", "square-sigma", insertMathBlock, mod("m", { shift: true })),
    lineCommand("editor:insert-horizontal-rule", "Insert horizontal rule", "separator-horizontal", insertBlock(BLOCKS.rule.text, BLOCKS.rule.caret)),
    { ...editorCommand("insert-current-date", "Templates: Insert current date", "calendar-days", insertText(() => today())), plugin: "templates" },
    { ...editorCommand("insert-current-time", "Templates: Insert current time", "clock", insertText(() => nowTime())), plugin: "templates" },
    pluginAction("templates", "templates:insert-template", "Templates: Insert template", "files", () => {
        if (!templateFolder()) return parts.openSettings("templates");
        openTemplatePrompt(templateNotes(), (path) => void insertTemplate(path));
      }, canEdit),
    pluginAction("templates", "templates:create-new-note-from-template", "Templates: Create new note from template", "file-plus", () => {
        if (!templateFolder()) return parts.openSettings("templates");
        openTemplatePrompt(templateNotes(), (path) => void createFromTemplate(path), "to create");
      }),
    pluginAction("file-recovery", "file-recovery:open", "File recovery: Open saved snapshots", "history", () => void openFileRecovery(ws)),
    // Also from Reading view and from a field in the block, as in Obsidian.
    conditionalAction("markdown:add-metadata-property", "Add file property", "list-plus", () => {
        if (openNewProperty(ws.view) || ws.active.mode === "reading") return;
        addProperty(ws.view);
        ws.view.focus();
      }, (focus) => hasNote() && (!typingElsewhere(focus) || ws.view.dom.contains(focus === undefined ? document.activeElement : focus)), mod(";")),
    conditionalAction("editor:add-alias", "Add alias", "forward", () => {
        if (openAlias(ws.view)) return;
        const edit = aliasEdit(ws.view.state.doc);
        if (!edit) return;
        ws.view.dispatch({ changes: edit, selection: { anchor: edit.caret }, scrollIntoView: true, userEvent: "input" });
        ws.view.focus();
      }, (focus) => hasNote() && (!typingElsewhere(focus) || ws.view.dom.contains(focus === undefined ? document.activeElement : focus))),
    {
      ...editorCommand("editor:toggle-fold", "Toggle fold on the current line", "chevrons-down-up", (v) => toggleFoldAt(v, lineAtCaret())),
      when: (focus) => canEdit(focus) && (app().foldHeading || app().foldIndent),
    },
    {
      ...editorCommand("editor:fold-all", "Fold all headings and lists", "chevrons-down-up", foldAllAllowed),
      when: () => hasNote() && (app().foldHeading || app().foldIndent),
    },
    { ...editorCommand("editor:unfold-all", "Unfold all headings and lists", "chevrons-down-up", unfoldEverything), when: hasNote },
    editorCommand("editor:swap-line-up", "Move line up", "corner-right-up", orInCell(moveLineUp, tableOps.moveRowUp)),
    editorCommand("editor:swap-line-down", "Move line down", "corner-right-down", orInCell(moveLineDown, tableOps.moveRowDown)),
    editorCommand("editor:add-cursor-above", "Add cursor above", "mouse-pointer-click", addCursorAbove),
    editorCommand("editor:add-cursor-below", "Add cursor below", "mouse-pointer-click", addCursorBelow),
    editorCommand("editor:delete-paragraph", "Delete paragraph", "scissors", orInCell(deleteLine, tableOps.clearCell), mod("d")),
    lineCommand("editor:indent-list", "Indent list item", "indent-increase", indentList()),
    lineCommand("editor:unindent-list", "Unindent list item", "indent-decrease", indentList(true)),
    followLink("editor:follow-link", "Follow link under cursor", false, [{ alt: true, key: "enter" }]),
    followLink("editor:open-link-in-new-leaf", "Open link under cursor in new tab", "tab", mod("enter")),
    followLink("editor:open-link-in-new-split", "Open link under cursor to the right", "right", mod("enter", { alt: true })),
    conditionalAction("editor:context-menu", "Show context menu under cursor", "menu",
      () => parts.editorMenuAtCaret(), (focus) => hasNote() && !typingElsewhere(focus)),
    conditionalAction("editor:focus", "Focus on last note", undefined,
      () => ws.view.focus(), hasNote),
    editorCommand("editor:open-search", "Search current file", "search", openFind, mod("f")),
    {
      ...editorCommand("editor:open-search-replace", "Search & replace in current file", "replace", openFind, mod("h")),
      // From the find field too (Obsidian): the note's own search panel is not typing elsewhere.
      when: (focus) => canEdit(focus) || (hasNote() && ws.active.mode !== "reading" && !!(focus ?? document.activeElement)?.closest(".cm-search") && ws.view.dom.contains(focus ?? document.activeElement)),
      run: () => {
        openFind(ws.view);
        // CodeMirror's panel has one form for both; put the caret in the replace field.
        requestAnimationFrame(() => {
          const panel = ws.view.dom.querySelector(".cm-search");
          panel?.classList.add("is-replacing");
          panel?.querySelector("[name=toggle-replace]")?.setAttribute("aria-expanded", "true");
          panel?.querySelector<HTMLInputElement>("input[name=replace]")?.focus();
        });
      },
    },
  );
}
