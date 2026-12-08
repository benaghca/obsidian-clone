// An Obsidian vault's settings, end to end through the settings store: each
// setting Grove shares with Obsidian is read from .obsidian, a change made in
// Grove is merged into Obsidian's file (keys Grove doesn't know survive, the
// rest of the file keeps its bytes), files Grove didn't change are never
// written, and Grove's own settings stay in .grove.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The backend: .grove files by name, the vault's .obsidian folder by name (null: no folder), and every write.
const disk = vi.hoisted(() => ({
  grove: new Map<string, string>(),
  obsidian: null as Map<string, string> | null,
  writes: [] as string[],
}));
vi.mock("../api", () => ({
  api: {
    readConfig: async (name: string) => {
      if (!name.startsWith("obsidian/")) return disk.grove.get(name) ?? null;
      if (!disk.obsidian) throw new Error("no-obsidian-folder");
      return disk.obsidian.get(name.slice("obsidian/".length)) ?? null;
    },
    writeConfig: async (name: string, content: string) => {
      JSON.parse(content);
      disk.writes.push(name);
      if (!name.startsWith("obsidian/")) disk.grove.set(name, content);
      else if (!disk.obsidian) throw new Error("no-obsidian-folder");
      else disk.obsidian.set(name.slice("obsidian/".length), content);
    },
  },
}));
const notices = vi.hoisted(() => [] as unknown[]);
vi.mock("../shell/notice", () => ({ notice: (lines: unknown) => notices.push(lines) }));
// The store schedules its writes on window's timers.
(globalThis as { window?: unknown }).window ??= globalThis;

const { settings } = await import("./store");

// Fixture files as vanilla Obsidian writes them: two-space JSON, no newline at the end,
// keys Grove doesn't know (Obsidian's own, or a newer version's) mixed in.
const OBSIDIAN: Record<string, string> = {
  "app.json": JSON.stringify(
    {
      promptDelete: false,
      newFileLocation: "folder",
      newFileFolderPath: "Inbox",
      attachmentFolderPath: "00 - System/Attachments",
      alwaysUpdateLinks: true,
      useMarkdownLinks: false,
      newLinkFormat: "shortest",
      readableLineLength: false,
      spellcheck: false,
      defaultViewMode: "preview",
      showLineNumber: true,
      autoConvertHtml: false,
      vimMode: false,
      pdfExportSettings: { pageSize: "Letter", landscape: false, margin: "0", downscalePercent: 100 },
    },
    null,
    2,
  ),
  "appearance.json": JSON.stringify({ accentColor: "#e0457b", theme: "moonstone", baseFontSize: 18, cssTheme: "", enabledCssSnippets: ["wide"], showRibbon: false }, null, 2),
  "core-plugins.json": JSON.stringify(
    { "file-explorer": true, "global-search": true, switcher: true, graph: false, backlink: true, canvas: true, "outgoing-link": true, "tag-pane": false, "page-preview": true, "daily-notes": true, templates: true, "note-composer": true, "command-palette": true, "slash-command": false, "editor-status": true, bookmarks: true, "markdown-importer": false, "zk-prefixer": false, "random-note": false, outline: true, "word-count": true, slides: false, "audio-recorder": false, workspaces: false, "file-recovery": true, publish: false, sync: true, properties: true },
    null,
    2,
  ),
  "daily-notes.json": JSON.stringify({ folder: "10 - Timestamps", format: "YYYY-MM-DD dddd", template: "00 - System/Templates/Daily", autorun: false }, null, 2),
  "templates.json": JSON.stringify({ folder: "00 - System/Templates", dateFormat: "D MMM YYYY", timeFormat: "h:mm A" }, null, 2),
  "hotkeys.json": JSON.stringify({ "daily-notes": [{ modifiers: ["Mod", "Shift"], key: "D" }], "editor:toggle-bold": [], "some-plugin:command": [{ modifiers: ["Alt"], key: "K" }] }, null, 2),
  "bookmarks.json": JSON.stringify(
    {
      items: [
        { type: "file", ctime: 1733600000000, path: "Inbox/Start.md" },
        { type: "group", ctime: 1733600000001, title: "People", items: [{ type: "folder", ctime: 1733600000002, path: "People" }, { type: "file", ctime: 1733600000003, path: "People/Ada.md", subpath: "#Notes" }] },
        { type: "search", ctime: 1733600000004, query: "tag:#todo" },
      ],
    },
    null,
    2,
  ),
  "graph.json": JSON.stringify({ "collapse-filter": true, search: "", showTags: true, showAttachments: false, hideUnresolved: false, showOrphans: true, colorGroups: [], showArrow: false, textFadeMultiplier: 0, nodeSizeMultiplier: 1, lineSizeMultiplier: 1, centerStrength: 0.5, repelStrength: 10, linkStrength: 1, linkDistance: 250, scale: 1, close: true }, null, 2),
  "backlink.json": JSON.stringify({ backlinkInDocument: true }, null, 2),
  "note-composer.json": JSON.stringify({ askBeforeMerging: false, replacementText: "embed" }, null, 2),
  "canvas.json": JSON.stringify({ snapToObjects: false, snapToGrid: true, newFileLocation: "current" }, null, 2),
  "types.json": JSON.stringify({ types: { aliases: "aliases", cssclasses: "multitext", tags: "tags", status: "text" } }, null, 2),
  // Obsidian's own files that Grove never reads or writes.
  "workspace.json": JSON.stringify({ main: { id: "abc", type: "split", children: [] }, active: "abc", lastOpenFiles: ["Inbox/Start.md"] }, null, 2),
  "community-plugins.json": "[]",
};

async function openVault(files: Record<string, string> = OBSIDIAN) {
  disk.obsidian = new Map(Object.entries(files));
  await settings.load();
}

/** Every .obsidian file Grove did not mean to change still holds the fixture's bytes. */
function untouchedExcept(...changed: string[]) {
  for (const [name, text] of Object.entries(OBSIDIAN)) if (!changed.includes(name)) expect(disk.obsidian!.get(name), name).toBe(text);
}

beforeEach(() => {
  vi.useFakeTimers();
  disk.grove.clear();
  disk.obsidian = null;
  disk.writes.length = 0;
  notices.length = 0;
});

afterEach(async () => {
  await settings.flush();
  vi.useRealTimers();
});

/** Let the store's debounced write run. */
async function settle() {
  await vi.advanceTimersByTimeAsync(600);
  await settings.flush();
}

test("each setting Grove shares with Obsidian is read from .obsidian", async () => {
  await openVault();
  expect(settings.obsidian).toBe(true);
  expect(settings.fresh).toBe(false);
  const app = settings.get("app.json");
  expect([app.newFileLocation, app.newFileFolderPath, app.attachmentFolderPath]).toEqual(["folder", "Inbox", "00 - System/Attachments"]);
  expect([app.useMarkdownLinks, app.newLinkFormat, app.alwaysUpdateLinks, app.promptDelete]).toEqual([false, "shortest", true, false]);
  expect([app.readableLineLength, app.spellcheck, app.defaultViewMode, app.showLineNumber, app.autoConvertHTML]).toEqual([false, false, "preview", true, false]);
  const look = settings.get("appearance.json");
  expect([look.theme, look.accentColor, look.baseFontSize, look.showRibbon]).toEqual(["light", "#e0457b", 18, false]);
  const plugins = settings.get("core-plugins.json");
  expect([plugins.graph, plugins["tag-pane"], plugins["random-note"], plugins["daily-notes"], plugins.bookmarks]).toEqual([false, false, false, true, true]);
  expect(settings.get("daily-notes.json")).toMatchObject({ folder: "10 - Timestamps", format: "YYYY-MM-DD dddd", template: "00 - System/Templates/Daily", autorun: false });
  expect(settings.get("templates.json")).toEqual({ folder: "00 - System/Templates", dateFormat: "D MMM YYYY", timeFormat: "h:mm A" });
  expect(settings.hotkeys["daily-notes"]).toEqual([{ modifiers: ["Mod", "Shift"], key: "D" }]);
  expect(settings.hotkeys["editor:toggle-bold"]).toEqual([]);
  expect(settings.bookmarks).toHaveLength(3);
  expect(settings.get("graph.json")).toMatchObject({ showTags: true, centerStrength: 0.5, close: true });
  expect(settings.get("backlink.json").backlinkInDocument).toBe(true);
  expect(settings.get("note-composer.json").askBeforeMerging).toBe(false);
  expect(settings.get("canvas.json")).toEqual({ snapToGrid: true, snapToObjects: false });
  expect(settings.propertyTypes).toEqual({ aliases: "aliases", cssclasses: "multitext", tags: "tags", status: "text" });
  // Opening reads; it writes nothing anywhere.
  expect(disk.writes).toEqual([]);
  untouchedExcept();
});

test("Obsidian's dark and system themes, and the older list form of core-plugins.json", async () => {
  await openVault({ "appearance.json": '{"theme":"obsidian"}', "core-plugins.json": '["file-explorer","daily-notes","templates"]' });
  expect(settings.get("appearance.json").theme).toBe("dark");
  const plugins = settings.get("core-plugins.json");
  expect([plugins["daily-notes"], plugins.templates, plugins.graph, plugins.backlink, plugins["file-recovery"]]).toEqual([true, true, false, false, false]);
  await openVault({ "appearance.json": '{"theme":"system"}' });
  expect(settings.get("appearance.json").theme).toBe("system");
});

test("an empty .obsidian folder is Obsidian's defaults, and nothing is written until a setting changes", async () => {
  await openVault({});
  expect(settings.obsidian).toBe(true);
  expect(settings.get("app.json").newFileLocation).toBe("root");
  expect(settings.get("core-plugins.json")["daily-notes"]).toBe(true);
  expect(disk.writes).toEqual([]);
  settings.set("app.json", "spellcheck", false);
  await settle();
  expect(disk.writes).toEqual(["obsidian/app.json"]);
  expect(disk.obsidian!.get("app.json")).toBe('{\n  "spellcheck": false\n}');
});

test("a change is merged into Obsidian's file: unknown keys survive, other files stay byte-identical, .grove gets nothing", async () => {
  await openVault();
  settings.set("app.json", "readableLineLength", true);
  settings.set("app.json", "attachmentFolderPath", "Attachments");
  await settle();
  expect(disk.writes).toEqual(["obsidian/app.json"]);
  const before = JSON.parse(OBSIDIAN["app.json"]);
  const after = disk.obsidian!.get("app.json")!;
  expect(after).toBe(JSON.stringify({ ...before, attachmentFolderPath: "Attachments", readableLineLength: true }, null, 2));
  // Same keys in the same order (Obsidian's layout), the unknown ones included.
  expect(Object.keys(JSON.parse(after))).toEqual(Object.keys(before));
  expect(JSON.parse(after).pdfExportSettings).toEqual(before.pdfExportSettings);
  untouchedExcept("app.json");
  expect(disk.grove.size).toBe(0);
});

test("Grove's spelling and values become Obsidian's: autoConvertHtml, the theme names", async () => {
  await openVault();
  settings.set("app.json", "autoConvertHTML", true);
  settings.set("appearance.json", "theme", "dark");
  settings.set("appearance.json", "baseFontSize", 20);
  await settle();
  const app = JSON.parse(disk.obsidian!.get("app.json")!);
  expect(app.autoConvertHtml).toBe(true);
  expect("autoConvertHTML" in app).toBe(false);
  expect(JSON.parse(disk.obsidian!.get("appearance.json")!)).toEqual({ ...JSON.parse(OBSIDIAN["appearance.json"]), theme: "obsidian", baseFontSize: 20 });
  untouchedExcept("app.json", "appearance.json");
});

test("the merge starts from the file as it is now, so a change Obsidian Sync made meanwhile survives", async () => {
  await openVault();
  // Obsidian (on another device, through Sync) changes the daily-notes folder after Grove opened the vault.
  disk.obsidian!.set("daily-notes.json", JSON.stringify({ ...JSON.parse(OBSIDIAN["daily-notes.json"]), folder: "Daily" }, null, 2));
  settings.set("daily-notes.json", "autorun", true);
  await settle();
  expect(JSON.parse(disk.obsidian!.get("daily-notes.json")!)).toEqual({ folder: "Daily", format: "YYYY-MM-DD dddd", template: "00 - System/Templates/Daily", autorun: true });
});

test("Grove's own settings stay in .grove, beside Obsidian's", async () => {
  await openVault();
  settings.set("app.json", "webEmbeds", "click");
  settings.set("daily-notes.json", "weekStart", "sunday");
  settings.set("appearance.json", "zoomLevel", 1);
  settings.set("file-recovery.json", "interval", 10);
  await settle();
  expect(disk.writes.sort()).toEqual(["app.json", "appearance.json", "daily-notes.json", "file-recovery.json"]);
  expect(JSON.parse(disk.grove.get("app.json")!)).toEqual({ webEmbeds: "click" });
  expect(JSON.parse(disk.grove.get("daily-notes.json")!)).toEqual({ weekStart: "sunday" });
  untouchedExcept();
  // The next open reads both halves.
  await openVault(Object.fromEntries(disk.obsidian!));
  expect(settings.get("app.json")).toMatchObject({ webEmbeds: "click", attachmentFolderPath: "00 - System/Attachments" });
  expect(settings.get("daily-notes.json")).toMatchObject({ weekStart: "sunday", folder: "10 - Timestamps" });
});

test("a .grove value for one of Obsidian's settings (from before) gives way to Obsidian's, and is dropped on the next .grove write", async () => {
  disk.grove.set("app.json", JSON.stringify({ attachmentFolderPath: "old", webEmbeds: "off", futureGroveKey: 1 }));
  await openVault();
  expect(settings.get("app.json").attachmentFolderPath).toBe("00 - System/Attachments");
  expect(settings.get("app.json").webEmbeds).toBe("off");
  settings.set("app.json", "mathShortcuts", false);
  await settle();
  expect(JSON.parse(disk.grove.get("app.json")!)).toEqual({ futureGroveKey: 1, webEmbeds: "off", mathShortcuts: false });
  untouchedExcept();
});

test("setting a value the file already holds writes nothing, and a compact file keeps its bytes", async () => {
  await openVault({ ...OBSIDIAN, "backlink.json": '{"backlinkInDocument":false,"sortOrder":"alphabetical"}' });
  settings.set("backlink.json", "backlinkInDocument", true);
  settings.set("backlink.json", "backlinkInDocument", false);
  await settle();
  expect(disk.writes).toEqual([]);
  expect(disk.obsidian!.get("backlink.json")).toBe('{"backlinkInDocument":false,"sortOrder":"alphabetical"}');
});

test("a broken .obsidian file is never overwritten: the change applies until Grove closes, and a notice says so", async () => {
  await openVault({ ...OBSIDIAN, "templates.json": '{ "folder": "Tem' });
  expect(settings.get("templates.json").folder).toBe("");
  settings.set("templates.json", "folder", "Templates");
  await settle();
  expect(disk.writes).toEqual([]);
  expect(disk.obsidian!.get("templates.json")).toBe('{ "folder": "Tem');
  expect(settings.get("templates.json").folder).toBe("Templates");
  expect(String(notices[0])).toContain(".obsidian/templates.json isn't valid JSON");
});

test("core plugins: one id flips in either form, Obsidian's other plugins untouched", async () => {
  await openVault();
  settings.set("core-plugins.json", "graph", true);
  await settle();
  expect(JSON.parse(disk.obsidian!.get("core-plugins.json")!)).toEqual({ ...JSON.parse(OBSIDIAN["core-plugins.json"]), graph: true });
  await openVault({ "core-plugins.json": '[\n  "file-explorer",\n  "graph",\n  "sync"\n]' });
  settings.set("core-plugins.json", "graph", false);
  settings.set("core-plugins.json", "outline", true);
  await settle();
  expect(JSON.parse(disk.obsidian!.get("core-plugins.json")!)).toEqual(["file-explorer", "sync", "outline"]);
});

test("hotkeys: a command's hotkeys are set or put back, every other command (a plugin's too) kept", async () => {
  await openVault();
  settings.setHotkeys("graph:open", [{ modifiers: ["Mod"], key: "G" }]);
  settings.setHotkeys("daily-notes", null);
  await settle();
  const keys = JSON.parse(disk.obsidian!.get("hotkeys.json")!);
  expect(keys).toEqual({ "editor:toggle-bold": [], "some-plugin:command": [{ modifiers: ["Alt"], key: "K" }], "graph:open": [{ modifiers: ["Mod"], key: "G" }] });
  untouchedExcept("hotkeys.json");
});

test("property types: one name set or cleared inside Obsidian's types map", async () => {
  await openVault();
  settings.setPropertyType("due", "date");
  settings.setPropertyType("status", null);
  await settle();
  expect(JSON.parse(disk.obsidian!.get("types.json")!)).toEqual({ types: { aliases: "aliases", cssclasses: "multitext", tags: "tags", due: "date" } });
});

test("bookmarks: Obsidian's groups, searches and heading bookmarks survive an add, a remove and a move", async () => {
  await openVault();
  settings.editBookmarks([{ op: "add", item: { type: "file", ctime: 5, path: "Notes/New.md" } }]);
  settings.editBookmarks([{ op: "remove", path: "Inbox/Start.md" }]);
  settings.editBookmarks([{ op: "move", from: "People", to: "Contacts" }]);
  await settle();
  expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!)).toEqual({
    items: [
      { type: "group", ctime: 1733600000001, title: "People", items: [{ type: "folder", ctime: 1733600000002, path: "Contacts" }, { type: "file", ctime: 1733600000003, path: "People/Ada.md", subpath: "#Notes" }] },
      { type: "search", ctime: 1733600000004, query: "tag:#todo" },
      { type: "file", ctime: 5, path: "Notes/New.md" },
    ],
  });
  untouchedExcept("bookmarks.json");
});

test("graph settings go to Obsidian's graph.json; the local graph's stay in .grove", async () => {
  await openVault();
  settings.set("graph.json", "showArrow", true);
  settings.set("graph.json", "local", { localJumps: 2 });
  await settle();
  expect(JSON.parse(disk.obsidian!.get("graph.json")!)).toEqual({ ...JSON.parse(OBSIDIAN["graph.json"]), showArrow: true });
  expect(JSON.parse(disk.grove.get("graph.json")!)).toEqual({ local: { localJumps: 2 } });
});

test("a vault without .obsidian keeps everything in .grove, and no .obsidian file is ever written", async () => {
  await settings.load();
  expect(settings.obsidian).toBe(false);
  settings.set("app.json", "spellcheck", false);
  settings.setHotkeys("graph:open", [{ modifiers: ["Mod"], key: "G" }]);
  settings.editBookmarks([{ op: "add", item: { type: "file", ctime: 1, path: "A.md" } }]);
  await settle();
  expect(disk.writes.sort()).toEqual(["app.json", "bookmarks.json", "hotkeys.json"]);
  expect(JSON.parse(disk.grove.get("bookmarks.json")!)).toEqual({ items: [{ type: "file", ctime: 1, path: "A.md" }] });
  await settings.load();
  expect(settings.bookmarks).toEqual([{ type: "file", ctime: 1, path: "A.md" }]);
});
