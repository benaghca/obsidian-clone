// An Obsidian vault's settings, end to end through the settings store: each
// setting Grove shares with Obsidian is read from .obsidian, a change made in
// Grove is merged into Obsidian's file as it is when written (keys Grove
// doesn't know keep their values and order), files Grove didn't change are
// never written, a file Grove can't read or merge safely is never replaced,
// and Grove's own settings stay in .grove.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BookmarkOp } from "./obsidian";

// The backend: .grove files by name, the vault's .obsidian folder by name (null: no folder), and every write.
// `unreadable`: files whose read fails (not UTF-8, say). `afterRead`: runs once a read has
// returned, as another writer (Obsidian Sync, another window) would between Grove's read and write.
const disk = vi.hoisted(() => ({
  /** Extra microtask turns before a read returns, by config name: puts reads in a chosen order. */
  lag: new Map<string, number>(),
  /** The next .obsidian write fails with this (the backend's error text). */
  writeError: null as string | null,
  grove: new Map<string, string>(),
  obsidian: null as Map<string, string> | null,
  writes: [] as string[],
  refused: [] as string[],
  unreadable: new Set<string>(),
  afterRead: null as ((name: string) => void) | null,
  /** Each .obsidian file's version, as config_io.rs keeps it: up on every write or confirmation. */
  versions: new Map<string, number>(),
  confirms: [] as string[],
  /** Kept copies a stopped Grove left (config_io::versioned's `kept`). */
  kept: [] as string[],
  /** Hold the next read or write of one .obsidian file: as a reply, or a request, still on its way. */
  pause: null as null | { kind: "read" | "write"; file: string; gate: Promise<void>; reached: () => void },
}));
/** Wait at the pause point if it is armed for this read or write of `file`. */
async function held(kind: "read" | "write", file: string) {
  const pause = disk.pause;
  if (!pause || pause.kind !== kind || pause.file !== file) return;
  disk.pause = null;
  pause.reached();
  await pause.gate;
}
async function readObsidianFile(name: string) {
  for (let i = 0; i < (disk.lag.get(name) ?? 0); i++) await Promise.resolve();
  if (!disk.obsidian) throw new Error("no-obsidian-folder");
  const file = name.slice("obsidian/".length);
  if (disk.unreadable.has(file)) throw new Error(`not a settings file: ${name} isn't UTF-8`);
  const text = disk.obsidian.get(file) ?? null;
  const version = disk.versions.get(file) ?? 0;
  const after = disk.afterRead;
  disk.afterRead = null;
  after?.(file);
  await held("read", file);
  return { text, version, kept: disk.kept.slice() };
}
vi.mock("../api", () => ({
  api: {
    readConfig: async (name: string) => {
      if (name.startsWith("obsidian/")) return (await readObsidianFile(name)).text;
      for (let i = 0; i < (disk.lag.get(name) ?? 0); i++) await Promise.resolve();
      return disk.grove.get(name) ?? null;
    },
    readConfigVersioned: (name: string) => readObsidianFile(name),
    // As config_io::confirm: the file still holds `base` at that version; the version goes up.
    confirmConfig: async (name: string, base: { text: string | null; version: number }) => {
      if (!disk.obsidian) throw new Error("no-obsidian-folder");
      const file = name.slice("obsidian/".length);
      const version = disk.versions.get(file) ?? 0;
      if (version !== base.version || disk.unreadable.has(file) || (disk.obsidian.get(file) ?? null) !== base.text) {
        disk.refused.push(name);
        throw new Error("config-changed-on-disk");
      }
      disk.versions.set(file, version + 1);
      disk.confirms.push(name);
    },
    // As config_io::write_at: an .obsidian write lands only on the text it was merged onto, at its version.
    writeConfig: async (name: string, content: string, base?: { text: string | null; version?: number }) => {
      JSON.parse(content);
      if (!name.startsWith("obsidian/")) {
        disk.writes.push(name);
        disk.grove.set(name, content);
        return;
      }
      if (!disk.obsidian) throw new Error("no-obsidian-folder");
      const file = name.slice("obsidian/".length);
      if (!base) throw new Error("refused: no base");
      await held("write", file);
      if (disk.writeError) throw new Error(disk.writeError);
      const version = disk.versions.get(file) ?? 0;
      if (base.version !== undefined && base.version !== version) {
        disk.refused.push(name);
        throw new Error("config-changed-on-disk");
      }
      disk.versions.set(file, version + 1);
      if (disk.unreadable.has(file) || (disk.obsidian.get(file) ?? null) !== base.text) {
        disk.refused.push(name);
        throw new Error("config-changed-on-disk");
      }
      disk.writes.push(name);
      disk.obsidian.set(file, content);
    },
  },
}));
const notices = vi.hoisted(() => [] as unknown[]);
vi.mock("../shell/notice", () => ({ notice: (lines: unknown) => notices.push(lines) }));
// The store schedules its writes on window's timers.
(globalThis as { window?: unknown }).window ??= globalThis;

const { settings } = await import("./store");
const { FILES } = await import("./schema");
const { isSharedKey } = await import("./obsidian");
const { commitObsidianLane, flushHandoff, pendingObsidianEdits, resetHandoffForTests, restoreDurableHandoff, setConfigCapture } = await import("../vaultWrite");
const { resetBackendRootForTests, setBackendRoot, setPageVault } = await import("../vaultRoot");
const { unsealWrites } = await import("../saveSeal");
const { itemKey, HANDOFF_PREFIX } = await import("../handoffStore");
const { bindCloseFlush, flushOpenSaves } = await import("../quitFlush");
const { commitVaultSwitch, localSaveBus, resetVaultSwitchForTests } = await import("../vaultSwitch");
const { Bookmarks } = await import("../bookmarks");
const { walkBookmarks } = await import("./bookmarkTree");

function bookmarkRef(items: readonly unknown[], name: string) {
  let found: { sig: string; holds: string; whole: string; nth: number } | undefined;
  walkBookmarks(items, (item, ref) => {
    if (!found && (item.title === name || item.path === name)) found = ref;
  });
  if (!found) throw new Error(`no bookmark ${name}`);
  return found;
}

/** The webview's storage, as a map (`fail`: every write throws, as a full or disabled storage). */
function fakeStorage(fail = false) {
  const map = new Map<string, string>();
  const storage = {
    map,
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { if (fail) throw new Error("QuotaExceededError"); map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => map.clear(),
  };
  vi.stubGlobal("localStorage", storage);
  return storage;
}

/** A durable record another page left: edits to one .obsidian file, accepted at `at`. */
function record(storage: ReturnType<typeof fakeStorage>, page: string, vault: string, file: string, at: number, values: [string, unknown][]) {
  const key = itemKey(HANDOFF_PREFIX + page, "c", `${vault}\0obsidian/${file}`);
  storage.map.set(key, JSON.stringify({ vault, name: `obsidian/${file}`, text: JSON.stringify({ edits: 1, values, bookmarks: [] }), at }));
  return key;
}

/**
 * Another Grove window on the same vault: its own copy of the handoff module (its own page),
 * sharing this webview's storage and the backend.
 */
async function otherWindow() {
  vi.resetModules();
  const root = await import("../vaultRoot");
  root.setBackendRoot("/vault-a");
  return import("../vaultWrite");
}

const values = (entries: [string, unknown][]) => ({ values: new Map(entries), bookmarks: [] });

/** Arm a pause on the next read or write of one .obsidian file. */
function pauseNext(kind: "read" | "write", file: string) {
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const hit = new Promise<void>((resolve) => { reached = resolve; });
  disk.pause = { kind, file, gate, reached };
  return { release, hit };
}

const shown = (text: string) => notices.map(String).filter((n) => n.includes(text));

const handoffKeys = (storage: ReturnType<typeof fakeStorage>) => [...storage.map.keys()].filter((k) => k.startsWith(HANDOFF_PREFIX));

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
  broadcastDeliveries = 0;
  vi.stubGlobal("BroadcastChannel", CountingBroadcastChannel);
  disk.grove.clear();
  disk.obsidian = null;
  disk.writes.length = 0;
  disk.refused.length = 0;
  disk.unreadable.clear();
  disk.afterRead = null;
  disk.lag.clear();
  disk.writeError = null;
  disk.versions.clear();
  disk.confirms.length = 0;
  disk.kept = [];
  disk.pause = null;
  notices.length = 0;
});

afterEach(async () => {
  disk.unreadable.clear();
  unsealWrites();
  await settings.flush();
  vi.unstubAllGlobals();
  resetHandoffForTests();
  resetVaultSwitchForTests();
  resetBackendRootForTests();
  vi.useRealTimers();
});

/** Let the store's debounced write run. */
async function settle() {
  await vi.advanceTimersByTimeAsync(600);
  await settings.flush();
}

const realBroadcastChannel = globalThis.BroadcastChannel;
let broadcastDeliveries = 0;
/** Counts deliveries. A fixed wait can return before the message when the event loop is busy. */
class CountingBroadcastChannel extends realBroadcastChannel {
  override set onmessage(handler: ((this: BroadcastChannel, ev: MessageEvent) => void) | null) {
    super.onmessage = (event: MessageEvent) => {
      broadcastDeliveries += 1;
      handler?.call(this, event);
    };
  }
  override get onmessage() {
    return super.onmessage;
  }
}

/** Wait until a settings broadcast posted for this wait has been delivered. The counter has to move: two quiet turns alone can pass before the message arrives. Quiet time starts after that delivery, and a further delivery starts it over. */
function heard(): Promise<void> {
  const started = Date.now();
  const mark = broadcastDeliveries;
  let seen = mark;
  let quiet = 0;
  return new Promise((resolve, reject) => {
    const turn = () => {
      if (Date.now() - started > 1000) {
        reject(new Error("a settings broadcast did not settle"));
        return;
      }
      if (broadcastDeliveries !== seen) {
        seen = broadcastDeliveries;
        quiet = 0;
        setTimeout(turn, 0);
        return;
      }
      if (seen === mark) {
        setTimeout(turn, 0);
        return;
      }
      quiet += 1;
      if (quiet < 2) {
        setTimeout(turn, 0);
        return;
      }
      resolve();
    };
    setTimeout(turn, 0);
  });
}

test("each setting Grove shares with Obsidian is read from .obsidian", async () => {
  await openVault();
  expect(settings.obsidian).toBe(true);
  expect(settings.fresh).toBe(false);
  const app = settings.get("app.json");
  expect([app.newFileLocation, app.newFileFolderPath, app.attachmentFolderPath]).toEqual(["folder", "Inbox", "00 - System/Attachments"]);
  expect([app.useMarkdownLinks, app.newLinkFormat, app.alwaysUpdateLinks, app.promptDelete]).toEqual([false, "shortest", true, false]);
  expect([app.readableLineLength, app.spellcheck, app.defaultViewMode, app.showLineNumber]).toEqual([false, false, "preview", true]);
  // Grove's own: Obsidian's key for it isn't confirmed, so app.json's autoConvertHtml is left alone.
  expect(app.autoConvertHTML).toBe(true);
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

/** Two values Grove accepts for a key, neither its default: one to read, one to write back. */
function twoValues(spec: { default: unknown; valid(v: unknown): boolean }): [unknown, unknown] {
  const d = spec.default;
  const candidates: unknown[] =
    typeof d === "boolean"
      ? [!d, !d]
      : typeof d === "number"
        ? [d + 1, d + 2, d - 1, d / 2, 0.25, 0.75, 3, 7, 20, 100, 1.5]
        : typeof d === "string"
          ? ["preview", "hidden", "source", "folder", "current", "relative", "absolute", "none", "dark", "light", "#123456", "#abcdef", "Fira Code", "Inter", "Inbox/Sub", "D MMM YYYY", "x", "y"]
          : [["Archive/"], ["Old/", "Tmp/"], [{ query: "tag:#a", color: { a: 1, rgb: 255 } }], [{ query: "path:x", color: { a: 1, rgb: 0 } }]];
  const ok = candidates.filter((v) => spec.valid(v) && JSON.stringify(v) !== JSON.stringify(d));
  return typeof d === "boolean" ? [!d, d] : [ok[0], ok[1] ?? d];
}

const THEME_IN_OBSIDIAN: Record<string, string> = { dark: "obsidian", light: "moonstone", system: "system" };
const inObsidian = (file: string, key: string, v: unknown) => (file === "appearance.json" && key === "theme" ? THEME_IN_OBSIDIAN[v as string] : v);

test("every shared key: read from Obsidian's file, and a change written back into it with an unknown key kept", async () => {
  const shared = (Object.keys(FILES) as (keyof typeof FILES)[]).filter((file) => file !== "file-recovery.json");
  let keys = 0;
  for (const file of shared) {
    const spec = FILES[file] as Record<string, { default: unknown; valid(v: unknown): boolean }>;
    for (const [key, field] of Object.entries(spec)) {
      if (!isSharedKey(file, key)) continue;
      keys++;
      const [read, write] = twoValues(field);
      expect(read, `${file} ${key}`).not.toBeUndefined();
      const fixture = file === "core-plugins.json"
        ? JSON.stringify({ "unknown-plugin": true, [key]: read }, null, 2)
        : JSON.stringify({ futureKey: { keep: [1, "two"] }, [key]: inObsidian(file, key, read) }, null, 2);
      await openVault({ [file]: fixture });
      expect((settings.get(file) as Record<string, unknown>)[key], `read ${file} ${key}`).toEqual(read);
      disk.writes.length = 0;
      (settings.set as (f: string, k: string, v: unknown) => boolean)(file, key, write);
      await settle();
      expect(disk.writes, `${file} ${key}`).toEqual([`obsidian/${file}`]);
      const after = JSON.parse(disk.obsidian!.get(file)!);
      expect(after[key], `write ${file} ${key}`).toEqual(inObsidian(file, key, write));
      expect(Object.keys(after)[0]).toBe(file === "core-plugins.json" ? "unknown-plugin" : "futureKey");
      if (file !== "core-plugins.json") expect(after.futureKey).toEqual({ keep: [1, "two"] });
      expect(disk.grove.size, `${file} ${key}`).toBe(0);
    }
  }
  // app 23, appearance 8, core plugins, daily notes 4, templates 3, backlink, graph 20, note composer, canvas 2.
  expect(keys).toBeGreaterThan(70);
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

test("Grove's theme names become Obsidian's; HTML paste stays Grove's own, never a guessed key in app.json", async () => {
  await openVault();
  settings.set("app.json", "autoConvertHTML", false);
  settings.set("appearance.json", "theme", "dark");
  settings.set("appearance.json", "baseFontSize", 20);
  await settle();
  expect(JSON.parse(disk.obsidian!.get("appearance.json")!)).toEqual({ ...JSON.parse(OBSIDIAN["appearance.json"]), theme: "obsidian", baseFontSize: 20 });
  expect(JSON.parse(disk.grove.get("app.json")!)).toEqual({ autoConvertHTML: false });
  untouchedExcept("appearance.json");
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

test("a broken .obsidian file is never overwritten: the change applies and stays pending, a notice says so once, and it lands once the file is fixed", async () => {
  await openVault({ ...OBSIDIAN, "templates.json": '{ "folder": "Tem' });
  expect(settings.get("templates.json").folder).toBe("");
  settings.set("templates.json", "folder", "Templates");
  await settle();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(disk.writes).toEqual([]);
  expect(disk.obsidian!.get("templates.json")).toBe('{ "folder": "Tem');
  expect(settings.get("templates.json").folder).toBe("Templates");
  // One notice for the file (this test has no webview storage, which is said once too).
  expect(notices.map(String).filter((n) => n.includes(".obsidian/templates.json isn't valid JSON"))).toHaveLength(1);
  expect(settings.hasUnsaved()).toBe(true);
  // Sync brings a good copy: the pending change is merged onto it.
  disk.obsidian!.set("templates.json", '{\n  "folder": "T",\n  "dateFormat": "YYYY"\n}');
  await settle();
  expect(JSON.parse(disk.obsidian!.get("templates.json")!)).toEqual({ folder: "Templates", dateFormat: "YYYY" });
  expect(settings.hasUnsaved()).toBe(false);
});

test("an existing file that is empty, or holds the wrong kind of container, is refused, never replaced", async () => {
  const broken: Record<string, string> = {
    "app.json": "",
    "canvas.json": "  \n",
    "types.json": '{"types":["status"],"x":1}',
    "bookmarks.json": '{"items":{"0":{"type":"file","path":"A.md"}}}',
  };
  await openVault({ ...OBSIDIAN, ...broken });
  settings.set("app.json", "spellcheck", false);
  settings.set("canvas.json", "snapToGrid", false);
  settings.setPropertyType("due", "date");
  settings.editBookmarks([{ op: "add", item: { type: "file", ctime: 1, path: "B.md" } }]);
  await settle();
  expect(disk.writes).toEqual([]);
  for (const [name, text] of Object.entries(broken)) expect(disk.obsidian!.get(name), name).toBe(text);
  const said = notices.map(String).join("\n");
  expect(said).toContain(".obsidian/app.json is empty");
  expect(said).toContain(".obsidian/canvas.json is empty");
  expect(said).toContain("types.json holds types Grove can't read");
  expect(said).toContain("bookmarks.json holds bookmarks Grove can't read");
});

test("a file whose data a rewrite would alter (a big integer, integer-like keys) is refused; ordinary unknown values keep their values and order", async () => {
  const big = '{\n  "spellcheck": true,\n  "pluginCounter": 9007199254740993\n}';
  const ordered = '{\n  "showTags": false,\n  "b": 1,\n  "10": "ten",\n  "2": "two"\n}';
  await openVault({ ...OBSIDIAN, "app.json": big, "graph.json": ordered });
  settings.set("app.json", "spellcheck", false);
  settings.set("graph.json", "showTags", true);
  await settle();
  expect(disk.writes).toEqual([]);
  expect(disk.obsidian!.get("app.json")).toBe(big);
  expect(disk.obsidian!.get("graph.json")).toBe(ordered);
  expect(notices.map(String).join("\n")).toContain("number or key order Grove can't write back exactly");
  // Unknown keys of every JSON kind, in the file's order, survive a change byte for byte in value.
  const odd = '{"zeta":[1,2.5,-3e-7,{"k":null}],"spellcheck":true,"alpha":"\\u00e9\\n","10":2,"n":9007199254740992}';
  await openVault({ ...OBSIDIAN, "app.json": odd });
  settings.set("app.json", "spellcheck", false);
  await settle();
  // An array-index key ("10") moves to the front in JavaScript, so this one is refused too; without it, it goes through.
  expect(disk.obsidian!.get("app.json")).toBe(odd);
  const plain = '{"zeta":[1,2.5,-3e-7,{"k":null}],"spellcheck":true,"alpha":"\\u00e9\\n","n":9007199254740992}';
  await openVault({ ...OBSIDIAN, "app.json": plain });
  settings.set("app.json", "spellcheck", false);
  await settle();
  const after = disk.obsidian!.get("app.json")!;
  expect(Object.keys(JSON.parse(after))).toEqual(["zeta", "spellcheck", "alpha", "n"]);
  expect(JSON.parse(after)).toEqual({ ...JSON.parse(plain), spellcheck: false });
  expect(after).toContain("9007199254740992");
});

test("a number JavaScript would round, in any form (a decimal, an exponent), is refused rather than rewritten", async () => {
  for (const raw of ["9007199254740993.0", "90071992547409930e-1", "1.00000000000000001", "123456789012345678"]) {
    const text = `{\n  "spellcheck": true,\n  "pluginValue": ${raw}\n}`;
    disk.writes.length = 0;
    await openVault({ ...OBSIDIAN, "app.json": text });
    settings.set("app.json", "spellcheck", false);
    await settle();
    expect(disk.obsidian!.get("app.json"), raw).toBe(text);
    expect(disk.writes, raw).toEqual([]);
  }
  // Forms JavaScript writes back to the same value go through: 1.0 is 1, 2.50 is 2.5.
  await openVault({ ...OBSIDIAN, "app.json": '{"spellcheck":true,"a":1.0,"b":2.50,"c":1e2}' });
  settings.set("app.json", "spellcheck", false);
  await settle();
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toEqual({ spellcheck: false, a: 1, b: 2.5, c: 100 });
});

test("a file that becomes unreadable between open and save is not written, and the change waits until it reads again", async () => {
  await openVault();
  disk.unreadable.add("app.json");
  settings.set("app.json", "readableLineLength", true);
  await settle();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(disk.writes).toEqual([]);
  expect(disk.obsidian!.get("app.json")).toBe(OBSIDIAN["app.json"]);
  expect(settings.hasUnsaved()).toBe(true);
  disk.unreadable.delete("app.json");
  await settle();
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toEqual({ ...JSON.parse(OBSIDIAN["app.json"]), readableLineLength: true });
  expect(settings.hasUnsaved()).toBe(false);
});

test("a writer that changes the file between Grove's read and write is never overwritten: Grove reads and merges again", async () => {
  await openVault();
  // Sync changes another key just after Grove's read.
  disk.afterRead = (file) => {
    if (file === "daily-notes.json") disk.obsidian!.set(file, JSON.stringify({ ...JSON.parse(OBSIDIAN["daily-notes.json"]), folder: "Daily" }, null, 2));
  };
  settings.set("daily-notes.json", "autorun", true);
  await settle();
  expect(disk.refused).toEqual(["obsidian/daily-notes.json"]);
  expect(JSON.parse(disk.obsidian!.get("daily-notes.json")!)).toEqual({ folder: "Daily", format: "YYYY-MM-DD dddd", template: "00 - System/Templates/Daily", autorun: true });
  // Sync leaves half a file just after Grove's read: refused, then the merge refuses the broken file.
  disk.afterRead = (file) => disk.obsidian!.set(file, '{"folder": "Da');
  settings.set("daily-notes.json", "autorun", false);
  await settle();
  expect(disk.obsidian!.get("daily-notes.json")).toBe('{"folder": "Da');
  expect(settings.hasUnsaved()).toBe(true);
});

test("an edit is in the durable record as soon as it is made, and a recovered record is merged onto the file as it is when written", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  await openVault();
  settings.set("app.json", "readableLineLength", true);
  settings.setPropertyType("due", "date");
  // Before any write: both edits are in the webview's storage, as edits (never a copy of the file).
  const saved = handoffKeys(storage).map((k) => JSON.parse(storage.map.get(k)!));
  expect(saved.map((r) => r.name).sort()).toEqual(["obsidian/app.json", "obsidian/types.json"]);
  expect(JSON.parse(saved.find((r) => r.name === "obsidian/app.json").text)).toEqual({ edits: 1, values: [["readableLineLength", true]], bookmarks: [] });
  // The window goes away before writing (a crash). Meanwhile Sync changes both files.
  const synced = { ...JSON.parse(OBSIDIAN["app.json"]), spellcheck: true, newKeyFromSync: 1 };
  disk.obsidian!.set("app.json", JSON.stringify(synced, null, 2));
  disk.obsidian!.set("types.json", JSON.stringify({ types: { status: "text", mood: "text" } }, null, 2));
  // The next page: the record is read back, the view includes it, and the replay merges it.
  restoreDurableHandoff();
  await settings.load();
  expect(settings.get("app.json")).toMatchObject({ readableLineLength: true, spellcheck: true });
  expect(settings.propertyTypes).toEqual({ status: "text", mood: "text", due: "date" });
  expect(await flushHandoff()).toBe(true);
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toEqual({ ...synced, readableLineLength: true });
  expect(JSON.parse(disk.obsidian!.get("types.json")!)).toEqual({ types: { status: "text", mood: "text", due: "date" } });
  expect(handoffKeys(storage)).toEqual([]);
});

test("a recovered edit refused at startup never lands after a newer edit to the same file", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  record(storage, "old-page", "/vault-a", "app.json", 1, [["readableLineLength", true]]);
  restoreDurableHandoff();
  await openVault();
  // The replay at startup is refused (the file can't be read just then).
  disk.unreadable.add("app.json");
  expect(await flushHandoff()).toBe(true); // refused, but kept in the durable record: nothing is lost
  expect(handoffKeys(storage)).toHaveLength(1);
  disk.unreadable.delete("app.json");
  // A newer edit to the same key, made in this window, is written...
  settings.set("app.json", "readableLineLength", false);
  await settle();
  // ...and the older one is never written after it.
  await flushHandoff();
  await vi.advanceTimersByTimeAsync(30_000);
  await flushHandoff();
  expect(JSON.parse(disk.obsidian!.get("app.json")!).readableLineLength).toBe(false);
  expect(handoffKeys(storage)).toEqual([]);
});

test("several windows' records for one file are combined, oldest first, and each is removed once written", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  // Stored out of order: the newer record's key sorts first.
  record(storage, "a-newer", "/vault-a", "app.json", 200, [["spellcheck", true], ["tabSize", 2]]);
  record(storage, "z-older", "/vault-a", "app.json", 100, [["spellcheck", false], ["showLineNumber", false]]);
  record(storage, "m-other", "/vault-a", "canvas.json", 150, [["snapToGrid", false]]);
  restoreDurableHandoff();
  expect([...pendingObsidianEdits("/vault-a", "app.json")!.values]).toEqual([["spellcheck", true], ["showLineNumber", false], ["tabSize", 2]]);
  await openVault();
  expect(settings.get("app.json")).toMatchObject({ spellcheck: true, showLineNumber: false, tabSize: 2 });
  expect(await flushHandoff()).toBe(true);
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toEqual({ ...JSON.parse(OBSIDIAN["app.json"]), spellcheck: true, showLineNumber: false, tabSize: 2 });
  expect(JSON.parse(disk.obsidian!.get("canvas.json")!)).toEqual({ ...JSON.parse(OBSIDIAN["canvas.json"]), snapToGrid: false });
  expect(handoffKeys(storage)).toEqual([]);
});

test("a window that adds an edit while another window is writing its earlier one keeps it: only what was written is removed", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  await openVault();
  const other = await otherWindow();
  other.stageObsidianEdits("/vault-a", "app.json", values([["spellcheck", true]]));
  // This window picks up the other's record (as at startup) and writes it. While its write
  // reads the file, the other window accepts a newer edit to the same file...
  restoreDurableHandoff();
  disk.afterRead = (file) => {
    if (file !== "app.json") return;
    disk.afterRead = null;
    other.stageObsidianEdits("/vault-a", "app.json", values([["tabSize", 2]]));
  };
  expect(await flushHandoff()).toBe(true);
  // ...and then closes before writing it. The newer edit must still be there to write.
  restoreDurableHandoff();
  await flushHandoff();
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toMatchObject({ spellcheck: true, tabSize: 2 });
  expect(handoffKeys(storage)).toEqual([]);
});

test("two open windows: an older edit refused in one never lands over a newer edit the other saved", async () => {
  fakeStorage();
  setBackendRoot("/vault-a");
  await openVault();
  const other = await otherWindow();
  // This window's edit is refused: the file can't be read just then.
  disk.unreadable.add("app.json");
  settings.set("app.json", "spellcheck", true);
  await settle();
  expect(JSON.parse(disk.obsidian!.get("app.json")!).spellcheck).toBe(false);
  // The file reads again; the other window (open all along) sets the same key, later, and saves.
  disk.unreadable.delete("app.json");
  vi.setSystemTime(Date.now() + 1_000);
  other.stageObsidianEdits("/vault-a", "app.json", values([["spellcheck", false], ["tabSize", 8]]));
  expect(await other.commitObsidianLane("/vault-a", "app.json")).toMatchObject({ ok: true });
  // This window's retries come later. The newer value stays.
  await vi.advanceTimersByTimeAsync(60_000);
  await settings.flush();
  await flushHandoff();
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toMatchObject({ spellcheck: false, tabSize: 8 });
});

test("edits apply in the order they were accepted, across windows, not by when a window's first edit was", async () => {
  fakeStorage();
  setBackendRoot("/vault-a");
  await openVault({ ...OBSIDIAN, "app.json": "{broken" });
  const other = await otherWindow();
  const start = Date.now();
  vi.setSystemTime(start + 1_000);
  settings.set("app.json", "tabSize", 1);
  vi.setSystemTime(start + 2_000);
  other.stageObsidianEdits("/vault-a", "app.json", values([["tabSize", 2]]));
  vi.setSystemTime(start + 3_000);
  settings.set("app.json", "tabSize", 3);
  await settle();
  // Both windows close; the file is fixed; the next start writes what was accepted last.
  disk.obsidian!.set("app.json", "{}");
  restoreDurableHandoff();
  expect(await flushHandoff()).toBe(true);
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toEqual({ tabSize: 3 });
});

test("a failure Grove can't get past is shown once: an unreadable file, a drive that can't swap, a kept copy, full storage", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  await openVault();
  disk.unreadable.add("app.json");
  settings.set("app.json", "spellcheck", true);
  await settle();
  await vi.advanceTimersByTimeAsync(30_000);
  await settings.flush();
  expect(notices.map(String).filter((n) => n.includes("couldn't read .obsidian/app.json"))).toHaveLength(1);
  disk.unreadable.delete("app.json");
  disk.writeError = "config-no-safe-replace";
  settings.set("app.json", "tabSize", 2);
  await settle();
  await vi.advanceTimersByTimeAsync(30_000);
  await settings.flush();
  expect(notices.map(String).filter((n) => n.includes("can't swap files in one step"))).toHaveLength(1);
  disk.writeError = "config-kept-copy: obsidian/types.json changed while Grove wrote it; the other version is kept as .obsidian/.types.json.1.2.grove-kept";
  settings.setPropertyType("due", "date");
  await settle();
  expect(notices.map(String).find((n) => n.includes("Another program changed .obsidian/types.json"))).toContain(".types.json.1.2.grove-kept");
  disk.writeError = null;
  await vi.advanceTimersByTimeAsync(60_000);
  await settings.flush();
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toMatchObject({ spellcheck: true, tabSize: 2 });
  // Storage refuses to keep an edit: said once, not per change.
  vi.spyOn(storage, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
  settings.set("app.json", "spellcheck", false);
  settings.set("app.json", "spellcheck", true);
  expect(notices.map(String).filter((n) => n.includes("couldn't keep this change to .obsidian/app.json"))).toHaveLength(1);
});

test("a read that comes back after another window wrote never counts a newer edit as already on disk", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  await openVault({ ...OBSIDIAN, "app.json": '{"spellcheck":true}' });
  const other = await otherWindow();
  other.stageObsidianEdits("/vault-a", "app.json", values([["spellcheck", false]]));
  // This window starts writing that edit; its read of the file (spellcheck: true) comes back late.
  const paused = pauseNext("read", "app.json");
  const mine = commitObsidianLane("/vault-a", "app.json");
  await paused.hit;
  // Meanwhile the other window writes false, then accepts an edit back to true.
  expect(await other.commitObsidianLane("/vault-a", "app.json")).toMatchObject({ ok: true, wrote: true });
  other.stageObsidianEdits("/vault-a", "app.json", values([["spellcheck", true]]));
  // The late read says true, so the newer edit looks done. It isn't: the file says false.
  paused.release();
  expect(await mine).toMatchObject({ ok: true });
  await flushHandoff();
  expect(JSON.parse(disk.obsidian!.get("app.json")!).spellcheck).toBe(true);
  expect(handoffKeys(storage)).toEqual([]);
});

test("a write merged onto a read another window has since confirmed is refused: a newer edit back is never undone", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  await openVault({ ...OBSIDIAN, "app.json": '{"spellcheck":true}' });
  const other = await otherWindow();
  // This window sets spellcheck to false; its write (merged onto spellcheck: true) is on its way...
  const paused = pauseNext("write", "app.json");
  settings.set("app.json", "spellcheck", false);
  await vi.advanceTimersByTimeAsync(600);
  await paused.hit;
  // ...when the other window accepts an edit back to true. The file already says true.
  other.stageObsidianEdits("/vault-a", "app.json", values([["spellcheck", true]]));
  expect(await other.commitObsidianLane("/vault-a", "app.json")).toMatchObject({ ok: true, wrote: false });
  // The first write arrives after that, merged onto the same text. It must not land.
  paused.release();
  await settle();
  await flushHandoff();
  expect(JSON.parse(disk.obsidian!.get("app.json")!).spellcheck).toBe(true);
  expect(handoffKeys(storage)).toEqual([]);
});

test("an edit only a replay writes still says why it can't be saved: a drive that can't swap, a kept copy", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  record(storage, "old-page", "/vault-a", "app.json", 1, [["spellcheck", true]]);
  restoreDurableHandoff();
  await openVault();
  disk.writeError = "config-no-safe-replace";
  await flushHandoff();
  expect(shown("can't swap files in one step")).toHaveLength(1);
  // The background retry meets another writer; Grove keeps their version and says where.
  disk.writeError = "config-kept-copy: obsidian/app.json changed while Grove wrote it; the other version is kept as .obsidian/.app.json.1.2.grove-kept";
  await vi.advanceTimersByTimeAsync(60_000);
  expect(shown(".app.json.1.2.grove-kept")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(shown(".app.json.1.2.grove-kept")).toHaveLength(1);
});

test("a kept copy a stopped Grove left is named once when the vault opens, and left alone", async () => {
  disk.kept = [".obsidian/.app.json.4294967295.7.grove-kept"];
  await openVault();
  await vi.advanceTimersByTimeAsync(0);
  expect(shown(".obsidian/.app.json.4294967295.7.grove-kept")).toHaveLength(1);
  await openVault();
  await vi.advanceTimersByTimeAsync(0);
  expect(shown(".obsidian/.app.json.4294967295.7.grove-kept")).toHaveLength(1);
  expect(disk.writes).toEqual([]);
});

test("closing the window keeps an edit Obsidian's file refused, through the real close path, and writes it at the next open", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  await openVault({ ...OBSIDIAN, "bookmarks.json": "{broken" });
  settings.editBookmarks([{ op: "add", item: { type: "file", ctime: 1, path: "Kept.md" } }]);
  const destroy = vi.fn(async () => {});
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(async () => true), 2_000);
  const closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(3_000);
  await closing;
  expect(destroy).toHaveBeenCalledOnce();
  expect(disk.obsidian!.get("bookmarks.json")).toBe("{broken");
  expect(handoffKeys(storage)).toHaveLength(1);
  // The next start (memory gone, storage kept), once Sync has fixed the file.
  disk.obsidian!.set("bookmarks.json", '{"items":[]}');
  restoreDurableHandoff();
  expect(await flushHandoff()).toBe(true);
  expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!)).toEqual({ items: [{ type: "file", ctime: 1, path: "Kept.md" }] });
  expect(handoffKeys(storage)).toEqual([]);
});

test("a close that can keep nothing (storage refuses) leaves the window open unless the user discards", async () => {
  fakeStorage(true);
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  await openVault({ ...OBSIDIAN, "app.json": "{broken" });
  settings.set("app.json", "spellcheck", false);
  const destroy = vi.fn(async () => {});
  const discard = vi.fn(async () => false);
  let handler!: (event: { preventDefault(): void }) => void | Promise<void>;
  await bindCloseFlush({ onCloseRequested: async (next) => { handler = next; }, destroy }, () => flushOpenSaves(async () => true), 2_000, undefined, discard);
  let closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(3_000);
  await closing;
  expect(discard).toHaveBeenCalledOnce();
  expect(destroy).not.toHaveBeenCalled();
  expect(settings.get("app.json").spellcheck).toBe(false);
  // Asked again, the user chooses to discard.
  discard.mockResolvedValueOnce(true);
  closing = handler({ preventDefault() {} });
  await vi.advanceTimersByTimeAsync(3_000);
  await closing;
  expect(destroy).toHaveBeenCalledOnce();
});

test("a vault switch goes ahead while Obsidian's file refuses an edit, and the edit is kept for that vault", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  setConfigCapture(() => settings.pendingText());
  await openVault({ ...OBSIDIAN, "app.json": "{broken" });
  settings.set("app.json", "spellcheck", false);
  await settle();
  expect(disk.obsidian!.get("app.json")).toBe("{broken");
  const reload = vi.fn();
  const switched = commitVaultSwitch("/vault-b", false, {
    flushNotes: async () => true,
    dirty: () => false,
    vault: () => "/vault-a",
    open: async () => ({ path: "/vault-b", name: "B" }),
    reload,
  }, { bus: localSaveBus(), others: [], self: "main" });
  await vi.advanceTimersByTimeAsync(5_000);
  await expect(switched).resolves.toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  expect(handoffKeys(storage).map((k) => JSON.parse(storage.map.get(k)!).name)).toEqual(["obsidian/app.json"]);
  // Back in vault A (a new page: memory gone, storage kept), with the file fixed: the edit lands.
  unsealWrites();
  setBackendRoot("/vault-a");
  disk.obsidian!.set("app.json", '{"spellcheck":true}');
  restoreDurableHandoff();
  expect(await flushHandoff()).toBe(true);
  expect(JSON.parse(disk.obsidian!.get("app.json")!)).toEqual({ spellcheck: false });
});

for (const groveLast of [true, false]) {
  test(`bookmark migration writes to Obsidian's file even with an old .grove bookmarks.json beside it (${groveLast ? ".grove" : ".obsidian"} read last)`, async () => {
    const storage = fakeStorage();
    setBackendRoot("/vault-a");
    setPageVault("/vault-a");
    // The old build's list, and an old .grove/bookmarks.json that already holds the same path.
    storage.map.set("grove.bookmarks:/vault-a", JSON.stringify(["Projects/A.md"]));
    disk.grove.set("bookmarks.json", JSON.stringify({ items: [{ type: "file", ctime: 1, path: "Projects/A.md" }] }));
    disk.lag.set(groveLast ? "bookmarks.json" : "obsidian/bookmarks.json", 30);
    await openVault();
    const ws = { vault: { path: "/vault-a", files: [], entry: () => null }, onMove: () => {} };
    new Bookmarks(ws as never).load();
    // Not deleted before Obsidian's file holds it.
    expect(storage.map.has("grove.bookmarks:/vault-a")).toBe(true);
    await settle();
    expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items.map((i: { path?: string }) => i.path)).toContain("Projects/A.md");
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.map.has("grove.bookmarks:/vault-a")).toBe(false);
  });
}

test("whenSaved waits until the change is on disk: not while the file is refused", async () => {
  await openVault({ ...OBSIDIAN, "bookmarks.json": "{broken" });
  settings.editBookmarks([{ op: "add", item: { type: "file", ctime: 1, path: "A.md" } }]);
  let saved = false;
  void settings.whenSaved("bookmarks.json").then(() => (saved = true));
  await settle();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(saved).toBe(false);
  disk.obsidian!.set("bookmarks.json", '{"items":[]}');
  await settle();
  expect(saved).toBe(true);
  expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!)).toEqual({ items: [{ type: "file", ctime: 1, path: "A.md" }] });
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

test("bookmarks: a rename carries a note's heading bookmark too, when that is its only one (S1208 TG)", async () => {
  await openVault();
  let moved: (swap: (path: string) => string) => void = () => {};
  new Bookmarks({ vault: { path: "/vault-a", files: [], entry: () => null }, onMove: (fn: typeof moved) => { moved = fn; } } as never);
  moved((path) => (path === "People/Ada.md" ? "People/Ada Park.md" : path));
  await settle();
  const [, people] = JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  expect(people.items).toEqual([{ type: "folder", ctime: 1733600000002, path: "People" }, { type: "file", ctime: 1733600000003, path: "People/Ada Park.md", subpath: "#Notes" }]);
});

test("bookmarks: the view's tree has groups, titles, headings and searches, without what is gone", async () => {
  await openVault();
  const entry = (path: string) => (path === "People/Ada.md" ? { path, is_dir: false } : undefined);
  const bookmarks = new Bookmarks({ vault: { path: "/vault-a", files: [], entry }, onMove: () => {} } as never);
  bookmarks.load();
  const named = (nodes: ReturnType<typeof bookmarks.tree>): unknown => nodes.map((n) => [n.kind, n.label, ...(n.children ? [named(n.children)] : [])]);
  // The folder "People" and the note "Inbox/Start.md" are not in this vault: left out, and kept in the file.
  expect(named(bookmarks.tree())).toEqual([["group", "People", [["heading", "Ada#Notes"]]], ["search", "tag:#todo"]]);
  bookmarks.edit({ op: "title", item: bookmarks.tree()[1].ref, title: "To do" });
  await settle();
  expect(named(bookmarks.tree())).toEqual([["group", "People", [["heading", "Ada#Notes"]]], ["search", "To do"]]);
  expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items.map((i: { path?: string; title?: string }) => i.title ?? i.path)).toEqual(["Inbox/Start.md", "People", "To do"]);
});

test("bookmarks: what another app does to a group between an edit and its save is never lost with it (S1208 TG r1)", async () => {
  const file = (path: string) => ({ type: "file", ctime: 7, path });
  const open = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }));
    await settings.load();
    const bookmarks = new Bookmarks({ vault: { path: "/vault-a", files: [], entry: (path: string) => (path === "Gone.md" ? undefined : { path, is_dir: false }) }, onMove: () => {} } as never);
    bookmarks.load();
    return bookmarks;
  };
  const written = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }));
    await settle();
    return JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  };
  await openVault();
  const work = { type: "group", ctime: 1, title: "Work" };
  // An empty group removed here, filled there.
  let bookmarks = await open([file("A.md"), { ...work, items: [] }]);
  expect(bookmarks.edit({ op: "drop", item: bookmarks.tree()[1].ref })).toBe(true);
  const filled = [file("A.md"), { ...work, items: [file("New.md")] }];
  expect(await written(filled)).toEqual(filled);
  // And the view has it again.
  expect(settings.bookmarks).toEqual(filled);
  // An entry moved into a group here, which there can't be read any more.
  bookmarks = await open([file("A.md"), { ...work, items: [] }]);
  bookmarks.edit({ op: "place", item: bookmarks.tree()[0].ref, into: bookmarks.tree()[1].ref, before: null });
  const broken = [file("A.md"), { ...work, items: "?" }];
  expect(await written(broken)).toEqual(broken);
  // A group says how much it holds, shown or not.
  bookmarks = await open([{ ...work, items: [file("Gone.md"), { type: "plugin-thing" }, { type: "group", ctime: 2, title: "In", items: [file("A.md")] }] }]);
  expect(bookmarks.tree()[0]).toMatchObject({ holds: 4, children: [{ holds: 1 }] });
  expect(bookmarks.tree()[0].children).toHaveLength(1);
});

test("bookmarks: a new group named at once is made once when its edits are written twice; two made in the same moment stay two (S1208 TG r2)", async () => {
  const storage = fakeStorage();
  setBackendRoot("/vault-a");
  await openVault();
  disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ type: "file", ctime: 7, path: "A.md" }] }));
  await settings.load();
  const bookmarks = new Bookmarks({ vault: { path: "/vault-a", files: [], entry: (path: string) => ({ path, is_dir: false }) }, onMove: () => {} } as never);
  bookmarks.load();
  bookmarks.add({ type: "group", items: [], title: "New group" });
  bookmarks.edit({ op: "title", item: bookmarks.tree()[1].ref, title: "Work" });
  bookmarks.edit({ op: "place", item: bookmarks.tree()[0].ref, into: bookmarks.tree()[1].ref, before: null });
  // Grove's clock stands still here.
  bookmarks.add({ type: "group", items: [], title: "New group" });
  bookmarks.edit({ op: "title", item: bookmarks.tree()[1].ref, title: "Play" });
  const left = handoffKeys(storage).map((key) => [key, storage.map.get(key)!] as const);
  expect(left).toHaveLength(5);
  await settle();
  expect(handoffKeys(storage)).toEqual([]);
  const text = disk.obsidian!.get("bookmarks.json")!;
  const items = JSON.parse(text).items as { title: string; ctime: number; items: { path: string }[] }[];
  expect(items.map((g) => [g.title, g.items.map((i) => i.path)])).toEqual([["Work", ["A.md"]], ["Play", []]]);
  expect(items[0].ctime).not.toBe(items[1].ctime);
  // As if Grove had stopped before it could note that they were written: the next start has the same edits again.
  for (const [key, value] of left) storage.map.set(key, value);
  restoreDurableHandoff();
  await settings.load();
  expect(settings.bookmarks).toEqual(items);
  expect(await flushHandoff()).toBe(true);
  expect(disk.obsidian!.get("bookmarks.json")).toBe(text);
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

test("adopting a written bookmark list keeps that snapshot, and a batch the snapshot does not cover", async () => {
  // BroadcastChannel delivery is a real task; the file's fake clock would hold it.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const paths = () => settings.bookmarks.map((item) => (item as { path?: string }).path);
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file("A.md", 1)] }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      // Heard from another window, never staged here, so this save's snapshot does not contain it.
      channel.postMessage({
        vault: "/vault-a",
        changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "add", item: file("Y.md", 2) }], at: 1, writer: "other-window" }],
      });
      await heard();
      expect(paths()).toEqual(["A.md", "Y.md"]);
      settings.editBookmarks([{ op: "add", item: file("Z.md", 3) }]);
      // Obsidian changed the file after it was read. The write merges this window's add onto that.
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [file("A.md", 1), file("E.md", 4)] }, null, 2));
      await settings.flush();
      expect(paths()).toEqual(["A.md", "E.md", "Z.md", "Y.md"]);
      settings.editBookmarks([{ op: "add", item: file("W.md", 5) }]);
      expect(paths()).toEqual(["A.md", "E.md", "Z.md", "Y.md", "W.md"]);
      channel.postMessage({
        vault: "/vault-a",
        changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "add", item: file("V.md", 6) }], at: 9e15, writer: "remote-window" }],
      });
      await heard();
      expect(paths()).toEqual(["A.md", "E.md", "Z.md", "Y.md", "W.md", "V.md"]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("adopting a snapshot keeps a pending add when the rename of it never landed", async () => {
  // A adds X and has not saved it. B receives that add and renames X. The disk holds only external E,
  // so the rename has nothing to apply to. Adopting E must not drop A's add.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const paths = () => settings.bookmarks.map((item) => (item as { path?: string }).path);
  const addX = { file: "bookmarks.json", key: "items", value: [{ op: "add", item: file("X.md", 1) }], at: 1, writer: "window-a" };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [] }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      channel.postMessage({ vault: "/vault-a", changes: [addX] });
      await heard();
      expect(paths()).toEqual(["X.md"]);
      settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
      expect(paths()).toEqual(["Y.md"]);
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [file("E.md", 2)] }, null, 2));
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual([file("E.md", 2)]);
      expect(paths()).toEqual(["E.md", "Y.md"]);
      // The add is already in the replay. Delivering it again must not duplicate Y or be required to restore it.
      channel.postMessage({ vault: "/vault-a", changes: [addX] });
      await heard();
      expect(paths()).toEqual(["E.md", "Y.md"]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("adopting a written bookmark list does not resurrect a bookmark removed after an older remote add", async () => {
  // Window A adds X and saves it. Window B receives that add, then removes X. Obsidian adds E on its own.
  // B's write contains E and not X. Adopting that snapshot must not replay A's older add on top of the removal.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const paths = () => settings.bookmarks.map((item) => (item as { path?: string }).path);
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [] }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      channel.postMessage({
        vault: "/vault-a",
        changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "add", item: file("X.md", 1) }], at: 1, writer: "window-a" }],
      });
      await heard();
      expect(paths()).toEqual(["X.md"]);
      settings.editBookmarks([{ op: "remove", path: "X.md" }]);
      expect(paths()).toEqual([]);
      // A's saved file, plus E from Obsidian. B's removal is the only edit this window stages.
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [file("X.md", 1), file("E.md", 2)] }, null, 2));
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual([file("E.md", 2)]);
      expect(paths()).toEqual(["E.md"]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a late older add after adoption does not resurrect a removed bookmark", async () => {
  // B removes X and adopts E without X before A's saved add arrives. The removal is no longer in the
  // replay list. The late add is still older than that removal, so X stays gone. An unrelated late
  // batch and a genuinely newer re-add still apply.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const paths = () => settings.bookmarks.map((item) => (item as { path?: string }).path);
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file("X.md", 1)] }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      expect(paths()).toEqual(["X.md"]);
      settings.editBookmarks([{ op: "remove", path: "X.md" }]);
      expect(paths()).toEqual([]);
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [file("X.md", 1), file("E.md", 2)] }, null, 2));
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual([file("E.md", 2)]);
      expect(paths()).toEqual(["E.md"]);
      channel.postMessage({
        vault: "/vault-a",
        changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "add", item: file("X.md", 1) }], at: 1, writer: "window-a" }],
      });
      await heard();
      expect(paths()).toEqual(["E.md"]);
      channel.postMessage({
        vault: "/vault-a",
        changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "add", item: file("U.md", 3) }], at: 2, writer: "window-c" }],
      });
      await heard();
      expect(paths()).toEqual(["E.md", "U.md"]);
      channel.postMessage({
        vault: "/vault-a",
        changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "add", item: file("X.md", 4) }], at: 9e15, writer: "window-a" }],
      });
      await heard();
      expect(paths()).toEqual(["E.md", "U.md", "X.md"]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a landed title does not discard a pending move into a group", async () => {
  // A moves X into group G and has not saved it. B receives that move and renames X.
  // The adopted snapshot has the renamed X still at the top, plus external E.
  // The title must not drop A's placement: X keeps the new title and ends inside G.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const initial = [file("X.md", 1), group];
  const place = { op: "place" as const, item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: null };
  const placeChange = { file: "bookmarks.json", key: "items", value: [place], at: 1, writer: "window-a" };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      channel.postMessage({ vault: "/vault-a", changes: [placeChange] });
      await heard();
      expect(settings.bookmarks).toEqual([{ ...group, items: [file("X.md", 1)] }]);
      settings.editBookmarks([{ op: "title", item: bookmarkRef(initial, "X.md"), title: "New" }]);
      const titled = file("X.md", 1, "New");
      expect(settings.bookmarks).toEqual([{ ...group, items: [titled] }]);
      const snapshot = [titled, group, file("E.md", 2)];
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(snapshot);
      const placed = [{ ...group, items: [titled] }, file("E.md", 2)];
      expect(settings.bookmarks).toEqual(placed);
      channel.postMessage({ vault: "/vault-a", changes: [placeChange] });
      await heard();
      expect(settings.bookmarks).toEqual(placed);
      settings.editBookmarks([{ op: "add", item: file("W.md", 5) }]);
      expect(settings.bookmarks).toEqual([...placed, file("W.md", 5)]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a remove and re-add in one batch keep the re-added bookmark", async () => {
  // [remove X, add X] is one batch. The adopted snapshot has the replacement X plus external E.
  // The add is already there, and the remove is earlier in the same batch, so replaying it must not delete X.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file("X.md", 1)] }, null, 2) });
    settings.editBookmarks([
      { op: "remove", path: "X.md" },
      { op: "add", item: file("X.md", 4) },
    ]);
    expect(settings.bookmarks).toEqual([file("X.md", 4)]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [file("X.md", 1), file("E.md", 2)] }, null, 2));
    await settings.flush();
    const written = [file("E.md", 2), file("X.md", 4)];
    expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(written);
    expect(settings.bookmarks).toEqual(written);
    settings.editBookmarks([{ op: "add", item: file("W.md", 5) }]);
    expect(settings.bookmarks).toEqual([...written, file("W.md", 5)]);
  } finally {
    settings.leaveWindows();
  }
});

test("removing a group rejects an older insert into it or a group inside it", async () => {
  // B drops G, which holds H. An older insert of X into G, or of D into H, must not come back at the root.
  // An older insert that was not aimed at those groups still applies, and so does a newer insert into G.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [] as unknown[] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const initial = [groupG];
  const insert = (path: string, ctime: number, into: string | null) => ({
    op: "insert" as const,
    item: file(path, ctime),
    into: into ? bookmarkRef(initial, into) : null,
  });
  const deliver = (channel: BroadcastChannel, op: ReturnType<typeof insert>, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(initial, "G") }]);
      expect(settings.bookmarks).toEqual([]);
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [...initial, file("E.md", 2)] }, null, 2));
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual([file("E.md", 2)]);
      expect(settings.bookmarks).toEqual([file("E.md", 2)]);
      await deliver(channel, insert("R.md", 3, null), 1, "window-a");
      expect(settings.bookmarks).toEqual([file("E.md", 2), file("R.md", 3)]);
      await deliver(channel, insert("X.md", 4, "G"), 2, "window-a");
      expect(settings.bookmarks).toEqual([file("E.md", 2), file("R.md", 3)]);
      await deliver(channel, insert("D.md", 5, "H"), 3, "window-b");
      expect(settings.bookmarks).toEqual([file("E.md", 2), file("R.md", 3)]);
      await deliver(channel, insert("U.md", 6, "G"), 9e15, "window-a");
      expect(settings.bookmarks).toEqual([file("E.md", 2), file("R.md", 3), file("U.md", 6)]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("dropping a group records absence floors when the flush matches the list on screen", async () => {
  // B drops G, which holds H, and nothing else changes the file. The written list is the one already
  // on screen, so reconciliation used to skip the absence floors. An older insert into H would then
  // replay before the drop, change what G holds, and both groups would come back. An older insert at
  // the top still applies, and so does a newer insert into G.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [] as unknown[] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const initial = [groupG];
  const insert = (path: string, ctime: number, into: string | null) => ({
    op: "insert" as const,
    item: file(path, ctime),
    into: into ? bookmarkRef(initial, into) : null,
  });
  const deliver = (channel: BroadcastChannel, op: ReturnType<typeof insert>, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(initial, "G") }]);
      expect(settings.bookmarks).toEqual([]);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual([]);
      expect(settings.bookmarks).toEqual([]);
      await deliver(channel, insert("R.md", 3, null), 1, "window-a");
      expect(settings.bookmarks).toEqual([file("R.md", 3)]);
      await deliver(channel, insert("X.md", 4, "G"), 2, "window-a");
      expect(settings.bookmarks).toEqual([file("R.md", 3)]);
      await deliver(channel, insert("D.md", 5, "H"), 3, "window-b");
      expect(settings.bookmarks).toEqual([file("R.md", 3)]);
      await deliver(channel, insert("U.md", 6, "G"), 9e15, "window-a");
      expect(settings.bookmarks).toEqual([file("R.md", 3), file("U.md", 6)]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a landed insert into a group does not discard another insert into that group", async () => {
  // A inserts X into G and has not saved it. B inserts Y into G, and that write lands.
  // Y must not suppress X through the shared group. An insert of Z that arrives only after the snapshot still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const group = (items: unknown[]) => ({ type: "group" as const, ctime: 10, title: "G", items });
  const initial = [group([])];
  const insert = (path: string, ctime: number) => ({ op: "insert" as const, item: file(path, ctime), into: bookmarkRef(initial, "G") });
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [insert("X.md", 1)], at: 1, writer: "window-a" }] });
      await heard();
      expect(settings.bookmarks).toEqual([group([file("X.md", 1)])]);
      settings.editBookmarks([insert("Y.md", 2)]);
      expect(settings.bookmarks).toEqual([group([file("X.md", 1), file("Y.md", 2)])]);
      const landed = [group([file("Y.md", 2)]), file("E.md", 3)];
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [group([]), file("E.md", 3)] }, null, 2));
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(landed);
      const withX = [group([file("Y.md", 2), file("X.md", 1)]), file("E.md", 3)];
      expect(settings.bookmarks).toEqual(withX);
      channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [insert("Z.md", 4)], at: 2, writer: "window-c" }] });
      await heard();
      expect(settings.bookmarks).toEqual([group([file("Y.md", 2), file("X.md", 1), file("Z.md", 4)]), file("E.md", 3)]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a pending placement follows a group and an anchor after they are renamed", async () => {
  // A moves X into G, before Y. The adopted file has renamed G to H and Y to Why, and X is still outside.
  // The placement has to land X inside H, before Why. The titles themselves are already in the file.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const y = file("Y.md", 2);
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [y] };
  const initial = [file("X.md", 1), groupG];
  const place = { op: "place" as const, item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: bookmarkRef(initial, "Y.md") };
  const placeChange = { file: "bookmarks.json", key: "items", value: [place], at: 1, writer: "window-a" };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      channel.postMessage({ vault: "/vault-a", changes: [placeChange] });
      await heard();
      expect(settings.bookmarks).toEqual([{ ...groupG, items: [file("X.md", 1), y] }]);
      settings.editBookmarks([
        { op: "title", item: bookmarkRef(initial, "G"), title: "H" },
        { op: "title", item: bookmarkRef(initial, "Y.md"), title: "Why" },
      ]);
      const why = file("Y.md", 2, "Why");
      const groupH = { type: "group" as const, ctime: 10, title: "H", items: [why] };
      expect(settings.bookmarks).toEqual([{ ...groupH, items: [file("X.md", 1), why] }]);
      const snapshot = [file("X.md", 1), groupH, file("E.md", 3)];
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(snapshot);
      const placed = [{ ...groupH, items: [file("X.md", 1), why] }, file("E.md", 3)];
      expect(settings.bookmarks).toEqual(placed);
      channel.postMessage({ vault: "/vault-a", changes: [placeChange] });
      await heard();
      expect(settings.bookmarks).toEqual(placed);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a placement already satisfied after a rename is not replayed onto a later snapshot", async () => {
  // This window placed X into G. The file that lands has renamed both, and X is already inside H.
  // That placement is done. A later file that takes X back out is not overridden by it.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const initial = [file("X.md", 1), group];
  const renamed = file("X.md", 1, "New");
  const groupH = { type: "group" as const, ctime: 10, title: "H", items: [renamed] };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: null }]);
    expect(settings.bookmarks).toEqual([{ ...group, items: [file("X.md", 1)] }]);
    const satisfied = [groupH, file("E.md", 2)];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: satisfied }, null, 2));
    await settings.flush();
    expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(satisfied);
    expect(settings.bookmarks).toEqual(satisfied);
    settings.editBookmarks([{ op: "add", item: file("W.md", 5) }]);
    const outside = [renamed, { ...groupH, items: [] }, file("F.md", 3)];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: outside }, null, 2));
    await settings.flush();
    const kept = [...outside, file("W.md", 5)];
    expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(kept);
    expect(settings.bookmarks).toEqual(kept);
  } finally {
    settings.leaveWindows();
  }
});

test("an old placement does not move a bookmark added again with another creation time", async () => {
  // A placed X (ctime 1) into G. X was removed and added again (ctime 4). The placement stays,
  // because a removal and a re-add do not supersede it, but it must not move the new X.
  // When the original is in the file again, renamed, that one moves and the new one stays.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const initial = [file("X.md", 1), group];
  const place = { op: "place" as const, item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: null };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [place], at: 1, writer: "window-a" }] });
      await heard();
      expect(settings.bookmarks).toEqual([{ ...group, items: [file("X.md", 1)] }]);
      settings.editBookmarks([
        { op: "remove", path: "X.md" },
        { op: "add", item: file("X.md", 4) },
      ]);
      expect(settings.bookmarks).toEqual([group, file("X.md", 4)]);
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [file("X.md", 1), group, file("E.md", 2)] }, null, 2));
      await settings.flush();
      const replaced = [group, file("E.md", 2), file("X.md", 4)];
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(replaced);
      expect(settings.bookmarks).toEqual(replaced);
      settings.editBookmarks([{ op: "add", item: file("W.md", 5) }]);
      const old = file("X.md", 1, "Old");
      const both = [file("X.md", 4), old, group, file("F.md", 3)];
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: both }, null, 2));
      await settings.flush();
      const written = [...both, file("W.md", 5)];
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(written);
      expect(settings.bookmarks).toEqual([file("X.md", 4), { ...group, items: [old] }, file("F.md", 3), file("W.md", 5)]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a placement of one bookmark does not floor another bookmark that shares its path", async () => {
  // Two files are both X.md and differ only in ctime. Both are in the list, and they are placed
  // into different groups. A's place of ctime 1 is pending when B's place of ctime 4 lands. That
  // landing must not drop A's place. A later-heard older place of ctime 1 into a third group still
  // runs. An older place of ctime 4 itself does not: that is the bookmark whose place landed.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const x = (ctime: number) => ({ type: "file" as const, ctime, path: "X.md" });
  const group = (ctime: number, title: string, items: unknown[] = []) => ({ type: "group" as const, ctime, title, items });
  const initial = [x(1), x(4), group(10, "G"), group(11, "H"), group(12, "K")];
  const refAt = (ctime: number) => {
    let found: { sig: string; holds: string; whole: string; nth: number } | undefined;
    walkBookmarks(initial, (item, ref) => {
      if (!found && item.path === "X.md" && item.ctime === ctime) found = ref;
    });
    if (!found) throw new Error(`no X.md at ${ctime}`);
    return found;
  };
  const place = (ctime: number, into: string) => ({ op: "place" as const, item: refAt(ctime), into: bookmarkRef(initial, into), before: null });
  const deliver = (channel: BroadcastChannel, op: ReturnType<typeof place>, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      await deliver(channel, place(1, "G"), 1, "window-a");
      expect(settings.bookmarks).toEqual([x(4), group(10, "G", [x(1)]), group(11, "H"), group(12, "K")]);
      settings.editBookmarks([place(4, "H")]);
      expect(settings.bookmarks).toEqual([group(10, "G", [x(1)]), group(11, "H", [x(4)]), group(12, "K")]);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual([x(1), group(10, "G"), group(11, "H", [x(4)]), group(12, "K")]);
      expect(settings.bookmarks).toEqual([group(10, "G", [x(1)]), group(11, "H", [x(4)]), group(12, "K")]);
      await deliver(channel, place(1, "K"), 2, "window-b");
      expect(settings.bookmarks).toEqual([group(10, "G"), group(11, "H", [x(4)]), group(12, "K", [x(1)])]);
      await deliver(channel, place(4, "G"), 3, "window-c");
      expect(settings.bookmarks).toEqual([group(10, "G"), group(11, "H", [x(4)]), group(12, "K", [x(1)])]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a placement records its floor when the flush matches the list on screen", async () => {
  // B places X into G, and nothing else changes the file. The written list is the one already
  // on screen, so reconciliation used to skip the placement floor and the path floor that goes
  // with it. An older removal of X would then replay before the place, take X away, and the
  // place would have nothing left to move. A newer removal still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const initial = [file("X.md", 1), group];
  const placed = [{ ...group, items: [file("X.md", 1)] }];
  const deliver = (channel: BroadcastChannel, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path: "X.md" }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: null }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await deliver(channel, 1);
      expect(settings.bookmarks).toEqual(placed);
      await deliver(channel, 9e15);
      expect(settings.bookmarks).toEqual([{ ...group, items: [] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("dropping a group rejects an older placement into it or a group inside it", async () => {
  // X and Y start outside G, which holds H. B drops G and the flush matches the list on screen.
  // An older place of Y into G, or into H, used to replay before the drop, change what G holds,
  // and the drop would no longer apply. An older place into a group that stayed still applies,
  // and so does a newer place into that group.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [] as unknown[] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const initial = [x, y, groupG, groupK];
  const place = (path: string, into: string) => ({
    op: "place" as const,
    item: bookmarkRef(initial, path),
    into: bookmarkRef(initial, into),
    before: null,
  });
  const deliver = (channel: BroadcastChannel, op: ReturnType<typeof place>, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(initial, "G") }]);
      const dropped = [x, y, groupK];
      expect(settings.bookmarks).toEqual(dropped);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, place("X.md", "K"), 1, "window-a");
      const inK = [y, { ...groupK, items: [x] }];
      expect(settings.bookmarks).toEqual(inK);
      await deliver(channel, place("Y.md", "G"), 2, "window-b");
      expect(settings.bookmarks).toEqual(inK);
      await deliver(channel, place("Y.md", "H"), 3, "window-c");
      expect(settings.bookmarks).toEqual(inK);
      await deliver(channel, place("Y.md", "K"), 9e15, "window-a");
      expect(settings.bookmarks).toEqual([{ ...groupK, items: [x, y] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a later sibling placement keeps the earlier placement's floor", async () => {
  // B places X into G, then Y into G, and flushes once. The file holds [X, Y]. Replaying X's
  // append alone would put it after Y, so X used to get no floor. An older removal of X must
  // leave it there, and so must an older removal of Y. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const initial = [x, y, group];
  const place = (path: string) => ({ op: "place" as const, item: bookmarkRef(initial, path), into: bookmarkRef(initial, "G"), before: null });
  const placed = [{ ...group, items: [x, y] }];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([place("X.md")]);
      settings.editBookmarks([place("Y.md")]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "Y.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 2);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...group, items: [y] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("dropping a group rejects an older placement out of it", async () => {
  // G holds X. Y and K stay. B drops G and the flush matches the list on screen. An older place
  // of X out to the root, or into K, used to replay before the drop, change what G holds, and the
  // drop would no longer apply. An older place of Y into K still applies, and so does a newer place
  // of Y back out to the root.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [x] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  const place = (path: string, into: string | null) => ({
    op: "place" as const,
    item: bookmarkRef(initial, path),
    into: into ? bookmarkRef(initial, into) : null,
    before: null,
  });
  const deliver = (channel: BroadcastChannel, op: ReturnType<typeof place>, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(initial, "G") }]);
      const dropped = [y, groupK];
      expect(settings.bookmarks).toEqual(dropped);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, place("X.md", null), 1, "window-a");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, place("X.md", "K"), 2, "window-b");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, place("Y.md", "K"), 3, "window-c");
      const inK = [{ ...groupK, items: [y] }];
      expect(settings.bookmarks).toEqual(inK);
      await deliver(channel, place("Y.md", null), 9e15, "window-c");
      expect(settings.bookmarks).toEqual([groupK, y]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("dropping a group rejects an older placement out of a group inside it", async () => {
  // G holds H, and H holds Z. Y and K stay. B drops G and the flush matches the list on screen.
  // An older place of Z out to the root, or into K, used to change what G holds, so the drop would
  // not apply and G would come back. A newer place of Y into K still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const z = file("Z.md", 3);
  const y = file("Y.md", 2);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [z] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  const place = (path: string, into: string | null) => ({
    op: "place" as const,
    item: bookmarkRef(initial, path),
    into: into ? bookmarkRef(initial, into) : null,
    before: null,
  });
  const deliver = (channel: BroadcastChannel, op: ReturnType<typeof place>, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(initial, "G") }]);
      const dropped = [y, groupK];
      expect(settings.bookmarks).toEqual(dropped);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, place("Z.md", null), 1, "window-a");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, place("Z.md", "K"), 2, "window-b");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, place("Y.md", "K"), 9e15, "window-c");
      expect(settings.bookmarks).toEqual([{ ...groupK, items: [y] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a later sibling insert keeps the earlier placement's floor", async () => {
  // B places X into G, then inserts Y into G, and flushes once. The file holds [X, Y]. Replaying
  // X's append alone would put it after Y, so X used to get no floor. An older removal of X must
  // leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const initial = [x, group];
  const place = { op: "place" as const, item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: null };
  const inserted = [{ ...group, items: [x, y] }];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([place]);
      settings.editBookmarks([{ op: "insert", item: y, into: bookmarkRef(initial, "G") }]);
      expect(settings.bookmarks).toEqual(inserted);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(inserted);
      expect(settings.bookmarks).toEqual(inserted);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(inserted);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...group, items: [y] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a title of a sibling inserted after a placement keeps that placement's floor", async () => {
  // The insert is not the last op. Y is renamed after it lands in G, and X is still first. The
  // floor has to survive that title too, or an older removal of X deletes it. A newer removal still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const why = file("Y.md", 2, "Why");
  const initial = [x, group];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: null }]);
      settings.editBookmarks([{ op: "insert", item: y, into: bookmarkRef(initial, "G") }]);
      settings.editBookmarks([{ op: "title", item: bookmarkRef(settings.bookmarks, "Y.md"), title: "Why" }]);
      const placed = [{ ...group, items: [x, why] }];
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...group, items: [why] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a later root add keeps an earlier placement's floor", async () => {
  // B places X at the end of the list, then adds E, and flushes once. The file holds [Y, X, E].
  // Replaying the place alone appends X after E, so X used to get no floor. An older removal of X
  // must leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const added = file("E.md", 3);
  const initial = [x, y];
  const placed = [y, x, added];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: null, before: null }]);
      settings.editBookmarks([{ op: "add", item: added }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([y, added]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("dropping a group rejects an older rename of a descendant", async () => {
  // G holds X and H, and H holds Z. Y and K stay. B drops G and the flush matches the list on screen.
  // An older title of X, of H, of Z, or of G itself rewrites the drop's target, so G would come back.
  // An older removal, move or drop of X, and an older insert into G, do the same. An older title of Y
  // still applies. A newer title of X does not bring G back, and a newer place of Y still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const z = file("Z.md", 3);
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [z] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [x, groupH] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  const title = (name: string, next: string) => ({ op: "title" as const, item: bookmarkRef(initial, name), title: next });
  const deliver = (channel: BroadcastChannel, op: BookmarkOp, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(initial, "G") }]);
      const dropped = [y, groupK];
      expect(settings.bookmarks).toEqual(dropped);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, title("X.md", "Ex"), 1, "window-a");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, title("Z.md", "Zed"), 2, "window-b");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, title("H", "Inner"), 3, "window-c");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, title("G", "Gone"), 4, "window-d");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "remove", path: "X.md" }, 5, "window-a");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "move", from: "Z.md", to: "W.md" }, 6, "window-b");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "drop", item: bookmarkRef(initial, "X.md") }, 7, "window-c");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "insert", item: file("N.md", 9), into: bookmarkRef(initial, "G") }, 8, "window-d");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, title("Y.md", "Why"), 9, "window-e");
      const renamed = [file("Y.md", 2, "Why"), groupK];
      expect(settings.bookmarks).toEqual(renamed);
      await deliver(channel, title("X.md", "Later"), 9e15, "window-a");
      expect(settings.bookmarks).toEqual(renamed);
      await deliver(channel, { op: "place", item: bookmarkRef(initial, "Y.md"), into: bookmarkRef(initial, "K"), before: null }, 9e15 + 1, "window-e");
      expect(settings.bookmarks).toEqual([{ ...groupK, items: [file("Y.md", 2, "Why")] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a sibling inserted and then renamed keeps the earlier placement's floor", async () => {
  // B places X into G, inserts Y into G, renames Y to Z, and flushes once. The file holds [X, Z].
  // Y is not in it, so the insert used to be ignored and replaying X put it after Z. X then had no
  // floor. An older removal of X must leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const z = file("Z.md", 2);
  const initial = [x, group];
  const placed = [{ ...group, items: [x, z] }];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: null }]);
      settings.editBookmarks([{ op: "insert", item: y, into: bookmarkRef(initial, "G") }]);
      settings.editBookmarks([{ op: "move", from: "Y.md", to: "Z.md" }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...group, items: [z] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a sibling placed and then renamed keeps the earlier placement's floor", async () => {
  // The sibling was already in the list. B places X into G, places Y into G, renames Y to Z, and
  // flushes once. Replaying X alone appends it after Z, so X used to get no floor. An older removal
  // of X must leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const z = file("Z.md", 2);
  const initial = [x, y, group];
  const place = (path: string) => ({ op: "place" as const, item: bookmarkRef(initial, path), into: bookmarkRef(initial, "G"), before: null });
  const placed = [{ ...group, items: [x, z] }];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([place("X.md")]);
      settings.editBookmarks([place("Y.md")]);
      settings.editBookmarks([{ op: "move", from: "Y.md", to: "Z.md" }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...group, items: [z] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a root add renamed after a placement keeps that placement's floor", async () => {
  // B places X at the end of the list, adds E, renames E to F, and flushes once. The file holds
  // [Y, X, F]. Replaying the place alone appends X after F, so X used to get no floor. An older
  // removal of X must leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const added = file("E.md", 3);
  const renamed = file("F.md", 3);
  const initial = [x, y];
  const placed = [y, x, renamed];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: null, before: null }]);
      settings.editBookmarks([{ op: "add", item: added }]);
      settings.editBookmarks([{ op: "move", from: "E.md", to: "F.md" }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([y, renamed]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a sibling inserted into a nested group, titled, and renamed through a chain keeps the placement's floor", async () => {
  // H is inside G. B places X into H, inserts Y into H, titles Y, renames Y to W and W to Z, and
  // flushes once. The file holds [X, Z] inside H. The chain used to hide the insert, and replaying
  // X put it after Z. An older removal of X must leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const z = file("Z.md", 2, "Why");
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [] as unknown[] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const initial = [x, groupG];
  const placed = [{ ...groupG, items: [{ ...groupH, items: [x, z] }] }];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "H"), before: null }]);
      settings.editBookmarks([{ op: "insert", item: y, into: bookmarkRef(initial, "H") }]);
      settings.editBookmarks([{ op: "title", item: bookmarkRef(settings.bookmarks, "Y.md"), title: "Why" }]);
      settings.editBookmarks([{ op: "move", from: "Y.md", to: "W.md" }]);
      settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...groupG, items: [{ ...groupH, items: [z] }] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("dropping a group rejects an older edit of a descendant's former path", async () => {
  // G holds X. Y and K stay. B renames X to Z, drops G, and the flush matches the list on screen.
  // An older title, removal or move aimed at X used to replay before the rename, so the drop's holds
  // no longer matched and G came back. An older title of Y still applies. A newer title of X does
  // not bring G back, and a newer place of Y still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [x] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  const deliver = (channel: BroadcastChannel, op: BookmarkOp, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
      const dropped = [y, groupK];
      expect(settings.bookmarks).toEqual(dropped);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "title", item: bookmarkRef(initial, "X.md"), title: "Ex" }, 1, "window-a");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "remove", path: "X.md" }, 2, "window-b");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "move", from: "X.md", to: "Q.md" }, 3, "window-c");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "title", item: bookmarkRef(initial, "Y.md"), title: "Why" }, 4, "window-d");
      const renamed = [file("Y.md", 2, "Why"), groupK];
      expect(settings.bookmarks).toEqual(renamed);
      await deliver(channel, { op: "title", item: bookmarkRef(initial, "X.md"), title: "Later" }, 9e15, "window-a");
      expect(settings.bookmarks).toEqual(renamed);
      await deliver(channel, { op: "place", item: bookmarkRef(initial, "Y.md"), into: bookmarkRef(initial, "K"), before: null }, 9e15 + 1, "window-d");
      expect(settings.bookmarks).toEqual([{ ...groupK, items: [file("Y.md", 2, "Why")] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("dropping a group rejects an older edit of a nested descendant's former path", async () => {
  // G holds H, and H holds X. Y and K stay. B renames X to W and W to Z, then drops G. The flush
  // matches the list on screen. An older title or removal of the original X must not change what H
  // held and bring G back. An older title of Y still applies, and a newer place of Y still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [x] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  const deliver = (channel: BroadcastChannel, op: BookmarkOp, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
      settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
      const dropped = [y, groupK];
      expect(settings.bookmarks).toEqual(dropped);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "title", item: bookmarkRef(initial, "X.md"), title: "Ex" }, 1, "window-a");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "remove", path: "X.md" }, 2, "window-b");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "move", from: "X.md", to: "Q.md" }, 3, "window-c");
      expect(settings.bookmarks).toEqual(dropped);
      await deliver(channel, { op: "title", item: bookmarkRef(initial, "Y.md"), title: "Why" }, 4, "window-d");
      const renamed = [file("Y.md", 2, "Why"), groupK];
      expect(settings.bookmarks).toEqual(renamed);
      await deliver(channel, { op: "title", item: bookmarkRef(initial, "X.md"), title: "Later" }, 9e15, "window-a");
      expect(settings.bookmarks).toEqual(renamed);
      await deliver(channel, { op: "place", item: bookmarkRef(initial, "Y.md"), into: bookmarkRef(initial, "K"), before: null }, 9e15 + 1, "window-d");
      expect(settings.bookmarks).toEqual([{ ...groupK, items: [file("Y.md", 2, "Why")] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("reusing a renamed sibling's former path keeps the earlier placement's floor", async () => {
  // B places X into G, inserts Y, renames Y to Z, then inserts a different Y, and flushes once.
  // The file holds [X, Z, Y]. The new Y sits on the path the rename left, so that rename used to
  // be ignored and replaying X put it after Z. X then had no floor. An older removal of X must
  // leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const z = file("Z.md", 2);
  const again = file("Y.md", 9);
  const initial = [x, group];
  const placed = [{ ...group, items: [x, z, again] }];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "G"), before: null }]);
      settings.editBookmarks([{ op: "insert", item: y, into: bookmarkRef(initial, "G") }]);
      settings.editBookmarks([{ op: "move", from: "Y.md", to: "Z.md" }]);
      settings.editBookmarks([{ op: "insert", item: again, into: bookmarkRef(initial, "G") }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...group, items: [z, again] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a placed sibling renamed, then replaced at its old path, keeps the earlier placement's floor", async () => {
  // The sibling was already in the list. B places X into G, places Y into G, renames Y to Z, then
  // inserts a different Y, and flushes once. The new Y used to hide the rename, so replaying X put
  // it after Z. An older removal of X must leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const group = { type: "group" as const, ctime: 10, title: "G", items: [] as unknown[] };
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const z = file("Z.md", 2);
  const again = file("Y.md", 9);
  const initial = [x, y, group];
  const place = (path: string) => ({ op: "place" as const, item: bookmarkRef(initial, path), into: bookmarkRef(initial, "G"), before: null });
  const placed = [{ ...group, items: [x, z, again] }];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([place("X.md")]);
      settings.editBookmarks([place("Y.md")]);
      settings.editBookmarks([{ op: "move", from: "Y.md", to: "Z.md" }]);
      settings.editBookmarks([{ op: "insert", item: again, into: bookmarkRef(initial, "G") }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...group, items: [z, again] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a nested sibling renamed through a chain, then replaced at an old path, keeps the placement's floor", async () => {
  // H is inside G. B places X into H, inserts Y, titles it, renames Y to W and W to Z, then inserts
  // a different file at W, the path the first rename left and the second left again. The file holds
  // [X, Z, W] inside H. Either rename used to be ignored, and replaying X put it after Z. An older
  // removal of X must leave it there. A newer removal of X still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const z = file("Z.md", 2, "Why");
  const again = file("W.md", 9);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [] as unknown[] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const initial = [x, groupG];
  const placed = [{ ...groupG, items: [{ ...groupH, items: [x, z, again] }] }];
  const remove = (channel: BroadcastChannel, path: string, at: number) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "remove", path }], at, writer: "window-a" }],
    });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "place", item: bookmarkRef(initial, "X.md"), into: bookmarkRef(initial, "H"), before: null }]);
      settings.editBookmarks([{ op: "insert", item: y, into: bookmarkRef(initial, "H") }]);
      settings.editBookmarks([{ op: "title", item: bookmarkRef(settings.bookmarks, "Y.md"), title: "Why" }]);
      settings.editBookmarks([{ op: "move", from: "Y.md", to: "W.md" }]);
      settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
      settings.editBookmarks([{ op: "insert", item: again, into: bookmarkRef(initial, "H") }]);
      expect(settings.bookmarks).toEqual(placed);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(placed);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 1);
      expect(settings.bookmarks).toEqual(placed);
      await remove(channel, "X.md", 9e15);
      expect(settings.bookmarks).toEqual([{ ...groupG, items: [{ ...groupH, items: [z, again] }] }]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a rename consumed by a covered group drop does not rewrite a replacement at the old path", async () => {
  // G holds X. Y and K stay. B renames X to Z and Y to Q, drops G, and the flush matches the list
  // on screen. A later file already has G gone and a new root X. Adopting it must not replay X's
  // rename onto that X. Y's rename still replays: the drop did not take Y. An older move of the
  // old path does not bring G back or rename the replacement.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [x] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  const deliver = (channel: BroadcastChannel, op: BookmarkOp, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
      settings.editBookmarks([{ op: "move", from: "Y.md", to: "Q.md" }]);
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
      const dropped = [file("Q.md", 2), groupK];
      expect(settings.bookmarks).toEqual(dropped);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
      const replacement = file("X.md", 9);
      const added = file("W.md", 5);
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [replacement, y, groupK] }, null, 2));
      settings.editBookmarks([{ op: "add", item: added }]);
      await settings.flush();
      // The lane writes the new add onto the file. The rename of Y is replayed in memory; X's is not.
      const written = [replacement, y, groupK, added];
      const adopted = [replacement, file("Q.md", 2), groupK, added];
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(written);
      expect(settings.bookmarks).toEqual(adopted);
      await deliver(channel, { op: "move", from: "X.md", to: "P.md" }, 1, "window-a");
      expect(settings.bookmarks).toEqual(adopted);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a rename a covered drop did not finish still replays onto the same bookmark", async () => {
  // The same flush as the replacement case: X to Z, Y to Q, drop G, and the file matches the screen.
  // A later file has G gone and the same X still at the old path. Adopting it renames that X, and
  // it renames Y. The first adoption is the one that decides, so this starts from its own vault.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [x] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "Q.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Q.md", 2), groupK];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
    const added = file("V.md", 6);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [x, y, groupK] }, null, 2));
    settings.editBookmarks([{ op: "add", item: added }]);
    await settings.flush();
    // The file gains the add. Replaying the renames turns the same X into Z and Y into Q.
    expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual([x, y, groupK, added]);
    const renamed = [file("Z.md", 1), file("Q.md", 2), groupK, added];
    expect(settings.bookmarks).toEqual(renamed);
  } finally {
    settings.leaveWindows();
  }
});

test("a nested descendant rename consumed by a covered drop does not rewrite a replacement path", async () => {
  // G holds H, and H holds X. B renames X to W and W to Z, then drops G. The flush matches the
  // list on screen. A later file has G gone and a new X nested inside K. Adopting it must leave
  // that X named X. A newer move of it still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [x] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  const deliver = (channel: BroadcastChannel, op: BookmarkOp, at: number, writer: string) => {
    channel.postMessage({ vault: "/vault-a", changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer }] });
    return heard();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
      settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
      settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
      const dropped = [y, groupK];
      expect(settings.bookmarks).toEqual(dropped);
      await settings.flush();
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(dropped);
      const replacement = file("X.md", 9);
      const nested = [y, { ...groupK, items: [replacement] }];
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: nested }, null, 2));
      settings.editBookmarks([{ op: "add", item: file("W.md", 5) }]);
      await settings.flush();
      const adopted = [...nested, file("W.md", 5)];
      expect(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items).toEqual(adopted);
      expect(settings.bookmarks).toEqual(adopted);
      await deliver(channel, { op: "move", from: "X.md", to: "P.md" }, 1, "window-a");
      expect(settings.bookmarks).toEqual(adopted);
      await deliver(channel, { op: "move", from: "X.md", to: "R.md" }, 9e15, "window-b");
      const moved = [y, { ...groupK, items: [file("R.md", 9)] }, file("W.md", 5)];
      expect(settings.bookmarks).toEqual(moved);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

test("a chain that still replays renames the same bookmark and leaves a file on a path it passed", async () => {
  // G holds H, and H holds X. B renames X to W and W to Z, then drops G. The flush matches the
  // screen. A later file has G gone, the same X nested in K, and a different file already at W.
  // Adopting it renames that X through to Z and leaves the file at W. A second adoption used to
  // reconstruct X -> W -> Z by path, record the file at W as the second move's own, and rename
  // it too. Further adoptions still leave it. After X leaves the file, they still leave it, and
  // when that same X comes back it is renamed through to Z.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const other = file("W.md", 9);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [x] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const groupK = { type: "group" as const, ctime: 12, title: "K", items: [] as unknown[] };
  const initial = [groupG, y, groupK];
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [y, groupK];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const added = file("V.md", 6);
    const nested = [y, { ...groupK, items: [x, other] }];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: nested }, null, 2));
    settings.editBookmarks([{ op: "add", item: added }]);
    await settings.flush();
    // The file gains the add. The chain renames that X to Z and leaves the other file at W.
    expect(onDisk()).toEqual([...nested, added]);
    const adopted = [y, { ...groupK, items: [file("Z.md", 1), other] }, added];
    expect(settings.bookmarks).toEqual(adopted);
    const extra = file("U.md", 7);
    settings.editBookmarks([{ op: "add", item: extra }]);
    await settings.flush();
    const diskAgain = [...nested, added, extra];
    const memoryAgain = [...adopted, extra];
    expect(onDisk()).toEqual(diskAgain);
    expect(settings.bookmarks).toEqual(memoryAgain);
    const later = file("T.md", 8);
    settings.editBookmarks([{ op: "add", item: later }]);
    await settings.flush();
    expect(onDisk()).toEqual([...diskAgain, later]);
    expect(settings.bookmarks).toEqual([...memoryAgain, later]);
    // X is gone. The chain must not rename the file that remains at W, on this adoption or the next.
    const withoutX = [y, { ...groupK, items: [other] }, added, extra, later];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: withoutX }, null, 2));
    const returned = file("S.md", 4);
    settings.editBookmarks([{ op: "add", item: returned }]);
    await settings.flush();
    const kept = [...withoutX, returned];
    expect(onDisk()).toEqual(kept);
    expect(settings.bookmarks).toEqual(kept);
    const onceMore = file("R.md", 3);
    settings.editBookmarks([{ op: "add", item: onceMore }]);
    await settings.flush();
    const keptAgain = [...kept, onceMore];
    expect(onDisk()).toEqual(keptAgain);
    expect(settings.bookmarks).toEqual(keptAgain);
    // The same X is back beside the file at W. The chain renames X and leaves that file.
    const xBack = [y, { ...groupK, items: [x, other] }, added, extra, later, returned, onceMore];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: xBack }, null, 2));
    const tail = file("P.md", 11);
    settings.editBookmarks([{ op: "add", item: tail }]);
    await settings.flush();
    expect(onDisk()).toEqual([...xBack, tail]);
    const renamedBack = [y, { ...groupK, items: [file("Z.md", 1), other] }, added, extra, later, returned, onceMore, tail];
    expect(settings.bookmarks).toEqual(renamedBack);
  } finally {
    settings.leaveWindows();
  }
});

test("a root rename chain adopted again leaves files on the paths it passed", async () => {
  // B renames X to W, W to Q and Q to Z, and the flush matches the screen. A later file has the
  // same X and different files at W and at Q. The first adoption renames X through to Z and leaves
  // both. The next two used to record those files as the chain's own and rename them.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const y = file("Y.md", 2);
  const atW = file("W.md", 9);
  const atQ = file("Q.md", 8);
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [x, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Q.md" }]);
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "Z.md" }]);
    const renamed = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const added = file("V.md", 6);
    const replaced = [x, atW, atQ, y];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: replaced }, null, 2));
    settings.editBookmarks([{ op: "add", item: added }]);
    await settings.flush();
    const adopted = [file("Z.md", 1), atW, atQ, y, added];
    expect(onDisk()).toEqual([...replaced, added]);
    expect(settings.bookmarks).toEqual(adopted);
    const extra = file("U.md", 7);
    settings.editBookmarks([{ op: "add", item: extra }]);
    await settings.flush();
    expect(onDisk()).toEqual([...replaced, added, extra]);
    expect(settings.bookmarks).toEqual([...adopted, extra]);
    const later = file("T.md", 8);
    settings.editBookmarks([{ op: "add", item: later }]);
    await settings.flush();
    expect(onDisk()).toEqual([...replaced, added, extra, later]);
    expect(settings.bookmarks).toEqual([...adopted, extra, later]);
  } finally {
    settings.leaveWindows();
  }
});

test("a second adoption of one rename leaves a different file that shares the old path", async () => {
  // B renames X to Z and the flush matches the screen. A later file has that X and another X,
  // created apart. The first adoption renames only the first. The next adoption used to
  // reconstruct the rename by path, record both, and rename the other one too. Once the first
  // X leaves, further adoptions still leave the other, and the first is renamed when it returns.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const x = file("X.md", 1);
  const other = file("X.md", 9);
  const y = file("Y.md", 2);
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [x, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const renamed = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const added = file("V.md", 6);
    const replaced = [x, other, y];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: replaced }, null, 2));
    settings.editBookmarks([{ op: "add", item: added }]);
    await settings.flush();
    const adopted = [file("Z.md", 1), other, y, added];
    expect(onDisk()).toEqual([...replaced, added]);
    expect(settings.bookmarks).toEqual(adopted);
    const extra = file("U.md", 7);
    settings.editBookmarks([{ op: "add", item: extra }]);
    await settings.flush();
    expect(onDisk()).toEqual([...replaced, added, extra]);
    expect(settings.bookmarks).toEqual([...adopted, extra]);
    const without = [other, y, added, extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: without }, null, 2));
    const returned = file("S.md", 4);
    settings.editBookmarks([{ op: "add", item: returned }]);
    await settings.flush();
    const kept = [...without, returned];
    expect(onDisk()).toEqual(kept);
    expect(settings.bookmarks).toEqual(kept);
    const onceMore = file("R.md", 3);
    settings.editBookmarks([{ op: "add", item: onceMore }]);
    await settings.flush();
    const keptAgain = [...kept, onceMore];
    expect(onDisk()).toEqual(keptAgain);
    expect(settings.bookmarks).toEqual(keptAgain);
    const xBack = [x, other, y, added, extra, returned, onceMore];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: xBack }, null, 2));
    const tail = file("P.md", 11);
    settings.editBookmarks([{ op: "add", item: tail }]);
    await settings.flush();
    expect(onDisk()).toEqual([...xBack, tail]);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, added, extra, returned, onceMore, tail]);
  } finally {
    settings.leaveWindows();
  }
});

test("a shared rename keeps a bookmark that disappeared and came back at the old path", async () => {
  // Two files are both X.md and differ only in ctime. Both are renamed to Z and the flush matches.
  // A later file has only the first, still at X. Adopting it renames that one and remembers the
  // second. The file after that has the first already at Z, the second back at X, and a different
  // file on X. The rename must move the second and leave the different file. It used to see only
  // the first in that reconstruction, decide the rename had landed, and leave the second at X.
  // Once both are at Z the rename is done: the second coming back to X stays there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("X.md", 9);
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, b, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const renamed = [file("Z.md", 1), file("Z.md", 2), y];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const onlyA = await adopt([a, y], file("V.md", 6));
    expect(onDisk()).toEqual(onlyA);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6)]);
    const returned = await adopt([file("Z.md", 1), b, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), file("Z.md", 2), other, y, file("V.md", 6), file("U.md", 7)]);
    // M.md is not on screen, so this adoption is a changed snapshot that already holds both at Z.
    const marker = file("M.md", 13);
    const both = await adopt([file("Z.md", 1), file("Z.md", 2), other, y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(both);
    expect(settings.bookmarks).toEqual(both);
    const back = await adopt([file("Z.md", 1), b, other, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a shared rename is retired when every remembered bookmark is already at the new path", async () => {
  // The same two files, renamed together. A later file has the first already at Z and not the
  // second. That absence does not retire the rename, and the list it is replayed onto does not
  // hold the second, so the reconstruction moves nothing: the second coming back at X is renamed.
  // Dropping the second out of the file again leaves the replay base with nobody on X. A file that
  // then has both at Z retires the rename even though this reconstruction moved neither, and the
  // second coming back at X stays.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, b, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const renamed = [file("Z.md", 1), file("Z.md", 2), y];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const missing = await adopt([file("Z.md", 1), y], file("V.md", 6));
    expect(onDisk()).toEqual(missing);
    expect(settings.bookmarks).toEqual(missing);
    const cameBack = await adopt([file("Z.md", 1), b, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(cameBack);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), file("Z.md", 2), y, file("V.md", 6), file("U.md", 7)]);
    const goneAgain = await adopt([file("Z.md", 1), y, file("V.md", 6), file("U.md", 7)], file("T.md", 8));
    expect(onDisk()).toEqual(goneAgain);
    expect(settings.bookmarks).toEqual(goneAgain);
    // Still remembered after a second disappearance: coming back at X is renamed, and the base then loses it again.
    const cameBackAgain = await adopt([file("Z.md", 1), b, y, file("V.md", 6), file("U.md", 7), file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(cameBackAgain);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), file("Z.md", 2), y, file("V.md", 6), file("U.md", 7), file("T.md", 8), file("S.md", 4)]);
    const clear = await adopt([file("Z.md", 1), y, file("V.md", 6), file("U.md", 7), file("T.md", 8), file("S.md", 4)], file("R.md", 5));
    expect(onDisk()).toEqual(clear);
    expect(settings.bookmarks).toEqual(clear);
    const both = await adopt([file("Z.md", 1), file("Z.md", 2), y, file("V.md", 6), file("U.md", 7), file("T.md", 8), file("S.md", 4), file("R.md", 5)], file("P.md", 11));
    expect(onDisk()).toEqual(both);
    expect(settings.bookmarks).toEqual(both);
    const stayed = await adopt([file("Z.md", 1), b, y, file("V.md", 6), file("U.md", 7), file("T.md", 8), file("S.md", 4), file("R.md", 5), file("P.md", 11)], file("Q.md", 12));
    expect(onDisk()).toEqual(stayed);
    expect(settings.bookmarks).toEqual(stayed);
  } finally {
    settings.leaveWindows();
  }
});

test("a shared rename chain keeps a bookmark that disappeared and came back", async () => {
  // Both files at X are renamed to W and then to Z. After only the first comes back at X, the
  // chain renames it through to Z. When it is already at Z and the second is back at X, with a
  // different file on W, the chain renames the second and leaves that file. Once both are at Z
  // the chain is done, and the second coming back at X stays, still beside the file at W.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, b, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    const renamed = [file("Z.md", 1), file("Z.md", 2), y];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const onlyA = await adopt([a, y], file("V.md", 6));
    expect(onDisk()).toEqual(onlyA);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6)]);
    const returned = await adopt([file("Z.md", 1), b, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), file("Z.md", 2), other, y, file("V.md", 6), file("U.md", 7)]);
    // M.md is not on screen, so this adoption is a changed snapshot that already holds both at Z.
    const marker = file("M.md", 13);
    const both = await adopt([file("Z.md", 1), file("Z.md", 2), other, y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(both);
    expect(settings.bookmarks).toEqual(both);
    const back = await adopt([file("Z.md", 1), b, other, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a nested shared rename keeps a bookmark that disappeared and came back", async () => {
  // G holds two files that share X.md. Both are renamed to Z. The same partial disappearance,
  // return beside a different file at X, retirement, and a later return, inside the group.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("X.md", 9);
  const group = (items: ReturnType<typeof file>[]) => ({ type: "group" as const, ctime: 10, title: "G", items });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [group([a, b]), y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const renamed = [group([file("Z.md", 1), file("Z.md", 2)]), y];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const onlyA = await adopt([group([a]), y], file("V.md", 6));
    expect(onDisk()).toEqual(onlyA);
    expect(settings.bookmarks).toEqual([group([file("Z.md", 1)]), y, file("V.md", 6)]);
    const returned = await adopt([group([file("Z.md", 1), b, other]), y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual([group([file("Z.md", 1), file("Z.md", 2), other]), y, file("V.md", 6), file("U.md", 7)]);
    // M.md is not on screen, so this adoption is a changed snapshot that already holds both at Z.
    const marker = file("M.md", 13);
    const both = await adopt([group([file("Z.md", 1), file("Z.md", 2), other]), y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(both);
    expect(settings.bookmarks).toEqual(both);
    const back = await adopt([group([file("Z.md", 1), b, other]), y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a nested shared rename chain keeps a bookmark that disappeared and came back", async () => {
  // G holds the two files. They are renamed to W and then to Z. A different file sits on W inside
  // the group when the second bookmark comes back at X. The chain renames that bookmark through
  // to Z and leaves the file at W. After both are at Z, the second coming back at X stays.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const group = (items: ReturnType<typeof file>[]) => ({ type: "group" as const, ctime: 10, title: "G", items });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [group([a, b]), y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    const renamed = [group([file("Z.md", 1), file("Z.md", 2)]), y];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const onlyA = await adopt([group([a]), y], file("V.md", 6));
    expect(onDisk()).toEqual(onlyA);
    expect(settings.bookmarks).toEqual([group([file("Z.md", 1)]), y, file("V.md", 6)]);
    const returned = await adopt([group([file("Z.md", 1), b, other]), y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual([group([file("Z.md", 1), file("Z.md", 2), other]), y, file("V.md", 6), file("U.md", 7)]);
    // M.md is not on screen, so this adoption is a changed snapshot that already holds both at Z.
    const marker = file("M.md", 13);
    const both = await adopt([group([file("Z.md", 1), file("Z.md", 2), other]), y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(both);
    expect(settings.bookmarks).toEqual(both);
    const back = await adopt([group([file("Z.md", 1), b, other]), y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a shared rename a covered drop took is retired for every bookmark it remembered", async () => {
  // G holds two files that share X.md. Both are renamed to Z, then G is dropped, and the flush
  // matches. A later file has G gone and a new file at X. Adopting it must not rename that file.
  // The same first bookmark coming back at X stays there too: the drop took both, so the rename is done.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [a, b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const replacement = file("X.md", 9);
    const replaced = await adopt([replacement, y], file("V.md", 6));
    expect(onDisk()).toEqual(replaced);
    expect(settings.bookmarks).toEqual(replaced);
    const cameBack = await adopt([a, replacement, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(cameBack);
    expect(settings.bookmarks).toEqual(cameBack);
  } finally {
    settings.leaveWindows();
  }
});

test("a shared rename chain a covered drop took stays retired when the survivor returns", async () => {
  // A is at the root and B is inside G. Both are X.md and differ in ctime. Rename X to W and
  // W to Z, drop G, and the flush matches. A later file has A already at Z, G gone, and a
  // different file at W. The whole chain is consumed: the second rename because A reached Z
  // and the drop took B, and the first because that consumed rename carried A there. A coming
  // back at X stays, and so does the file at W. The first rename used to remain and move A to W.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const retired = await adopt([file("Z.md", 1), other, y], file("V.md", 6));
    expect(onDisk()).toEqual(retired);
    expect(settings.bookmarks).toEqual(retired);
    const back = await adopt([a, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
    const again = await adopt([a, other, y, file("V.md", 6), file("U.md", 7)], file("S.md", 4));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual(again);
  } finally {
    settings.leaveWindows();
  }
});

test("a longer shared rename chain a covered drop took stays retired when the survivor returns", async () => {
  // The same root bookmark and covered group, renamed X to W, W to Q and Q to Z. Adopting A
  // already at Z consumes every rename in the chain. A later file puts A back at X, with
  // different files on W and on Q. None of them move.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const atW = file("W.md", 9);
  const atQ = file("Q.md", 8);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Q.md" }]);
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const retired = await adopt([file("Z.md", 1), atW, atQ, y], file("V.md", 6));
    expect(onDisk()).toEqual(retired);
    expect(settings.bookmarks).toEqual(retired);
    const back = await adopt([a, atW, atQ, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a nested shared rename chain a covered drop took stays retired when the survivor returns", async () => {
  // B sits in H, and H sits in G. A is at the root. Both share X.md. The chain renames them
  // to W and then to Z, then G is dropped, and the flush matches. A at Z retires the chain,
  // including through the nested drop. A coming back at X stays beside a different file at W.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [b] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, groupG, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const retired = await adopt([file("Z.md", 1), other, y], file("V.md", 6));
    expect(onDisk()).toEqual(retired);
    expect(settings.bookmarks).toEqual(retired);
    const back = await adopt([a, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a shared rename chain a covered drop did not finish still renames the survivor", async () => {
  // The same chain and drop. The later file has A back at X and a different file at W, with G
  // gone. The drop took B, but A has not landed, so the chain renames A through to Z and leaves
  // the file at W. A further file with A still at X renames it again: the chain was not retired.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const planted = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(planted);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const again = await adopt([a, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7)]);
  } finally {
    settings.leaveWindows();
  }
});

test("a shared rename chain stays while the survivor is still short of a later rename", async () => {
  // The same chain and drop. The later file has A at W, the first rename's destination, and G
  // gone. The second rename has not landed, so the first stays too. Replaying carries A on to Z.
  // A file that then puts A back at X is carried through the whole chain. Retiring the first
  // rename early used to leave A at X.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const midway = await adopt([file("W.md", 1), y], file("V.md", 6));
    expect(onDisk()).toEqual(midway);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6)]);
    const back = await adopt([a, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6), file("U.md", 7)]);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop remembered across adoptions retires the chain once the survivor reaches Z", async () => {
  // A is at the root and B is inside G. Both are X.md. Rename X to W and W to Z, drop G, and
  // the flush matches. The next file puts A back at X, with a different file at W, and G is
  // gone: the chain renames A and the drop leaves the replay. A second file still has A at X,
  // so the chain renames it again. The file after that has A at Z. The remembered drop still
  // accounts for B, so both renames retire. A later file that puts A back at X leaves it
  // there, and so does the file at W, including on the adoption after that.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const againAtX = await adopt([a, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(againAtX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7)]);
    // M.md is not on screen, so this adoption is a changed snapshot that already holds A at Z.
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
    const reused = file("X.md", 12);
    const stayed = await adopt([a, reused, other, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8), file("S.md", 4)], file("R.md", 5));
    expect(onDisk()).toEqual(stayed);
    expect(settings.bookmarks).toEqual(stayed);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop remembered across adoptions retires the chain when the survivor was last at W", async () => {
  // The same chain and drop. The first changed file has A at W, part way along the chain, and
  // G gone. The chain carries A on to Z and the drop leaves the replay. A file that still has
  // A at W carries it on again. The next file has A at Z, so the remembered drop accounts for
  // B and the chain retires. A later file with A at X, and a different file at W, leaves both.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atW = await adopt([file("W.md", 1), y], file("V.md", 6));
    expect(onDisk()).toEqual(atW);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6)]);
    const stillAtW = await adopt([file("W.md", 1), y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(stillAtW);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6), file("U.md", 7)]);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7)], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, file("V.md", 6), file("U.md", 7), file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
    const again = await adopt([a, other, y, file("V.md", 6), file("U.md", 7), file("T.md", 8), file("S.md", 4)], file("R.md", 5));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual(again);
  } finally {
    settings.leaveWindows();
  }
});

test("a nested covered drop remembered across adoptions retires the chain once the survivor reaches Z", async () => {
  // B sits in H, and H sits in G. A is at the root. Both share X.md. The chain renames them
  // to W and then to Z, then G is dropped. Adopting A at X, with a different file at W, renames
  // A and discards the drop. Adopting A at Z retires the chain, nested drop included. A coming
  // back at X stays beside the file at W.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [b] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, groupG, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    // M.md is not on screen, so this adoption is a changed snapshot that already holds A at Z.
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6), marker], file("U.md", 7));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, file("V.md", 6), marker, file("U.md", 7)], file("T.md", 8));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a nested covered drop remembered across adoptions retires the chain when the survivor was last at W", async () => {
  // The same nested group. The first changed file has A at W. The chain carries A on to Z.
  // The next file has A at Z and retires the chain. A coming back at X stays beside a
  // different file at W.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [b] };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [groupH] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, groupG, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atW = await adopt([file("W.md", 1), y], file("V.md", 6));
    expect(onDisk()).toEqual(atW);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6)]);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, file("V.md", 6), file("U.md", 7)], file("T.md", 8));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a longer shared rename chain remembers a covered drop until a later adoption retires it", async () => {
  // The same root bookmark and covered group, renamed X to W, W to Q and Q to Z. Adopting A
  // at X renames it through and leaves different files on W and on Q. Adopting A already at Z
  // retires every rename. A later file puts A back at X, with those files still on W and Q.
  // None of them move.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const atW = file("W.md", 9);
  const atQ = file("Q.md", 8);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Q.md" }]);
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = await adopt([a, atW, atQ, y], file("V.md", 6));
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), atW, atQ, y, file("V.md", 6)]);
    // M.md is not on screen, so this adoption is a changed snapshot that already holds A at Z.
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), atW, atQ, y, file("V.md", 6), marker], file("U.md", 7));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, atW, atQ, y, file("V.md", 6), marker, file("U.md", 7)], file("T.md", 8));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a remembered covered drop does not swallow a bookmark that comes back", async () => {
  // The chain and the drop. Adopting A at X renames A and discards the drop. The next file
  // has A at Z and B back at X. B is renamed through to Z, and the old drop is forgotten
  // because B came back. A file that then omits B does not retire the chain: B's later
  // disappearance is not that drop. Putting A back at X renames it again and leaves the
  // file at W.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const returned = await adopt([file("Z.md", 1), b, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), file("Z.md", 2), other, y, file("V.md", 6), file("U.md", 7)]);
    const gone = await adopt([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7)], file("T.md", 8));
    expect(onDisk()).toEqual(gone);
    expect(settings.bookmarks).toEqual(gone);
    const backAtX = await adopt([a, other, y, file("V.md", 6), file("U.md", 7), file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(backAtX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7), file("T.md", 8), file("S.md", 4)]);
  } finally {
    settings.leaveWindows();
  }
});

test("a remembered covered drop does not remove a group that comes back", async () => {
  // After the drop has left the replay, a file brings G back with B still at X and A already
  // at Z. The chain renames B and leaves G in place. The drop is not applied again.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const group = (items: ReturnType<typeof file>[]) => ({ type: "group" as const, ctime: 10, title: "G", items });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group([b]), y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const broughtBack = await adopt([file("Z.md", 1), group([b]), other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(broughtBack);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), group([file("Z.md", 2)]), other, y, file("V.md", 6), file("U.md", 7)]);
  } finally {
    settings.leaveWindows();
  }
});

test("a group that returns on an identical adoption does not let the old drop retire the chain", async () => {
  // Rename X to W to Z, drop G containing B, and the flush matches. Adopting A at X, with G
  // gone, renames A and remembers the drop. Reinserting G with its original creation time, and
  // no B, then flushing a list that already matches the screen, has to forget that drop.
  // G disappearing again, without B, must not let the old drop account for B. A file that
  // then has A at Z leaves the chain open, and adopting A at X renames it again.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const other = file("W.md", 9);
  const group = (items: ReturnType<typeof file>[]) => ({ type: "group" as const, ctime: 10, title: "G", items });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  const flushMatching = async (op: BookmarkOp) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    settings.editBookmarks([op]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group([b]), y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const returned = group([]);
    await flushMatching({ op: "insert", item: returned, into: null });
    const withGroup = [file("Z.md", 1), other, y, file("V.md", 6), returned];
    expect(onDisk()).toEqual(withGroup);
    expect(settings.bookmarks).toEqual(withGroup);
    await flushMatching({ op: "drop", item: bookmarkRef(settings.bookmarks, "G") });
    const goneAgain = [file("Z.md", 1), other, y, file("V.md", 6)];
    expect(onDisk()).toEqual(goneAgain);
    expect(settings.bookmarks).toEqual(goneAgain);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, file("V.md", 6), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6), marker, file("T.md", 8), file("S.md", 4)]);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop does not account for a renamed bookmark that shares a creation time with a file it took", async () => {
  // A is outside G. U is inside G, at another path, with the same creation time and no heading
  // of its own. Rename X to Z, drop G, and the flush matches. U is not A, so the drop does not
  // finish the rename. Two later files that omit A must not retire it either. The second of
  // those is a different list from the one on screen, so the adoption replays. A coming back
  // at X is renamed to Z, and a different file left at X stays there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 4);
  const u = file("U.md", 4);
  const y = file("Y.md", 3);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [u] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 4), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const missing = await adopt([y], file("V.md", 6));
    expect(onDisk()).toEqual(missing);
    expect(settings.bookmarks).toEqual(missing);
    const marker = file("M.md", 13);
    const stillMissing = await adopt([y, file("V.md", 6), marker], file("T.md", 8));
    expect(onDisk()).toEqual(stillMissing);
    expect(settings.bookmarks).toEqual(stillMissing);
    const replacement = file("X.md", 9);
    const back = await adopt([a, replacement, y, file("V.md", 6), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual([file("Z.md", 4), replacement, y, file("V.md", 6), marker, file("T.md", 8), file("S.md", 4)]);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop does not account for a renamed bookmark that also has no creation time", async () => {
  // The same shape, with neither A nor U carrying a creation time. They still sit on different
  // paths, and neither has a heading. Omitting A twice must not retire the rename. The second
  // omission is a different list from the one on screen, so the adoption replays. A coming
  // back at X is renamed to Z, and a different file left at X stays there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const plain = (path: string) => ({ type: "file" as const, path });
  const a = plain("X.md");
  const u = plain("U.md");
  const y = file("Y.md", 3);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [u] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [plain("Z.md"), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const missing = await adopt([y], file("V.md", 6));
    expect(onDisk()).toEqual(missing);
    expect(settings.bookmarks).toEqual(missing);
    const marker = file("M.md", 13);
    const stillMissing = await adopt([y, file("V.md", 6), marker], file("T.md", 8));
    expect(onDisk()).toEqual(stillMissing);
    expect(settings.bookmarks).toEqual(stillMissing);
    const replacement = file("X.md", 9);
    const back = await adopt([a, replacement, y, file("V.md", 6), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual([plain("Z.md"), replacement, y, file("V.md", 6), marker, file("T.md", 8), file("S.md", 4)]);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when another file shares its creation time", async () => {
  // A is outside G and B is inside it. Y is a different file with B's creation time. Rename
  // X to W and W to Z, drop G, and the flush matches. Adopting A at X, with Y still there,
  // renames A and remembers the drop: Y is not B. Adopting A at Z retires the chain. A later
  // file that puts A back at X leaves it there. Y used to look like B had come back, so the
  // drop was forgotten and that later file renamed A to Z again.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 2);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const againAtX = await adopt([a, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(againAtX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when it and another file have no creation time", async () => {
  // The same chain and drop, except B and Y carry no creation time. Y is still another file.
  // Adopting A at X, with Y still there, renames A. A file that already has A at Z retires the
  // chain, and putting A back at X leaves it there. Each adoption is nudged by a move of a
  // path the list does not hold, so no later bookmark is contained: a contained add would let
  // a missing creation time treat A as B and hide the bug. Y used to look like B, the drop was
  // forgotten, and the file that put A back at X renamed it to Z again.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const plain = (path: string) => ({ type: "file" as const, path });
  const a = file("X.md", 1);
  const b = plain("X.md");
  const y = plain("Y.md");
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const nudge = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = [a, other, y];
    await nudge(atX);
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y]);
    const marker = file("M.md", 13);
    const atZ = [file("Z.md", 1), other, y, marker];
    await nudge(atZ);
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = [a, other, y, marker];
    await nudge(back);
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when an earlier rename reused a path it later used", async () => {
  // Y starts at W, with B's creation time, and leaves for Y before X moves through W to Z.
  // That earlier rename shares an endpoint with B's chain and the same creation time. It is
  // not B's chain: Y still at Y is not B coming back. Adopting A at X renames A and keeps the
  // drop. Adopting A at Z retires the chain. Putting A back at X leaves it there. The earlier
  // rename used to join the walk, the drop was forgotten, and that later file renamed A to Z.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 2);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, file("W.md", 2)] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Y.md" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const againAtX = await adopt([a, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(againAtX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when an earlier rename reused a path and neither file has a creation time", async () => {
  // The same earlier W to Y rename, with neither B nor Y carrying a creation time. Y still at
  // Y is not B. Each adoption is nudged by a move of a path the list does not hold, so no later
  // bookmark is contained: a contained add would let a missing creation time treat A as B.
  // Adopting A at X renames A. A file that already has A at Z retires the chain, and putting
  // A back at X leaves it there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const plain = (path: string) => ({ type: "file" as const, path });
  const a = file("X.md", 1);
  const b = plain("X.md");
  const y = plain("Y.md");
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const nudge = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, plain("W.md")] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Y.md" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = [a, other, y];
    await nudge(atX);
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y]);
    const marker = file("M.md", 13);
    const atZ = [file("Z.md", 1), other, y, marker];
    await nudge(atZ);
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = [a, other, y, marker];
    await nudge(back);
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when an earlier chain arrived through the same path", async () => {
  // Y starts at Q, with B's creation time, and moves Q to W to Y before X moves through W to Z.
  // Both chains end a rename at W. Y still at Y is not B coming back. Adopting A at X renames A
  // and keeps the drop. Adopting A at Z retires both renames. Putting A back at X leaves it there.
  // The earlier chain used to be another seed, the drop was forgotten, and that later file moved A to W.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 2);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, file("Q.md", 2)] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Y.md" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const againAtX = await adopt([a, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(againAtX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when an earlier chain arrived through the same path and neither file has a creation time", async () => {
  // The same Q to W to Y chain before X to W to Z, with neither B nor Y carrying a creation time.
  // They share a heading, so a missing creation time does not treat B as A. Y still at Y is not B.
  // Each adoption is nudged by a move of a path the list does not hold, so no later bookmark is
  // contained. Adopting A at X renames A. A file that already has A at Z retires the chain, and
  // putting A back at X leaves it there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  // The heading is what tells B from A. With no creation time and no heading, B would match A once A reached Z.
  const plain = (path: string) => ({ type: "file" as const, path, subpath: "#H" });
  const a = file("X.md", 1);
  const b = plain("X.md");
  const y = plain("Y.md");
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const nudge = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, plain("Q.md")] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Y.md" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = [a, other, y];
    await nudge(atX);
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y]);
    const marker = file("M.md", 13);
    const atZ = [file("Z.md", 1), other, y, marker];
    await nudge(atZ);
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = [a, other, y, marker];
    await nudge(back);
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when several earlier chains arrived through its path", async () => {
  // Y moves Q to W to Y, and S moves P to W to S, both before X moves through W to Z. Each has
  // B's creation time, and each chain ends a rename at W. Y and S staying put is not B coming
  // back. Adopting A at X renames A and keeps the drop. Adopting A at Z retires the chain.
  // Putting A back at X leaves it there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 2);
  const s = file("S.md", 2);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, file("Q.md", 2), file("P.md", 2)] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Y.md" }]);
    settings.editBookmarks([{ op: "move", from: "P.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "S.md" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y, s];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, other, y, s], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, s, file("V.md", 6)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, s, file("V.md", 6), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, s, file("V.md", 6), marker, file("T.md", 8)], file("N.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
    const midway = await adopt([file("W.md", 1), y, s, file("V.md", 6), marker, file("T.md", 8), file("N.md", 4)], file("R.md", 11));
    expect(onDisk()).toEqual(midway);
    expect(settings.bookmarks).toEqual(midway);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when an earlier chain crossed its destination", async () => {
  // Y starts at Q, with B's creation time, and moves Q to Z to Y before X moves through W to Z.
  // Y occupied Z and left it. That chain ends a rename at Z, which B later reaches. Y still at Y
  // is not B. Adopting A at X renames A and keeps the drop. Adopting A at Z retires the chain.
  // Putting A on W, and then back at X, leaves it on the path the file named.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 2);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, file("Q.md", 2)] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "move", from: "Z.md", to: "Y.md" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, file("V.md", 6), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const atW = await adopt([file("W.md", 1), y, file("V.md", 6), marker, file("T.md", 8)], file("R.md", 11));
    expect(onDisk()).toEqual(atW);
    expect(settings.bookmarks).toEqual(atW);
    const back = await adopt([a, y, file("V.md", 6), marker, file("T.md", 8), file("R.md", 11)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a chain that arrives later through a covered bookmark's path does not clear that drop", async () => {
  // X to W to Z and the drop are flushed while P sits at P with B's creation time. Adopting A at
  // X renames A and leaves P. P then moves through W to Q, and that list is written back as it
  // stands. Q shares B's creation time and is not B coming back, so the drop stays. Adopting A
  // at X still renames A. A file that already has A at Z, with Q gone, retires the chain. Putting
  // A back at X leaves it there. The later chain used to be another seed and that file moved A to W.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const p = file("P.md", 2);
  const q = file("Q.md", 2);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y, p] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y, p];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, y, p], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, p, file("V.md", 6)]);
    settings.editBookmarks([{ op: "move", from: "P.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Q.md" }]);
    const moved = [file("Z.md", 1), y, q, file("V.md", 6)];
    expect(settings.bookmarks).toEqual(moved);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(moved);
    expect(settings.bookmarks).toEqual(moved);
    const again = await adopt([a, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6), file("U.md", 7)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a chain that arrives later through a covered bookmark's path does not clear that drop when neither file has a creation time", async () => {
  // The same later P to W to Q arrival, with neither B nor P carrying a creation time. They share
  // a heading, so a missing creation time does not treat B as A. The list
  // is written back as it stands, so Q is not B coming back and the drop stays. Each later
  // adoption is nudged by a move of a path the list does not hold, so no later bookmark is
  // contained. Adopting A at X still renames A. A file that already has A at Z, with Q gone,
  // retires the chain, and putting A back at X leaves it there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  // The heading is what tells B from A. With no creation time and no heading, B would match A once A reached Z.
  const plain = (path: string) => ({ type: "file" as const, path, subpath: "#H" });
  const a = file("X.md", 1);
  const b = plain("X.md");
  const y = file("Y.md", 3);
  const p = plain("P.md");
  const q = plain("Q.md");
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const nudge = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y, p] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y, p];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = [a, y, p];
    await nudge(atX);
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, p]);
    settings.editBookmarks([{ op: "move", from: "P.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Q.md" }]);
    const moved = [file("Z.md", 1), y, q];
    expect(settings.bookmarks).toEqual(moved);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(moved);
    expect(settings.bookmarks).toEqual(moved);
    const again = [a, y];
    await nudge(again);
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y]);
    const marker = file("M.md", 13);
    const atZ = [file("Z.md", 1), y, marker];
    await nudge(atZ);
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = [a, y, marker];
    await nudge(back);
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop keeps a removed bookmark when the creation time is added again on a path an earlier chain left", async () => {
  // Y moves Q to W to Y before X moves through W to Z, and the flush matches. Adopting A at X
  // renames A. A later file puts B's creation time back at Q, the path Y left, with A already
  // at Z. That file is not B, so the drop still accounts for B and the chain retires. Putting
  // A back at X leaves it there. The re-added file stays at Q.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 2);
  const other = file("W.md", 9);
  const again = file("Q.md", 2);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, file("Q.md", 2)] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Y.md" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), other, y, again, file("V.md", 6), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, other, y, again, file("V.md", 6), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a remembered covered drop does not swallow a bookmark that comes back when an earlier chain shared its path", async () => {
  // Y moves Q to W to Y before the chain and the drop. Adopting A at X renames A and keeps the
  // drop: Y is not B. The next file has A at Z and B back at X. B is renamed through to Z, and
  // the drop is forgotten because B came back on a path its own chain recorded. A file that then
  // omits B does not retire the chain. Putting A back at X renames it again.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 2);
  const other = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, file("Q.md", 2)] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "Q.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Y.md" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = await adopt([a, other, y], file("V.md", 6));
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6)]);
    const returned = await adopt([file("Z.md", 1), b, other, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), file("Z.md", 2), other, y, file("V.md", 6), file("U.md", 7)]);
    const gone = await adopt([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7)], file("T.md", 8));
    expect(onDisk()).toEqual(gone);
    expect(settings.bookmarks).toEqual(gone);
    const backAtX = await adopt([a, other, y, file("V.md", 6), file("U.md", 7), file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(backAtX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), other, y, file("V.md", 6), file("U.md", 7), file("T.md", 8), file("S.md", 4)]);
  } finally {
    settings.leaveWindows();
  }
});

test("a later rename through a shared path does not retire an unresolved chain while the unrelated bookmark stays", async () => {
  // X to W to Z and the drop are flushed. Adopting A at X renames A and leaves P.
  // P then moves through W to Q and that list is written back. Q stays in the next
  // file, with B's creation time. Those moves used to raise a path floor on W, and
  // both earlier moves share W, so they were discarded while A was still at X.
  // Adopting A at X must rename A and keep Q. A file that already has A at Z retires
  // the chain and leaves Q. Putting A back at X leaves it there, with Q.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const p = file("P.md", 2);
  const q = file("Q.md", 2);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y, p] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y, p];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, y, p], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, p, file("V.md", 6)]);
    settings.editBookmarks([{ op: "move", from: "P.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Q.md" }]);
    const moved = [file("Z.md", 1), y, q, file("V.md", 6)];
    expect(settings.bookmarks).toEqual(moved);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(moved);
    expect(settings.bookmarks).toEqual(moved);
    const again = await adopt([a, y, q, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, q, file("V.md", 6), file("U.md", 7)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), y, q, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, y, q, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a later rename through a shared path does not retire an unresolved chain while the unrelated bookmark stays and neither file has a creation time", async () => {
  // The same later P to W to Q arrival, with neither B nor P carrying a creation time.
  // They share a heading, so a missing creation time does not treat B as A. Q stays in
  // the next file. Each later adoption is nudged by a move of a path the list does not
  // hold, so no later bookmark is contained. Adopting A at X still renames A and keeps
  // Q. A file that already has A at Z retires the chain, and putting A back at X leaves
  // it there, with Q.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  // The heading is what tells B from A. With no creation time and no heading, B would match A once A reached Z.
  const plain = (path: string) => ({ type: "file" as const, path, subpath: "#H" });
  const a = file("X.md", 1);
  const b = plain("X.md");
  const y = file("Y.md", 3);
  const p = plain("P.md");
  const q = plain("Q.md");
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const nudge = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y, p] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y, p];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const atX = [a, y, p];
    await nudge(atX);
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, p]);
    settings.editBookmarks([{ op: "move", from: "P.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Q.md" }]);
    const moved = [file("Z.md", 1), y, q];
    expect(settings.bookmarks).toEqual(moved);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(moved);
    expect(settings.bookmarks).toEqual(moved);
    const again = [a, y, q];
    await nudge(again);
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, q]);
    const marker = file("M.md", 13);
    const atZ = [file("Z.md", 1), y, q, marker];
    await nudge(atZ);
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = [a, y, q, marker];
    await nudge(back);
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a later rename that ends on a shared path does not retire an unresolved chain", async () => {
  // X to W to Z and the drop are flushed. Adopting A at X renames A. P then moves to W,
  // and that list is written. P's creation time is not B's, so P is not the dropped
  // bookmark. W is a path the earlier chain used, and it is where P now sits, so a path
  // floor on W used to discard both earlier moves. Adopting A at X while P stays at W
  // still renames A. A file that already has A at Z retires the chain and leaves P at W.
  // Putting A back at X leaves it there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  // Not B's creation time: a file at W with that time is the dropped bookmark, and the open chain carries it on.
  const p = file("P.md", 4);
  const atW = file("W.md", 4);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y, p] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y, p];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, y, p], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, p, file("V.md", 6)]);
    settings.editBookmarks([{ op: "move", from: "P.md", to: "W.md" }]);
    const moved = [file("Z.md", 1), y, atW, file("V.md", 6)];
    expect(settings.bookmarks).toEqual(moved);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(moved);
    const again = await adopt([a, y, atW, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, atW, file("V.md", 6), file("U.md", 7)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), y, atW, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, y, atW, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("an add on a shared path does not retire an unresolved rename chain", async () => {
  // X to W to Z and the drop are flushed. Adopting A at X renames A. A different file
  // is then added at W, a path the open chain only passed through, and that list is
  // written. The add's presence floor used to discard both earlier moves. Adopting A
  // at X while that file stays at W still renames A. A file that already has A at Z
  // retires the chain and leaves the added file. Putting A back at X leaves it there.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const added = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const dropped = [file("Z.md", 1), y];
    expect(settings.bookmarks).toEqual(dropped);
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    const first = await adopt([a, y], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6)]);
    settings.editBookmarks([{ op: "add", item: added }]);
    const withW = [file("Z.md", 1), y, file("V.md", 6), added];
    expect(settings.bookmarks).toEqual(withW);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(withW);
    expect(settings.bookmarks).toEqual(withW);
    const again = await adopt([a, y, file("V.md", 6), added], file("U.md", 7));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6), added, file("U.md", 7)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), y, file("V.md", 6), added, file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, y, file("V.md", 6), added, file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a removal on a shared path does not retire an unresolved rename chain", async () => {
  // The same open chain. A different file is added at W and then removed, and both
  // of those land. The removal's absence floor used to discard the chain, and the
  // add used to come back. The next file still has A at X and not that file. A is
  // renamed to Z. A file that already has A at Z retires the chain. Putting A back
  // at X leaves it there, and the removed file stays gone.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const added = file("W.md", 9);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    await settings.flush();
    const first = await adopt([a, y], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6)]);
    settings.editBookmarks([{ op: "add", item: added }]);
    const withW = [file("Z.md", 1), y, file("V.md", 6), added];
    expect(settings.bookmarks).toEqual(withW);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(withW);
    settings.editBookmarks([{ op: "remove", path: "W.md" }]);
    const removed = [file("Z.md", 1), y, file("V.md", 6)];
    expect(settings.bookmarks).toEqual(removed);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(removed);
    expect(settings.bookmarks).toEqual(removed);
    const again = await adopt([a, y, file("V.md", 6)], file("U.md", 7));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, file("V.md", 6), file("U.md", 7)]);
    const marker = file("M.md", 13);
    const atZ = await adopt([file("Z.md", 1), y, file("V.md", 6), file("U.md", 7), marker], file("T.md", 8));
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = await adopt([a, y, file("V.md", 6), file("U.md", 7), marker, file("T.md", 8)], file("S.md", 4));
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a later rename of another bookmark onto a chain's endpoint does not retire that chain", async () => {
  // X to W to Z is still open, so A is at X in the file and at Z on screen. Another file
  // is added at X and renamed to R, and a third is renamed onto Z. Those paths are the
  // open chain's ends. Adopting A at X must still rename A through to Z and leave the
  // other two files where that later rename put them.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const a = file("X.md", 1);
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const p = file("P.md", 2);
  const group = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[], add: ReturnType<typeof file>) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "add", item: add }]);
    await settings.flush();
    return [...items, add];
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, group, y, p] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    await settings.flush();
    const first = await adopt([a, y, p], file("V.md", 6));
    expect(onDisk()).toEqual(first);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, p, file("V.md", 6)]);
    const shown = [file("Z.md", 1), y, p, file("V.md", 6)];
    expect(settings.bookmarks).toEqual(shown);
    // The file on disk is the list on screen, so X is free. The adds and renames then
    // land on that list. Writing the screen again first would apply them a second time.
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: shown }, null, 2));
    const other = file("X.md", 8);
    const onto = file("N.md", 7);
    settings.editBookmarks([{ op: "add", item: other }, { op: "add", item: onto }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "R.md" }]);
    settings.editBookmarks([{ op: "move", from: "N.md", to: "Z.md" }]);
    const moved = [file("Z.md", 1), y, p, file("V.md", 6), file("R.md", 8), file("Z.md", 7)];
    expect(settings.bookmarks).toEqual(moved);
    await settings.flush();
    expect(onDisk()).toEqual(moved);
    const again = await adopt([a, y, p, file("V.md", 6), file("R.md", 8), file("Z.md", 7)], file("U.md", 7));
    expect(onDisk()).toEqual(again);
    expect(settings.bookmarks).toEqual([file("Z.md", 1), y, p, file("V.md", 6), file("R.md", 8), file("Z.md", 7), file("U.md", 7)]);
  } finally {
    settings.leaveWindows();
  }
});

// P shares B's creation time, or neither has one and they share a heading. A is a different file.
// A path floor cannot tell P's chain from A's.
async function unrelatedDropLeavesChain(mode: "direct" | "nested" | "former", times: "equal" | "absent") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const plain = (path: string) => ({ type: "file" as const, path, subpath: "#H" });
  const marked = (path: string) => (times === "equal" ? file(path, 2) : plain(path));
  const a = file("X.md", 1);
  const b = marked("X.md");
  const y = file("Y.md", 3);
  const z = file("Z.md", 1);
  const pStart = "P.md";
  const held = (path: string) => {
    const item = marked(path);
    const body = mode === "nested" ? [{ type: "group" as const, ctime: 12, title: "N", items: [item] }] : [item];
    return { type: "group" as const, ctime: 11, title: "H", items: body };
  };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const nudge = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, groupG, y, held(pStart)] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const open = [z, y, held(pStart)];
    expect(settings.bookmarks).toEqual(open);
    await settings.flush();
    expect(onDisk()).toEqual(open);
    const atX = [a, y, held(pStart)];
    await nudge(atX);
    expect(onDisk()).toEqual(atX);
    expect(settings.bookmarks).toEqual(open);
    settings.editBookmarks([{ op: "move", from: "P.md", to: "W.md" }]);
    if (mode === "former") settings.editBookmarks([{ op: "move", from: "W.md", to: "Q.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "H") }]);
    const dropped = [z, y];
    expect(settings.bookmarks).toEqual(dropped);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    expect(settings.bookmarks).toEqual(dropped);
    const again = [a, y];
    await nudge(again);
    expect(onDisk()).toEqual(again);
    // The drop of H floored W. That must not stop A's earlier W -> Z.
    expect(settings.bookmarks).toEqual(dropped);
    // The list on screen is already A at Z. The marker makes this adoption a different file,
    // so the chain can be retired. An identical file would leave the renames in the batch.
    const marker = file("M.md", 13);
    const atZ = [z, y, marker];
    await nudge(atZ);
    expect(onDisk()).toEqual(atZ);
    expect(settings.bookmarks).toEqual(atZ);
    const back = [a, y, marker];
    await nudge(back);
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
}

test("an unrelated group drop does not retire an unresolved rename when the bookmarks share a creation time", async () => {
  // X to W to Z and the drop of G are flushed. Adopting A at X renames A. P, inside H, shares B's
  // creation time. P moves to W and H is dropped. The drop floors member-path:W. Adopting A at X
  // with H gone must still rename A to Z. A file that already has A at Z retires the chain, and
  // putting A back at X leaves it there.
  await unrelatedDropLeavesChain("direct", "equal");
});

test("an unrelated group drop does not retire an unresolved rename when neither bookmark has a creation time", async () => {
  // The same drop, with neither B nor P carrying a creation time. They share a heading, so a missing
  // creation time does not make P into B or into A. Adopting A at X still renames A to Z.
  await unrelatedDropLeavesChain("direct", "absent");
});

test("an unrelated nested group drop does not retire an unresolved rename when the bookmarks share a creation time", async () => {
  // P sits in N, and N sits in H. Renaming P to W and dropping H floors the same path. A's chain
  // still renames A to Z.
  await unrelatedDropLeavesChain("nested", "equal");
});

test("an unrelated nested group drop does not retire an unresolved rename when neither bookmark has a creation time", async () => {
  // The nested drop, with neither B nor P carrying a creation time. A's chain still renames A to Z.
  await unrelatedDropLeavesChain("nested", "absent");
});

test("an unrelated group drop's former descendant path does not retire an unresolved rename when the bookmarks share a creation time", async () => {
  // P moves to W and then on to Q before H is dropped. W is a path P left, floored at that rename,
  // and it is also the path A's earlier move left. Adopting A at X still renames A to Z.
  await unrelatedDropLeavesChain("former", "equal");
});

test("an unrelated group drop's former descendant path does not retire an unresolved rename when neither bookmark has a creation time", async () => {
  // The former path, with neither B nor P carrying a creation time. A's chain still renames A to Z.
  await unrelatedDropLeavesChain("former", "absent");
});

// H starts empty. After X -> W -> Z, drop G, and adopt A at X, a different bookmark is inserted
// at W into H. It shares A's creation time, or neither has one and they share a heading. Drop H.
// The floor walk must not cross that insert and claim A's chain. A title of A at X, ordered
// before X -> W and delivered after the drop, has to ride that chain to Z.
async function insertedDescendantLeavesChain(times: "equal" | "absent") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, ctime: number) => ({ type: "file" as const, ctime, path });
  const marked = (path: string) => (times === "equal" ? file(path, 1) : { type: "file" as const, path, subpath: "#A" });
  const a = marked("X.md");
  const b = file("X.md", 2);
  const y = file("Y.md", 3);
  const z = marked("Z.md");
  const inserted = marked("W.md");
  const kept = { ...z, title: "Kept" };
  const groupG = { type: "group" as const, ctime: 10, title: "G", items: [b] };
  const groupH = { type: "group" as const, ctime: 11, title: "H", items: [] as unknown[] };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const nudge = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, groupG, y, groupH] }, null, 2) });
    const titleRef = refMatching(settings.bookmarks, (item) => item.path === "X.md" && (times === "equal" ? item.ctime === 1 : item.subpath === "#A"));
    settings.editBookmarks([{ op: "move", from: "X.md", to: "W.md" }]);
    settings.editBookmarks([{ op: "move", from: "W.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "G") }]);
    const open = [z, y, groupH];
    expect(settings.bookmarks).toEqual(open);
    await settings.flush();
    expect(onDisk()).toEqual(open);
    await nudge([a, y, groupH]);
    expect(onDisk()).toEqual([a, y, groupH]);
    expect(settings.bookmarks).toEqual(open);
    const into = bookmarkRef(settings.bookmarks, "H");
    settings.editBookmarks([{ op: "insert", item: inserted, into }]);
    const holding = [z, y, { ...groupH, items: [inserted] }];
    expect(settings.bookmarks).toEqual(holding);
    // Flush while H still holds the insert. A later flush of the dropped list would
    // replay the insert at the root, because H is already gone from that file.
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: holding }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(holding);
    settings.editBookmarks([{ op: "drop", item: bookmarkRef(settings.bookmarks, "H") }]);
    const dropped = [z, y];
    expect(settings.bookmarks).toEqual(dropped);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: dropped }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(dropped);
    expect(settings.bookmarks).toEqual(dropped);
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "title", item: titleRef, title: "Kept" }], at: 1, writer: "window-a" }],
    });
    await heard();
    // The insert at W must not floor A at X, or this title is rejected and A reaches Z unnamed.
    expect(settings.bookmarks).toEqual([kept, y]);
    await nudge([a, y]);
    expect(onDisk()).toEqual([a, y]);
    expect(settings.bookmarks).toEqual([kept, y]);
    const marker = file("M.md", 13);
    await nudge([kept, y, marker]);
    expect(onDisk()).toEqual([kept, y, marker]);
    expect(settings.bookmarks).toEqual([kept, y, marker]);
    await nudge([a, y, marker]);
    expect(onDisk()).toEqual([a, y, marker]);
    expect(settings.bookmarks).toEqual([{ ...a, title: "Kept" }, y, marker]);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
}

test("an inserted descendant that shares a creation time does not floor an open rename chain", async () => {
  // X to W to Z, drop G, and adopt A at X. Insert a different file at W into an empty H,
  // with A's creation time and no heading. Drop H. A title of A at X, ordered before X to W,
  // arrives after that drop. A reaches Z with the title. A file that already has that titled
  // A at Z retires the chain, and putting A back at X leaves it there, still titled.
  await insertedDescendantLeavesChain("equal");
});

test("an inserted descendant with no creation time does not floor an open rename chain", async () => {
  // The same insert and the same delayed title, with neither A nor the new file carrying a
  // creation time. They share a heading, so a missing creation time does not make the insert
  // into B. Adopting A at X still renames A to Z, and the title stays.
  await insertedDescendantLeavesChain("absent");
});

function refMatching(items: readonly unknown[], match: (item: Record<string, unknown>) => boolean) {
  let found: { sig: string; holds: string; whole: string; nth: number } | undefined;
  walkBookmarks(items, (item, ref) => {
    if (!found && match(item)) found = ref;
  });
  if (!found) throw new Error("no bookmark");
  return found;
}

// Two bookmarks share the key a title used to floor (a path, a query, or a url). Each is titled.
// A changed snapshot contains only the later title. The earlier title has to apply.
async function earlierTitleSurvives(
  first: Record<string, unknown>,
  second: Record<string, unknown>,
  matchFirst: (item: Record<string, unknown>) => boolean,
  matchSecond: (item: Record<string, unknown>) => boolean,
) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const initial = [first, second];
  const extra = { type: "file" as const, ctime: 9, path: "E.md" };
  const titled = { ...second, title: "Later" };
  const early = { ...first, title: "Early" };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      const firstRef = refMatching(settings.bookmarks, matchFirst);
      const secondRef = refMatching(settings.bookmarks, matchSecond);
      settings.editBookmarks([{ op: "title", item: secondRef, title: "Later" }]);
      expect(settings.bookmarks).toEqual([first, titled]);
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [first, titled, extra] }, null, 2));
      await settings.flush();
      expect(settings.bookmarks).toEqual([first, titled, extra]);
      channel.postMessage({
        vault: "/vault-a",
        changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "title", item: firstRef, title: "Early" }], at: 1, writer: "window-a" }],
      });
      await heard();
      expect(settings.bookmarks).toEqual([early, titled, extra]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
}

test("a later title does not reject an earlier title of another file at the same path", async () => {
  // Two files at X.md, created apart. Each is titled. The snapshot has only the later title.
  // The earlier title must still land: bookmarkTree tells the two files apart by creation time.
  const first = { type: "file" as const, ctime: 1, path: "X.md" };
  const second = { type: "file" as const, ctime: 2, path: "X.md" };
  await earlierTitleSurvives(first, second, (item) => item.ctime === 1, (item) => item.ctime === 2);
});

test("a later title does not reject an earlier title when the other file has no creation time", async () => {
  // The same path. One file has no creation time and the other does, so they are not one bookmark.
  const first = { type: "file" as const, path: "X.md" };
  const second = { type: "file" as const, ctime: 2, path: "X.md" };
  await earlierTitleSurvives(first, second, (item) => item.ctime == null, (item) => item.ctime === 2);
});

test("a later title does not reject an earlier title of a folder that shares the file's path and creation time", async () => {
  // Equal creation times. The path key cannot tell a file from a folder. The titles stay apart.
  const first = { type: "file" as const, ctime: 1, path: "X.md" };
  const second = { type: "folder" as const, ctime: 1, path: "X.md" };
  await earlierTitleSurvives(first, second, (item) => item.type === "file", (item) => item.type === "folder");
});

test("a later title does not reject an earlier title of a folder that shares the path when neither has a creation time", async () => {
  // Neither bookmark has a creation time. Type still tells the file from the folder.
  const first = { type: "file" as const, path: "X.md" };
  const second = { type: "folder" as const, path: "X.md" };
  await earlierTitleSurvives(first, second, (item) => item.type === "file", (item) => item.type === "folder");
});

test("a later title does not reject an earlier title of another search with the same query", async () => {
  const first = { type: "search" as const, ctime: 1, query: "tag:#x" };
  const second = { type: "search" as const, ctime: 2, query: "tag:#x" };
  await earlierTitleSurvives(first, second, (item) => item.ctime === 1, (item) => item.ctime === 2);
});

test("a later title does not reject an earlier title of another search that has no creation time", async () => {
  const first = { type: "search" as const, query: "tag:#x" };
  const second = { type: "search" as const, ctime: 2, query: "tag:#x" };
  await earlierTitleSurvives(first, second, (item) => item.ctime == null, (item) => item.ctime === 2);
});

test("a later title does not reject an earlier title of another page with the same url", async () => {
  const first = { type: "url" as const, ctime: 1, url: "https://example.com" };
  const second = { type: "url" as const, ctime: 2, url: "https://example.com" };
  await earlierTitleSurvives(first, second, (item) => item.ctime === 1, (item) => item.ctime === 2);
});

test("a later title does not reject an earlier title of another page that has no creation time", async () => {
  const first = { type: "url" as const, url: "https://example.com" };
  const second = { type: "url" as const, ctime: 2, url: "https://example.com" };
  await earlierTitleSurvives(first, second, (item) => item.ctime == null, (item) => item.ctime === 2);
});

test("a later title still rejects an older removal of that path, and not a drop of the other file", async () => {
  // The title floor stays on the path, so a remove of X still loses. A drop names one
  // bookmark. The other file at X is not the one that was titled, so its drop still applies.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, title?: string) => ({ type: "file" as const, ctime, path: "X.md", ...(title ? { title } : {}) });
  const extra = { type: "file" as const, ctime: 9, path: "E.md" };
  const initial = [file(1), file(2)];
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const channel = new BroadcastChannel("grove-settings");
    try {
      const firstRef = refMatching(settings.bookmarks, (item) => item.ctime === 1);
      const secondRef = refMatching(settings.bookmarks, (item) => item.ctime === 2);
      settings.editBookmarks([{ op: "title", item: secondRef, title: "Later" }]);
      const titled = file(2, "Later");
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [file(1), titled, extra] }, null, 2));
      await settings.flush();
      expect(settings.bookmarks).toEqual([file(1), titled, extra]);
      const deliver = (op: BookmarkOp, at: number) => {
        channel.postMessage({
          vault: "/vault-a",
          changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer: "window-a" }],
        });
        return heard();
      };
      await deliver({ op: "remove", path: "X.md" }, 1);
      expect(settings.bookmarks).toEqual([file(1), titled, extra]);
      await deliver({ op: "drop", item: firstRef }, 2);
      expect(settings.bookmarks).toEqual([titled, extra]);
    } finally {
      channel.close();
    }
  } finally {
    settings.leaveWindows();
  }
});

// Both files are titled with the same text. An identical flush keeps the ops. A later file
// has that title only on the second. The first title has to apply: containment must not
// treat the two bookmarks as one.
async function identicalTitleKept(
  first: Record<string, unknown>,
  second: Record<string, unknown>,
  matchFirst: (item: Record<string, unknown>) => boolean,
  matchSecond: (item: Record<string, unknown>) => boolean,
) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const extra = { type: "file" as const, ctime: 9, path: "E.md" };
  const titled = (item: Record<string, unknown>) => ({ ...item, title: "Same" });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [first, second] }, null, 2) });
    const firstRef = refMatching(settings.bookmarks, matchFirst);
    const secondRef = refMatching(settings.bookmarks, matchSecond);
    settings.editBookmarks([{ op: "title", item: firstRef, title: "Same" }]);
    settings.editBookmarks([{ op: "title", item: secondRef, title: "Same" }]);
    const both = [titled(first), titled(second)];
    expect(settings.bookmarks).toEqual(both);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: both }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(both);
    expect(settings.bookmarks).toEqual(both);
    const snapshot = [first, titled(second), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(snapshot);
    expect(settings.bookmarks).toEqual([titled(first), titled(second), extra]);
  } finally {
    settings.leaveWindows();
  }
}

test("a changed snapshot that titles only the second file keeps an identical title of the first", async () => {
  // Two files at X.md, created apart. Both are titled "Same". The snapshot has that title
  // only on the second file. The first title must still land.
  const first = { type: "file" as const, ctime: 1, path: "X.md" };
  const second = { type: "file" as const, ctime: 2, path: "X.md" };
  await identicalTitleKept(first, second, (item) => item.ctime === 1, (item) => item.ctime === 2);
});

test("a changed snapshot that titles only the second file keeps an identical title when the first file has no creation time", async () => {
  // The same title text. One file has no creation time, so it is not the other file.
  const first = { type: "file" as const, path: "X.md" };
  const second = { type: "file" as const, ctime: 2, path: "X.md" };
  await identicalTitleKept(first, second, (item) => item.ctime == null, (item) => item.ctime === 2);
});

test("identical titles stay apart after both files were renamed", async () => {
  // The files move to Z, then both are titled "Same" there. A later file has that title
  // only on the second. The first title names Z already, and it must still land.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md"), file(2, "X.md")] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const firstRef = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    const secondRef = refMatching(settings.bookmarks, (item) => item.ctime === 2);
    settings.editBookmarks([{ op: "title", item: firstRef, title: "Same" }]);
    settings.editBookmarks([{ op: "title", item: secondRef, title: "Same" }]);
    const both = [file(1, "Z.md", "Same"), file(2, "Z.md", "Same")];
    expect(settings.bookmarks).toEqual(both);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: both }, null, 2));
    await settings.flush();
    expect(settings.bookmarks).toEqual(both);
    const snapshot = [file(1, "Z.md"), file(2, "Z.md", "Same"), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(snapshot);
    expect(settings.bookmarks).toEqual([file(1, "Z.md", "Same"), file(2, "Z.md", "Same"), extra]);
  } finally {
    settings.leaveWindows();
  }
});

test("an identical title follows a covered rename onto the file the snapshot holds", async () => {
  // Both files are titled "Same" at X, then X moves to Z, then a marker is added so the
  // rename is judged with that later add. The snapshot already has the files at Z, the
  // title only on the second, and the marker. The rename will not replay. The first title
  // has to follow it and land on the first file at Z.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const marker = file(13, "M.md");
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md"), file(2, "X.md")] }, null, 2) });
    const firstRef = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    const secondRef = refMatching(settings.bookmarks, (item) => item.ctime === 2);
    settings.editBookmarks([{ op: "title", item: firstRef, title: "Same" }]);
    settings.editBookmarks([{ op: "title", item: secondRef, title: "Same" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "add", item: { type: "file", path: "M.md", ctime: 13 } }]);
    const both = [file(1, "Z.md", "Same"), file(2, "Z.md", "Same"), marker];
    expect(settings.bookmarks).toEqual(both);
    // The screen's own list, so this flush is the same text and the batches stay.
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(settings.bookmarks).toEqual(both);
    const snapshot = [file(1, "Z.md"), file(2, "Z.md", "Same"), marker, extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(snapshot);
    expect(settings.bookmarks).toEqual([file(1, "Z.md", "Same"), file(2, "Z.md", "Same"), marker, extra]);
  } finally {
    settings.leaveWindows();
  }
});

test("a drop of one file is contained while another file remains at that path", async () => {
  // A and B share a path and were created apart. Dropping A while B remains is done.
  // Bringing A back must not replay that drop onto A.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  const extra = file(9, "E.md");
  const marker = file(13, "M.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1), file(2)] }, null, 2) });
    const firstRef = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "drop", item: firstRef }]);
    expect(settings.bookmarks).toEqual([file(2)]);
    const gone = [file(2), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: gone }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(gone);
    expect(settings.bookmarks).toEqual(gone);
    const back = [file(1), file(2), extra, marker];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: back }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    settings.leaveWindows();
  }
});

test("a drop of one folder does not floor the other folder's child or remove the folder when it returns", async () => {
  // Two folders share a path and were created apart. F2 is listed first and holds D. F1 holds C.
  // Dropping F1 while F2 remains must not reject a title of D, and bringing F1 back must keep it.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const child = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const folder = (ctime: number, held: Record<string, unknown>) => ({ type: "folder" as const, ctime, path: "Dir", items: [held] });
  const y = { type: "file" as const, ctime: 5, path: "Y.md" };
  const extra = { type: "file" as const, ctime: 9, path: "E.md" };
  const marker = { type: "file" as const, ctime: 13, path: "M.md" };
  const f2 = folder(2, child("D.md", 4));
  const f1 = folder(1, child("C.md", 3));
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [f2, f1, y] }, null, 2) });
    const childRef = refMatching(settings.bookmarks, (item) => item.path === "D.md");
    const folderRef = refMatching(settings.bookmarks, (item) => item.type === "folder" && item.ctime === 1);
    settings.editBookmarks([{ op: "drop", item: folderRef }]);
    expect(settings.bookmarks).toEqual([f2, y]);
    const remaining = [f2, y, extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: remaining }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(remaining);
    expect(settings.bookmarks).toEqual(remaining);
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "title", item: childRef, title: "Kept" }], at: 1, writer: "window-a" }],
    });
    await heard();
    const titled = folder(2, child("D.md", 4, "Kept"));
    expect(settings.bookmarks).toEqual([titled, y, extra]);
    const back = [titled, f1, y, extra, marker];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: back }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
});

test("a drop of one folder floors its own child when another folder shared the path and both are gone", async () => {
  // F2 is listed first and holds D. F1 holds C. Both leave the file. The drop is contained,
  // so it floors the child it took. A title of D, ordered before the drop, must still land
  // when F2 comes back. A path match would have floored D instead of C.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const child = (path: string, ctime: number, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const folder = (ctime: number, held: Record<string, unknown>) => ({ type: "folder" as const, ctime, path: "Dir", items: [held] });
  const y = { type: "file" as const, ctime: 5, path: "Y.md" };
  const extra = { type: "file" as const, ctime: 9, path: "E.md" };
  const marker = { type: "file" as const, ctime: 13, path: "M.md" };
  const f2 = folder(2, child("D.md", 4));
  const f1 = folder(1, child("C.md", 3));
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [f2, f1, y] }, null, 2) });
    const childRef = refMatching(settings.bookmarks, (item) => item.path === "D.md");
    const folderRef = refMatching(settings.bookmarks, (item) => item.type === "folder" && item.ctime === 1);
    settings.editBookmarks([{ op: "drop", item: folderRef }]);
    expect(settings.bookmarks).toEqual([f2, y]);
    const gone = [y, extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: gone }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(gone);
    expect(settings.bookmarks).toEqual(gone);
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "title", item: childRef, title: "Kept" }], at: 1, writer: "window-a" }],
    });
    await heard();
    expect(settings.bookmarks).toEqual(gone);
    const back = [folder(2, child("D.md", 4)), y, extra, marker];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: back }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual([folder(2, child("D.md", 4, "Kept")), y, extra, marker]);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
});

test("an identical title follows a covered rename when nothing is added after the move", async () => {
  // The covered-rename case with no marker after X -> Z. Both files are titled "Same" at X,
  // then X moves to Z. The snapshot already has both at Z, the title only on the second.
  // Nothing contained follows the rename, so destination containment has to use the bookmark
  // and not the title. The rename will not replay. The first title has to follow it onto Z.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md"), file(2, "X.md")] }, null, 2) });
    const firstRef = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    const secondRef = refMatching(settings.bookmarks, (item) => item.ctime === 2);
    settings.editBookmarks([{ op: "title", item: firstRef, title: "Same" }]);
    settings.editBookmarks([{ op: "title", item: secondRef, title: "Same" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const both = [file(1, "Z.md", "Same"), file(2, "Z.md", "Same")];
    expect(settings.bookmarks).toEqual(both);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(settings.bookmarks).toEqual(both);
    const snapshot = [file(1, "Z.md"), file(2, "Z.md", "Same"), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(snapshot);
    expect(settings.bookmarks).toEqual([file(1, "Z.md", "Same"), file(2, "Z.md", "Same"), extra]);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered clear after a rename rejects the older title, judged at the destination", async () => {
  // Untitled file at X, titled "Old", renamed X to Z, then cleared at Z. The snapshot is the
  // untitled file at Z. The clear floors that identity. The older title still names X until it
  // is aimed at Z, and that aim has to happen before the floor is consulted.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md")] }, null, 2) });
    const atX = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "title", item: atX, title: "Old" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const atZ = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "title", item: atZ, title: "" }]);
    expect(settings.bookmarks).toEqual([file(1, "Z.md")]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(settings.bookmarks).toEqual([file(1, "Z.md")]);
    const snapshot = [file(1, "Z.md"), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(snapshot);
    expect(settings.bookmarks).toEqual(snapshot);
  } finally {
    settings.leaveWindows();
  }
});

test("a clear later in the same batch still beats the older title after the rename aims it", async () => {
  // One batch: title "Old" at X, move X to Z, clear at Z. The clear's index is later. Aiming
  // the older title at Z must not give it a new place after the clear.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const sig = (item: Record<string, unknown>) => JSON.stringify(Object.keys(item).filter((key) => key !== "items").sort().map((key) => [key, item[key]]));
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md")] }, null, 2) });
    const atX = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    const clearAtZ = { sig: sig({ type: "file", ctime: 1, path: "Z.md", title: "Old" }), holds: "", whole: "", nth: 0 };
    settings.editBookmarks([
      { op: "title", item: atX, title: "Old" },
      { op: "move", from: "X.md", to: "Z.md" },
      { op: "title", item: clearAtZ, title: "" },
    ]);
    expect(settings.bookmarks).toEqual([file(1, "Z.md")]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    const snapshot = [file(1, "Z.md"), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(snapshot);
    expect(settings.bookmarks).toEqual(snapshot);
  } finally {
    settings.leaveWindows();
  }
});

test("a title made before a covered rename floors the destination against an older title already aimed there", async () => {
  // "New" is set at X, then X moves to Z. The snapshot has "New" at Z. An older title whose
  // signature already names Z must not replace it: the floor follows the rename.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md")] }, null, 2) });
    const atX = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "title", item: atX, title: "New" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const atZ = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    expect(settings.bookmarks).toEqual([file(1, "Z.md", "New")]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    const snapshot = [file(1, "Z.md", "New"), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(snapshot);
    expect(settings.bookmarks).toEqual(snapshot);
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "title", item: atZ, title: "Old" }], at: 1, writer: "window-a" }],
    });
    await heard();
    expect(settings.bookmarks).toEqual(snapshot);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
});

test("an older title retargeted onto Z still loses to the newer title made before the rename", async () => {
  // "Old" then "New" at X, then X to Z. The snapshot has "New" at Z. "Old" is aimed at Z
  // before the floor is checked, so the newer title has to floor that destination too.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md")] }, null, 2) });
    const atX = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "title", item: atX, title: "Old" }]);
    const titled = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "title", item: titled, title: "New" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    expect(settings.bookmarks).toEqual([file(1, "Z.md", "New")]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    const snapshot = [file(1, "Z.md", "New"), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: snapshot }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(snapshot);
    expect(settings.bookmarks).toEqual(snapshot);
  } finally {
    settings.leaveWindows();
  }
});

// Drop `second`, with `first` still there. An older drop of `first` has to remove it.
// The two share a path, query or url. The covered drop must not reject the other one.
async function olderDropRemovesTheOther(
  first: Record<string, unknown>,
  second: Record<string, unknown>,
  matchFirst: (item: Record<string, unknown>) => boolean,
  matchSecond: (item: Record<string, unknown>) => boolean,
) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const extra = { type: "file" as const, ctime: 9, path: "E.md" };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [first, second] }, null, 2) });
    const firstRef = refMatching(settings.bookmarks, matchFirst);
    const secondRef = refMatching(settings.bookmarks, matchSecond);
    settings.editBookmarks([{ op: "drop", item: secondRef }]);
    expect(settings.bookmarks).toEqual([first]);
    const remaining = [first, extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: remaining }, null, 2));
    await settings.flush();
    expect(onDisk()).toEqual(remaining);
    expect(settings.bookmarks).toEqual(remaining);
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "drop", item: firstRef }], at: 1, writer: "window-a" }],
    });
    await heard();
    expect(onDisk()).toEqual(remaining);
    expect(settings.bookmarks).toEqual([extra]);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
}

test("a covered drop of one file does not reject an older drop of the other file at that path", async () => {
  const first = { type: "file" as const, ctime: 1, path: "X.md" };
  const second = { type: "file" as const, ctime: 2, path: "X.md" };
  await olderDropRemovesTheOther(first, second, (item) => item.ctime === 1, (item) => item.ctime === 2);
});

test("a later drop of a spaces-only title does not retire an earlier drop of the untitled bookmark (S1208 TK)", async () => {
  // recordedTitle keeps a title of spaces. The path floor must too: trimming it
  // makes this bookmark share an untitled one's floor, and the earlier drop is lost.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const untitled = { type: "file" as const, ctime: 1, path: "X.md" };
  const spaces = { type: "file" as const, ctime: 1, path: "X.md", title: "   " };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    const initial = [untitled, spaces];
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const first = refMatching(settings.bookmarks, (item) => item.title == null);
    settings.editBookmarks([{ op: "drop", item: first }]);
    const second = refMatching(settings.bookmarks, (item) => item.title === "   ");
    settings.editBookmarks([{ op: "drop", item: second }]);
    expect(settings.bookmarks).toEqual([]);
    await settings.flush();
    expect(onDisk()).toEqual([]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: initial }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(initial);
    expect(settings.bookmarks).toEqual([]);
  } finally {
    settings.leaveWindows();
  }
});

test("a covered drop does not reject an older drop of the file at that path that has no creation time", async () => {
  const first = { type: "file" as const, path: "X.md" };
  const second = { type: "file" as const, ctime: 2, path: "X.md" };
  await olderDropRemovesTheOther(first, second, (item) => item.ctime == null, (item) => item.ctime === 2);
});

test("a covered drop of one search does not reject an older drop of the other search with that query", async () => {
  const first = { type: "search" as const, ctime: 1, query: "tag:#x" };
  const second = { type: "search" as const, ctime: 2, query: "tag:#x" };
  await olderDropRemovesTheOther(first, second, (item) => item.ctime === 1, (item) => item.ctime === 2);
});

test("a covered drop of one page does not reject an older drop of the other page with that url", async () => {
  const first = { type: "url" as const, ctime: 1, url: "https://example.com" };
  const second = { type: "url" as const, ctime: 2, url: "https://example.com" };
  await olderDropRemovesTheOther(first, second, (item) => item.ctime === 1, (item) => item.ctime === 2);
});

test("an older drop of the same file still loses to the covered drop once that file returns", async () => {
  // The covered drop is this bookmark. A later file puts it back. The older drop must not
  // take it away again. A different file at the path is not this check.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1), file(2)] }, null, 2) });
    const firstRef = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "drop", item: firstRef }]);
    expect(settings.bookmarks).toEqual([file(2)]);
    const gone = [file(2), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: gone }, null, 2));
    await settings.flush();
    expect(settings.bookmarks).toEqual(gone);
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "drop", item: firstRef }], at: 1, writer: "window-a" }],
    });
    await heard();
    expect(settings.bookmarks).toEqual(gone);
    const back = [file(1), file(2), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: back }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
});

test("a path-wide removal still rejects an older drop, including after that file returns", async () => {
  // Removing X deletes both files. The snapshot has neither. An older drop of one of them
  // stays rejected when a later file puts that one back.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1), file(2)] }, null, 2) });
    const firstRef = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "remove", path: "X.md" }]);
    expect(settings.bookmarks).toEqual([]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    const emptied = [extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: emptied }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(settings.bookmarks).toEqual(emptied);
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "drop", item: firstRef }], at: 1, writer: "window-a" }],
    });
    await heard();
    expect(settings.bookmarks).toEqual(emptied);
    const back = [file(1), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: back }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(back);
    expect(settings.bookmarks).toEqual(back);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
});

test("a covered drop still rejects an older add, removal, and move of that path", async () => {
  // B is dropped and A stays. An older removal or move of X must not take A with it.
  // Dropping the only file still rejects an older add, so the file is not put back.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  const extra = file(9, "E.md");
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1), file(2)] }, null, 2) });
    const firstRef = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "drop", item: firstRef }]);
    expect(settings.bookmarks).toEqual([file(2)]);
    const remaining = [file(2), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: remaining }, null, 2));
    await settings.flush();
    expect(settings.bookmarks).toEqual(remaining);
    const deliver = (op: BookmarkOp, at: number) => {
      channel.postMessage({
        vault: "/vault-a",
        changes: [{ file: "bookmarks.json", key: "items", value: [op], at, writer: "window-a" }],
      });
      return heard();
    };
    await deliver({ op: "remove", path: "X.md" }, 1);
    expect(settings.bookmarks).toEqual(remaining);
    await deliver({ op: "move", from: "X.md", to: "Z.md" }, 2);
    expect(settings.bookmarks).toEqual(remaining);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
});

test("a covered drop of the only file still rejects an older add of that path", async () => {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  const extra = file(9, "E.md");
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1)] }, null, 2) });
    const only = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    settings.editBookmarks([{ op: "drop", item: only }]);
    expect(settings.bookmarks).toEqual([]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [extra] }, null, 2));
    await settings.flush();
    expect(settings.bookmarks).toEqual([extra]);
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [{ op: "add", item: { type: "file", ctime: 1, path: "X.md" } }], at: 1, writer: "window-a" }],
    });
    await heard();
    expect(settings.bookmarks).toEqual([extra]);
  } finally {
    channel.close();
    settings.leaveWindows();
  }
});

// Two filtering passes, then an older drop. The first pass removes unrelated adds. The second
// covers Y → X. A drop of the file that was already at X has to apply. A drop of the file that
// moved still loses, including once that file is back on the path the drop named.
async function coverRenameOfOneFileOntoAnother() {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string) => ({ type: "file" as const, ctime, path });
  const extra = file(9, "E.md");
  const tail = file(8, "F.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  const channel = new BroadcastChannel("grove-settings");
  await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md"), file(2, "Y.md")] }, null, 2) });
  const dropA = refMatching(settings.bookmarks, (item) => item.ctime === 1);
  const dropB = refMatching(settings.bookmarks, (item) => item.ctime === 2);
  settings.editBookmarks([
    { op: "add", item: { type: "file", ctime: 11, path: "P.md" } },
    { op: "add", item: { type: "file", ctime: 12, path: "Q.md" } },
    { op: "move", from: "Y.md", to: "X.md" },
  ]);
  const moved = [file(1, "X.md"), file(2, "X.md"), file(11, "P.md"), file(12, "Q.md")];
  expect(settings.bookmarks).toEqual(moved);
  disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
  await settings.flush();
  expect(settings.bookmarks).toEqual(moved);
  // The adds are in the file and the rename is not. That pass drops the adds and leaves the move.
  const parked = [file(1, "X.md"), file(2, "Y.md"), file(11, "P.md"), file(12, "Q.md"), extra];
  disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: parked }, null, 2));
  settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
  await settings.flush();
  expect(onDisk()).toEqual(parked);
  expect(settings.bookmarks).toEqual([file(1, "X.md"), file(2, "X.md"), file(11, "P.md"), file(12, "Q.md"), extra]);
  // The rename has landed. Both files are at X, and the move leaves the batch.
  const covered = [file(1, "X.md"), file(2, "X.md"), file(11, "P.md"), file(12, "Q.md"), extra, tail];
  disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: covered }, null, 2));
  settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
  await settings.flush();
  expect(onDisk()).toEqual(covered);
  expect(settings.bookmarks).toEqual(covered);
  const deliver = (op: BookmarkOp) => {
    channel.postMessage({
      vault: "/vault-a",
      changes: [{ file: "bookmarks.json", key: "items", value: [op], at: 1, writer: "window-a" }],
    });
    return heard();
  };
  return { file, extra, tail, onDisk, channel, dropA, dropB, covered, deliver };
}

test("a covered rename does not reject an older drop of a different file at the destination", async () => {
  // A is at X and B is at Y. Two adds share the rename's batch, and an earlier adoption removes
  // them. The next adoption has both files at X. An older drop of A must remove A. The path
  // floor the rename left on X is what used to reject it.
  const setup = await coverRenameOfOneFileOntoAnother();
  try {
    await setup.deliver({ op: "drop", item: setup.dropA });
    const left = [setup.file(2, "X.md"), setup.file(11, "P.md"), setup.file(12, "Q.md"), setup.extra, setup.tail];
    expect(setup.onDisk()).toEqual(setup.covered);
    expect(settings.bookmarks).toEqual(left);
  } finally {
    setup.channel.close();
    settings.leaveWindows();
  }
});

test("a covered rename still rejects an older drop of the file it moved", async () => {
  // The same two passes. The older drop names B at Y, the path the rename left. Putting B
  // back there must not let that drop remove it. A drop of a different file is the other test.
  const setup = await coverRenameOfOneFileOntoAnother();
  try {
    await setup.deliver({ op: "drop", item: setup.dropB });
    expect(settings.bookmarks).toEqual(setup.covered);
    const returned = [setup.file(1, "X.md"), setup.file(2, "Y.md"), setup.file(11, "P.md"), setup.file(12, "Q.md"), setup.extra, setup.tail, setup.file(7, "G.md")];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: returned }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(setup.onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual(returned);
  } finally {
    setup.channel.close();
    settings.leaveWindows();
  }
});

test("a retargeted title keeps its batch index after an earlier adoption filters the batch", async () => {
  // One batch: two unrelated adds, X titled "First", that title changed to "Second", then X → Z.
  // The first adoption has the adds and leaves X untitled, so it removes the adds and does not
  // retarget. The second has Z titled "First". "Second" has to keep the index it was delivered
  // with, not the index it has after the adds are gone, or "First" stays on screen.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path: string, title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const sig = (item: Record<string, unknown>) => JSON.stringify(Object.keys(item).filter((key) => key !== "items").sort().map((key) => [key, item[key]]));
  const extra = file(9, "E.md");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1, "X.md")] }, null, 2) });
    const atX = refMatching(settings.bookmarks, (item) => item.ctime === 1);
    const titled = { sig: sig({ type: "file", ctime: 1, path: "X.md", title: "First" }), holds: "", whole: "", nth: 0 };
    settings.editBookmarks([
      { op: "add", item: { type: "file", ctime: 11, path: "A.md" } },
      { op: "add", item: { type: "file", ctime: 12, path: "B.md" } },
      { op: "title", item: atX, title: "First" },
      { op: "title", item: titled, title: "Second" },
      { op: "move", from: "X.md", to: "Z.md" },
    ]);
    const screen = [file(1, "Z.md", "Second"), file(11, "A.md"), file(12, "B.md")];
    expect(settings.bookmarks).toEqual(screen);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: settings.bookmarks }, null, 2));
    await settings.flush();
    expect(settings.bookmarks).toEqual(screen);
    const parked = [file(1, "X.md"), file(11, "A.md"), file(12, "B.md"), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: parked }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(parked);
    expect(settings.bookmarks).toEqual([file(1, "Z.md", "Second"), file(11, "A.md"), file(12, "B.md"), extra]);
    const covered = [file(1, "Z.md", "First"), file(11, "A.md"), file(12, "B.md"), extra];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: covered }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(covered);
    expect(settings.bookmarks).toEqual([file(1, "Z.md", "Second"), file(11, "A.md"), file(12, "B.md"), extra]);
  } finally {
    settings.leaveWindows();
  }
});

// A and the others start at one path. Rename that path and flush, so the move
// remembers each of them. Adopt only the first, back on the old path: the rename
// stays and shows the first at the new path. Rename that path again and flush, so
// the second move remembers only the first. Adopt the first at the end of the chain
// and the others back on the original path. Each of the others must take the first
// rename. The second rename used to retire the first: every bookmark shared one
// chain key, the earliest move, so one later step counted as every chain.
// Then adopt the first back on the original path and the others where the first
// rename left them. The first stays: its later rename already landed. The retained
// first rename used to remember it too, and moved it onto the others' path.
async function laterRenameKeepsTheOthers(atX: Record<string, unknown>[]) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const only = (path: string, indexes: number[]) => indexes.map((index) => ({ ...atX[index], path }));
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: atX }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = atX.map((item) => ({ ...item, path: "Y.md" }));
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    expect(settings.bookmarks).toEqual(renamed);
    await adopt(only("X.md", [0]));
    expect(onDisk()).toEqual(only("X.md", [0]));
    expect(settings.bookmarks).toEqual(only("Y.md", [0]));
    // The write starts from Y, where the pending rename left the first bookmark.
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: only("Y.md", [0]) }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "Z.md" }]);
    expect(settings.bookmarks).toEqual(only("Z.md", [0]));
    await settings.flush();
    expect(onDisk()).toEqual(only("Z.md", [0]));
    expect(settings.bookmarks).toEqual(only("Z.md", [0]));
    const others = atX.map((_, index) => index).slice(1);
    const returned = [...only("Z.md", [0]), ...only("X.md", others)];
    await adopt(returned);
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual([...only("Z.md", [0]), ...only("Y.md", others)]);
    const settled = [...only("X.md", [0]), ...only("Y.md", others)];
    await adopt(settled);
    expect(onDisk()).toEqual(settled);
    expect(settings.bookmarks).toEqual(settled);
  } finally {
    settings.leaveWindows();
  }
}

test("a later rename does not retire an earlier rename that still has another bookmark to move", async () => {
  // A and B share X and differ by when they were created. The second rename carries
  // only A. B comes back at X and has to move to Y. It used to stay at X.
  // A later file puts A back at X and B at Y. A stays at X. It used to move to Y.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await laterRenameKeepsTheOthers([file(1), file(2)]);
});

test("a later rename does not retire an earlier rename that still has another bookmark to move when neither has a creation time", async () => {
  // The same sequence with no creation time on either file. The headings tell them
  // apart, so a missing creation time does not make B into A. B still has to move to Y.
  // A later file puts A back at X and B at Y. A stays at X. It used to move to Y.
  const file = (subpath: string, path = "X.md") => ({ type: "file" as const, path, subpath });
  await laterRenameKeepsTheOthers([file("#A"), file("#B")]);
});

test("a later rename does not retire an earlier rename that still has two other bookmarks to move", async () => {
  // Three bookmarks share the first rename. The second carries only A. B and C both
  // come back at X, and both have to move to Y. One chain key used to drop the first
  // rename for all three. A later file puts A back at X and B and C at Y. A stays at X.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await laterRenameKeepsTheOthers([file(1), file(2), file(3)]);
});

// The same renames as laterRenameKeepsTheOthers. The next file has each bookmark
// where its own moves left it: the first at Z, the others at Y. Both renames are
// done. A later file that puts the others back at X must leave them there. Following
// the second rename for every identity used to expect the others at Z, keep the
// first rename for them, and move them back to Y.
async function completedRenameLeavesTheOthers(atX: Record<string, unknown>[]) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const only = (path: string, indexes: number[]) => indexes.map((index) => ({ ...atX[index], path }));
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: atX }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = atX.map((item) => ({ ...item, path: "Y.md" }));
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    expect(settings.bookmarks).toEqual(renamed);
    await adopt(only("X.md", [0]));
    expect(onDisk()).toEqual(only("X.md", [0]));
    expect(settings.bookmarks).toEqual(only("Y.md", [0]));
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: only("Y.md", [0]) }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "Z.md" }]);
    expect(settings.bookmarks).toEqual(only("Z.md", [0]));
    await settings.flush();
    expect(onDisk()).toEqual(only("Z.md", [0]));
    expect(settings.bookmarks).toEqual(only("Z.md", [0]));
    const others = atX.map((_, index) => index).slice(1);
    const arrived = [...only("Z.md", [0]), ...only("Y.md", others)];
    await adopt(arrived);
    expect(onDisk()).toEqual(arrived);
    expect(settings.bookmarks).toEqual(arrived);
    const returned = [...only("Z.md", [0]), ...only("X.md", others)];
    await adopt(returned);
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual(returned);
  } finally {
    settings.leaveWindows();
  }
}

test("a completed shared rename stays retired when the other bookmark comes back to the old path", async () => {
  // Rename X to Y for A and B, then Y to Z for A. Adopt A at Z and B at Y: both
  // renames have landed. A later file puts B back at X. B stays at X. It used to
  // move to Y, because the first rename was still waiting on B.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await completedRenameLeavesTheOthers([file(1), file(2)]);
});

test("a completed shared rename stays retired when the other bookmark comes back and neither file has a creation time", async () => {
  // The same adoptions with no creation time. The headings tell A from B, so the
  // second rename is not B's. B comes back at X and stays there.
  const file = (subpath: string, path = "X.md") => ({ type: "file" as const, path, subpath });
  await completedRenameLeavesTheOthers([file("#A"), file("#B")]);
});

test("a completed shared rename stays retired when two other bookmarks come back to the old path", async () => {
  // Three bookmarks share the first rename. The second carries only A. Adopt A at
  // Z and B and C at Y, then a file with B and C back at X. Both stay at X.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await completedRenameLeavesTheOthers([file(1), file(2), file(3)]);
});

// After the shared rename, only `walker` keeps moving. `hops` are the paths it
// travels after Y, each flushed while that bookmark is the only one on the list.
// Each entry of `adopts` is a path per bookmark. The first is where every move
// has landed. Each later file must be left as written: a finished rename must
// not replay.
async function walkerLeavesTheOthers(
  atX: Record<string, unknown>[],
  walker: number,
  hops: readonly string[],
  adopts: readonly (readonly string[])[],
) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const only = (path: string, indexes: number[]) => indexes.map((index) => ({ ...atX[index], path }));
  const at = (paths: readonly string[]) => paths.map((path, index) => ({ ...atX[index], path }));
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: atX }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = atX.map((item) => ({ ...item, path: "Y.md" }));
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    expect(settings.bookmarks).toEqual(renamed);
    await adopt(only("X.md", [walker]));
    expect(onDisk()).toEqual(only("X.md", [walker]));
    expect(settings.bookmarks).toEqual(only("Y.md", [walker]));
    let from = "Y.md";
    for (const hop of hops) {
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: only(from, [walker]) }, null, 2));
      settings.editBookmarks([{ op: "move", from, to: hop }]);
      expect(settings.bookmarks).toEqual(only(hop, [walker]));
      await settings.flush();
      expect(onDisk()).toEqual(only(hop, [walker]));
      expect(settings.bookmarks).toEqual(only(hop, [walker]));
      from = hop;
    }
    for (const paths of adopts) {
      const items = at(paths);
      await adopt(items);
      expect(onDisk()).toEqual(items);
      expect(settings.bookmarks).toEqual(items);
    }
  } finally {
    settings.leaveWindows();
  }
}

test("a round trip back to the original path does not keep the shared rename for the bookmark that stayed", async () => {
  // Rename X to Y for A and B, then Y to X for A. Adopt A at X and B at Y: both
  // moves have landed. A is back on the path the first rename left. A later file
  // puts B at X. B stays at X. It used to move to Y: A being on the old path
  // rejected the first rename before A's return was followed. Putting A on Y and
  // B on X afterwards leaves both there, so the return move is retired too.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await walkerLeavesTheOthers([file(1), file(2)], 0, ["X.md"], [
    ["X.md", "Y.md"],
    ["X.md", "X.md"],
    ["Y.md", "X.md"],
  ]);
});

test("a round trip back to the original path does not keep the shared rename when neither file has a creation time", async () => {
  // The same return, with no creation time. The headings tell A from B, so A's
  // move back to X is not B's. B comes back to X and stays there.
  const file = (subpath: string, path = "X.md") => ({ type: "file" as const, path, subpath });
  await walkerLeavesTheOthers([file("#A"), file("#B")], 0, ["X.md"], [
    ["X.md", "Y.md"],
    ["X.md", "X.md"],
    ["Y.md", "X.md"],
  ]);
});

test("a round trip back to the original path does not keep the shared rename for two bookmarks that stayed", async () => {
  // Three bookmarks share the first rename. Only A returns to X. Adopt A at X
  // and B and C at Y, then a file with B and C at X. Both stay at X.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await walkerLeavesTheOthers([file(1), file(2), file(3)], 0, ["X.md"], [
    ["X.md", "Y.md", "Y.md"],
    ["X.md", "X.md", "X.md"],
    ["Y.md", "X.md", "X.md"],
  ]);
});

test("the bookmark that returns to the original path can be the one that was not renamed first on screen", async () => {
  // The same shared rename, then Y to X for B alone. Adopt A at Y and B at X.
  // Both have arrived. A later file puts A at X. A stays at X. The rejection
  // used to see B on the old path and keep the rename for A.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await walkerLeavesTheOthers([file(1), file(2)], 1, ["X.md"], [
    ["Y.md", "X.md"],
    ["X.md", "X.md"],
    ["X.md", "Y.md"],
  ]);
});

test("the bookmark that returns to the original path can be the other one when neither file has a creation time", async () => {
  // B returns, and neither file has a creation time. The headings keep A's
  // rename from being treated as B's. A later file puts A at X and A stays.
  const file = (subpath: string, path = "X.md") => ({ type: "file" as const, path, subpath });
  await walkerLeavesTheOthers([file("#A"), file("#B")], 1, ["X.md"], [
    ["Y.md", "X.md"],
    ["X.md", "X.md"],
    ["X.md", "Y.md"],
  ]);
});

test("a longer chain that returns to the original path does not keep the shared rename", async () => {
  // Rename X to Y for A and B, then Y to Z and Z to X for A. Adopt A at X and
  // B at Y. Both chains have landed. A later file puts B at X. B stays. A on
  // the path the chain passed, and B on X, stay there too.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await walkerLeavesTheOthers([file(1), file(2)], 0, ["Z.md", "X.md"], [
    ["X.md", "Y.md"],
    ["X.md", "X.md"],
    ["Z.md", "X.md"],
  ]);
});

test("a longer chain that returns to the original path does not keep the shared rename when neither file has a creation time", async () => {
  // X to Y to Z to X for A, with no creation time. The headings tell A from B.
  // B comes back to X and stays there.
  const file = (subpath: string, path = "X.md") => ({ type: "file" as const, path, subpath });
  await walkerLeavesTheOthers([file("#A"), file("#B")], 0, ["Z.md", "X.md"], [
    ["X.md", "Y.md"],
    ["X.md", "X.md"],
    ["Z.md", "X.md"],
  ]);
});

test("a bookmark that leaves the shared path and rejoins it does not keep the rename for the one that stayed", async () => {
  // Rename X to Y for A and B, then Y to Z and Z to Y for A. A has rejoined B.
  // Adopt both at Y. A later file puts B at X. B stays at X.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await walkerLeavesTheOthers([file(1), file(2)], 0, ["Z.md", "Y.md"], [
    ["Y.md", "Y.md"],
    ["Y.md", "X.md"],
    ["Z.md", "X.md"],
  ]);
});

test("a bookmark that leaves the shared path and rejoins it does not keep the rename when neither file has a creation time", async () => {
  // The same split and rejoin, with no creation time. The headings tell A from
  // B. B comes back to X and stays there.
  const file = (subpath: string, path = "X.md") => ({ type: "file" as const, path, subpath });
  await walkerLeavesTheOthers([file("#A"), file("#B")], 0, ["Z.md", "Y.md"], [
    ["Y.md", "Y.md"],
    ["Y.md", "X.md"],
    ["Z.md", "X.md"],
  ]);
});

test("an unfinished round trip still moves the bookmark that has not arrived", async () => {
  // Rename X to Y for A and B, then Y to X for A, and flush. Adopt A at Y and
  // B at X. A's return has not landed, and B has not arrived at Y. The screen
  // shows A at X and B at Y. Treating A as already home must not drop B's move.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const a = file(1);
  const b = file(2);
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, b] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    await settings.flush();
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ ...a, path: "X.md" }] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(settings.bookmarks).toEqual([{ ...a, path: "Y.md" }]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ ...a, path: "Y.md" }] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "X.md" }]);
    await settings.flush();
    expect(settings.bookmarks).toEqual([{ ...a, path: "X.md" }]);
    const pending = [{ ...a, path: "Y.md" }, { ...b, path: "X.md" }];
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: pending }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(pending);
    expect(settings.bookmarks).toEqual([{ ...a, path: "X.md" }, { ...b, path: "Y.md" }]);
  } finally {
    settings.leaveWindows();
  }
});

// Drop B while the shared rename is still the one that carried both, then send
// A back to X. Adopting A at X, with B gone, retires the rename: A arrived by
// the return, and the drop took B. Putting B back at X must leave it there.
async function roundTripDropLeavesTheOther(atX: Record<string, unknown>[], matchB: (item: Record<string, unknown>) => boolean) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const marker = { type: "file" as const, ctime: 13, path: "M.md" };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: atX }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = atX.map((item) => ({ ...item, path: "Y.md" }));
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    const droppedRef = refMatching(settings.bookmarks, matchB);
    settings.editBookmarks([{ op: "drop", item: droppedRef }]);
    expect(settings.bookmarks).toEqual([renamed[0]]);
    await adopt([{ ...atX[0], path: "X.md" }]);
    expect(onDisk()).toEqual([{ ...atX[0], path: "X.md" }]);
    expect(settings.bookmarks).toEqual([{ ...atX[0], path: "Y.md" }]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ ...atX[0], path: "Y.md" }] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "X.md" }]);
    expect(settings.bookmarks).toEqual([{ ...atX[0], path: "X.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual([{ ...atX[0], path: "X.md" }]);
    const arrived = [{ ...atX[0], path: "X.md" }, marker];
    await adopt(arrived);
    expect(onDisk()).toEqual(arrived);
    expect(settings.bookmarks).toEqual(arrived);
    const returned = [{ ...atX[0], path: "X.md" }, { ...atX[1], path: "X.md" }, marker];
    await adopt(returned);
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual(returned);
  } finally {
    settings.leaveWindows();
  }
}

test("a round trip and a drop of the other bookmark do not replay the shared rename when that bookmark returns", async () => {
  // Rename X to Y for A and B, drop B, then Y to X for A. Adopt A at X. The
  // rename is done: A is home, and the drop took B. Putting B back at X leaves
  // it there. A's presence on the old path used to keep the rename, and the
  // next file moved B to Y.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await roundTripDropLeavesTheOther([file(1), file(2)], (item) => item.ctime === 2);
});

test("a round trip and a drop of the other bookmark do not replay the shared rename when neither file has a creation time", async () => {
  // The same drop and return, with no creation time. The headings tell the
  // dropped bookmark from the one that came back. Putting the dropped one at
  // X leaves it there.
  const file = (subpath: string, path = "X.md") => ({ type: "file" as const, path, subpath });
  await roundTripDropLeavesTheOther([file("#A"), file("#B")], (item) => item.subpath === "#B");
});

// Title A, share the rename, and send A back to X. The title stays on A. B,
// put back on X, stays there and does not take A's title.
async function roundTripKeepsTheTitle(atX: Record<string, unknown>[], matchA: (item: Record<string, unknown>) => boolean, titleFirst: boolean) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const titled = { ...atX[0], path: "X.md", title: "Kept" };
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: atX }, null, 2) });
    if (titleFirst) {
      settings.editBookmarks([{ op: "title", item: refMatching(settings.bookmarks, matchA), title: "Kept" }]);
      expect(settings.bookmarks).toEqual([{ ...atX[0], title: "Kept" }, atX[1]]);
    }
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = atX.map((item) => ({ ...item, path: "Y.md", ...(titleFirst && item === atX[0] ? { title: "Kept" } : {}) }));
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    if (!titleFirst) {
      settings.editBookmarks([{ op: "title", item: refMatching(settings.bookmarks, matchA), title: "Kept" }]);
      expect(settings.bookmarks).toEqual([{ ...renamed[0], title: "Kept" }, renamed[1]]);
    }
    await adopt([{ ...atX[0], path: "X.md", ...(titleFirst ? { title: "Kept" } : {}) }]);
    expect(settings.bookmarks).toEqual([{ ...atX[0], path: "Y.md", title: "Kept" }]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ ...atX[0], path: "Y.md", title: "Kept" }] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "X.md" }]);
    expect(settings.bookmarks).toEqual([titled]);
    await settings.flush();
    expect(onDisk()).toEqual([titled]);
    const arrived = [titled, { ...atX[1], path: "Y.md" }];
    await adopt(arrived);
    expect(onDisk()).toEqual(arrived);
    expect(settings.bookmarks).toEqual(arrived);
    const returned = [titled, { ...atX[1], path: "X.md" }];
    await adopt(returned);
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual(returned);
  } finally {
    settings.leaveWindows();
  }
}

test("a title on the bookmark that returns to the original path stays there and the other bookmark stays put", async () => {
  // A is titled, then X moves to Y for A and B, then A returns to X. Adopt A
  // at X with the title and B at Y. A later file puts B at X. B stays at X,
  // without A's title.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await roundTripKeepsTheTitle([file(1), file(2)], (item) => item.ctime === 1, true);
});

test("a title made after the shared rename follows the bookmark that returns to the original path", async () => {
  // The title is set on A at Y, after the shared rename and before A returns
  // to X. It follows A home. B, put back at X, stays there and is not titled.
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  await roundTripKeepsTheTitle([file(1), file(2)], (item) => item.ctime === 1, false);
});

test("a title on the bookmark that returns stays there when neither file has a creation time", async () => {
  // The title is set before the rename. Neither file has a creation time. The
  // headings tell A from B, so the title does not land on B, and B stays at X.
  const file = (subpath: string, path = "X.md") => ({ type: "file" as const, path, subpath });
  await roundTripKeepsTheTitle([file("#A"), file("#B")], (item) => item.subpath === "#A", true);
});

test("bookmarks that diverge and then meet again do not keep the shared rename", async () => {
  // Rename X to Y for A and B. A goes on to Z. B goes on to W. A then moves
  // from Z to W, where B already is. Adopt both at W. A later file puts B at
  // X. B stays at X. A on Z and B on X stay there too.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path = "X.md") => ({ type: "file" as const, ctime, path });
  const a = file(1);
  const b = file(2);
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [a, b] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    await settings.flush();
    await adopt([{ ...a, path: "X.md" }]);
    expect(settings.bookmarks).toEqual([{ ...a, path: "Y.md" }]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ ...a, path: "Y.md" }] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "Z.md" }]);
    await settings.flush();
    expect(settings.bookmarks).toEqual([{ ...a, path: "Z.md" }]);
    await adopt([{ ...b, path: "Y.md" }]);
    expect(onDisk()).toEqual([{ ...b, path: "Y.md" }]);
    expect(settings.bookmarks).toEqual([{ ...b, path: "Y.md" }]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ ...b, path: "Y.md" }] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "W.md" }]);
    await settings.flush();
    expect(settings.bookmarks).toEqual([{ ...b, path: "W.md" }]);
    await adopt([{ ...a, path: "Z.md" }]);
    expect(settings.bookmarks).toEqual([{ ...a, path: "Z.md" }]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ ...a, path: "Z.md" }] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Z.md", to: "W.md" }]);
    await settings.flush();
    expect(settings.bookmarks).toEqual([{ ...a, path: "W.md" }]);
    const arrived = [{ ...a, path: "W.md" }, { ...b, path: "W.md" }];
    await adopt(arrived);
    expect(onDisk()).toEqual(arrived);
    expect(settings.bookmarks).toEqual(arrived);
    const returned = [{ ...a, path: "W.md" }, { ...b, path: "X.md" }];
    await adopt(returned);
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual(returned);
    const split = [{ ...a, path: "Z.md" }, { ...b, path: "X.md" }];
    await adopt(split);
    expect(onDisk()).toEqual(split);
    expect(settings.bookmarks).toEqual(split);
  } finally {
    settings.leaveWindows();
  }
});

test("a title and a drop together do not replay a shared rename after one bookmark returns to the original path", async () => {
  // Title A, rename X to Y for A and B, drop B, and return A to X. Adopt A at
  // X with the title. Putting B back at X leaves B there, untitled. A keeps
  // the title.
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (ctime: number, path = "X.md", title?: string) => ({ type: "file" as const, ctime, path, ...(title ? { title } : {}) });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file(1), file(2)] }, null, 2) });
    settings.editBookmarks([{ op: "title", item: refMatching(settings.bookmarks, (item) => item.ctime === 1), title: "Kept" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    await settings.flush();
    settings.editBookmarks([{ op: "drop", item: refMatching(settings.bookmarks, (item) => item.ctime === 2) }]);
    expect(settings.bookmarks).toEqual([file(1, "Y.md", "Kept")]);
    await adopt([file(1, "X.md", "Kept")]);
    expect(settings.bookmarks).toEqual([file(1, "Y.md", "Kept")]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [file(1, "Y.md", "Kept")] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "X.md" }]);
    await settings.flush();
    const marker = file(13, "M.md");
    const arrived = [file(1, "X.md", "Kept"), marker];
    await adopt(arrived);
    expect(onDisk()).toEqual(arrived);
    expect(settings.bookmarks).toEqual(arrived);
    const returned = [file(1, "X.md", "Kept"), file(2, "X.md"), marker];
    await adopt(returned);
    expect(onDisk()).toEqual(returned);
    expect(settings.bookmarks).toEqual(returned);
  } finally {
    settings.leaveWindows();
  }
});

// A and B share X to Y. A then walks `hops` alone. An unrelated file at Q shares
// A's creation time, or shares having none. `when` adopts that file by itself
// before the walk continues. Each check is a later file that still holds it.
// Disk stays the adopted list. The screen is the replay.
type StrangerWhen = "after-rename" | "after-solo" | "before-hops" | "after-setup";

function strangerFiles(times: "absent" | "matching") {
  const walker = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md" }
    : { type: "file" as const, path: "X.md" };
  const other = { type: "file" as const, ctime: 2, path: "X.md" };
  const stranger = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "Q.md" }
    : { type: "file" as const, path: "Q.md" };
  return { walker, other, stranger };
}

async function unrelatedFileBesideTheWalk(
  times: "absent" | "matching",
  hops: readonly string[],
  when: StrangerWhen,
  checks: readonly { adopt: readonly [string, string]; screen: readonly [string, string] }[],
) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const { walker, other, stranger } = strangerFiles(times);
  const listed = (paths: readonly [string, string]) => [
    { ...walker, path: paths[0] },
    { ...other, path: paths[1] },
    stranger,
  ];
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  const onlyStranger = async () => {
    await adopt([stranger]);
    expect(onDisk(), when).toEqual([stranger]);
    expect(settings.bookmarks, when).toEqual([stranger]);
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [walker, other] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    await settings.flush();
    if (when === "after-rename") await onlyStranger();
    await adopt([{ ...walker, path: "X.md" }]);
    if (when === "after-solo") await onlyStranger();
    let from = "Y.md";
    for (const hop of hops) {
      if (when === "before-hops") await onlyStranger();
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [{ ...walker, path: from }] }, null, 2));
      settings.editBookmarks([{ op: "move", from, to: hop }]);
      await settings.flush();
      from = hop;
    }
    if (when === "after-setup") await onlyStranger();
    for (const check of checks) {
      const adopted = listed(check.adopt);
      await adopt(adopted);
      expect(onDisk(), `${when} ${check.adopt.join(" ")}`).toEqual(adopted);
      expect(settings.bookmarks, `${when} ${check.adopt.join(" ")}`).toEqual(listed(check.screen));
    }
  } finally {
    settings.leaveWindows();
  }
}

// `back` is the other bookmark at X while the walker is already home. Only the
// other bookmark may move. `open` has not landed, so the replay still runs.
// `follow` is a later file in that same session. The unrelated file is adopted
// alone at `when`, then the walk continues the way the round trip already does.
function strangerAt(
  hops: readonly string[],
  back: readonly [string, string],
  backScreen: readonly [string, string],
  open: readonly [string, string],
  openScreen: readonly [string, string],
  follow?: readonly { adopt: readonly [string, string]; screen: readonly [string, string] }[],
  whens: readonly StrangerWhen[] = ["after-rename", "after-solo", "before-hops", "after-setup"],
  openScreenFor?: (when: StrangerWhen) => readonly [string, string],
) {
  const finished = hops[hops.length - 1];
  const landed = [finished, "Y.md"] as [string, string];
  const backChecks = [{ adopt: back, screen: backScreen }, ...(follow ?? [])];
  return {
    back: async (times: "absent" | "matching") => {
      for (const when of whens) await unrelatedFileBesideTheWalk(times, hops, when, backChecks);
    },
    rest: async (times: "absent" | "matching") => {
      for (const when of whens) {
        await unrelatedFileBesideTheWalk(times, hops, when, [{ adopt: landed, screen: landed }]);
        await unrelatedFileBesideTheWalk(times, hops, when, [{ adopt: open, screen: openScreenFor?.(when) ?? openScreen }]);
      }
    },
  };
}

const roundTripStranger = strangerAt(
  ["X.md"],
  ["X.md", "X.md"],
  ["X.md", "Y.md"],
  ["Y.md", "X.md"],
  ["X.md", "Y.md"],
  undefined,
  undefined,
  // The return hop is adopted while the base is the unrelated file, so that
  // hop already brought A home and retired the return. Putting A back on Y
  // leaves A there. B still moves to Y.
  (when) => (when === "after-solo" || when === "before-hops") ? ["Y.md", "Y.md"] : ["X.md", "Y.md"],
);

const chainStranger = strangerAt(
  ["Z.md", "X.md"],
  ["X.md", "X.md"],
  ["X.md", "Y.md"],
  ["Z.md", "X.md"],
  ["X.md", "Y.md"],
);

const rejoinStranger = strangerAt(
  ["Z.md", "Y.md"],
  ["Y.md", "X.md"],
  ["Y.md", "Y.md"],
  ["Z.md", "X.md"],
  ["Y.md", "Y.md"],
  [{ adopt: ["X.md", "Y.md"], screen: ["X.md", "Y.md"] }],
);

test("an unrelated bookmark outside the chain does not keep a finished round trip from retiring the bookmark that returned", async () => {
  // Rename X to Y for A and B, then Y to X for A. Adopt only a plain file at Q.
  // A has no creation time, and neither does the file at Q. Then adopt A and B
  // at X, with that file still at Q. A stays at X. B moves to Y. The file at Q
  // used to count as A, so the return never joined the shared rename and both
  // moved to Y. The same adopt is repeated when that file shows up after the
  // rename, after A is alone, or before the return.
  await roundTripStranger.back("absent");
});

test("an unrelated bookmark with the same creation time does not keep a finished round trip from retiring the bookmark that returned", async () => {
  // The same return. A and the file at Q are both created at 1. B is created
  // at 2. A stays at X and B moves to Y.
  await roundTripStranger.back("matching");
});

test("an unrelated bookmark outside a longer chain does not keep the finished return from retiring the bookmark that came back", async () => {
  // X to Y for A and B, then Y to Z and Z to X for A. Adopt only the file at Q,
  // which has no creation time, then A and B at X. A stays. B moves to Y.
  await chainStranger.back("absent");
});

test("an unrelated bookmark with the same creation time does not keep a longer chain's return from retiring the bookmark that came back", async () => {
  // The same chain. A and the file at Q share a creation time. A stays at X.
  await chainStranger.back("matching");
});

test("an unrelated bookmark outside the chain does not keep a finished rejoin from retiring the bookmark that left", async () => {
  // X to Y for A and B, then Y to Z and Z to Y for A. Adopt only the file at Q.
  // A is at Y and B is at X: B moves to Y. Putting A back at X afterwards leaves
  // A there. It used to move to Y with the shared rename.
  await rejoinStranger.back("absent");
});

test("an unrelated bookmark with the same creation time does not keep a finished rejoin from retiring the bookmark that left", async () => {
  // The same split and rejoin. A and the file at Q share a creation time.
  // A put back at X stays there.
  await rejoinStranger.back("matching");
});

test("an unrelated bookmark beside a finished round trip still leaves a landed rename and an open return where they are", async () => {
  // The file at Q, with no creation time, is adopted alone at each step. A at X
  // and B at Y stay. Before the return has been retired, A on Y and B on X shows
  // A at X and B at Y. Once the return hop itself was adopted from that file, A
  // is already home, so putting A back on Y leaves A there and B still moves.
  await roundTripStranger.rest("absent");
});

test("an unrelated bookmark with the same creation time beside a finished round trip still leaves a landed rename and an open return where they are", async () => {
  // The file at Q shares A's creation time. The landed rename stays. The return
  // replays until the hop that brought A home has been adopted.
  await roundTripStranger.rest("matching");
});

test("an unrelated bookmark beside a longer chain still leaves a landed rename and an open return where they are", async () => {
  // The file at Q has no creation time. A at X and B at Y stay. A left on Z
  // with B at X shows A at X and B at Y.
  await chainStranger.rest("absent");
});

test("an unrelated bookmark with the same creation time beside a longer chain still leaves a landed rename and an open return where they are", async () => {
  // The file at Q shares A's creation time. The landed chain stays, and A left
  // on Z still comes home.
  await chainStranger.rest("matching");
});

test("an unrelated bookmark beside a finished rejoin still leaves a landed rename and an open return where they are", async () => {
  // The file at Q has no creation time. Both at Y stay. A left on Z and B at X
  // shows both at Y.
  await rejoinStranger.rest("absent");
});

test("an unrelated bookmark with the same creation time beside a finished rejoin still leaves a landed rename and an open return where they are", async () => {
  // The file at Q shares A's creation time. Both at Y stay, and A on Z still
  // rejoins B at Y.
  await rejoinStranger.rest("matching");
});

// The unrelated file is in the list from the start, through every hop and
// every adopt of the existing regression. Each of those adopts stays.
async function strangerStaysBesideTheWalk(
  times: "absent" | "matching",
  hops: readonly string[],
  adopts: readonly (readonly [string, string])[],
) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const { walker, other, stranger } = strangerFiles(times);
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    const atX = [walker, other, stranger];
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: atX }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = [{ ...walker, path: "Y.md" }, { ...other, path: "Y.md" }, stranger];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    await adopt([{ ...walker, path: "X.md" }, stranger]);
    expect(onDisk()).toEqual([{ ...walker, path: "X.md" }, stranger]);
    expect(settings.bookmarks).toEqual([{ ...walker, path: "Y.md" }, stranger]);
    let from = "Y.md";
    for (const hop of hops) {
      const leaving = [{ ...walker, path: from }, stranger];
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: leaving }, null, 2));
      settings.editBookmarks([{ op: "move", from, to: hop }]);
      const arrived = [{ ...walker, path: hop }, stranger];
      expect(settings.bookmarks).toEqual(arrived);
      await settings.flush();
      expect(onDisk()).toEqual(arrived);
      expect(settings.bookmarks).toEqual(arrived);
      from = hop;
    }
    for (const paths of adopts) {
      const items = [{ ...walker, path: paths[0] }, { ...other, path: paths[1] }, stranger];
      await adopt(items);
      expect(onDisk()).toEqual(items);
      expect(settings.bookmarks).toEqual(items);
    }
  } finally {
    settings.leaveWindows();
  }
}

test("an unrelated bookmark kept beside a round trip does not move the bookmark that stayed when it comes back", async () => {
  // The file at Q is in every list. It shares A's missing creation time. The
  // landed adopt, B back at X, and A back on Y all stay as written.
  await strangerStaysBesideTheWalk("absent", ["X.md"], [
    ["X.md", "Y.md"],
    ["X.md", "X.md"],
    ["Y.md", "X.md"],
  ]);
});

test("an unrelated bookmark with the same creation time kept beside a round trip does not move the bookmark that stayed", async () => {
  // The file at Q shares A's creation time and is in every list. B back at X stays.
  await strangerStaysBesideTheWalk("matching", ["X.md"], [
    ["X.md", "Y.md"],
    ["X.md", "X.md"],
    ["Y.md", "X.md"],
  ]);
});

test("an unrelated bookmark kept beside a longer chain does not move the bookmark that stayed when it comes back", async () => {
  // X to Y to Z to X, with the file at Q in every list and no creation time on
  // A or that file. B back at X stays.
  await strangerStaysBesideTheWalk("absent", ["Z.md", "X.md"], [
    ["X.md", "Y.md"],
    ["X.md", "X.md"],
    ["Z.md", "X.md"],
  ]);
});

test("an unrelated bookmark with the same creation time kept beside a longer chain does not move the bookmark that stayed", async () => {
  // The same chain. The file at Q shares A's creation time. B back at X stays.
  await strangerStaysBesideTheWalk("matching", ["Z.md", "X.md"], [
    ["X.md", "Y.md"],
    ["X.md", "X.md"],
    ["Z.md", "X.md"],
  ]);
});

test("an unrelated bookmark kept beside a split and rejoin does not move the bookmark that stayed when it comes back", async () => {
  // A leaves to Z and rejoins B at Y. The file at Q is in every list. B back
  // at X stays, and so does A on Z.
  await strangerStaysBesideTheWalk("absent", ["Z.md", "Y.md"], [
    ["Y.md", "Y.md"],
    ["Y.md", "X.md"],
    ["Z.md", "X.md"],
  ]);
});

test("an unrelated bookmark with the same creation time kept beside a split and rejoin does not move the bookmark that stayed", async () => {
  // The same rejoin. The file at Q shares A's creation time. B back at X stays.
  await strangerStaysBesideTheWalk("matching", ["Z.md", "Y.md"], [
    ["Y.md", "Y.md"],
    ["Y.md", "X.md"],
    ["Z.md", "X.md"],
  ]);
});

// A and B start at X. C starts at Q. Rename X to Y, then walk C through
// `strangerHops` (each hop flushed on the list those renames left). Adopt A
// alone at X, then walk A through `hops` — the return, as in the round trip.
// Adopt C alone at `pendingAt`, so a rename of C that has not landed stays
// open. `landed` is the file where every move that should have landed is
// already there. The screen keeps it. `back` puts the bookmark that stayed
// on the shared origin; only that bookmark may move.
async function strangerMovesBesideTheReturn(
  times: "absent" | "matching",
  strangerHops: readonly string[],
  pendingAt: string,
  hops: readonly string[],
  landed: readonly [string, string, string],
  landedScreen: readonly [string, string, string],
  back?: readonly [string, string, string],
  backScreen?: readonly [string, string, string],
) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const walker = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md" }
    : { type: "file" as const, path: "X.md" };
  const other = { type: "file" as const, ctime: 2, path: "X.md" };
  const stranger = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "Q.md" }
    : { type: "file" as const, path: "Q.md" };
  const at = (path: string, item: Record<string, unknown>) => ({ ...item, path });
  const listed = (paths: readonly [string, string, string]) => [
    at(paths[0], walker),
    at(paths[1], other),
    at(paths[2], stranger),
  ];
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [walker, other, stranger] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = [at("Y.md", walker), at("Y.md", other), stranger];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    let from = "Q.md";
    for (const hop of strangerHops) {
      const leaving = [at("Y.md", walker), at("Y.md", other), at(from, stranger)];
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: leaving }, null, 2));
      settings.editBookmarks([{ op: "move", from, to: hop }]);
      const arrived = [at("Y.md", walker), at("Y.md", other), at(hop, stranger)];
      expect(settings.bookmarks).toEqual(arrived);
      await settings.flush();
      expect(onDisk()).toEqual(arrived);
      from = hop;
    }
    await adopt([at("X.md", walker)]);
    expect(onDisk()).toEqual([at("X.md", walker)]);
    expect(settings.bookmarks).toEqual([at("Y.md", walker)]);
    let walkerFrom = "Y.md";
    for (const hop of hops) {
      disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [at(walkerFrom, walker)] }, null, 2));
      settings.editBookmarks([{ op: "move", from: walkerFrom, to: hop }]);
      expect(settings.bookmarks).toEqual([at(hop, walker)]);
      await settings.flush();
      expect(onDisk()).toEqual([at(hop, walker)]);
      walkerFrom = hop;
    }
    await adopt([at(pendingAt, stranger)]);
    expect(onDisk()).toEqual([at(pendingAt, stranger)]);
    const arrived = listed(landed);
    await adopt(arrived);
    expect(onDisk(), landed.join(" ")).toEqual(arrived);
    expect(settings.bookmarks, landed.join(" ")).toEqual(listed(landedScreen));
    if (back && backScreen) {
      const returned = listed(back);
      await adopt(returned);
      expect(onDisk(), back.join(" ")).toEqual(returned);
      expect(settings.bookmarks, back.join(" ")).toEqual(listed(backScreen));
    }
  } finally {
    settings.leaveWindows();
  }
}

test("an unrelated bookmark with its own pending rename does not replay a finished return", async () => {
  // A and C have no creation time. B was created at 2. Rename X to Y, and Q to
  // R on its own. Adopt A alone at X, then return A from Y to X. Adopt C alone
  // at Q, so C's rename stays open. Then adopt A and B at X and C at R. A stays
  // at X, B moves to Y, and C stays at R. C's rename used to add Q and R to A's
  // chain, the return never joined the shared rename, and A moved to Y as well.
  await strangerMovesBesideTheReturn(
    "absent",
    ["R.md"],
    "Q.md",
    ["X.md"],
    ["X.md", "X.md", "R.md"],
    ["X.md", "Y.md", "R.md"],
  );
});

test("an unrelated bookmark with its own pending rename and the same creation time does not replay a finished return", async () => {
  // The same pending rename. A and C are both created at 1. A stays at X, B
  // moves to Y, and C stays at R.
  await strangerMovesBesideTheReturn(
    "matching",
    ["R.md"],
    "Q.md",
    ["X.md"],
    ["X.md", "X.md", "R.md"],
    ["X.md", "Y.md", "R.md"],
  );
});

test("an unrelated bookmark with its own round trip does not replay a finished return", async () => {
  // C goes Q to R and back to Q, then is adopted at R so that return stays
  // open. A has already come home. Adopting A and B at X and C at Q leaves A
  // at X, moves B to Y, and leaves C at Q. C's round trip is not A's chain.
  await strangerMovesBesideTheReturn(
    "absent",
    ["R.md", "Q.md"],
    "R.md",
    ["X.md"],
    ["X.md", "X.md", "Q.md"],
    ["X.md", "Y.md", "Q.md"],
  );
});

test("an unrelated bookmark with its own round trip and the same creation time does not replay a finished return", async () => {
  // The same round trip. A and C share a creation time. A stays at X and C
  // stays at Q.
  await strangerMovesBesideTheReturn(
    "matching",
    ["R.md", "Q.md"],
    "R.md",
    ["X.md"],
    ["X.md", "X.md", "Q.md"],
    ["X.md", "Y.md", "Q.md"],
  );
});

test("an unrelated bookmark whose pending rename shares a path with the chain does not replay a finished return", async () => {
  // C's own rename runs from Q to Y, and Y is already on A's chain. Adopting C
  // at Q leaves that rename open. A and B at X and C at Y: A stays, B moves to
  // Y, and C stays at Y. Sharing Y does not make Q part of A's chain.
  await strangerMovesBesideTheReturn(
    "absent",
    ["Y.md"],
    "Q.md",
    ["X.md"],
    ["X.md", "X.md", "Y.md"],
    ["X.md", "Y.md", "Y.md"],
  );
});

test("an unrelated bookmark whose pending rename shares a path and a creation time does not replay a finished return", async () => {
  // The same shared path. A and C are both created at 1. A stays at X and C
  // stays at Y.
  await strangerMovesBesideTheReturn(
    "matching",
    ["Y.md"],
    "Q.md",
    ["X.md"],
    ["X.md", "X.md", "Y.md"],
    ["X.md", "Y.md", "Y.md"],
  );
});

// A at X and C at Y, distinct titles. Rename X to Y and flush, so both sit at Y.
// A stale file still has A at X and C at Y. C was already at Y, so C's presence
// is not A arriving. The rename replays and A is shown at Y. Disk keeps the file.
async function preexistingDestinationKeepsTheRename(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const mover = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" }
    : { type: "file" as const, path: "X.md", title: "Alpha" };
  const resident = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "Y.md", title: "Charlie" }
    : { type: "file" as const, path: "Y.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>) => ({ ...item, path });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [mover, resident] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = [at("Y.md", mover), resident];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const stale = [mover, resident];
    await adopt(stale);
    expect(onDisk()).toEqual(stale);
    expect(settings.bookmarks).toEqual(renamed);
  } finally {
    settings.leaveWindows();
  }
}

test("an existing bookmark at the destination does not discard a pending rename", async () => {
  // Neither file has a creation time. The titles are Alpha and Charlie. Adopting
  // A back at X, with C still at Y, used to retire the rename: C matched A once
  // titles were ignored, and A stayed at X.
  await preexistingDestinationKeepsTheRename("absent");
});

test("an existing bookmark at the destination with the same creation time does not discard a pending rename", async () => {
  // The same collision. A and C are both created at 1, and the titles still differ.
  await preexistingDestinationKeepsTheRename("matching");
});

// A and C start at X. Move both to Y, drop A, then move C off Y and back. Flush.
// Adopt the list from after the shared move, before the drop. A is still at Y there.
// C's later moves must not retire A's drop: they share a creation time, or both
// have none, and the titles differ. A is removed. C stays at Y. Disk keeps the file.
async function siblingMoveDoesNotRetireTheDrop(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, title: string) => ({
    type: "file" as const,
    path,
    title,
    ...(times === "matching" ? { ctime: 1 } : {}),
  });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [file("X.md", "Alpha"), file("X.md", "Charlie")] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const bothAtY = [file("Y.md", "Alpha"), file("Y.md", "Charlie")];
    expect(settings.bookmarks).toEqual(bothAtY);
    const drop = refMatching(settings.bookmarks, (item) => item.title === "Alpha");
    settings.editBookmarks([{ op: "drop", item: drop }]);
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "Z.md" }]);
    settings.editBookmarks([{ op: "move", from: "Z.md", to: "Y.md" }]);
    const left = [file("Y.md", "Charlie")];
    expect(settings.bookmarks).toEqual(left);
    await settings.flush();
    expect(onDisk()).toEqual(left);
    await adopt(bothAtY);
    expect(onDisk()).toEqual(bothAtY);
    expect(settings.bookmarks).toEqual(left);
  } finally {
    settings.leaveWindows();
  }
}

test("a later move of another bookmark with no creation time does not retire a drop", async () => {
  // Neither file has a creation time. The titles are Alpha and Charlie. Adopting
  // both back at Y used to keep Alpha: Charlie's return raised a path floor on the
  // placement key, and that key ignores the title.
  await siblingMoveDoesNotRetireTheDrop("absent");
});

test("a later move of another bookmark with the same creation time does not retire a drop", async () => {
  // The same drop. A and C are both created at 1, and the titles still differ.
  await siblingMoveDoesNotRetireTheDrop("matching");
});

// Move X to Y, flush, and adopt A and C back at X. Then drop A. The snapshot
// does not have A at Y yet. The pending move brings it there, and the drop
// removes it. Disk keeps the adopted file.
async function dropFollowsPendingMove(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (path: string, title: string) => ({
    type: "file" as const,
    path,
    title,
    ...(times === "matching" ? { ctime: 1 } : {}),
  });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    const initial = [file("X.md", "Alpha"), file("X.md", "Charlie")];
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const moved = [file("Y.md", "Alpha"), file("Y.md", "Charlie")];
    expect(settings.bookmarks).toEqual(moved);
    await settings.flush();
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: initial }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(initial);
    expect(settings.bookmarks).toEqual(moved);
    const drop = refMatching(settings.bookmarks, (item) => item.title === "Alpha");
    settings.editBookmarks([{ op: "drop", item: drop }]);
    await settings.flush();
    expect(onDisk()).toEqual(initial);
    expect(settings.bookmarks).toEqual([file("Y.md", "Charlie")]);
  } finally {
    settings.leaveWindows();
  }
}

test("a drop still removes a bookmark a pending rename brings to that path", async () => {
  // Neither file has a creation time. Adopting both back at X, then dropping
  // Alpha, used to leave Alpha at Y: the drop looked done because Y did not
  // hold it yet, and the rename then put it there.
  await dropFollowsPendingMove("absent");
});

test("a drop still removes a bookmark a pending rename brings to that path when the creation time matches", async () => {
  // The same drop. A and C are both created at 1, and the titles still differ.
  await dropFollowsPendingMove("matching");
});

// Drop A, drop C, and flush, so the file is empty. Adopt A and C back at X.
// Both drops replay. A later drop must not retire the earlier one.
async function bothDropsReplay(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const file = (title: string) => ({
    type: "file" as const,
    path: "X.md",
    title,
    ...(times === "matching" ? { ctime: 1 } : {}),
  });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  settings.shareWithWindows();
  try {
    const initial = [file("Alpha"), file("Charlie")];
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    const first = refMatching(settings.bookmarks, (item) => item.title === "Alpha");
    settings.editBookmarks([{ op: "drop", item: first }]);
    const second = refMatching(settings.bookmarks, (item) => item.title === "Charlie");
    settings.editBookmarks([{ op: "drop", item: second }]);
    expect(settings.bookmarks).toEqual([]);
    await settings.flush();
    expect(onDisk()).toEqual([]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: initial }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    expect(onDisk()).toEqual(initial);
    expect(settings.bookmarks).toEqual([]);
  } finally {
    settings.leaveWindows();
  }
}

test("a later drop does not retire an earlier drop of a bookmark with no creation time", async () => {
  // Neither file has a creation time. Putting both back used to keep them:
  // Charlie's drop raised an absence floor on the placement key, which ignores
  // the title, and Alpha's drop was discarded.
  await bothDropsReplay("absent");
});

test("a later drop does not retire an earlier drop of a bookmark with the same creation time", async () => {
  // The same two drops. A and C are both created at 1, and the titles still differ.
  await bothDropsReplay("matching");
});

// A at X and C at Y, distinct titles. Rename X to Y and flush, so both sit at Y.
// Adopt a snapshot that has only C at Y. A is omitted and no drop took A, so the
// rename stays pending and A is not put back. Adopting the original file then
// replays A onto Y. C was already at Y, so C's presence is not A arriving.
async function omittedBookmarkKeepsTheRename(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const mover = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" }
    : { type: "file" as const, path: "X.md", title: "Alpha" };
  const resident = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "Y.md", title: "Charlie" }
    : { type: "file" as const, path: "Y.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>) => ({ ...item, path });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [mover, resident] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = [at("Y.md", mover), resident];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const onlyResident = [resident];
    await adopt(onlyResident);
    expect(onDisk()).toEqual(onlyResident);
    expect(settings.bookmarks).toEqual(onlyResident);
    const stale = [mover, resident];
    await adopt(stale);
    expect(onDisk()).toEqual(stale);
    expect(settings.bookmarks).toEqual(renamed);
  } finally {
    settings.leaveWindows();
  }
}

test("an omitted bookmark does not lose its pending rename", async () => {
  // Neither file has a creation time. The titles are Alpha and Charlie. Adopting
  // only Charlie used to retire the rename: Charlie was the only file left, so he
  // counted as Alpha arriving. The original file then left Alpha at X.
  await omittedBookmarkKeepsTheRename("absent");
});

test("an omitted bookmark with the same creation time does not lose its pending rename", async () => {
  // The same omission. A and C are both created at 1, and the titles still differ.
  await omittedBookmarkKeepsTheRename("matching");
});

// A at X and C at Y, distinct titles. Rename X to Z and flush. Adopt a snapshot
// that puts both files at X. The rename stays pending. Replay moves A to Z and
// leaves C at X. Sharing the path the rename left is not the chain.
async function replayLeavesTheStrangerOnTheOriginalPath(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const mover = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" }
    : { type: "file" as const, path: "X.md", title: "Alpha" };
  const stranger = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "Y.md", title: "Charlie" }
    : { type: "file" as const, path: "Y.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>) => ({ ...item, path });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [mover, stranger] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const renamed = [at("Z.md", mover), stranger];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const bothAtX = [at("X.md", mover), at("X.md", stranger)];
    await adopt(bothAtX);
    expect(onDisk()).toEqual(bothAtX);
    expect(settings.bookmarks).toEqual([at("Z.md", mover), at("X.md", stranger)]);
  } finally {
    settings.leaveWindows();
  }
}

test("a replay does not move an unrelated bookmark that shares the original path", async () => {
  // Neither file has a creation time. The titles are Alpha and Charlie. Adopting
  // both at X used to move Charlie to Z as well: the replay matched on the path
  // and the missing creation time, and ignored the title.
  await replayLeavesTheStrangerOnTheOriginalPath("absent");
});

test("a replay does not move an unrelated bookmark that shares the original path and the creation time", async () => {
  // The same replay. A and C are both created at 1, and the titles still differ.
  await replayLeavesTheStrangerOnTheOriginalPath("matching");
});

// A and C start at X, distinct titles. Rename X to Y and flush, so the rename
// remembers both. Move only C back to X and flush. Adopt both at X. A goes to Y.
// C stays at X: that return is C's, and it is not A's chain. Sharing the creation
// time, or both having none, used to make one chain key, so C's return retired
// the rename for A as well.
async function laterReturnKeepsTheOtherTitle(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const alpha = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" }
    : { type: "file" as const, path: "X.md", title: "Alpha" };
  const charlie = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Charlie" }
    : { type: "file" as const, path: "X.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>) => ({ ...item, path });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [alpha, charlie] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = [at("Y.md", alpha), at("Y.md", charlie)];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    await adopt([at("X.md", charlie)]);
    expect(onDisk()).toEqual([at("X.md", charlie)]);
    expect(settings.bookmarks).toEqual([at("Y.md", charlie)]);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: [at("Y.md", charlie)] }, null, 2));
    settings.editBookmarks([{ op: "move", from: "Y.md", to: "X.md" }]);
    expect(settings.bookmarks).toEqual([at("X.md", charlie)]);
    await settings.flush();
    expect(onDisk()).toEqual([at("X.md", charlie)]);
    const both = [at("X.md", alpha), at("X.md", charlie)];
    await adopt(both);
    expect(onDisk()).toEqual(both);
    expect(settings.bookmarks).toEqual([at("Y.md", alpha), at("X.md", charlie)]);
  } finally {
    settings.leaveWindows();
  }
}

test("a later return of one bookmark does not retire the earlier rename of another title", async () => {
  // Neither file has a creation time. C's return to X used to retire the X to Y
  // rename for A as well, and A stayed at X.
  await laterReturnKeepsTheOtherTitle("absent");
});

test("a later return of one bookmark does not retire the earlier rename of another title with the same creation time", async () => {
  // The same return. A and C are both created at 1. The titles still differ, so
  // C's chain is not A's. A moves to Y. C stays at X.
  await laterReturnKeepsTheOtherTitle("matching");
});

// A and C start at X, distinct titles. Rename X to Y and flush, so the rename
// remembers both. Adopt a snapshot that has only C at Y. A is omitted and no
// drop took A, so the rename stays. C was carried by that rename, and C's title
// is not A's arrival. Adopt both back at X and both move to Y.
async function omittedCarriedBookmarkKeepsTheRename(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const alpha = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" }
    : { type: "file" as const, path: "X.md", title: "Alpha" };
  const charlie = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Charlie" }
    : { type: "file" as const, path: "X.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>) => ({ ...item, path });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [alpha, charlie] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = [at("Y.md", alpha), at("Y.md", charlie)];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const onlyCharlie = [at("Y.md", charlie)];
    await adopt(onlyCharlie);
    expect(onDisk()).toEqual(onlyCharlie);
    expect(settings.bookmarks).toEqual(onlyCharlie);
    const stale = [at("X.md", alpha), at("X.md", charlie)];
    await adopt(stale);
    expect(onDisk()).toEqual(stale);
    expect(settings.bookmarks).toEqual(renamed);
  } finally {
    settings.leaveWindows();
  }
}

test("an omitted bookmark the rename carried does not lose that rename", async () => {
  // Neither file has a creation time. Adopting only C used to retire the rename:
  // C was the only file left, so he counted as A arriving. The original file then
  // left both at X.
  await omittedCarriedBookmarkKeepsTheRename("absent");
});

test("an omitted bookmark the rename carried does not lose that rename when the creation time matches", async () => {
  // The same omission. A and C are both created at 1, and the titles still differ.
  await omittedCarriedBookmarkKeepsTheRename("matching");
});

// A at X and C at Y, distinct titles. Title A to Mid, then Mid to Beta, then
// rename X to Z and flush. Adopt Beta back at X. The titles have landed, so
// they leave the replay list, and the rename has not, so it puts Beta at Z.
// Adopt A, still under the old title, and C, both at X. A moves to Z. C stays
// at X. The rename remembers both title steps. One step used to leave A at X.
async function rememberedTitleStillMovesTheOldName(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const alpha = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" }
    : { type: "file" as const, path: "X.md", title: "Alpha" };
  const charlie = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "Y.md", title: "Charlie" }
    : { type: "file" as const, path: "Y.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>, title: string) => ({ ...item, path, title });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [alpha, charlie] }, null, 2) });
    const named = () => refMatching(settings.bookmarks, (item) => item.path === "X.md");
    settings.editBookmarks([{ op: "title", item: named(), title: "Mid" }]);
    settings.editBookmarks([{ op: "title", item: named(), title: "Beta" }]);
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const renamed = [at("Z.md", alpha, "Beta"), charlie];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const titled = [at("X.md", alpha, "Beta"), charlie];
    await adopt(titled);
    expect(onDisk()).toEqual(titled);
    expect(settings.bookmarks).toEqual(renamed);
    const stale = [at("X.md", alpha, "Alpha"), at("X.md", charlie, "Charlie")];
    await adopt(stale);
    expect(onDisk()).toEqual(stale);
    expect(settings.bookmarks).toEqual([at("Z.md", alpha, "Alpha"), at("X.md", charlie, "Charlie")]);
  } finally {
    settings.leaveWindows();
  }
}

test("a landed title chain still moves the bookmark that shows the old title", async () => {
  // Neither file has a creation time. The titles Alpha, Mid and Beta are one
  // chain. After they land, a file that still says Alpha moves to Z. C stays at X.
  await rememberedTitleStillMovesTheOldName("absent");
});

test("a landed title chain still moves the bookmark that shows the old title when the creation time matches", async () => {
  // The same chain. A and C are both created at 1. C at X is not the bookmark
  // the rename recorded under Beta, so C stays at X.
  await rememberedTitleStillMovesTheOldName("matching");
});

// A and C start at X, distinct titles. Rename X to Z and flush, so the rename
// remembers both. Adopt C at X and a file at X titled Beta, which is A under a
// name the rename did not record. Both move to Z. Beta is the one recorded title
// that is not on the path, and the one file whose title the rename did not record.
// Two of either would stay. C's own title is not that pair.
async function externalRetitleMovesTheUnmatchedFile(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const alpha = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" }
    : { type: "file" as const, path: "X.md", title: "Alpha" };
  const charlie = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Charlie" }
    : { type: "file" as const, path: "X.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>, title?: string) => ({ ...item, path, ...(title ? { title } : {}) });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [alpha, charlie] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const renamed = [at("Z.md", alpha), at("Z.md", charlie)];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const retitled = [at("X.md", alpha, "Beta"), at("X.md", charlie)];
    await adopt(retitled);
    expect(onDisk()).toEqual(retitled);
    expect(settings.bookmarks).toEqual([at("Z.md", alpha, "Beta"), at("Z.md", charlie)]);
  } finally {
    settings.leaveWindows();
  }
}

test("an external retitle of the one unmatched file still moves with the rename", async () => {
  // Neither file has a creation time. Beta is A under another name. C still has
  // the title the rename recorded, so C is not that pair. Both move to Z.
  await externalRetitleMovesTheUnmatchedFile("absent");
});

test("an external retitle of the one unmatched file still moves when the creation time matches", async () => {
  // The same retitle. A and C are both created at 1. A second file of that
  // creation time used to leave Beta at X, because the rename could not tell
  // which title was the one it recorded.
  await externalRetitleMovesTheUnmatchedFile("matching");
});

// A and C start at X, equal or missing creation times. Rename X to Y and flush.
// Adopt only Beta at Y: C retitled outside Grove, A omitted. Beta is one entry.
// It must not retire the rename for both identities. Adopting A and C back at X
// then moves both to Y.
async function retitledSurvivorKeepsTheOmittedRename(times: "absent" | "matching") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const alpha = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" }
    : { type: "file" as const, path: "X.md", title: "Alpha" };
  const charlie = times === "matching"
    ? { type: "file" as const, ctime: 1, path: "X.md", title: "Charlie" }
    : { type: "file" as const, path: "X.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>, title?: string) => ({ ...item, path, ...(title ? { title } : {}) });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [alpha, charlie] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Y.md" }]);
    const renamed = [at("Y.md", alpha), at("Y.md", charlie)];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const onlyBeta = [at("Y.md", charlie, "Beta")];
    await adopt(onlyBeta);
    expect(onDisk()).toEqual(onlyBeta);
    expect(settings.bookmarks).toEqual(onlyBeta);
    const stale = [at("X.md", alpha), at("X.md", charlie)];
    await adopt(stale);
    expect(onDisk()).toEqual(stale);
    expect(settings.bookmarks).toEqual(renamed);
  } finally {
    settings.leaveWindows();
  }
}

test("one retitled survivor does not retire an omitted sibling's rename", async () => {
  // Neither file has a creation time. Adopting only Beta used to count that one
  // file as both Alpha and Charlie arriving. The rename retired, and the original
  // file then left both at X.
  await retitledSurvivorKeepsTheOmittedRename("absent");
});

test("one retitled survivor does not retire an omitted sibling's rename when the creation time matches", async () => {
  // The same omission. A and C are both created at 1. Beta still matches neither
  // title, so one entry cannot close both identities.
  await retitledSurvivorKeepsTheOmittedRename("matching");
});

// Alpha at ctime 1, or with no creation time, and Charlie at ctime 2, both at X.
// An unrelated Charlie shares Alpha's creation time and sits at Y. Rename X to Z
// and flush. Adopt all three at X. The unrelated file matches Alpha's creation
// time and Charlie's title, but not both on one identity, so it stays at X.
async function replayDoesNotCombineAnotherIdentity(times: "absent" | "distinct") {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const alpha = times === "absent"
    ? { type: "file" as const, path: "X.md", title: "Alpha" }
    : { type: "file" as const, ctime: 1, path: "X.md", title: "Alpha" };
  const charlie = { type: "file" as const, ctime: 2, path: "X.md", title: "Charlie" };
  const unrelated = times === "absent"
    ? { type: "file" as const, path: "Y.md", title: "Charlie" }
    : { type: "file" as const, ctime: 1, path: "Y.md", title: "Charlie" };
  const at = (path: string, item: Record<string, unknown>) => ({ ...item, path });
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items;
  const adopt = async (items: unknown[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: [alpha, charlie, unrelated] }, null, 2) });
    settings.editBookmarks([{ op: "move", from: "X.md", to: "Z.md" }]);
    const renamed = [at("Z.md", alpha), at("Z.md", charlie), unrelated];
    expect(settings.bookmarks).toEqual(renamed);
    await settings.flush();
    expect(onDisk()).toEqual(renamed);
    const allAtX = [at("X.md", alpha), at("X.md", charlie), at("X.md", unrelated)];
    await adopt(allAtX);
    expect(onDisk()).toEqual(allAtX);
    expect(settings.bookmarks).toEqual([at("Z.md", alpha), at("Z.md", charlie), at("X.md", unrelated)]);
  } finally {
    settings.leaveWindows();
  }
}

test("a replay does not join one bookmark's creation time to another's title", async () => {
  // Alpha was created at 1 and Charlie at 2. The unrelated Charlie was also
  // created at 1. Adopting all three at X used to move that unrelated file to Z.
  await replayDoesNotCombineAnotherIdentity("distinct");
});

test("a replay does not join a missing creation time to another bookmark's title", async () => {
  // The same replay. Alpha and the unrelated Charlie have no creation time.
  // Charlie was created at 2. The missing time and Charlie's title are not one identity.
  await replayDoesNotCombineAnotherIdentity("absent");
});

function bm(path: string, title: string, ctime?: number) {
  const item: { type: "file"; path: string; title: string; ctime?: number } = { type: "file", path, title };
  if (ctime !== undefined) item.ctime = ctime;
  return item;
}

function bmKey(item: Record<string, unknown>) {
  return `${item.ctime ?? ""}|${String(item.path)}|${typeof item.title === "string" ? item.title : ""}`;
}

type ChainApi = {
  move: (from: string, to: string) => void;
  title: (path: string, title: string, next: string) => void;
  drop: (path: string, title: string) => void;
  flush: () => Promise<boolean>;
  adopt: (items: ReturnType<typeof bm>[]) => Promise<void>;
  expectScreen: (items: ReturnType<typeof bm>[]) => void;
  expectDisk: (items: ReturnType<typeof bm>[]) => void;
};

/** One vault, then the edits and the snapshots a regression walks. */
async function runChain(initial: ReturnType<typeof bm>[], steps: (api: ChainApi) => Promise<void>) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const onDisk = () => JSON.parse(disk.obsidian!.get("bookmarks.json")!).items as Record<string, unknown>[];
  const keys = (items: readonly unknown[]) => items.map((raw) => bmKey(raw as Record<string, unknown>)).sort();
  const adopt = async (items: ReturnType<typeof bm>[]) => {
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
  };
  const titled = (path: string, title: string) => refMatching(settings.bookmarks, (item) => item.path === path && (typeof item.title === "string" ? item.title : "") === title);
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: initial }, null, 2) });
    await steps({
      move: (from, to) => settings.editBookmarks([{ op: "move", from, to }]),
      title: (path, title, next) => settings.editBookmarks([{ op: "title", item: titled(path, title), title: next }]),
      drop: (path, title) => settings.editBookmarks([{ op: "drop", item: titled(path, title) }]),
      flush: () => settings.flush(),
      adopt,
      expectScreen: (items) => expect(keys(settings.bookmarks as unknown[])).toEqual(keys(items)),
      expectDisk: (items) => expect(keys(onDisk())).toEqual(keys(items)),
    });
  } finally {
    settings.leaveWindows();
  }
}

// A stranger's pending title, then a stale file that still has the old title.
// That old title is the stranger, not the one unmatched file of the move.
async function pendingStrangerTitleIsNotTheRetitle(shared?: number) {
  const other = shared === undefined ? 1 : undefined;
  const id0 = bm("P0.md", "T0", other);
  const id1 = bm("P0.md", "T1", 2);
  const id2 = bm("P3.md", "T2", shared);
  const id3 = bm("P1.md", "T3", shared);
  await runChain([id0, id1, id2, id3], async (api) => {
    api.title("P1.md", "T3", "T4");
    api.title("P3.md", "T2", "T5");
    api.title("P0.md", "T0", "T6");
    api.move("P1.md", "P3.md");
    api.move("P0.md", "P1.md");
    // Titles already applied, paths not yet moved. Field order matches the list on
    // screen, so this flush leaves the batches in place for the stale file.
    const checkpoint = [
      other === undefined
        ? { type: "file" as const, path: "P0.md", title: "T0" }
        : { type: "file" as const, path: "P0.md", ctime: other, title: "T0" },
      { type: "file" as const, path: "P0.md", title: "T1", ctime: 2 },
      shared === undefined
        ? { type: "file" as const, path: "P3.md", title: "T5" }
        : { type: "file" as const, path: "P3.md", ctime: shared, title: "T5" },
      shared === undefined
        ? { type: "file" as const, path: "P1.md", title: "T4" }
        : { type: "file" as const, path: "P1.md", ctime: shared, title: "T4" },
    ];
    await api.adopt(checkpoint);
    const original = [id0, id1, id2, id3];
    await api.adopt(original);
    api.expectDisk(original);
    api.expectScreen([bm("P1.md", "T6", other), bm("P1.md", "T1", 2), bm("P3.md", "T5", shared), bm("P3.md", "T4", shared)]);
  });
}

test("a pending title of a known stranger is not the unmatched retitle", async () => {
  // The stranger and the moved file are both created at 1. The stale file still
  // has the stranger's old title. That used to count as the moved file arriving,
  // and the moved file stayed where the stale snapshot had put it.
  await pendingStrangerTitleIsNotTheRetitle(1);
});

test("a pending title of a known stranger is not the unmatched retitle when the creation time is missing", async () => {
  // The same titles. Neither of those two files has a creation time.
  await pendingStrangerTitleIsNotTheRetitle();
});

// A dropped file comes back beside a sibling that shares its creation time, or
// shares having none. The sibling's own title is already at the end of its
// chain. The restored file is not that sibling's arrival.
async function restoredFileIsNotTheSettledSibling(shared?: number) {
  const filler = shared === undefined ? 9 : undefined;
  const id0 = bm("P0.md", "T0", shared);
  const id1 = bm("P0.md", "T1", 2);
  const id2 = bm("P0.md", "T2", filler);
  const id3 = bm("P2.md", "T3", shared);
  await runChain([id0, id1, id2, id3], async (api) => {
    api.move("P0.md", "P2.md");
    api.move("P2.md", "P0.md");
    api.move("P0.md", "P1.md");
    api.drop("P1.md", "T0");
    api.move("P1.md", "P0.md");
    await api.flush();
    const stale = [id0, id1, id2, id3];
    await api.adopt(stale);
    api.expectDisk(stale);
    api.expectScreen([bm("P0.md", "T1", 2), bm("P0.md", "T2", filler), bm("P0.md", "T3", shared)]);
  });
}

test("a restored file is not a sibling that already shows its own title", async () => {
  // The dropped file and the one left at P2 are both created at 1. Putting the
  // dropped file back used to take the arrival, and the one at P2 stayed there.
  await restoredFileIsNotTheSettledSibling(1);
});

test("a restored file is not a sibling that already shows its own title when the creation time is missing", async () => {
  // The same restore. Those two files have no creation time.
  await restoredFileIsNotTheSettledSibling();
});

// An external retitle of one file, while a same-class sibling is already at
// the destination under its own title. The retitle still moves.
async function retitleMovesWhenTheSiblingAlreadyArrived(shared?: number) {
  const filler = shared === undefined ? 9 : undefined;
  const id0 = bm("P0.md", "T0", shared);
  const id1 = bm("P0.md", "T1", filler);
  const id2 = bm("P3.md", "T2", shared);
  const id3 = bm("P3.md", "T3", 2);
  await runChain([id0, id1, id2, id3], async (api) => {
    api.move("P3.md", "P0.md");
    api.move("P0.md", "P3.md");
    const planted = [bm("P3.md", "T0", shared), bm("P3.md", "T1", filler), bm("P3.md", "T4", shared)];
    await api.adopt(planted);
    api.expectDisk(planted);
    api.expectScreen(planted);
  });
}

test("an external retitle still moves when the other file of that creation time is already home", async () => {
  // Both of the creation time are created at 1. The sibling is omitted. The
  // retitled file used to stay on the path the first move had left.
  await retitleMovesWhenTheSiblingAlreadyArrived(1);
});

test("an external retitle still moves when the other file with no creation time is already home", async () => {
  // The same retitle. The two files that share having no creation time are the pair.
  await retitleMovesWhenTheSiblingAlreadyArrived();
});

// A title Grove set is still the carried bookmark when the reconstruction
// already shows the new name. It is not a stranger of its own move.
async function pendingTitleIsNotItsOwnStranger(titled?: number) {
  const id3ctime = titled === undefined ? 2 : undefined;
  const id0 = bm("P0.md", "T0", 1);
  const id1 = bm("P0.md", "T1", titled);
  const id2 = bm("P1.md", "T2", 1);
  const id3 = bm("P1.md", "T3", id3ctime);
  await runChain([id0, id1, id2, id3], async (api) => {
    api.move("P0.md", "P3.md");
    api.move("P3.md", "P0.md");
    await api.adopt([id0, id1, id2, id3]);
    api.title("P0.md", "T1", "T4");
    const parked = [bm("P3.md", "T0", 1), bm("P3.md", "T4", titled), bm("P3.md", "T4", 1), bm("P1.md", "T3", id3ctime)];
    await api.adopt(parked);
    await api.adopt(parked);
    api.expectDisk(parked);
    api.expectScreen([bm("P0.md", "T0", 1), bm("P0.md", "T4", titled), bm("P3.md", "T4", 1), bm("P1.md", "T3", id3ctime)]);
  });
}

test("a pending title is not a stranger of the bookmark it renamed", async () => {
  // The renamed file was created at 2. Parking it on the path the return left
  // used to leave it there: the new title was recorded as a different file.
  await pendingTitleIsNotItsOwnStranger(2);
});

test("a pending title is not a stranger of the bookmark it renamed when the creation time is missing", async () => {
  // The same return. The renamed file has no creation time.
  await pendingTitleIsNotItsOwnStranger();
});

// A later move of a sibling records this bookmark as a stranger, because the
// creation time matched and the title did not. That record is not this bookmark.
async function siblingStrangerDoesNotHideTheBookmark(shared?: number) {
  const id0ctime = shared === undefined ? 4 : undefined;
  const id0 = bm("P0.md", "T0", id0ctime);
  const id1 = bm("P0.md", "T1", 2);
  const id2 = bm("P3.md", "T2", shared);
  const id3 = bm("P1.md", "T3", shared);
  await runChain([id0, id1, id2, id3], async (api) => {
    api.move("P3.md", "P2.md");
    api.move("P1.md", "P2.md");
    api.move("P2.md", "P1.md");
    await api.flush();
    api.move("P0.md", "P1.md");
    await api.adopt([bm("P1.md", "T4", id0ctime), bm("P1.md", "T2", shared), bm("P1.md", "T3", shared)]);
    const original = [id0, id1, id2, id3];
    await api.adopt(original);
    api.expectDisk(original);
    api.expectScreen([bm("P1.md", "T0", id0ctime), bm("P1.md", "T1", 2), bm("P3.md", "T2", shared), bm("P1.md", "T3", shared)]);
  });
}

test("a sibling move's stranger record does not hide this bookmark", async () => {
  // The two files are both created at 1. After the later move had landed, a
  // stale file of this bookmark used to walk only the first step and stop.
  await siblingStrangerDoesNotHideTheBookmark(1);
});

test("a sibling move's stranger record does not hide this bookmark when the creation time is missing", async () => {
  // The same moves. Those two files have no creation time.
  await siblingStrangerDoesNotHideTheBookmark();
});

// The sibling of this creation time is already at the destination under its
// own title. The retitled file on the path the rename left still moves.
async function retitleReplaysWhenTheSiblingIsHome(shared?: number) {
  const id3ctime = shared === undefined ? 9 : undefined;
  const id0 = bm("P0.md", "T0", shared);
  const id1 = bm("P0.md", "T1", shared);
  const id2 = bm("P1.md", "T2", 2);
  const id3 = bm("P1.md", "T3", id3ctime);
  await runChain([id0, id1, id2, id3], async (api) => {
    api.move("P0.md", "P3.md");
    api.move("P1.md", "P0.md");
    await api.adopt([
      bm("P1.md", "T3", shared),
      bm("P3.md", "T1", shared),
      bm("P1.md", "T2", 2),
      bm("P1.md", "T3", id3ctime),
    ]);
    api.expectDisk([bm("P0.md", "T3", shared), bm("P3.md", "T1", shared), bm("P0.md", "T2", 2), bm("P0.md", "T3", id3ctime)]);
    api.expectScreen([bm("P3.md", "T3", shared), bm("P3.md", "T1", shared), bm("P0.md", "T2", 2), bm("P0.md", "T3", id3ctime)]);
  });
}

test("a retitle still moves when its sibling already shows its own title", async () => {
  // The two files are both created at 1. One is already at the destination.
  // The other, under a title copied from a different file, used to stay behind.
  await retitleReplaysWhenTheSiblingIsHome(1);
});

test("a retitle still moves when its sibling already shows its own title and the creation time is missing", async () => {
  // The same retitle. Those two files have no creation time.
  await retitleReplaysWhenTheSiblingIsHome();
});

// A same-class sibling sitting on the path a move left is not the dropped
// bookmark still waiting there.
async function siblingOnTheSourceIsNotStillWaiting(shared?: number) {
  const filler = shared === undefined ? 9 : undefined;
  const id0 = bm("P0.md", "T0", shared);
  const id1 = bm("P0.md", "T1", 2);
  const id2 = bm("P2.md", "T2", filler);
  const id3 = bm("P1.md", "T3", shared);
  await runChain([id0, id1, id2, id3], async (api) => {
    await api.adopt([id0, id1, id2, id3]);
    api.move("P0.md", "P2.md");
    await api.adopt([id0, id1, id2, id3]);
    api.move("P2.md", "P3.md");
    api.drop("P3.md", "T0");
    api.move("P3.md", "P0.md");
    const parked = [bm("P3.md", "T1", 2), bm("P3.md", "T2", filler), bm("P3.md", "T1", shared)];
    await api.adopt(parked);
    api.expectDisk([bm("P0.md", "T1", 2), bm("P0.md", "T2", filler), bm("P0.md", "T1", shared)]);
    api.expectScreen([bm("P0.md", "T1", 2), bm("P0.md", "T2", filler), bm("P0.md", "T1", shared)]);
  });
}

test("a sibling on the path a move left is not the dropped bookmark still waiting", async () => {
  // The dropped file and the one whose title was copied are both created at 1.
  // The copy used to look like the dropped file still sitting on the old path,
  // and the copy stayed there instead of following the later move.
  await siblingOnTheSourceIsNotStillWaiting(1);
});

test("a sibling on the path a move left is not the dropped bookmark still waiting when the creation time is missing", async () => {
  // The same drop. Those two files have no creation time.
  await siblingOnTheSourceIsNotStillWaiting();
});

// One external retitle of the only file of its creation time is remembered as
// a pair. The title Grove set still applies to a stale file that has the old name.
async function recordedTitleSurvivesTheExternalRetitle(unique?: number) {
  const id1ctime = unique === undefined ? 2 : undefined;
  const id0 = bm("P0.md", "T0", 1);
  const id1 = bm("P0.md", "T1", id1ctime);
  const id2 = bm("P3.md", "T2", unique);
  const id3 = bm("P3.md", "T3", 1);
  await runChain([id0, id1, id2, id3], async (api) => {
    await api.flush();
    api.move("P3.md", "P1.md");
    api.move("P1.md", "P3.md");
    api.title("P3.md", "T2", "T4");
    api.move("P3.md", "P1.md");
    await api.adopt([id0, id1, bm("P1.md", "T5", unique)]);
    const stale = [id0, id1, id2, id3];
    await api.adopt(stale);
    api.expectDisk(stale);
    api.expectScreen([id0, id1, bm("P1.md", "T4", unique), bm("P1.md", "T3", 1)]);
  });
}

test("an external retitle keeps the title Grove set on the stale name", async () => {
  // The file is the only one created at 2. A snapshot renames it again and
  // drops its sibling. The stale file still says the old name. It used to move
  // and keep that old name, instead of the title Grove had set.
  await recordedTitleSurvivesTheExternalRetitle(2);
});

test("an external retitle keeps the title Grove set on the stale name when the creation time is missing", async () => {
  // The same retitle. That file has no creation time, and it is the only such file.
  await recordedTitleSurvivesTheExternalRetitle();
});

// A stranger recorded under a title the chain has since learned is the bookmark.
async function learnedTitleIsNotHiddenByTheStranger(unique?: number) {
  const id1ctime = unique === undefined ? 2 : undefined;
  const id0 = bm("P0.md", "T0", 1);
  const id1 = bm("P0.md", "T1", id1ctime);
  const id2 = bm("P1.md", "T2", 1);
  const id3 = bm("P0.md", "T3", unique);
  await runChain([id0, id1, id2, id3], async (api) => {
    api.move("P0.md", "P3.md");
    api.move("P1.md", "P0.md");
    await api.adopt([bm("P3.md", "T0", 1), bm("P3.md", "T1", id1ctime), bm("P1.md", "T2", 1), bm("P1.md", "T2", unique)]);
    api.move("P3.md", "P2.md");
    api.move("P2.md", "P3.md");
    await api.flush();
    api.expectScreen([bm("P3.md", "T0", 1), bm("P3.md", "T1", id1ctime), bm("P0.md", "T2", 1), bm("P3.md", "T2", unique)]);
  });
}

test("a stranger record does not hide a title the chain has learned", async () => {
  // The file is the only one created at 2. A snapshot copies another file's
  // title onto it. The flush used to leave it on the path that title had
  // belonged to, instead of the path its own move ends on.
  await learnedTitleIsNotHiddenByTheStranger(2);
});

test("a stranger record does not hide a title the chain has learned when the creation time is missing", async () => {
  // The same copy. That file has no creation time, and it is the only such file.
  await learnedTitleIsNotHiddenByTheStranger();
});

// A same-class sibling on a path the chain recorded is not the dropped bookmark
// coming back, so the drop still accounts for the move.
async function siblingOnTheChainIsNotTheReturn(shared?: number) {
  const filler = shared === undefined ? 9 : undefined;
  const id0 = bm("P0.md", "T0", 2);
  const id1 = bm("P0.md", "T1", filler);
  const id2 = bm("P1.md", "T2", shared);
  const id3 = bm("P1.md", "T3", shared);
  await runChain([id0, id1, id2, id3], async (api) => {
    api.move("P0.md", "P2.md");
    api.move("P2.md", "P0.md");
    await api.adopt([id0, id1, id2, id3]);
    api.move("P1.md", "P3.md");
    await api.adopt([id0, id1, id2, id3]);
    api.drop("P3.md", "T2");
    await api.adopt([id1, bm("P3.md", "T3", shared)]);
    const stale = [id0, id1, id2, id3];
    await api.adopt(stale);
    api.expectDisk(stale);
    api.expectScreen(stale);
  });
}

test("a sibling on the chain path is not the dropped bookmark coming back", async () => {
  // The dropped file and the one left beside it are both created at 1. The
  // sibling used to look like the dropped file returning, and the rename then
  // ran again.
  await siblingOnTheChainIsNotTheReturn(1);
});

test("a sibling on the chain path is not the dropped bookmark coming back when the creation time is missing", async () => {
  // The same drop. Those two files have no creation time.
  await siblingOnTheChainIsNotTheReturn();
});

// Alpha at X and Charlie at Y. The creation times match, or both are missing.
// Rename X to Z and Y to Z, then flush. Adopt only Beta at Z: one of them was
// retitled outside Grove and the other was omitted. Beta is one entry. It must
// not retire both renames. Adopting Alpha and Charlie back on their own paths
// then moves both to Z.
async function convergingRenamesDoNotShareOneSurvivor(shared?: number) {
  const alpha = bm("X.md", "Alpha", shared);
  const charlie = bm("Y.md", "Charlie", shared);
  await runChain([alpha, charlie], async (api) => {
    api.move("X.md", "Z.md");
    api.move("Y.md", "Z.md");
    await api.flush();
    const onlyBeta = [bm("Z.md", "Beta", shared)];
    await api.adopt(onlyBeta);
    api.expectDisk(onlyBeta);
    api.expectScreen(onlyBeta);
    const stale = [alpha, charlie];
    await api.adopt(stale);
    api.expectDisk(stale);
    api.expectScreen([bm("Z.md", "Alpha", shared), bm("Z.md", "Charlie", shared)]);
  });
}

test("one survivor does not retire two renames that converge on its path", async () => {
  // Neither file has a creation time. Each rename used to take Beta as its own
  // unmatched retitle. Both retired, and the original file then left both behind.
  await convergingRenamesDoNotShareOneSurvivor();
});

test("one survivor does not retire two renames that converge on its path when the creation time matches", async () => {
  // The same pair of renames. Alpha and Charlie are both created at 1. One entry
  // still cannot close both.
  await convergingRenamesDoNotShareOneSurvivor(1);
});

// Alpha at X and "Alpha " at Y. The titles differ only by a trailing space.
// The creation times match, or both are missing. Rename both to Z, then flush.
// Adopt only Beta at Z. The trimmed titles used to share one row, so Beta retired
// both renames. Adopting the two files back on their own paths moves both to Z,
// each under the spelling it had.
async function trimTwinRenamesDoNotShareOneSurvivor(shared?: number) {
  const alpha = bm("X.md", "Alpha", shared);
  const twin = bm("Y.md", "Alpha ", shared);
  await runChain([alpha, twin], async (api) => {
    api.move("X.md", "Z.md");
    api.move("Y.md", "Z.md");
    await api.flush();
    const onlyBeta = [bm("Z.md", "Beta", shared)];
    await api.adopt(onlyBeta);
    api.expectDisk(onlyBeta);
    api.expectScreen(onlyBeta);
    const stale = [alpha, twin];
    await api.adopt(stale);
    api.expectDisk(stale);
    api.expectScreen([bm("Z.md", "Alpha", shared), bm("Z.md", "Alpha ", shared)]);
  });
}

test("a trim of a title does not let one survivor retire two converging renames", async () => {
  // Neither file has a creation time. "Alpha" and "Alpha " used to become one
  // row, and Beta closed both renames.
  await trimTwinRenamesDoNotShareOneSurvivor();
});

test("a trim of a title does not let one survivor retire two converging renames when the creation time matches", async () => {
  // The same pair. Both files are created at 1. The trailing space still keeps
  // them two rows, and one entry cannot close both.
  await trimTwinRenamesDoNotShareOneSurvivor(1);
});

// Two bookmarks titled Alpha, created apart, and an unrelated Beta that shares
// the second Alpha's creation time. Rename X to Z and flush. A snapshot retitles
// the first Alpha to Beta. The pair is remembered for that Alpha only. A later
// snapshot puts the unrelated Beta on the path the rename left and omits the
// second Alpha. The unrelated file stays. The first Alpha, now called Beta, moves.
async function rememberedLinkStaysOnItsIdentity(origin?: number, other?: number) {
  const alpha = bm("X.md", "Alpha", origin);
  const sibling = bm("X.md", "Alpha", other);
  const unrelated = bm("Y.md", "Beta", other);
  await runChain([alpha, sibling, unrelated], async (api) => {
    api.move("X.md", "Z.md");
    await api.flush();
    const learned = [bm("X.md", "Beta", origin), bm("X.md", "Alpha", other), bm("Y.md", "Beta", other)];
    await api.adopt(learned);
    api.expectDisk(learned);
    api.expectScreen([bm("Z.md", "Beta", origin), bm("Z.md", "Alpha", other), bm("Y.md", "Beta", other)]);
    const omitted = [bm("X.md", "Beta", origin), bm("X.md", "Beta", other)];
    await api.adopt(omitted);
    api.expectDisk(omitted);
    api.expectScreen([bm("Z.md", "Beta", origin), bm("X.md", "Beta", other)]);
  });
}

test("a remembered title link does not transfer a title between creation times", async () => {
  // The first Alpha was created at 1 and the second at 2. The unrelated Beta was
  // also created at 2. The Alpha to Beta pair used to be remembered with no
  // creation time, so the second Alpha took it and the unrelated file moved to Z.
  await rememberedLinkStaysOnItsIdentity(1, 2);
});

test("a remembered title link does not transfer a title from a missing creation time", async () => {
  // The same retitle. The first Alpha has no creation time. The second Alpha and
  // the unrelated Beta were created at 2. The pair stays with the first Alpha.
  await rememberedLinkStaysOnItsIdentity(undefined, 2);
});

// Reference model for the seeded oracle below.
//
// Each bookmark is one id. A rename carries the ids that were on its path when it
// was made, and a later replay moves those ids only. A title Grove set is part of
// that chain. A drop Grove made removes that id when it is still at the path and
// title the drop named.
//
// Adopting a snapshot replays the ops the snapshot does not already satisfy, in order:
// a carried id moves when it is sitting on the path the rename left; a title is
// written onto that id; a drop removes it. An id is already satisfied when the
// snapshot has it where this op leaves it, followed only through later renames that
// have themselves arrived for every id they carried. An open later rename does not
// count: this one still ends at its own path, and an id that merely sits where the
// open rename would take it has not arrived here. A round trip back to the path it
// left counts as arrived. Another id on that path does not, even when the creation
// time matches or both are missing. Once every id a rename still carries has arrived,
// or a drop Grove made took it, the rename is done and a later snapshot does not
// apply it. An id the snapshot omits, with no such drop, does not retire the rename
// and is not put back. An id whose own later rename has landed leaves this one, so
// the next snapshot does not move it with a sibling that is still open. An id that
// has only arrived at this rename stays on it while a sibling is open, and a later
// snapshot moves it again when it is back on the path it left. A title is aimed along
// a later rename only when that rename has arrived for every id it carried. While
// the rename is open the title stays on the path it named. A title the snapshot
// already shows retires every earlier title of that same id. A later title that has
// not landed stays. A title or a drop is aimed at the creation time as well as the
// title and the path: two files can share a title once a snapshot copies one across.
//
// A title or a drop names the list it was made against. It lands on a file, or on a
// later replay, when that entry is the only one of its kind there, or the list is
// still the one the edit saw. Applying it whenever the id was still present was wrong:
// a second bookmark that shares the creation time, or shares having none, changes the
// ref, and the edit does not guess. A title whose bookmark a contained rename has
// carried is aimed at the path the snapshot holds, when that entry is the only one of
// its kind there. The first model left the title on the path the edit named, so a
// finished chain put the old title back.
//
// The bytes on disk are a different step. Edits sit in the write lane until a flush.
// A flush writes that lane onto the file that is already on disk. Planting a snapshot
// replaces that file first, then the flush writes the lane onto the planted bytes.
// A move renames every file the file currently has on that path, which is how an
// unflushed bookmark edit has always been saved. A title or a drop lands only when
// the id is still at the path and title the edit named. When the written file is
// already the list on screen, the batches stay and rebuild that list. They are not
// retired. The first version of this model retired them whenever the file contained
// them, and it expected every flush to leave the screen's list on disk. A flush
// leaves the file the lane produced. The screen is that file only when the two
// already matched, or after the ops the file does not contain are replayed.
//
// Creation time does not separate these bookmarks by itself. A seed mixes them:
// two share one, one has another, and one is missing. The id does. A title Grove
// set, and a title the snapshot changed, stay on that id and do not move a
// different one. An entry matches an id only when the creation time and the title
// are both that id's.
//
// The changed-snapshot step runs. A roll of 0 through 7 picks it on 7, and the
// other rolls are a rename, a round trip, a drop, a title, a flush, or a stale
// checkpoint. A rename can send a second path to the same destination, so two
// moves converge. A title can copy the name of a bookmark whose creation time
// differs. Two ids can also differ only by the spaces around a title: even
// seeds pad one initial title, and a changed file can retitle to a trim of
// another id, without an extra draw. The changed file relocates a bookmark, omits one and then adopts a
// checkpoint that still has that bookmark on the path a pending rename left,
// retitles one outside Grove, parks an unrelated bookmark and the rename's own
// bookmarks on the path that rename left, gives an unrelated bookmark the title
// of another identity's retitle, or retitles and omits several bookmarks that
// one rename carried. The parked unrelated bookmark can take the title of a
// carried bookmark whose creation time it does not share. Seeds 1 through 440.
test("seeded bookmark chains stay on their own ops", async () => {
  const seeds = 440;
  const failures: string[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    try {
      await runBookmarkOracleSeed(seed);
    } catch (err) {
      failures.push(`seed ${seed}: ${err instanceof Error ? err.message : String(err)}`);
      if (failures.length >= 5) break;
    }
  }
  expect(failures, failures.join("\n")).toEqual([]);
}, 60_000);

// Failures the oracle found past seed 440. The default run stays on 1 through 440.
// Each seed is one creation-time mix. The notes for r36 say which rule it locked.
test("oracle seeds past the default run stay agreed with the store", async () => {
  for (const seed of [691, 784, 1008, 1091, 1156, 1321, 1433, 1594, 1597, 1839, 1847, 1964]) {
    await runBookmarkOracleSeed(seed);
  }
});

type OracleMark = { id: number; title: string; path: string; ctime?: number };
type OracleCarried = { id: number; title: string; ctime?: number };
type OracleOp =
  | { kind: "move"; from: string; to: string; carried: OracleCarried[] }
  | { kind: "title"; id: number; title: string; path: string; seen: string; captured: string; unique: boolean }
  | { kind: "drop"; id: number; title: string; path: string; captured: string; unique: boolean };

function oracleMulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function oracleCanon(items: readonly unknown[]) {
  return items.map((raw) => {
    const item = raw as Record<string, unknown>;
    return `${item.type}|${item.ctime ?? ""}|${item.path ?? ""}|${item.subpath ?? ""}|${typeof item.title === "string" ? item.title : ""}`;
  });
}

function oracleItems(marks: readonly OracleMark[]) {
  return marks.map((mark) => {
    const item: Record<string, unknown> = { type: "file", path: mark.path };
    if (mark.ctime !== undefined) item.ctime = mark.ctime;
    if (mark.title) item.title = mark.title;
    return item;
  });
}

/** Titles Grove recorded for this id: the name the move stored, then each title op. */
function oracleKnownTitles(id: number, recorded: string, ops: readonly OracleOp[]): string[] {
  const titles = [recorded];
  for (const op of ops) {
    if (op.kind === "title" && op.id === id && !titles.includes(op.title)) titles.push(op.title);
  }
  return titles;
}

function oracleSameClass(a: number | undefined, b: number | undefined): boolean {
  return a === b;
}

/** Every id this rename carried is where the rename leaves it. An open rename is not. */
function oracleMoveLanded(index: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]): boolean {
  const op = ops[index];
  if (!op || op.kind !== "move" || !op.carried.length) return false;
  return op.carried.every((carried) => oraclePathAccounted(carried.id, index, snapshot, ops));
}

/**
 * A different bookmark of this creation time was already on the path `earlier`
 * arrived on, and `later` recorded this id under another title. The list walk
 * stops on that other arrival, and the same-title bridge does not apply, so the
 * later landing floors a new chain. Following it made this rename look finished
 * at the later destination (seed 1964). A title change alone does not split the
 * chain: the walk still connects, and the later step maps back to the title this
 * one recorded (seeds 256 and 301).
 */
function oracleArrivalSplit(earlier: number, id: number, later: number, ops: readonly OracleOp[]): boolean {
  const move = ops[earlier];
  const next = ops[later];
  if (!move || move.kind !== "move" || !next || next.kind !== "move") return false;
  const self = move.carried.find((carried) => carried.id === id);
  const recorded = next.carried.find((carried) => carried.id === id);
  if (!self || !recorded || recorded.title === self.title) return false;
  const brought = new Set(move.carried.filter((carried) => oracleSameClass(carried.ctime, self.ctime)).map((carried) => carried.id));
  const arrivedAfter = new Set<number>();
  for (let index = earlier + 1; index < later; index++) {
    const op = ops[index];
    if (!op || op.kind !== "move" || op.to !== move.to) continue;
    for (const carried of op.carried) if (oracleSameClass(carried.ctime, self.ctime)) arrivedAfter.add(carried.id);
  }
  return next.carried.some((carried) => carried.id !== id && oracleSameClass(carried.ctime, self.ctime) && !brought.has(carried.id) && !arrivedAfter.has(carried.id));
}

function oracleResolved(id: number, fromIndex: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]) {
  const move = ops[fromIndex];
  if (!move || move.kind !== "move") return "";
  let path = move.to;
  let arrivedBy = fromIndex;
  for (let index = fromIndex + 1; index < ops.length; index++) {
    const op = ops[index];
    if (op.kind !== "move" || op.from !== path || !op.carried.some((carried) => carried.id === id)) continue;
    // Stop at a rename the snapshot has not contained. Following it made an id
    // that sat at that open rename's destination look finished here (seed 335).
    if (!oracleMoveLanded(index, snapshot, ops)) break;
    if (oracleArrivalSplit(arrivedBy, id, index, ops)) break;
    path = op.to;
    arrivedBy = index;
  }
  return path;
}

/** The id sits at the end of this rename, or a drop Grove made took it. The title is not consulted. */
function oraclePathAccounted(id: number, fromIndex: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]) {
  const mark = snapshot.find((candidate) => candidate.id === id);
  if (!mark) return ops.some((op) => op.kind === "drop" && op.id === id);
  return mark.path === oracleResolved(id, fromIndex, snapshot, ops);
}

/**
 * The id has arrived. Sitting on the path is not enough when the title is not
 * this chain's and another bookmark of the same creation time is still open
 * there. One entry does not retire both (seed 1156). One bookmark of that
 * creation time still takes the one unmatched entry.
 */
function oracleAccounted(id: number, fromIndex: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]) {
  if (!oraclePathAccounted(id, fromIndex, snapshot, ops)) return false;
  const mark = snapshot.find((candidate) => candidate.id === id);
  if (!mark) return true;
  const move = ops[fromIndex];
  if (!move || move.kind !== "move") return true;
  const self = move.carried.find((carried) => carried.id === id);
  if (!self) return true;
  const own = oracleKnownTitles(id, self.title, ops);
  if (own.includes(mark.title)) return true;
  const path = mark.path;
  // One row per recorded spelling. Clustering joins a bookmark across moves
  // only when that spelling matches and the moves are one chain, so the same
  // id under two titles is two rows. A trim of a title is a different row.
  // One entry does not choose between them (seed 1594). Two bookmarks of one
  // creation time are two rows as well (seed 1156).
  const rows: { id: number; title: string; titles: string[] }[] = [];
  for (let index = 0; index < ops.length; index++) {
    const op = ops[index];
    if (op.kind !== "move") continue;
    for (const carried of op.carried) {
      if (!oracleSameClass(carried.ctime, self.ctime)) continue;
      if (rows.some((row) => row.id === carried.id && row.title === carried.title)) continue;
      if (oracleResolved(carried.id, index, snapshot, ops) !== path) continue;
      rows.push({ id: carried.id, title: carried.title, titles: oracleKnownTitles(carried.id, carried.title, ops) });
    }
  }
  const strictIds = new Set<number>();
  for (const row of rows) {
    if (snapshot.some((candidate) => candidate.id === row.id && candidate.path === path && row.titles.includes(candidate.title))) strictIds.add(row.id);
  }
  const unsettled = rows.filter((row) => {
    if (strictIds.has(row.id)) return false;
    const elsewhere = snapshot.find((candidate) => candidate.id === row.id && candidate.path !== path);
    return !(elsewhere && row.titles.includes(elsewhere.title));
  });
  const openEntries = snapshot.filter((candidate) => candidate.path === path && oracleSameClass(candidate.ctime, self.ctime) && !strictIds.has(candidate.id));
  return unsettled.length === 1 && openEntries.length === 1 && unsettled[0]?.id === id;
}

/**
 * Every carried id is still in the snapshot and has arrived. That is the move
 * the store contains. A drop can settle a move it only partly took, and the
 * title does not follow that move: the store aims along contained moves only.
 */
function oracleMoveContained(index: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]): boolean {
  const op = ops[index];
  if (!op || op.kind !== "move" || !op.carried.length) return false;
  return op.carried.every((item) => snapshot.some((mark) => mark.id === item.id) && oracleAccounted(item.id, index, snapshot, ops));
}

/**
 * Path later contained moves leave this title's bookmark on.
 * The follow stops at a later move the snapshot has not contained: that move still replays.
 */
function oracleTitlePath(op: Extract<OracleOp, { kind: "title" }>, index: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]): string {
  let path = op.path;
  for (let later = index + 1; later < ops.length; later++) {
    const next = ops[later];
    if (next.kind !== "move" || next.from !== path || !next.carried.some((carried) => carried.id === op.id)) continue;
    // One id already at the end does not aim the title while another id keeps the
    // rename open. The rename still replays, and the title stays where it was named
    // (seed 289). An open move still replays, and the title has to meet the bookmark
    // on the path that replay leaves it on (seed 1847). A move a drop consumed is
    // not contained: the survivor already shows the new name somewhere else, and the
    // title stays on the path it named so a stale file there still receives it (seed 1597).
    if (!oracleMoveContained(later, snapshot, ops)) break;
    path = next.to;
  }
  return path;
}

/**
 * A covered rename aims a title at the path the snapshot holds.
 * The entry has to be the only one of its kind there, and it has to still show the
 * old name. A shared kind keeps the whole-list ref, which does not survive the aim.
 * The new name already showing is not an aim: the effect has landed.
 */
function oracleRetarget(op: Extract<OracleOp, { kind: "title" }>, index: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]): Extract<OracleOp, { kind: "title" }> {
  const path = oracleTitlePath(op, index, snapshot, ops);
  if (path === op.path) return op;
  const mark = snapshot.find((candidate) => candidate.id === op.id);
  if (!mark || mark.path !== path || mark.title !== op.seen) return op;
  if (snapshot.filter((candidate) => oracleKind(candidate) === oracleKind(mark)).length !== 1) return op;
  return { ...op, path, unique: true };
}

/**
 * The snapshot already shows the title this op set, on this bookmark, at the path
 * contained moves leave it on. The op does not have to be aimed first. Aiming still
 * needs the old name, so a file that already carries the new name used to look
 * unfinished and the next stale file received the title again (seed 76).
 */
function oracleTitleLanded(op: Extract<OracleOp, { kind: "title" }>, index: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]) {
  const mark = snapshot.find((candidate) => candidate.id === op.id);
  return !!mark && mark.path === oracleTitlePath(op, index, snapshot, ops) && mark.title === op.title;
}

/**
 * A later rename in this id's own chain has not landed. The chain is the path
 * this rename left, then each later rename that continues that path and still
 * carries the id. A later rename that only reused some other path is not in it.
 * An open step would move the survivor again, so a drop must not retire this one
 * while the id already sits at this rename's own destination (seed 691).
 */
function oracleLineageOpen(id: number, fromIndex: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[]): boolean {
  const move = ops[fromIndex];
  if (!move || move.kind !== "move") return false;
  let path = move.to;
  for (let index = fromIndex + 1; index < ops.length && path; index++) {
    const next = ops[index];
    if (next.kind !== "move" || next.from !== path || !next.carried.some((carried) => carried.id === id)) continue;
    if (!oracleMoveLanded(index, snapshot, ops)) return true;
    path = next.to;
  }
  return false;
}

/**
 * The rename leaves the replay list. Every id it carried is still in the snapshot
 * and has arrived: the effect is contained, and a later rename that has not landed
 * does not keep it. A drop can also finish it when every id has arrived or been
 * taken, but only once no present id still has an open later step. That later step
 * would move the survivor again (seed 691). Keeping the rename whenever any later
 * move shared the id retired a rename the snapshot had already contained (seed 784).
 */
function oracleMoveSettled(index: number, snapshot: readonly OracleMark[], ops: readonly OracleOp[], carried?: readonly OracleCarried[]): boolean {
  const op = ops[index];
  const ids = carried ?? (op?.kind === "move" ? op.carried : []);
  if (!op || op.kind !== "move" || !ids.length) return false;
  if (!ids.every((item) => oracleAccounted(item.id, index, snapshot, ops))) return false;
  const present = ids.filter((item) => snapshot.some((mark) => mark.id === item.id));
  if (present.length === ids.length) return true;
  return !present.some((item) => oracleLineageOpen(item.id, index, snapshot, ops));
}

/**
 * Ids a later move has already settled, so an earlier move must not replay them.
 * The later move is settled only when every id it carried has arrived and no open
 * later step of a present id is waiting on a drop. Those ids leave the earlier
 * carried lists. An id that is merely at this move's own destination stays: a
 * sibling that is still open keeps it, and the next snapshot moves it again when
 * it is back on the path the rename left. Dropping that id was a model mistake.
 * Dropping the id whose later step has settled is the store: the next snapshot
 * must not move it with the sibling.
 */
/**
 * The later rename continues the path this one left, still carrying `id` under
 * the same recorded title. A move that only lists the id is another chain. A
 * title edit between them records a different name, and that later step does
 * not retire this one (seed 1964).
 */
function oracleForwardReaches(earlier: number, id: number, later: number, ops: readonly OracleOp[]): boolean {
  const move = ops[earlier];
  if (!move || move.kind !== "move" || later <= earlier) return false;
  const recorded = move.carried.find((carried) => carried.id === id)?.title;
  let path = move.to;
  for (let index = earlier + 1; index <= later && path; index++) {
    const next = ops[index];
    if (!next || next.kind !== "move" || next.from !== path) continue;
    if (!next.carried.some((carried) => carried.id === id && carried.title === recorded)) continue;
    if (index === later) return true;
    path = next.to;
  }
  return false;
}

function oracleRetiredIds(snapshot: readonly OracleMark[], ops: readonly OracleOp[]): Map<number, Set<number>> {
  const landed: number[] = [];
  for (let index = 0; index < ops.length; index++) {
    if (oracleMoveSettled(index, snapshot, ops)) landed.push(index);
  }
  const retired = new Map<number, Set<number>>();
  for (const later of landed) {
    const move = ops[later];
    if (move.kind !== "move") continue;
    for (let earlier = 0; earlier < later; earlier++) {
      const prior = ops[earlier];
      if (prior.kind !== "move") continue;
      let gone = retired.get(earlier);
      for (const carried of move.carried) {
        if (!prior.carried.some((older) => older.id === carried.id)) continue;
        // Same id on a later move is not this chain. Stripping it left the
        // earlier rename unreplayed while the store still moved that bookmark
        // (seed 1321).
        if (!oracleForwardReaches(earlier, carried.id, later, ops)) continue;
        if (!gone) retired.set(earlier, gone = new Set());
        gone.add(carried.id);
      }
    }
  }
  return retired;
}

/**
 * Ops the snapshot does not already satisfy. A move stays while any id it
 * carried has not arrived and has no later move that already landed. An id
 * that has arrived stays on that move. An id whose later move landed leaves.
 * A title the snapshot already shows retires every earlier title of that same id.
 * The store floors that landed title, and the earlier titles lose. Keeping them
 * would retitle a later snapshot that still has the title they were waiting to
 * replace. A later title that has not landed stays, so the chain can still finish.
 */
function oracleRemaining(snapshot: readonly OracleMark[], ops: readonly OracleOp[]): OracleOp[] {
  const superseded = new Set<number>();
  for (let index = 0; index < ops.length; index++) {
    const op = ops[index];
    if (op.kind !== "title" || !oracleTitleLanded(op, index, snapshot, ops)) continue;
    for (let earlier = 0; earlier < index; earlier++) {
      const prior = ops[earlier];
      if (prior.kind === "title" && prior.id === op.id) superseded.add(earlier);
    }
  }
  const retired = oracleRetiredIds(snapshot, ops);
  const kept: OracleOp[] = [];
  for (let index = 0; index < ops.length; index++) {
    const op = ops[index];
    if (op.kind === "move") {
      const gone = retired.get(index);
      const carried = gone ? op.carried.filter((item) => !gone.has(item.id)) : op.carried;
      // No id left: every bookmark this rename carried has a later step that
      // landed. The rename is done. An empty carried list would rename every
      // file on the path, which is not this op.
      if (!carried.length) continue;
      // Settled moves leave. A move every remaining id has arrived on still stays
      // when a present id has an open later step and a drop is what would have
      // finished it (seed 691). The next snapshot moves that id again.
      if (!oracleMoveSettled(index, snapshot, ops, carried)) kept.push(carried.length === op.carried.length ? op : { ...op, carried });
      continue;
    }
    if (op.kind === "title") {
      if (superseded.has(index)) continue;
      const aimed = oracleRetarget(op, index, snapshot, ops);
      const mark = snapshot.find((candidate) => candidate.id === op.id);
      if (!mark) {
        // The file is gone, so a drop of it is already contained. The title has not
        // been shown. It stays, and a later snapshot that brings the old name back
        // still receives it (seed 660). Dropping it with the file put the old name
        // back on that snapshot.
        kept.push(aimed);
        continue;
      }
      if (oracleTitleLanded(op, index, snapshot, ops)) continue;
      kept.push(aimed);
      continue;
    }
    if (snapshot.some((candidate) => candidate.id === op.id)) kept.push(op);
  }
  return kept;
}

function oracleListCanon(marks: readonly OracleMark[]) {
  return oracleCanon(oracleItems(marks)).join(",");
}

function oracleKind(mark: OracleMark) {
  return `${mark.ctime ?? ""}|${mark.path}`;
}

/** A title or a drop names one list. It lands when that entry is the only one of its kind, or the list is the one the edit saw. */
function oracleRefHits(state: readonly OracleMark[], op: Extract<OracleOp, { kind: "title" | "drop" }>) {
  const seen = op.kind === "title" ? op.seen : op.title;
  const mark = state.find((candidate) => candidate.id === op.id);
  if (!mark || mark.path !== op.path || mark.title !== seen) return false;
  const uniqueNow = state.filter((candidate) => oracleKind(candidate) === oracleKind(mark)).length === 1;
  if (op.unique && uniqueNow) return true;
  return oracleListCanon(state) === op.captured;
}

function oracleProject(snapshot: readonly OracleMark[], ops: readonly OracleOp[], history: readonly OracleOp[] = ops) {
  const state = snapshot.map((mark) => ({ ...mark }));
  const find = (id: number) => state.find((candidate) => candidate.id === id);
  for (const op of ops) {
    if (op.kind === "move") {
      // `history` still has a title the snapshot already shows. That op has left
      // the replay list, and the move was recorded under the old name. Replay
      // still accepts the name the title set (seed 1964).
      const accepts = (carried: OracleCarried, mark: OracleMark) => oracleKnownTitles(carried.id, carried.title, history).includes(mark.title);
      const moving: OracleMark[] = [];
      for (const carried of op.carried) {
        const mark = find(carried.id);
        if (!mark || mark.path !== op.from) continue;
        if (accepts(carried, mark)) {
          moving.push(mark);
          continue;
        }
        // A new title moves only when this is the one open bookmark of its
        // creation time and the one open entry. Two of a kind do not guess
        // which one was retitled (seed 1008).
        const same = op.carried.filter((other) => oracleSameClass(other.ctime, carried.ctime));
        const openIds = same.filter((other) => {
          const otherMark = find(other.id);
          if (otherMark && accepts(other, otherMark)) return false;
          return true;
        });
        const openEntries = state.filter((candidate) => {
          if (candidate.path !== op.from || !oracleSameClass(candidate.ctime, carried.ctime)) return false;
          return !same.some((other) => other.id === candidate.id && accepts(other, candidate));
        });
        if (openIds.length === 1 && openEntries.length === 1 && openIds[0]?.id === carried.id) moving.push(mark);
      }
      for (const mark of moving) mark.path = op.to;
      continue;
    }
    if (!oracleRefHits(state, op)) continue;
    if (op.kind === "title") {
      const mark = find(op.id);
      if (mark) mark.title = op.title;
      continue;
    }
    const at = state.findIndex((candidate) => candidate.id === op.id);
    if (at >= 0) state.splice(at, 1);
  }
  return state;
}

/** The write lane, applied to whatever the file holds. A move is path-wide until it has been saved. */
function oracleWrite(snapshot: readonly OracleMark[], lane: readonly OracleOp[]) {
  const state = snapshot.map((mark) => ({ ...mark }));
  for (const op of lane) {
    if (op.kind === "move") {
      for (const mark of state) if (mark.path === op.from) mark.path = op.to;
      continue;
    }
    if (!oracleRefHits(state, op)) continue;
    if (op.kind === "title") {
      const mark = state.find((candidate) => candidate.id === op.id);
      if (mark) mark.title = op.title;
      continue;
    }
    const at = state.findIndex((candidate) => candidate.id === op.id);
    if (at >= 0) state.splice(at, 1);
  }
  return state;
}

async function runBookmarkOracleSeed(seed: number) {
  vi.useRealTimers();
  fakeStorage();
  setBackendRoot("/vault-a");
  setPageVault("/vault-a");
  const rng = oracleMulberry32(seed);
  const pick = (n: number) => Math.floor(rng() * n);
  // Two share a creation time, one has a different one, and one has none.
  const ctimes: (number | undefined)[] = [1, 1, 2, undefined];
  for (let index = ctimes.length - 1; index > 0; index--) {
    const swap = pick(index + 1);
    const held = ctimes[index];
    ctimes[index] = ctimes[swap];
    ctimes[swap] = held;
  }
  const count = ctimes.length;
  const paths = ["P0.md", "P1.md", "P2.md", "P3.md"];
  let titleN = 0;
  const freshTitle = () => `T${titleN++}`;
  let marks: OracleMark[] = [];
  for (let id = 0; id < count; id++) {
    const ctime = ctimes[id];
    marks.push({ id, title: freshTitle(), path: id < 2 ? paths[0] : paths[pick(paths.length)], ...(ctime === undefined ? {} : { ctime }) });
  }
  // Two ids differ only by the spaces around one title. The host and the side
  // come from the seed, so this does not draw and the later steps stay put.
  if (marks.length > 1 && seed % 2 === 0) {
    const host = marks[seed % marks.length];
    const donor = marks[(seed + 1) % marks.length];
    if (host && donor && host.id !== donor.id) {
      const trimmed = donor.title.trim() || donor.title;
      host.title = seed % 4 === 0 ? `${trimmed} ` : ` ${trimmed}`;
    }
  }
  let diskMarks: OracleMark[] = marks.map((mark) => ({ ...mark }));
  let ops: OracleOp[] = [];
  let lane: OracleOp[] = [];
  const log: string[] = [];
  const checkpoints: OracleMark[][] = [];
  const snap = () => marks.map((mark) => ({ ...mark }));
  const remember = () => checkpoints.push(snap());
  const shown = () => oracleCanon(settings.bookmarks as unknown[]);
  // Title and path are not enough once a snapshot copies one title onto a file
  // with another creation time. The edit names that file (seed 228).
  const screenRef = (mark: OracleMark) => refMatching(settings.bookmarks, (item) => {
    const title = typeof item.title === "string" ? item.title : "";
    return item.path === mark.path && title === mark.title && (item.ctime ?? undefined) === mark.ctime;
  });
  // Two files can share a path, a title and a creation time. The ref names the
  // earlier one. Recording the later id applied the edit to a bookmark it did
  // not address (seed 574).
  const addressed = (mark: OracleMark) => marks.find((candidate) => candidate.path === mark.path && candidate.title === mark.title && (candidate.ctime ?? undefined) === mark.ctime) ?? mark;
  const expectScreen = (label: string) => {
    const expected = oracleCanon(oracleItems(marks));
    const actual = shown();
    if (expected.join(",") !== actual.join(",")) {
      throw new Error(`${label}\nsteps: ${log.join("; ")}\nexpected: ${expected.join(" ")}\nactual: ${actual.join(" ")}`);
    }
  };
  const settle = (written: readonly OracleMark[]) => {
    diskMarks = written.map((mark) => ({ ...mark }));
    if (oracleCanon(oracleItems(diskMarks)).join(",") === oracleCanon(oracleItems(marks)).join(",")) return;
    const history = ops;
    const remaining = oracleRemaining(diskMarks, ops);
    marks = oracleProject(diskMarks, remaining, history);
    ops = remaining;
  };
  const plant = async (items: readonly OracleMark[], label: string) => {
    const list = oracleItems(items);
    disk.obsidian!.set("bookmarks.json", JSON.stringify({ items: list }, null, 2));
    settings.editBookmarks([{ op: "move", from: "NoSuch.md", to: "AlsoNo.md" }]);
    await settings.flush();
    const written = oracleWrite(items, lane);
    lane = [];
    const diskItems = oracleCanon(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items);
    const expectDisk = oracleCanon(oracleItems(written));
    if (diskItems.join(",") !== expectDisk.join(",")) {
      throw new Error(`${label} wrote the file\nsteps: ${log.join("; ")}\ndisk: ${diskItems.join(" ")}\nwritten: ${expectDisk.join(" ")}`);
    }
    settle(written);
    expectScreen(label);
    remember();
  };
  settings.shareWithWindows();
  try {
    await openVault({ ...OBSIDIAN, "bookmarks.json": JSON.stringify({ items: oracleItems(marks) }, null, 2) });
    expectScreen("open");
    remember();
    const steps = 4 + pick(5);
    for (let step = 0; step < steps; step++) {
      const roll = pick(8);
      if (roll === 0 || roll === 1) {
        const occupied = [...new Set(marks.map((mark) => mark.path))];
        if (!occupied.length) continue;
        const from = occupied[pick(occupied.length)];
        const choices = paths.filter((path) => path !== from);
        const to = choices[pick(choices.length)];
        const carried = marks.filter((mark) => mark.path === from).map((mark) => ({ id: mark.id, title: mark.title, ...(mark.ctime === undefined ? {} : { ctime: mark.ctime }) }));
        if (!carried.length) continue;
        settings.editBookmarks([{ op: "move", from, to }]);
        for (const mark of marks) if (mark.path === from) mark.path = to;
        const move = { kind: "move" as const, from, to, carried };
        ops.push(move);
        lane.push(move);
        log.push(`move ${from} ${to} [${carried.map((carried) => carried.id).join(",")}]`);
        expectScreen("move");
        remember();
        // A second path can rename onto the same destination. The two moves stay
        // independent: one entry there cannot retire both.
        if (roll === 0) {
          const again = [...new Set(marks.map((mark) => mark.path))].filter((path) => path !== to);
          if (again.length && pick(2) === 0) {
            const other = again[pick(again.length)];
            const more = marks.filter((mark) => mark.path === other).map((mark) => ({ id: mark.id, title: mark.title, ...(mark.ctime === undefined ? {} : { ctime: mark.ctime }) }));
            if (more.length) {
              settings.editBookmarks([{ op: "move", from: other, to }]);
              for (const mark of marks) if (mark.path === other) mark.path = to;
              const extra = { kind: "move" as const, from: other, to, carried: more };
              ops.push(extra);
              lane.push(extra);
              log.push(`converge ${other} ${to} [${more.map((item) => item.id).join(",")}]`);
              expectScreen("converge");
              remember();
            }
          }
        }
      } else if (roll === 2) {
        const occupied = [...new Set(marks.map((mark) => mark.path))];
        if (!occupied.length) continue;
        const from = occupied[pick(occupied.length)];
        const away = paths.filter((path) => path !== from);
        const to = away[pick(away.length)];
        const back = marks.filter((mark) => mark.path === from).map((mark) => ({ id: mark.id, title: mark.title, ...(mark.ctime === undefined ? {} : { ctime: mark.ctime }) }));
        if (!back.length) continue;
        settings.editBookmarks([{ op: "move", from, to }]);
        for (const mark of marks) if (mark.path === from) mark.path = to;
        const left = { kind: "move" as const, from, to, carried: back };
        ops.push(left);
        lane.push(left);
        const returned = marks.filter((mark) => mark.path === to).map((mark) => ({ id: mark.id, title: mark.title, ...(mark.ctime === undefined ? {} : { ctime: mark.ctime }) }));
        settings.editBookmarks([{ op: "move", from: to, to: from }]);
        for (const mark of marks) if (mark.path === to) mark.path = from;
        const backHome = { kind: "move" as const, from: to, to: from, carried: returned };
        ops.push(backHome);
        lane.push(backHome);
        log.push(`round ${from} ${to}`);
        expectScreen("round");
        remember();
      } else if (roll === 3) {
        if (!marks.length) continue;
        const mark = addressed(marks[pick(marks.length)]);
        const ref = screenRef(mark);
        settings.editBookmarks([{ op: "drop", item: ref }]);
        const drop = {
          kind: "drop" as const,
          id: mark.id,
          title: mark.title,
          path: mark.path,
          captured: oracleListCanon(marks),
          unique: marks.filter((candidate) => oracleKind(candidate) === oracleKind(mark)).length === 1,
        };
        marks = marks.filter((candidate) => candidate.id !== mark.id);
        ops.push(drop);
        lane.push(drop);
        log.push(`drop ${mark.id}`);
        expectScreen("drop");
        remember();
      } else if (roll === 4) {
        if (!marks.length) continue;
        const mark = addressed(marks[pick(marks.length)]);
        const ref = screenRef(mark);
        const donors = marks.filter((candidate) => candidate.id !== mark.id && (candidate.ctime ?? null) !== (mark.ctime ?? null) && candidate.title !== mark.title);
        // A title edit stores the trimmed spelling. The donor keeps its own
        // spaces, so the two ids still differ by that trim.
        let title = "";
        if (donors.length && pick(4) === 0) {
          const copied = donors[pick(donors.length)]?.title ?? "";
          title = copied.trim() || copied;
        }
        if (!title) title = freshTitle();
        settings.editBookmarks([{ op: "title", item: ref, title }]);
        const titled = {
          kind: "title" as const,
          id: mark.id,
          title,
          path: mark.path,
          seen: mark.title,
          captured: oracleListCanon(marks),
          unique: marks.filter((candidate) => oracleKind(candidate) === oracleKind(mark)).length === 1,
        };
        mark.title = title;
        ops.push(titled);
        lane.push(titled);
        log.push(`title ${mark.id} ${title}`);
        expectScreen("title");
        remember();
      } else if (roll === 5) {
        await settings.flush();
        const written = oracleWrite(diskMarks, lane);
        lane = [];
        log.push("flush");
        const onDisk = oracleCanon(JSON.parse(disk.obsidian!.get("bookmarks.json")!).items);
        const expected = oracleCanon(oracleItems(written));
        if (onDisk.join(",") !== expected.join(",")) {
          throw new Error(`flush\nsteps: ${log.join("; ")}\ndisk: ${onDisk.join(" ")}\nexpected: ${expected.join(" ")}`);
        }
        settle(written);
        expectScreen("flush");
        remember();
      } else if (roll === 6 && checkpoints.length) {
        const prior = checkpoints[pick(checkpoints.length)];
        log.push(`stale ${prior.map((mark) => `${mark.id}@${mark.path}`).join(",")}`);
        await plant(prior.map((mark) => ({ ...mark })), "stale");
      } else {
        const changed = snap();
        if (!changed.length) continue;
        const pendingMoves = ops.filter((op): op is Extract<OracleOp, { kind: "move" }> => op.kind === "move" && op.carried.length > 0);
        const kind = pick(6);
        if (kind === 0 || (!pendingMoves.length && (kind === 3 || kind === 4))) {
          const mark = changed[pick(changed.length)];
          const choices = paths.filter((path) => path !== mark.path);
          mark.path = choices[pick(choices.length)];
          log.push(`changed path ${mark.id} ${mark.path}`);
        } else if (kind === 1) {
          const carriedIds = new Set(pendingMoves.flatMap((op) => op.carried.map((carried) => carried.id)));
          const carriedMarks = changed.filter((mark) => carriedIds.has(mark.id));
          const pool = carriedMarks.length ? carriedMarks : changed;
          const victim = pool[pick(pool.length)];
          const omittedCarried = carriedIds.has(victim.id);
          changed.splice(changed.indexOf(victim), 1);
          log.push(`changed omit ${victim.id}`);
          await plant(changed, "changed");
          // Omitting the carried bookmark leaves the screen matching even when the
          // rename was retired. Adopting a checkpoint that still has that bookmark
          // on the path the rename left is what shows the loss.
          if (omittedCarried) {
            const homes = checkpoints.filter((list) => list.some((mark) => mark.id === victim.id && pendingMoves.some((op) => op.carried.some((carried) => carried.id === victim.id) && op.from === mark.path)));
            if (homes.length) {
              const prior = homes[pick(homes.length)];
              log.push(`stale after omit ${victim.id}`);
              await plant(prior.map((mark) => ({ ...mark })), "stale");
            }
          }
          continue;
        } else if (kind === 2) {
          const mark = changed[pick(changed.length)];
          const donors = changed.filter((candidate) => candidate.id !== mark.id);
          let title = freshTitle();
          // The fresh title is still consumed. On every third seed the planted
          // title is only a trim of another id, chosen from the step.
          if (seed % 3 === 0 && donors.length) {
            const donor = donors[step % donors.length];
            const trimmed = donor?.title.trim() || donor?.title || title;
            const leading = (seed + step) % 2 === 0;
            title = leading ? ` ${trimmed}` : `${trimmed} `;
            if (title === donor?.title || title === mark.title) title = leading ? `${trimmed} ` : ` ${trimmed}`;
            if (title === donor?.title || title === mark.title) title = `${trimmed}  `;
          }
          mark.title = title;
          log.push(`changed title ${mark.id} ${mark.title}`);
        } else if (kind === 4) {
          const groups = pendingMoves
            .map((op) => ({
              op,
              present: op.carried
                .map((carried) => changed.find((mark) => mark.id === carried.id))
                .filter((mark): mark is OracleMark => !!mark),
            }))
            .filter((group) => group.present.length >= 2);
          if (!groups.length) {
            const mark = changed[pick(changed.length)];
            mark.title = freshTitle();
            log.push(`changed title ${mark.id} ${mark.title}`);
          } else {
            const group = groups[pick(groups.length)];
            const retitled: number[] = [];
            const omitted: number[] = [];
            group.present.forEach((mark, index) => {
              // One retitle and one omission, then either, so both happen in this snapshot.
              const omit = index === 1 || (index > 1 && pick(2) === 0);
              if (!omit) {
                mark.title = freshTitle();
                retitled.push(mark.id);
              } else omitted.push(mark.id);
            });
            for (const id of omitted) {
              const at = changed.findIndex((mark) => mark.id === id);
              if (at >= 0) changed.splice(at, 1);
            }
            log.push(`changed several retitle [${retitled.join(",")}] omit [${omitted.join(",")}]`);
            await plant(changed, "changed");
            const homes = checkpoints.filter((list) => omitted.some((id) => list.some((mark) => mark.id === id && mark.path === group.op.from)));
            if (homes.length) {
              const prior = homes[pick(homes.length)];
              log.push(`stale after several ${omitted.join(",")}`);
              await plant(prior.map((mark) => ({ ...mark })), "stale");
            }
            continue;
          }
        } else if (kind === 5) {
          // An unrelated bookmark takes a title some other identity was retitled
          // to. The creation times differ, so the name does not make them one file.
          const offers: { title: string; owner: number; ctime: number | undefined }[] = [];
          const note = (title: string, owner: OracleMark) => {
            if (title) offers.push({ title, owner: owner.id, ctime: owner.ctime });
          };
          for (const op of ops) {
            if (op.kind !== "title") continue;
            const owner = changed.find((candidate) => candidate.id === op.id && candidate.title === op.title);
            if (owner) note(op.title, owner);
          }
          for (const move of pendingMoves) {
            for (const carried of move.carried) {
              const owner = changed.find((candidate) => candidate.id === carried.id);
              if (owner && owner.title !== carried.title) note(owner.title, owner);
            }
          }
          const pairs: { host: OracleMark; title: string }[] = [];
          for (const host of changed) {
            for (const offer of offers) {
              if (offer.owner === host.id) continue;
              if ((offer.ctime ?? null) === (host.ctime ?? null)) continue;
              if (host.title === offer.title) continue;
              pairs.push({ host, title: offer.title });
            }
          }
          if (pairs.length) {
            const chosen = pairs[pick(pairs.length)];
            chosen.host.title = chosen.title;
            log.push(`changed retitle-copy ${chosen.host.id} ${chosen.title}`);
            if (pendingMoves.length && pick(2) === 0) {
              const move = pendingMoves[pick(pendingMoves.length)];
              chosen.host.path = move.from;
              log.push(`changed retitle-copy onto ${chosen.host.id} ${move.from}`);
            }
          }
        } else {
          const move = pendingMoves[pick(pendingMoves.length)];
          const unrelated = changed.filter((mark) => !move.carried.some((carried) => carried.id === mark.id));
          if (!unrelated.length) continue;
          const stranger = unrelated[pick(unrelated.length)];
          const donors = move.carried
            .map((carried) => changed.find((mark) => mark.id === carried.id))
            .filter((mark): mark is OracleMark => !!mark)
            .filter((mark) => (mark.ctime ?? null) !== (stranger.ctime ?? null));
          if (donors.length) {
            stranger.title = donors[pick(donors.length)].title;
            log.push(`changed title-cross ${stranger.id} ${stranger.title}`);
          }
          stranger.path = move.from;
          for (const carried of move.carried) {
            const mark = changed.find((candidate) => candidate.id === carried.id);
            if (mark) mark.path = move.from;
          }
          log.push(`changed onto ${stranger.id} ${move.from}`);
        }
        await plant(changed, "changed");
      }
    }
  } finally {
    settings.leaveWindows();
  }
}

test("the General page's note on the .obsidian folder reads as a sentence", async () => {
  const { OBSIDIAN_FOLDER_NOTE } = await import("./obsidian");
  expect(OBSIDIAN_FOLDER_NOTE).toContain("Settings that Obsidian also has are read from and saved to this vault's .obsidian folder");
  expect(OBSIDIAN_FOLDER_NOTE).toContain("Grove's own settings are plain JSON files in its .grove folder.");
});
