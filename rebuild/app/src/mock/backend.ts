// In-memory stand-in for the Tauri backend, used only outside Tauri.
// Implements the commands in rebuild/CONTRACT.md against sampleVault().

import type { Backlink, FileEntry, Handed, NoteProperties, Invoke, LinkIndex, Listen, SearchHit, SearchNote, SearchLine, VaultInfo } from "../api";
import { readProperties, splitFrontmatter } from "../editor/frontmatter";
import { editProperty, type PropertyEdit } from "../editor/propertyEdit";
import { linkResolver, linkSpellings, markdownURL } from "../links/internal";
import { tagsInText } from "../shell/linksTags";
import { applySave, captureDue, DEFAULT_POLICY, eligibleNote, emptyHistory, forceSnapshot, newestFirst, type NoteHistory, type RecoveryPolicy } from "../fileRecovery/model";
import { mediaBytesMatch, mediaKind } from "../media";
import { fileName, isNoteFile, noteName } from "../paths";
import { highlightsOf, parseQuery, spansOf } from "../shell/searchQuery";
import { createSearchVault } from "../shell/searchVault";
import { NO_OBSIDIAN, OBSIDIAN_FILES } from "../settings/obsidian";
import { sampleVault, syntheticVault } from "./sampleVault";

const WIKILINK = /\[\[([^\]|#\n]+?)(?:#[^\]|\n]*?)?(?:\\?\|[^\]\n]*)?\]\]/g;
/** [text](target) and ![alt](target); the target as written (without a title). */
const MDLINK = /(?<!\[)\[[^\]\n]*\]\((?:<([^>\n]*)>|((?:\\.|\((?:\\.|[^\\()\s])*\)|[^\\()\s])*))[^)\n]*\)/g;

/** Binary files written by `write_file_bytes`, so a later read returns the same bytes. */
const BYTE_MARK = "\u0000grove-bytes:";
const BYTE_MAX = 20 * 1024 * 1024;

/**
 * Packed `read_clipboard_image` body for browser tests: mime, one LF, then the
 * image. Null until a test arms it. The mock does not read the system clipboard.
 */
let mockClipboardPacked: Uint8Array | null = null;
let mockClipboardReads = 0;

/** The last image `write_clipboard_image` put on the mock clipboard. */
let mockCopiedImage: Uint8Array | null = null;

/** What the last `write_clipboard_image` copied, or null; browser tests read it. */
export function mockCopiedClipboardImage(): Uint8Array | null {
  return mockCopiedImage;
}

/**
 * What the mock's `pick_folder` answers: a path, null (cancelled), or a promise of either,
 * so a test can hold the "dialog" open. Unarmed, it fails: the browser has no folder dialog.
 */
let mockFolderPick: (() => string | null | Promise<string | null>) | null = null;
/**
 * Folders the mock treats as gone (a test renames or removes a picked folder before Enter).
 * An exact `open_vault` of one fails, as the Rust command does; a typed path is not checked.
 */
const mockGoneFolders = new Set<string>();
/** Make `path` a folder that no longer exists, for an exact `open_vault`. */
export function mockRemoveFolder(path: string): void {
  mockGoneFolders.add(path);
}
/** Each `pick_folder` call's arguments, for browser tests. */
export const mockFolderPicks: { title: string; start?: string }[] = [];

/** Arm `pick_folder`'s answer (a function called per pick), or null to disarm. Clears the call log. */
export function setMockFolderPick(answer: (() => string | null | Promise<string | null>) | null): void {
  mockFolderPick = answer;
  mockFolderPicks.length = 0;
}

let mockClipboardDelay = 0;
/** Arm the body `read_clipboard_image` returns, or null, after `delay` ms. Resets the read count. */
export function setMockClipboardImage(packed: Uint8Array | null, delay = 0): void {
  mockClipboardDelay = delay;
  mockClipboardPacked = packed ? new Uint8Array(packed) : null;
  mockClipboardReads = 0;
}

/** Files outside the vault, by absolute path: their bytes, or why they can't be read. `copied` ones are on the clipboard. */
let mockOutside: { copied: string[]; files: Record<string, string | { error: string }>; delay: number } = { copied: [], files: {}, delay: 0 };

/** What each paste or drop may still read, as the backend's grants: every file once. */
const mockGrants = new Map<number, string[]>();
let mockGrant = 0;

/** Hand files over, as a paste or a drop on the window does. */
export function mockHand(paths: string[]): Handed {
  const each = [...new Set(paths)];
  mockGrants.set(++mockGrant, [...each]);
  return { grant: mockGrant, paths: each };
}

/** Arm `clipboard_files` and `read_outside_file`, each answering after `delay` ms (S1208 TE). */
export function setMockOutside(files: Record<string, string | { error: string }>, copied: string[] = Object.keys(files), delay = 0): void {
  mockOutside = { files, copied, delay };
}

/** Arm `read_clipboard_text`: what another program copied (null: the page reads the clipboard itself), after `delay` ms (S1208 TJ). */
export function setMockSystemClipboard(copied: { text?: string; html?: string; files?: boolean } | null, delay = 0) {
  mockSystemClipboard = copied && { text: "", html: "", files: false, ...copied };
  mockSystemDelay = delay;
  releaseMockSystemClipboard();
}
let mockSystemClipboard: { text: string; html: string; files: boolean } | null = null;
let mockSystemDelay = 0;
/** Resolvers for a clipboard read the test has not released yet (S1208 TK r2). */
let mockSystemHold: (() => void)[] | null = null;

/** The next `read_clipboard_text` answers wait until `releaseMockSystemClipboard`. */
export function holdMockSystemClipboard(copied: { text?: string; html?: string; files?: boolean } | null): void {
  setMockSystemClipboard(copied, 0);
  mockSystemHold = [];
}

/** How many `read_clipboard_text` calls are waiting on `holdMockSystemClipboard`. */
export function mockSystemClipboardWaiting(): number {
  return mockSystemHold?.length ?? 0;
}

/** Let a held `read_clipboard_text` answer. A later arm answers on its own again. */
export function releaseMockSystemClipboard(): void {
  const waiting = mockSystemHold;
  mockSystemHold = null;
  waiting?.forEach((go) => go());
}

/** The opaque native action ID supplied by each paste of copied files. */
export const mockPastesAt: number[] = [];

/** How many times the open mock has answered `read_clipboard_image` since it was armed. */
export function mockClipboardImageReads(): number {
  return mockClipboardReads;
}

/** Origins registered with `allow_frame_origin`, in the form the Rust command stores (lowercase host, default port dropped). */
const mockFrameOrigins = new Set<string>();

/** PDF blob URLs registered with `allow_pdf_blob`, and how many holders each has. */
const mockPdfBlobs = new Map<string, number>();

/** The origins web embeds registered so far, in order, for browser tests. */
export function mockAllowedFrameOrigins(): string[] {
  return [...mockFrameOrigins];
}

/** `allow_frame_origin`'s check (src-tauri/src/lockdown.rs `parse_frame_origin`): origin form only, http(s). */
export function mockFrameOrigin(raw: string): string {
  const bad = () => new Error("origin must be an http(s) origin: scheme, host and an optional port");
  const m = /^(https?):\/\/([^/?#@\\\s]+)$/i.exec(raw);
  if (!m) throw bad();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw bad();
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash || url.origin === "null") throw bad();
  return url.origin;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBytes(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function isBinary(content: string) {
  return content.startsWith(BYTE_MARK);
}

/** The same refusals as the Rust path check: nothing outside the vault or in a hidden folder. */
function badPath(path: string): string | null {
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes("\0") || path.includes(":")) return "invalid path";
  const hidden = new Set([".grove", ".obsidian", ".git", ".trash", ".cinder"]);
  if (path.split("/").some((p) => !p || p === "." || p === ".." || hidden.has(p) || p.includes(".grove-tmp"))) return "invalid path";
  return null;
}

/** A mock image's bytes: SVG text as it is, "png WxH #colour" painted into a PNG. */
async function imageBytes(content: string): Promise<ArrayBuffer> {
  const png = /^png (\d+)x(\d+) (#\w+)/.exec(content);
  if (!png) return new TextEncoder().encode(content).buffer as ArrayBuffer;
  const canvas = new OffscreenCanvas(Number(png[1]), Number(png[2]));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = png[3];
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
}

export function createMockBackend(): { invoke: Invoke; listen: Listen } {
  const mine = globalThis as unknown as MockWindow;
  // A window opened from another (`window.open`, for a browser test) has the same vault, as the app's windows do.
  let vault: MockVault | undefined;
  try { vault = (mine.opener as MockWindow | null)?.__mockVault; } catch { /* another origin's window */ }
  mine.__mockVault = vault ??= { invoke: createVault().invoke, heard: [] };
  const shared = vault;
  return {
    invoke: async <T>(cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "write_note" && mine.__mockWriteDelay) await new Promise((resolve) => setTimeout(resolve, mine.__mockWriteDelay));
      const out = await shared.invoke<T>(cmd, args);
      // As the backend: the window that saved isn't told.
      if (cmd === "write_note") for (const { owner, handler } of shared.heard) if (owner !== mine) handler({ kind: "modify", paths: [args.path] });
      return out;
    },
    // Nothing changes behind the front end's back but another window's saves.
    listen: async (event, handler) => {
      const entry = { owner: mine, handler };
      if (event === "vault-changed") shared.heard.push(entry);
      return () => { shared.heard = shared.heard.filter((other) => other !== entry); };
    },
  };
}

interface MockVault { invoke: Invoke; heard: { owner: Window; handler: (payload: unknown) => void }[] }
/** `__mockWriteDelay`: how long a save of this window takes to reach the disk, in ms. */
type MockWindow = Window & { __mockVault?: MockVault; __mockWriteDelay?: number };

function createVault(): { invoke: Invoke } {
  const files = new Map<string, { content: string; mtime: number; ctime: number; ino: number }>();
  /** Bumped on every change to `files`, so the link index is walked once per state of the vault. */
  let revision = 0;
  let inode = 0;
  const put = (path: string, content: string) => {
    revision++;
    inode += 1;
    files.set(path, { content, mtime: Date.now(), ctime: files.get(path)?.ctime ?? Date.now(), ino: inode });
  };
  const diskVersion = (path: string) => {
    const file = files.get(path);
    if (!file) return null;
    return { mtime_ms: file.mtime, size: file.content.length, dev: 1, ino: file.ino };
  };
  // `?synthetic=1000` on the dev page adds a generated 1,000-note vault (for measuring the graph).
  const synthetic = Number(new URLSearchParams(location.search).get("synthetic")) || 0;
  const vaultFiles = { ...sampleVault(), ...(synthetic > 0 ? syntheticVault(Math.min(synthetic, 20000)) : {}) };
  // The switcher remembers the chosen vault here so a reload (same tab) opens
  // it. The sample vault is the default. A different path starts empty: this
  // mock does not create a folder on disk.
  const SAMPLE_PATH = "/mock/Sample Vault";
  const OPEN_KEY = "grove.mock.openVault";
  const CREATED_KEY = "grove.mock.createdVaults";
  const folderName = (path: string) => path.split(/[/\\]/).filter(Boolean).pop() || path;
  const readSaved = (): VaultInfo | null => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? "null") as { path?: unknown; name?: unknown } | null;
      if (!saved || typeof saved.path !== "string" || !saved.path.trim()) return null;
      // Kept exactly as open_vault stored it (a folder name may end in a space).
      const path = saved.path;
      const name = typeof saved.name === "string" && saved.name.trim() ? saved.name : folderName(path);
      return { path, name };
    } catch {
      return null;
    }
  };
  const saved = readSaved();
  const vault: VaultInfo = saved ?? { path: SAMPLE_PATH, name: "Sample Vault" };
  const sameVault = (asked: unknown) => {
    if (typeof asked !== "string" || asked !== vault.path) throw new Error("file recovery is for a different vault");
  };
  if (vault.path === SAMPLE_PATH) {
    // `?nowelcome`: the sample vault without Welcome.md (a vault's first open with nothing to show).
    const welcome = !new URLSearchParams(location.search).has("nowelcome");
    for (const [path, content] of Object.entries(vaultFiles)) if (welcome || path !== "Welcome.md") put(path, content);
    // Opt-in files for the startup-chunk restore check. A normal load stays the sample vault.
    if (new URLSearchParams(location.search).has("l2fixtures")) {
      put("L2.canvas", "{\"nodes\":[],\"edges\":[]}\n");
      put("L2.base", "views:\n  - type: table\n    name: View\n");
      put("L2.excalidraw", "{\"type\":\"excalidraw\",\"version\":2,\"source\":\"grove\",\"elements\":[],\"appState\":{\"gridSize\":null,\"viewBackgroundColor\":\"#ffffff\"},\"files\":{}}\n");
      put("L2 embed.md", "Before the base.\n\n```base\nviews:\n  - type: table\n    name: View\n```\n");
      put("L2 tilde.md", "Before the tilde.\n\n~~~base\nviews:\n  - type: table\n    name: View\n~~~\n");
    }
  }
  // Folders made with create_folder that hold no files yet.
  const emptyDirs = new Set<string>();
  const persistVault = (path: string, exact = false): VaultInfo => {
    const trimmed = exact ? path : path.trim();
    if (!trimmed) throw new Error("empty path");
    const info = trimmed === SAMPLE_PATH ? { path: SAMPLE_PATH, name: "Sample Vault" } : { path: trimmed, name: folderName(trimmed) };
    vault.path = info.path;
    vault.name = info.name;
    try {
      sessionStorage.setItem(OPEN_KEY, JSON.stringify(info));
    } catch {
      // the next load keeps the previous vault
    }
    return { path: info.path, name: info.name };
  };
  const createdVaults = (): string[] => {
    try {
      const raw = JSON.parse(sessionStorage.getItem(CREATED_KEY) ?? "[]") as unknown;
      return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
    } catch {
      return [];
    }
  };
  // The vault's .grove settings files. Kept in the browser's localStorage so
  // settings survive a reload of the dev page, as they survive a restart in
  // Tauri (where they are files in the vault).
  const CONFIG_KEY = "grove.mock.config:";
  const CONFIG_NAME = /^[a-z0-9-]{1,64}\.json$/;
  // The vault's .obsidian files, as "obsidian/<name>" (fsutil::config_file): under this key
  // plus the file name. The folder exists when any key starts with it ("grove.mock.obsidian:"
  // alone is an empty folder). Only the allowlisted files are reachable, and a write never
  // makes the folder.
  const OBSIDIAN_KEY = "grove.mock.obsidian:";
  // Each .obsidian file's version (config_io.rs keeps it in memory; here, beside the file).
  const MOCK_VERSION = "grove.mock.obsidianVersion:";
  const configName = (name: string) => {
    if (name.startsWith("obsidian/")) {
      const file = name.slice("obsidian/".length);
      if (!(OBSIDIAN_FILES as readonly string[]).includes(file)) throw new Error(`invalid config name: ${name}`);
      if (!Object.keys(localStorage).some((key) => key.startsWith(OBSIDIAN_KEY))) throw new Error(NO_OBSIDIAN);
      return OBSIDIAN_KEY + file;
    }
    if (!CONFIG_NAME.test(name)) throw new Error(`invalid config name: ${name}`);
    return CONFIG_KEY + name;
  };
  // Cinder's settings file, read only (read_foreign_config). A test puts it in
  // localStorage under this key plus "cinder/settings.json" before loading the
  // page; the mock never writes it.
  const FOREIGN_KEY = "grove.mock.foreign:";
  const FOREIGN = new Set(["cinder/settings.json"]);
  const CONFIG_MAX = 1 << 20;
  // In-memory File recovery, so `npm run dev` can browse snapshots. Same rules
  // as the Rust store. Nothing is written into the vault. Delete keeps them.
  const snaps = new Map<string, NoteHistory>();
  const mockPolicy = (): RecoveryPolicy => {
    const policy = { ...DEFAULT_POLICY };
    try {
      // As history::policy_from_vault: Obsidian's core-plugins.json (either form) in an Obsidian vault.
      const obsidian = Object.keys(localStorage).some((key) => key.startsWith(OBSIDIAN_KEY));
      const plugins = JSON.parse(localStorage.getItem(obsidian ? OBSIDIAN_KEY + "core-plugins.json" : configName("core-plugins.json")) ?? "null") as unknown;
      if (Array.isArray(plugins)) policy.enabled = plugins.includes("file-recovery");
      else if (plugins && (plugins as { "file-recovery"?: unknown })["file-recovery"] === false) policy.enabled = false;
      const raw = JSON.parse(localStorage.getItem(configName("file-recovery.json")) ?? "null") as { interval?: unknown; retention?: unknown } | null;
      if (raw && Number.isInteger(raw.interval) && (raw.interval as number) >= 1 && (raw.interval as number) <= 60) policy.intervalMs = (raw.interval as number) * 60 * 1000;
      if (raw && Number.isInteger(raw.retention) && (raw.retention as number) >= 1 && (raw.retention as number) <= 365) {
        policy.retentionMs = (raw.retention as number) * 24 * 60 * 60 * 1000;
      }
    } catch {
      // missing storage, or a bad file: the defaults
    }
    return policy;
  };
  const remember = (path: string, previous: string | null, next: string) => {
    if (!eligibleNote(path)) return;
    const nextHistory = applySave(snaps.get(path) ?? emptyHistory(), previous, next, Date.now(), mockPolicy());
    if (nextHistory.snaps.length || nextHistory.pending) snaps.set(path, nextHistory);
    else snaps.delete(path);
  };
  const renameHistories = (from: string, to: string) => {
    if (!from || from === to) return;
    for (const path of [...snaps.keys()]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      const next = to + path.slice(from.length);
      const src = snaps.get(path);
      if (!src) continue;
      snaps.delete(path);
      const dest = snaps.get(next);
      if (!dest) {
        snaps.set(next, src);
        continue;
      }
      const ids = new Set(dest.snaps.map((snap) => snap.id));
      for (const snap of src.snaps) if (!ids.has(snap.id)) dest.snaps.push(snap);
      dest.snaps.sort((a, b) => a.id - b.id);
      if (!dest.pending && src.pending) dest.pending = src.pending;
      if (dest.clock === null) dest.clock = src.clock;
    }
  };


  function entry(path: string): FileEntry {
    const f = files.get(path)!;
    const binary = isBinary(f.content) ? base64ToBytes(f.content.slice(BYTE_MARK.length)) : null;
    return { path, name: noteName(path), is_dir: false, mtime_ms: f.mtime, ctime_ms: f.ctime, size: binary ? binary.byteLength : f.content.length };
  }

  function need(path: string) {
    const f = files.get(path);
    if (!f) throw new Error(`No such file: ${path}`);
    return f;
  }

  // A folder that loses its last file stays listed. On disk the directory remains.
  function keepEmptyParents(path: string) {
    let parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    while (parent) {
      const prefix = `${parent}/`;
      const still = [...files.keys()].some((p) => p.startsWith(prefix)) || [...emptyDirs].some((d) => d === parent || d.startsWith(prefix));
      if (!still) emptyDirs.add(parent);
      const slash = parent.lastIndexOf("/");
      parent = slash < 0 ? "" : parent.slice(0, slash);
    }
  }

  function listFiles(): FileEntry[] {
    const dirs = new Set<string>(emptyDirs);
    for (const path of [...files.keys(), ...emptyDirs]) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
    }
    const out: FileEntry[] = [...dirs].map((path) => ({
      path,
      name: fileName(path),
      is_dir: true,
      mtime_ms: 0,
      ctime_ms: 0,
      size: 0,
    }));
    for (const path of files.keys()) out.push(entry(path));
    return out;
  }

  // Line hits are taken round-robin across files so one long note cannot fill `limit`
  // and hide matches in the rest of the vault (unlinked mentions depend on this).
  function search(query: string, limit: number): SearchHit[] {
    const q = query.toLowerCase();
    if (!q || limit <= 0) return [];
    const buckets: SearchHit[][] = [];
    for (const [path, f] of files) {
      if (isBinary(f.content) || (/\.md$/i.test(path) && !isNoteFile(path))) continue;
      const bucket: SearchHit[] = [];
      const lines = f.content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) bucket.push({ path, line: i + 1, text: lines[i] });
      }
      if (bucket.length) buckets.push(bucket);
    }
    const hits: SearchHit[] = [];
    for (let round = 0; hits.length < limit; round++) {
      let added = false;
      for (const bucket of buckets) {
        if (round < bucket.length) {
          hits.push(bucket[round]);
          added = true;
          if (hits.length >= limit) break;
        }
      }
      if (!added) break;
    }
    return hits;
  }

  const matchVault = createSearchVault();
  // Rust indexes note bodies only up to 8 MB; attachments have names but no facts.
  const searchFiles = () => Object.fromEntries([...files].map(([path, file]) => {
    let text = isNoteFile(path) && !isBinary(file.content) ? file.content : "";
    if (text.length * 3 > 8 * 1024 * 1024 && new TextEncoder().encode(text).length > 8 * 1024 * 1024) text = "";
    return [path, text];
  }));
  const pathOrder = (a: string, b: string) => {
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      const x = a.codePointAt(i)!, y = b.codePointAt(j)!;
      if (x !== y) return x - y;
      i += x > 0xffff ? 2 : 1; j += y > 0xffff ? 2 : 1;
    }
    return a.length - b.length;
  };
  const searchNotes = (query: string, matchCase: boolean): SearchNote[] => {
    const matches = matchVault(searchFiles(), query, matchCase);
    return Object.keys(matches ?? {}).filter(path => isNoteFile(path)).sort(pathOrder)
      .map(path => ({ path, count: (matches![path] as { count: number }).count }));
  };
  const searchLines = (query: string, matchCase: boolean, paths: string[], limit: number): Record<string, SearchLine[]> => {
    if (limit <= 0) return {};
    const source = searchFiles();
    const matches = matchVault(source, query, matchCase, paths.filter(path => isNoteFile(path)));
    const out: Record<string, SearchLine[]> = {};
    for (const path of Object.keys(matches ?? {}).sort(pathOrder)) {
      const text = source[path].replace(/^\uFEFF/, "");
      const lines = text.split("\n");
      const shown = (matches![path] as { lines: number[] }).lines.slice(0, limit).map(line => ({
        line, text: line < lines.length && lines[line - 1].endsWith("\r") ? lines[line - 1].slice(0, -1) : lines[line - 1],
      }));
      if (shown.length) out[path] = shown;
    }
    return out;
  };

  // Links resolve as the front end resolves them (links/internal.ts), which is how the backend does.
  // One walk per revision serves link_index, backlinks and link_sources.
  let walked: { revision: number; links: LinkIndex; backlinks: Record<string, Backlink[]> } | null = null;
  function linkData(): { links: LinkIndex; backlinks: Record<string, Backlink[]> } {
    if (walked?.revision !== revision) walked = { revision, ...walkLinks() };
    return walked;
  }
  // `link_changes`: a delta from a version this mock served, when every map kept
  // its keys in the same order (only lists changed), so the page's patch equals
  // the full reply exactly. Its maps are in file order, not the backend's path
  // order, so any added or removed key gets the whole index instead.
  const served = new Map<number, LinkIndex>();
  function linkChanges(id: number | null, version: number | null) {
    const now = linkData().links;
    const before = id === 0 && version !== null ? served.get(version) : undefined;
    served.set(revision, now);
    for (const old of served.keys()) if (served.size > 8 && old !== revision) served.delete(old);
    const fields = ["outgoing", "markdown", "unresolved"] as const;
    const sameKeys = before && fields.every((f) => {
      const a = Object.keys(before[f] ?? {}), b = Object.keys(now[f] ?? {});
      return a.length === b.length && a.every((key, i) => key === b[i]);
    });
    if (!before || !sameKeys) return { id: 0, version: revision, since: null, full: structuredClone(now), changed: {} };
    const changed: Record<string, { outgoing?: string[]; markdown?: string[]; unresolved?: string[] }> = {};
    for (const f of fields) for (const path of Object.keys(now[f] ?? {})) {
      if (JSON.stringify(before[f]![path]) === JSON.stringify(now[f]![path])) continue;
      const entry: (typeof changed)[string] = {};
      for (const g of fields) if (now[g]?.[path]?.length) entry[g] = structuredClone(now[g]![path]);
      changed[path] = entry;
    }
    return { id: 0, version: revision, since: version, full: null, changed };
  }
  // Each file's links, kept while its text and the vault's file list are unchanged:
  // the walk after an edit reads only the edited file again.
  type FileLinks = { content: string; out: string[]; md: string[]; missing: string[]; hits: [string, Backlink][] };
  let perFile = { list: "", links: new Map<string, FileLinks>() };
  function walkLinks(): { links: LinkIndex; backlinks: Record<string, Backlink[]> } {
    const list = [...files.keys()].join("\n"), sameList = perFile.list === list;
    const notes = [...files.keys()].filter((path) => isNoteFile(path) || !/\.md$/i.test(path)).map((path) => ({ name: noteName(path), path }));
    const resolve = linkResolver(notes);
    const outgoing: Record<string, string[]> = {};
    const backlinks: Record<string, Backlink[]> = {};
    const markdown: Record<string, string[]> = {};
    const unresolved: Record<string, string[]> = {};
    const kept = new Map<string, FileLinks>();
    for (const [path, f] of files) {
      if (isBinary(f.content) || (/\.md$/i.test(path) && !isNoteFile(path))) continue;
      const before = perFile.links.get(path);
      const links = sameList && before?.content === f.content ? before : fileLinks(path, f.content, resolve);
      kept.set(path, links);
      if (links.out.length) outgoing[path] = links.out;
      if (links.md.length) markdown[path] = links.md;
      if (links.missing.length) unresolved[path] = links.missing;
      for (const [target, hit] of links.hits) (backlinks[target] ??= []).push(hit);
    }
    perFile = { list, links: kept };
    return { links: { outgoing, markdown, unresolved }, backlinks };
  }
  function fileLinks(path: string, content: string, resolve: (target: string, from: string) => string | null): FileLinks {
    const hits: [string, Backlink][] = [];
    const out = new Set<string>();
    const md = new Set<string>();
    const missing = new Map<string, string>();
    const unknown = (name: string) => missing.has(name.toLowerCase()) || missing.set(name.toLowerCase(), name);
    let fence: { marker: string; len: number } | null = null;
    content.split("\n").forEach((text, i) => {
      const fm = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
      if (fence) {
        if (fm && fm[1][0] === fence.marker && fm[1].length >= fence.len && !fm[2].trim()) fence = null;
        return;
      }
      if (fm && !(fm[1][0] === "`" && fm[2].includes("`"))) {
        fence = { marker: fm[1][0], len: fm[1].length };
        return;
      }
      let scan = text;
      if (text.includes("`")) {
        const parts = text.split(/(`+)/);
        for (let j = 1; j < parts.length; j += 2) {
          const close = parts.indexOf(parts[j], j + 2);
          if (close > 0) {
            parts.fill(" ", j, close + 1);
            j = close;
          }
        }
        scan = parts.join("");
      }
      for (const m of scan.matchAll(WIKILINK)) {
        const name = m[1].trim();
        const target = resolve(name, path);
        if (!target) {
          unknown(name);
          continue;
        }
        out.add(target);
        hits.push([target, { from: path, line: i + 1, text }]);
      }
      for (const m of scan.matchAll(MDLINK)) {
        const raw = (m[1] ?? m[2] ?? "").split("#")[0].trim();
        if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
        const hit = resolve(raw, path);
        if (hit) {
          md.add(hit);
          hits.push([hit, { from: path, line: i + 1, text }]);
        }
        else {
          let name = markdownURL(raw).replace(/^\.\//, "");
          if (isNoteFile(name)) name = name.slice(0, -3);
          unknown(name);
        }
      }
    });
    return { content, out: [...out], md: [...md], missing: [...missing.values()], hits };
  }

  /** Notes that might link to `paths`. Same rules as Rust `link_sources`. */
  function linkSources(paths: string[]): string[] {
    if (!paths.length) return [];
    const sources = new Set<string>();
    const { backlinks } = linkData();
    for (const path of paths) for (const hit of backlinks[path] ?? []) sources.add(hit.from);
    const needles = [...new Set(paths.filter((path) => isNoteFile(path)).flatMap((path) => linkSpellings(noteName(path)).map((s) => s.toLowerCase())))];
    if (needles.length) {
      for (const [path, f] of files) {
        if (sources.has(path) || !isNoteFile(path) || isBinary(f.content)) continue;
        const lower = f.content.toLowerCase();
        if (needles.some((needle) => lower.includes(needle))) sources.add(path);
      }
    }
    return [...sources].filter((path) => isNoteFile(path)).sort();
  }

  const commands: Record<string, (a: any) => unknown> = {
    // As the Rust command: a typed path is trimmed; an exact one is that folder or an error.
    open_vault: ({ path, exact }) => {
      const asked = String(path ?? "");
      if (exact === true && mockGoneFolders.has(asked)) throw new Error(`not a folder: ${asked}`);
      return persistVault(asked, exact === true);
    },
    pick_folder: ({ title, start }) => {
      mockFolderPicks.push(start ? { title: String(title), start: String(start) } : { title: String(title) });
      if (!mockFolderPick) throw new Error("no folder dialog in the browser mock");
      return Promise.resolve(mockFolderPick());
    },
    // A new folder name only. The parent and "already exists" checks that
    // touch the disk live in the Rust command; here a path is refused when it
    // is empty, the sample vault, the vault already open, or one this tab
    // already created. The file list changes on the next load, not this one.
    create_vault: ({ path }) => {
      const trimmed = String(path ?? "").trim();
      if (!trimmed) throw new Error("empty path");
      if (trimmed === SAMPLE_PATH || trimmed === vault.path || createdVaults().includes(trimmed)) {
        throw new Error(`already exists: ${trimmed}`);
      }
      const info = persistVault(trimmed);
      try {
        sessionStorage.setItem(CREATED_KEY, JSON.stringify([...createdVaults(), trimmed]));
      } catch {
        // not remembered
      }
      return info;
    },
    last_vault: () => ({ path: vault.path, name: vault.name }),
    // A big vault's listing takes a while; what it answers is the vault as it was asked. A test sets
    // the wait in sessionStorage, so it is there while the page starts (S1208 TE).
    list_files: () => {
      const wait = typeof sessionStorage === "undefined" ? 0 : Number(sessionStorage.getItem("grove-mock-list-wait") ?? 0);
      const listed = listFiles();
      return wait ? new Promise((resolve) => setTimeout(() => resolve(listed), wait)) : listed;
    },
    read_note: ({ path, vault }) => {
      if (vault !== undefined) sameVault(vault);
      return need(path).content;
    },
    write_clipboard_image: ({ bytes }) => {
      const raw = Uint8Array.from(bytes as number[]);
      if (![137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => raw[i] === b)) throw new Error("not a PNG image");
      mockCopiedImage = raw;
    },
    allow_frame_origin: ({ origin }) => {
      mockFrameOrigins.add(mockFrameOrigin(String(origin ?? "")));
      return null;
    },
    allow_pdf_blob: ({ url }) => {
      const raw = String(url ?? "");
      let parsed: URL;
      try {
        parsed = new URL(raw);
      } catch {
        throw new Error("pdf resource must be a blob: URL");
      }
      if (parsed.protocol !== "blob:") throw new Error("pdf resource must be a blob: URL");
      mockPdfBlobs.set(parsed.href, (mockPdfBlobs.get(parsed.href) ?? 0) + 1);
      return null;
    },
    release_pdf_blob: ({ url }) => {
      let href = String(url ?? "");
      try {
        href = new URL(href).href;
      } catch {
        // An unknown URL is ignored, as in the Rust command.
      }
      const count = mockPdfBlobs.get(href);
      if (count === undefined) return null;
      if (count <= 1) mockPdfBlobs.delete(href);
      else mockPdfBlobs.set(href, count - 1);
      return null;
    },
    read_clipboard_text: () => {
      const copied = mockSystemClipboard;
      if (mockSystemHold) return new Promise((resolve) => { mockSystemHold!.push(() => resolve(copied)); });
      return new Promise((resolve) => setTimeout(() => resolve(copied), mockSystemDelay));
    },
    clipboard_files: ({ at }) => mockPastesAt.push(Number(at)) && new Promise((resolve) => setTimeout(resolve, mockOutside.delay)).then(() => mockHand(mockOutside.copied)),
    read_outside_file: async ({ grant, path }) => {
      const left = mockGrants.get(Number(grant)) ?? [];
      const at = left.indexOf(String(path));
      if (at >= 0) left.splice(at, 1);
      await new Promise((resolve) => setTimeout(resolve, mockOutside.delay));
      const file = at < 0 ? undefined : mockOutside.files[String(path)];
      if (file === undefined) throw new Error("it was not pasted or dropped here");
      if (typeof file !== "string") throw new Error(file.error);
      return new TextEncoder().encode(file).buffer;
    },
    read_clipboard_image: () => {
      mockClipboardReads += 1;
      const image = mockClipboardPacked && new Uint8Array(mockClipboardPacked).buffer;
      return mockClipboardDelay ? new Promise((resolve) => setTimeout(() => resolve(image), mockClipboardDelay)) : image;
    },
    read_file_bytes: ({ path }) => {
      const p = String(path ?? "");
      if (p.split("/").includes("..")) throw new Error(`not an image: ${p}`);
      const image = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(p);
      const kind = mediaKind(p);
      if (!image && !kind) throw new Error(`not an image: ${p}`);
      const content = need(p).content;
      const binary = isBinary(content) ? new Uint8Array(base64ToBytes(content.slice(BYTE_MARK.length))) : null;
      if (kind) {
        const bytes = binary ?? new TextEncoder().encode(content);
        if (bytes.byteLength > BYTE_MAX) throw new Error(`too large to show: ${p}`);
        if (!mediaBytesMatch(p, bytes)) throw new Error(`not a media file: ${p}`);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      }
      if (binary && binary.byteLength > BYTE_MAX) throw new Error(`too large to show: ${p}`);
      return binary ? binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength) : imageBytes(content);
    },
    write_file_bytes: ({ path, bytes, replace }) => {
      const why = badPath(String(path ?? ""));
      if (why) throw new Error(`${why}: ${path}`);
      const dir = !files.has(path) && listFiles().some((e) => e.path === path);
      if (dir || (files.has(path) && !replace)) throw new Error(`already exists: ${path}`);
      const raw = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes as number[]);
      if (raw.length > BYTE_MAX) throw new Error(`too large to save: ${path}`);
      put(path, BYTE_MARK + bytesToBase64(raw));
      for (const dir of [...emptyDirs]) if (path.startsWith(dir + "/")) emptyDirs.delete(dir);
      return entry(path);
    },
    write_note: ({ path, content, expected, vault, base }) => {
      if (vault !== undefined) sameVault(vault);
      const prev = files.has(path) ? files.get(path)! : null;
      // An editor save replaces only the text it last read or wrote (S1208 RA), compared in editor form.
      const editorForm = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
      if (base !== undefined && !expected && prev && editorForm(prev.content) !== editorForm(String(base))) {
        throw new Error(`note-changed-since-read\n${editorForm(prev.content)}`);
      }
      if (expected) {
        const version = diskVersion(String(path));
        const asked = expected as { mtime_ms?: number; size?: number; dev?: number; ino?: number };
        const matches = !!version
          && asked.mtime_ms === version.mtime_ms
          && asked.size === version.size
          && asked.dev === version.dev
          && asked.ino === version.ino;
        if (!matches) {
          if (prev && prev.content.length <= DEFAULT_POLICY.maxNoteBytes && version) {
            snaps.set(String(path), forceSnapshot(snaps.get(String(path)) ?? emptyHistory(), prev.content, Date.now(), mockPolicy()));
            const payload = JSON.stringify({ version, text: prev.content });
            throw new Error(`note-changed-on-disk\n${payload}`);
          }
          throw new Error("note-changed-on-disk: couldn't preserve the file on disk");
        }
      }
      const previous = prev ? prev.content : null;
      put(path, content);
      remember(String(path), previous, String(content));
    },
    create_note: ({ path, content, vault }) => {
      if (vault !== undefined) sameVault(vault);
      const why = badPath(String(path ?? ""));
      if (why) throw new Error(`${why}: ${path}`);
      if (files.has(path)) throw new Error(`Already exists: ${path}`);
      put(path, content);
      remember(String(path), null, String(content));
      for (const dir of [...emptyDirs]) if (path.startsWith(dir + "/")) emptyDirs.delete(dir);
      return entry(path);
    },
    create_folder: ({ path }) => {
      if (files.has(path) || listFiles().some((e) => e.path === path)) throw new Error(`Already exists: ${path}`);
      emptyDirs.add(path);
      return { path, name: noteName(path), is_dir: true, mtime_ms: Date.now(), ctime_ms: 0, size: 0 };
    },
    rename_path: ({ from, to }) => {
      if (listFiles().some((e) => e.path === to)) throw new Error(`Already exists: ${to}`);
      const under = (p: string) => p === from || p.startsWith(from + "/");
      for (const [path, f] of [...files]) {
        if (under(path)) {
          files.delete(path);
          files.set(to + path.slice(from.length), f);
          revision++;
        }
      }
      for (const dir of [...emptyDirs]) {
        if (under(dir)) {
          emptyDirs.delete(dir);
          emptyDirs.add(to + dir.slice(from.length));
        }
      }
      keepEmptyParents(from);
      renameHistories(String(from), String(to));
    },
    // `permanent` makes no difference here: the mock has no .trash.
    // Snapshots stay, including after a delete, so the note can be restored.
    delete_path: ({ path }) => {
      const under = (p: string) => p === path || p.startsWith(path + "/");
      for (const p of [...files.keys()]) if (under(p) && files.delete(p)) revision++;
      for (const d of [...emptyDirs]) if (under(d)) emptyDirs.delete(d);
      keepEmptyParents(path);
    },
    search: ({ query, limit }) => search(query, limit),
    search_notes: ({ query, matchCase }) => searchNotes(query, matchCase), // `request` orders overlapping scans; this mock runs one call at a time.
    search_lines: ({ query, matchCase, paths, limit }) => searchLines(query, matchCase, paths, limit),
    search_match: ({ queries }) => {
      const source = searchFiles();
      return queries.map((query: string) => Object.keys(matchVault(source, query) ?? {}).sort(pathOrder));
    },
    // Word spans only. A regular expression is highlighted by the Rust command, not here.
    search_embedded: ({ query }) => {
      const source = searchFiles();
      const text = String(query);
      const matches = matchVault(source, text) ?? {};
      const paths = Object.keys(matches)
        .sort((a, b) => noteName(a).localeCompare(noteName(b)) || a.localeCompare(b))
        .slice(0, 50);
      const words = highlightsOf(parseQuery(text, false));
      return paths.map((path) => {
        const shown = searchLines(text, false, [path], 5)[path] ?? [];
        const lines = shown.map((line) => {
          const clipped = Array.from(line.text).slice(0, 240).join("");
          const spans = spansOf(clipped, words, false).filter((span) => span.from < span.to).slice(0, 16);
          return { line: line.line, text: clipped, spans };
        });
        return { path, lines };
      });
    },
    // Copies, as IPC hands the page a fresh reply: the walk is kept for the next call.
    link_index: () => structuredClone(linkData().links),
    // Always the whole index: the mock keeps no history. Its maps are in file
    // order, not path order, so patching them would not match its full reply.
    link_changes: ({ id, version }) => {
      // The time the Rust command would spend, for scripts/bench-link-refresh.mjs.
      const started = performance.now();
      const reply = linkChanges(id, version);
      (globalThis as { __mockLinkMs?: number[] }).__mockLinkMs?.push(performance.now() - started);
      return reply;
    },
    backlinks: ({ paths }) => {
      const all = paths.length ? linkData().backlinks : {};
      return structuredClone(Object.fromEntries([...new Set(paths as string[])].filter((path) => all[path]).map((path) => [path, all[path]])));
    },
    link_sources: ({ paths }) => linkSources(paths),
    set_property: ({ path, edit, dryRun }) => {
      const target = path as string;
      const bad = badPath(target), file = files.get(target);
      if (bad) return { status: "refused", reason: bad };
      if (!isNoteFile(target)) return { status: "refused", reason: "Not a note" };
      if (!file) return { status: "refused", reason: "Note not found" };
      if (isBinary(file.content)) return { status: "refused", reason: "Note is not UTF-8" };
      const { change, ...result } = editProperty(file.content, edit as PropertyEdit);
      if (result.status === "done" && change && !dryRun) put(target, file.content.slice(0, change.from) + change.insert + file.content.slice(change.to));
      return result.status === "done" || result.status === "unchanged" ? { ...result, mtime_ms: files.get(target)!.mtime } : result;
    },
    properties: ({ paths }) => {
      const out: Record<string, NoteProperties> = {};
      for (const path of (paths as string[] | null) ?? [...files.keys()]) {
        if (!isNoteFile(path)) continue;
        const split = splitFrontmatter(files.get(path)?.content ?? "");
        const props = split && readProperties(split.lines);
        if (props) out[path] = { props, lines: split!.lines };
      }
      return out;
    },
    frontmatter: ({ paths }) => {
      const out: Record<string, string> = {};
      for (const path of (paths as string[] | null) ?? [...files.keys()]) {
        const lines = isNoteFile(path) ? files.get(path)?.content.split("\n") : undefined;
        if (!lines) continue;
        const block = splitFrontmatter(lines);
        if (block) out[path] = lines.slice(0, block.close + 1).join("\n");
      }
      return out;
    },
    tags: ({ paths }) => {
      const out: Record<string, string[]> = {};
      for (const path of (paths as string[] | null) ?? [...files.keys()]) {
        const content = isNoteFile(path) ? files.get(path)?.content : undefined;
        const tags = content ? tagsInText(content) : [];
        if (tags.length) out[path] = tags;
      }
      return out;
    },
    read_config: ({ name, versioned }) => {
      const key = configName(name);
      if (versioned) {
        if (!String(name).startsWith("obsidian/")) throw new Error(`not an Obsidian settings file: ${name}`);
        const text = localStorage.getItem(key);
        return { text, version: Number(localStorage.getItem(MOCK_VERSION + name) ?? 0), kept: [] };
      }
      try {
        const text = localStorage.getItem(key);
        if (text !== null && new TextEncoder().encode(text).length > CONFIG_MAX) throw new Error(`not a settings file: ${name}`);
        return text;
      } catch (err) {
        if (String(name).startsWith("obsidian/")) throw err;
        return null;
      }
    },
    read_foreign_config: ({ source, name }) => {
      const id = `${source}/${name}`;
      if (!FOREIGN.has(id)) throw new Error(`invalid foreign config: ${id}`);
      // A storage error is a failed read, not a missing file: the import must not treat it as empty.
      const text = localStorage.getItem(FOREIGN_KEY + id);
      if (text !== null && new TextEncoder().encode(text).length > CONFIG_MAX) throw new Error(`not a settings file: ${id}`);
      return text;
    },
    list_snapshots: ({ vault: asked, noteOffset, noteLimit, path, revisionOffset, revisionLimit } = {}) => {
      sameVault(asked);
      const policy = mockPolicy();
      const now = Date.now();
      for (const key of [...snaps.keys()]) {
        const next = captureDue(snaps.get(key) ?? emptyHistory(), now, policy);
        if (next.snaps.length || next.pending) snaps.set(key, next);
        else snaps.delete(key);
      }
      const notes = [...snaps.keys()]
        .filter((key) => (snaps.get(key)?.snaps.length ?? 0) > 0)
        .sort()
        .map((key) => ({ path: key, count: snaps.get(key)?.snaps.length ?? 0 }));
      const start = Number(noteOffset) || 0;
      const limit = Math.min(100, Math.max(1, Number(noteLimit) || 40));
      const revStart = Number(revisionOffset) || 0;
      const revLimit = Math.min(100, Math.max(1, Number(revisionLimit) || 30));
      const all = path ? newestFirst(snaps.get(String(path))?.snaps ?? []) : [];
      return {
        notes: notes.slice(start, start + limit),
        note_offset: start,
        note_total: notes.length,
        revisions: all.slice(revStart, revStart + revLimit).map(({ id, size }) => ({ id, size })),
        revision_offset: revStart,
        revision_total: all.length,
      };
    },
    read_note_preview: ({ vault: asked, path, maxBytes }) => {
      sameVault(asked);
      const max = Math.min(200_000, Number(maxBytes) || 0);
      const file = files.get(String(path));
      if (!file) return { text: "", too_big: false, missing: true };
      if (file.content.length > max) return { text: "", too_big: true, missing: false };
      return { text: file.content, too_big: false, missing: false };
    },
    read_snapshot: ({ vault: asked, path, id }) => {
      sameVault(asked);
      const snap = (snaps.get(String(path))?.snaps ?? []).find((item) => item.id === Number(id));
      if (!snap) throw new Error(`no such snapshot: ${path} ${id}`);
      if (snap.size > DEFAULT_POLICY.maxNoteBytes) throw new Error("snapshot is too large");
      return snap.text;
    },
    preserve_snapshot: ({ vault: asked, path, text }) => {
      sameVault(asked);
      const key = String(path);
      snaps.set(key, forceSnapshot(snaps.get(key) ?? emptyHistory(), String(text), Date.now(), mockPolicy()));
    },
    clear_file_recovery: ({ vault: asked }) => {
      sameVault(asked);
      snaps.clear();
    },
    note_version: ({ vault: asked, path }) => {
      sameVault(asked);
      const version = diskVersion(String(path));
      if (!version) return null;
      return { version, text: files.get(String(path))?.content ?? null };
    },
    write_config: ({ name, content, base }) => {
      const key = configName(name);
      JSON.parse(content); // must be JSON, as in the backend
      if (String(name).startsWith("obsidian/")) {
        // As config_io::write_at and confirm: only onto the text it was merged onto, at that version.
        const given = base as { text?: string | null; version?: number; confirm?: boolean } | null | undefined;
        const was = given?.text;
        if (was === undefined) throw new Error(`refused: a write to ${name} must name the text it replaces`);
        const version = Number(localStorage.getItem(MOCK_VERSION + name) ?? 0);
        if (given?.version !== undefined && given.version !== version) throw new Error("config-changed-on-disk");
        if (localStorage.getItem(key) !== was) throw new Error("config-changed-on-disk");
        localStorage.setItem(MOCK_VERSION + name, String(version + 1));
        if (given?.confirm) return;
      }
      try {
        localStorage.setItem(key, content);
      } catch {
        // storage full or disabled: not remembered
      }
    },
  };

  return {
    invoke: async <T>(cmd: string, args: Record<string, unknown> = {}) => {
      const fn = commands[cmd];
      if (!fn) throw new Error(`Mock backend: unknown command ${cmd}`);
      return fn(args) as T;
    },
  };
}
