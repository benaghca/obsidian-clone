// The only module that talks to the backend. Inside Tauri it calls the Rust
// commands from rebuild/CONTRACT.md; in a plain browser (npm run dev) it loads
// an in-memory mock vault instead, so the front end runs on its own.

import type { Property } from "./editor/frontmatter";
import type { EditResult, PropertyEdit } from "./editor/propertyEdit";
import { isExternalUrl } from "./links/external";
import { type LinkChanges, linkReader } from "./links/linkDelta";

export interface VaultInfo {
  path: string;
  name: string;
}

export interface FileEntry {
  path: string;
  name: string;
  is_dir: boolean;
  mtime_ms: number;
  /** When it was created (its modified time where the file system doesn't keep that; 0 for folders). */
  ctime_ms: number;
  size: number;
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export interface SearchNote {
  path: string;
  count: number;
}

export interface SearchSpan {
  from: number;
  to: number;
}

export interface SearchLine {
  line: number;
  text: string;
  /** UTF-16 columns. Absent when the line has nothing to mark. */
  spans?: SearchSpan[];
}

export interface EmbeddedHit {
  path: string;
  lines: SearchLine[];
}

export interface Backlink {
  from: string;
  line: number;
  text: string;
}

export interface LinkIndex {
  /** Resolved [[wikilink]] targets per note. */
  outgoing: Record<string, string[]>;
  /** Resolved [text](path) link targets per note (not in outgoing). */
  markdown?: Record<string, string[]>;
  /** Link targets that match no file, per note, as written. */
  unresolved?: Record<string, string[]>;
}

export interface NoteProperties {
  props: Property[];
  /** Lines between the frontmatter fences, without CRLF carriage returns. */
  lines: string[];
}

/** One saved snapshot. `id` is the unix time in milliseconds it was recorded. */
export interface SnapshotInfo {
  id: number;
  size: number;
}

/** Snapshots of one note, newest first. */
export interface SnapshotFile {
  path: string;
  snapshots: SnapshotInfo[];
}

/** One page of the recovery list. Revisions are for `path` when that argument was set. */
export interface RecoveryPage {
  notes: { path: string; count: number }[];
  note_offset: number;
  note_total: number;
  revisions: SnapshotInfo[];
  revision_offset: number;
  revision_total: number;
}

/** A bounded note read for the comparison. `too_big` was not loaded. */
export interface NotePreview {
  text: string;
  too_big: boolean;
  missing: boolean;
}

/** Identity of a note file. A restore save refuses to replace any other file. */
export interface DiskVersion {
  mtime_ms: number;
  size: number;
  dev: number;
  ino: number;
}

/** Text and identity read from the same descriptor. `text` is null when the file is too large or not UTF-8. */
export interface NoteDisk {
  version: DiskVersion;
  text: string | null;
}

interface VaultChange {
  kind: "create" | "modify" | "remove" | "rename";
  paths: string[];
}

export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type Listen = (event: string, handler: (payload: unknown) => void) => Promise<() => void>;

/** What one paste or drop handed to the window: files by absolute path, read with `grant`, or links. */
export interface Handed {
  grant: number;
  paths: string[];
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let backend: Promise<{ invoke: Invoke; listen: Listen }> | null = null;

function load() {
  backend ??= isTauri
    ? Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/event")]).then(
        ([core, event]) => ({
          invoke: core.invoke as Invoke,
          listen: (name: string, handler: (payload: unknown) => void) =>
            event.listen(name, (e) => handler(e.payload)),
        }),
      )
    : import("./mock/backend").then((m) => m.createMockBackend());
  return backend;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return (await load()).invoke<T>(cmd, args);
}

/**
 * Percent-encode a vault path for the `x-grove-path` header.
 * `/` and `A-Za-z0-9-._~` stay as themselves. Every other byte is uppercase
 * `%HH`. A space is `%20`, not `+`. Matches `encode_grove_path` in the backend.
 */
function encodeGrovePath(path: string): string {
  const hex = "0123456789ABCDEF";
  let out = "";
  for (const byte of new TextEncoder().encode(path)) {
    if (
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2d ||
      byte === 0x2e ||
      byte === 0x5f ||
      byte === 0x7e ||
      byte === 0x2f
    ) {
      out += String.fromCharCode(byte);
    } else {
      out += "%" + hex[byte >> 4] + hex[byte & 0xf];
    }
  }
  return out;
}

/**
 * Hand an http(s) or mailto link to the system's default handler. Only ever
 * called from an explicit click: nothing in the app fetches, previews or
 * loads these URLs itself. In the browser mock it is only logged.
 */
async function openExternal(url: string): Promise<void> {
  url = url.trim();
  if (!isExternalUrl(url)) {
    console.warn(`Not opening ${url}: only http, https and mailto links open externally`);
    return;
  }
  if (!isTauri) {
    console.info(`[mock] would open externally: ${url}`);
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

export const api = {
  /**
   * A typed path is trimmed by the backend. `exact` (a folder the system's chooser answered, or a
   * path the backend gave back) opens that folder as given, or fails: never a trimmed sibling.
   */
  openVault: (path: string, exact = false) => call<VaultInfo>("open_vault", exact ? { path, exact } : { path }),
  /** A new empty folder (its parent must exist). Opens it, like `openVault`. */
  createVault: (path: string) => call<VaultInfo>("create_vault", { path }),
  lastVault: () => call<VaultInfo | null>("last_vault"),
  /**
   * The system's own folder chooser (GTK's on Linux, the Windows shell's on Windows), over the
   * window. The chosen folder's absolute path, or null when it was cancelled. Starts in `start`
   * if that folder exists.
   */
  pickFolder: (title: string, start?: string) => call<string | null>("pick_folder", start ? { title, start } : { title }),
  listFiles: () => call<FileEntry[]>("list_files"),
  readNote: (path: string, vault?: string) => call<string>("read_note", vault !== undefined ? { path, vault } : { path }),
  /** Image, audio, video, or PDF bytes (at most 20 MB), for an embed or a file view. */
  readFileBytes: (path: string) => call<ArrayBuffer>("read_file_bytes", { path }),
  /** `base`: replace only this text (editor form); otherwise fail with "note-changed-since-read\n<text on disk>". */
  writeNote: (path: string, content: string, expected?: DiskVersion, vault?: string, approved?: string[], base?: string) => {
    const args: Record<string, unknown> = { path, content };
    if (expected) args.expected = expected;
    if (base !== undefined) args.base = base;
    if (vault !== undefined) args.vault = vault;
    if (approved !== undefined) args.approved = approved;
    return call<void>("write_note", args);
  },
  /**
   * A new attachment (at most 20 MB). Fails if `path` exists.
   * The desktop app sends the raw bytes and the path in `x-grove-path`.
   * The browser mock still sends `{ path, bytes: number[] }`.
   */
  writeFileBytes: (path: string, bytes: Uint8Array) =>
    isTauri
      ? import("@tauri-apps/api/core").then(({ invoke }) =>
          invoke<FileEntry>("write_file_bytes", bytes, { headers: { "x-grove-path": encodeGrovePath(path) } }),
        )
      : call<FileEntry>("write_file_bytes", { path, bytes: Array.from(bytes) }),
  /**
   * Like `writeFileBytes`, but a file already at `path` is replaced (a drawing
   * exported again, once the user said so). A folder there is still refused.
   */
  replaceFileBytes: (path: string, bytes: Uint8Array) =>
    isTauri
      ? import("@tauri-apps/api/core").then(({ invoke }) =>
          invoke<FileEntry>("write_file_bytes", bytes, { headers: { "x-grove-path": encodeGrovePath(path), "x-grove-replace": "1" } }),
        )
      : call<FileEntry>("write_file_bytes", { path, bytes: Array.from(bytes), replace: true }),
  /**
   * Put a PNG on the system clipboard (a drawing's "Copy as PNG"). The desktop
   * app sends the raw bytes. A missing clipboard tool rejects with its install message.
   */
  writeClipboardImage: (png: Uint8Array) =>
    isTauri
      ? import("@tauri-apps/api/core").then(({ invoke }) => invoke<void>("write_clipboard_image", png))
      : call<void>("write_clipboard_image", { bytes: Array.from(png) }),
  /**
   * The system clipboard's image, or null when it has none.
   * The body is the mime, one LF, then the bytes (`splitClipboardImage`).
   * A missing clipboard tool rejects with its install message.
   */
  readClipboardImage: () =>
    call<ArrayBuffer | null>("read_clipboard_image").then((packed) => (packed ? new Uint8Array(packed) : null)),
  /**
   * The clipboard's text and HTML, and whether it holds copied files (not the files), for a paste the page has to make itself of
   * what another program copied (S1208 TJ: WebKitGTK refuses `navigator.clipboard.readText` for it). Null without
   * a key or a mouse button just pressed in this window, and where the webview reads the clipboard.
   */
  readClipboardText: () => call<{ text: string; html: string; files: boolean } | null>("read_clipboard_text"),
  /**
   * The files copied in a file manager, for `readOutsideFile` (S1208 TE: WebKitGTK gives such a
   * paste no files). Empty when the clipboard holds none, or no paste key was just pressed in this window. `at` is
   * the opaque native action ID for that key press.
   */
  clipboardFiles: (at: number) => call<Handed>("clipboard_files", { at }),
  /** One of the files of a paste or drop, once (any other is refused), at most 20 MB. Rejects with why not. */
  readOutsideFile: (grant: number, path: string) => call<ArrayBuffer>("read_outside_file", { grant, path }),
  createNote: (path: string, content: string, vault?: string) =>
    call<FileEntry>("create_note", vault !== undefined ? { path, content, vault } : { path, content }),
  createFolder: (path: string) => call<FileEntry>("create_folder", { path }),
  renamePath: (from: string, to: string) => call<void>("rename_path", { from, to }),
  /** Move to the vault's .trash, or with `permanent` remove for good. */
  deletePath: (path: string, permanent = false) => call<void>("delete_path", { path, permanent }),
  /** One page of saved snapshots for `vault`. `path` also pages that note's revisions. */
  listSnapshots: (page: { vault: string; noteOffset?: number; noteLimit?: number; path?: string; revisionOffset?: number; revisionLimit?: number }) =>
    call<RecoveryPage>("list_snapshots", page),
  /** The text of one snapshot. `id` is its timestamp. */
  readSnapshot: (vault: string, path: string, id: number) => call<string>("read_snapshot", { vault, path, id }),
  /** Note text for a comparison, or a too-large/missing marker. Does not read past `maxBytes`. */
  readNotePreview: (vault: string, path: string, maxBytes: number) => call<NotePreview>("read_note_preview", { vault, path, maxBytes }),
  /** mtime, size, and file identity, or null when the note is not on disk. */
  noteVersion: (vault: string, path: string) => call<NoteDisk | null>("note_version", { vault, path }),
  /** Delete every snapshot for this vault. Notes are left as they are. */
  clearFileRecovery: (vault: string) => call<void>("clear_file_recovery", { vault }),
  /** Keep `text` as a snapshot before a restore replaces it. */
  preserveSnapshot: (vault: string, path: string, text: string) => call<void>("preserve_snapshot", { vault, path, text }),
  search: (query: string, limit: number) => call<SearchHit[]>("search", { query, limit }),
  searchNotes: (query: string, matchCase = false, request?: number) =>
    call<SearchNote[]>("search_notes", request === undefined ? { query, matchCase } : { query, matchCase, request }),
  searchLines: (query: string, matchCase: boolean, paths: string[], limit: number) => call<Record<string, SearchLine[]>>("search_lines", { query, matchCase, paths, limit }),
  searchMatch: (queries: string[]) => call<string[][]>("search_match", { queries }),
  /**
   * Embedded ```query blocks. `request` orders scans that share one window and
   * one page load (`session`). A new window or a reload has its own session.
   */
  searchEmbedded: (query: string, request: number, session: string) =>
    call<EmbeddedHit[]>("search_embedded", { query, request, session }),
  /**
   * The whole link index. Read as the changes since this page's last reply
   * (`link_changes`), patched onto it; see links/linkDelta.ts.
   */
  linkIndex: linkReader((id, version) => call<LinkChanges>("link_changes", { id, version })),
  /** Linked mentions for the requested targets only; targets with none are omitted. */
  backlinks: (paths: string[]) => call<Record<string, Backlink[]>>("backlinks", { paths }),
  /**
   * Notes that might link to `paths`: resolved links, plus text that mentions
   * one of their names (bare, `%20`, `encodeDest`, or escaped parentheses).
   * Fetch this before `renamePath`. No note cap and no hit cap.
   */
  linkSources: (paths: string[]) => call<string[]>("link_sources", { paths }),
  /** Each note's frontmatter block (`---` lines included), for `paths` or every note; notes without one are left out. */
  frontmatter: (paths?: string[]) => call<Record<string, string>>("frontmatter", { paths: paths ?? null }),
  properties: (paths?: string[]) => call<Record<string, NoteProperties>>("properties", { paths: paths ?? null }),
  setProperty: (path: string, edit: PropertyEdit, dryRun = false) => call<EditResult>("set_property", { path, edit, dryRun }),
  /** Each note's saved tags (`tagsInText`), for `paths` or every note; notes without tags are left out. */
  tags: (paths?: string[]) => call<Record<string, string[]>>("tags", { paths: paths ?? null }),
  /**
   * A settings file from the vault's .grove folder (null if there is none yet). `obsidian/<name>`
   * reads one of Obsidian's from .obsidian, and fails with "no-obsidian-folder" in a vault without one.
   */
  readConfig: (name: string) => call<string | null>("read_config", { name }),
  /**
   * Write a settings file (JSON) into the vault's .grove folder, or `obsidian/<name>` into its
   * .obsidian folder. An `obsidian/` write names the text it was merged onto (`base`, null text:
   * the file was missing) and fails with "config-changed-on-disk" when the file no longer holds it.
   */
  writeConfig: (name: string, content: string, base?: { text: string | null; version?: number }) => call<void>("write_config", { name, content, base: base ?? null }),
  /**
   * One of Obsidian's files (`obsidian/<name>`) with its version: a count the backend takes up
   * on every Grove write or confirmation of the file, so a write merged onto an older read is
   * refused (config_io.rs). `kept`: other writers' versions a stopped Grove kept in .obsidian.
   */
  readConfigVersioned: (name: string) => call<{ text: string | null; version: number; kept: string[] }>("read_config", { name, versioned: true }),
  /**
   * The file still holds `base` at its version, and Grove's edits are already in it: count that
   * as written (the version goes up, the file is untouched). "config-changed-on-disk" otherwise.
   */
  confirmConfig: (name: string, base: { text: string | null; version: number }) =>
    call<void>("write_config", { name, content: "null", base: { ...base, confirm: true } }),
  /** Cinder's settings file, read only: `cinder`/`settings.json` (null if missing). */
  readForeignConfig: (source: "cinder", name: string) => call<string | null>("read_foreign_config", { source, name }),
  openExternal,
  /**
   * Let an embedded frame load `origin` (`http(s)://host[:port]`, W1's
   * navigation guard). Called just before a note embed or a canvas link card
   * points its frame there (editor/webEmbed.ts). The main window still can't go there.
   */
  allowFrameOrigin: (origin: string) => call<void>("allow_frame_origin", { origin }),
  /** Register one PDF `blob:` URL so an iframe may navigate to it. Await this before setting `src`. */
  allowPdfBlob: (url: string) => call<void>("allow_pdf_blob", { url }),
  /** Drop one PDF blob registration. Call this after clearing the iframe `src`. */
  releasePdfBlob: (url: string) => call<void>("release_pdf_blob", { url }),
  /**
   * Export to PDF's print dialog, offering `<name>.pdf`. The Linux app opens WebKitGTK's dialog
   * on "Print to File" itself and resolves once it is cancelled or the file is written. Elsewhere
   * `window.print()` (it returns when its dialog closes), with the note name as the page title,
   * which Chromium and WebView2 offer as the file name.
   */
  printPdf: async (name: string) => {
    if (isTauri) {
      // Only WebKitGTK prints inside this call. Drop its heading spacing before
      // the window.print() fallback, where Chromium counts pages too early.
      document.body.classList.add("print-webkitgtk");
      try {
        if (await call<boolean>("print_pdf", { name })) return;
      } finally {
        document.body.classList.remove("print-webkitgtk");
      }
    }
    const title = document.title;
    document.title = name;
    try {
      window.print();
    } finally {
      document.title = title;
    }
  },
  /** "Open in new window": the note in a window of its own, `id` its name over a restart (noteWindows.ts; the browser preview only logs; `?note=` shows that window). */
  openNoteWindow: async (path: string, id: string = crypto.randomUUID()) => {
    // Percent-encoded in full: the backend accepts nothing else in the URL.
    const note = encodeURIComponent(path).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    if (isTauri) await call<void>("open_note_window", { note, id });
    else console.info(`[mock] would open ?note=${note} in a new window`);
  },
  onVaultChanged: async (handler: (change: VaultChange) => void) =>
    (await load()).listen("vault-changed", (p) => handler(p as VaultChange)),
};
