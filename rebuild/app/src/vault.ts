// The open vault as the app knows it: its folder and name, the file list,
// the notes, and the backend's link index. It follows our own saves (the
// link index is read again a moment later) and changes on disk (the
// backend's vault-changed), and answers the questions the file list settles:
// which notes aren't excluded, whether a link target exists. The workspace
// (workspace.ts) holds one, as `ws.vault`.

import { api, type FileEntry, isTauri, type LinkIndex, type VaultInfo } from "./api";
import type { NoteRef } from "./editor/host";
import { backendRoot, onBackendRootChange, pageOwnsDisk } from "./vaultRoot";
import { linkTargets } from "./links/internal";
import { linkChanges } from "./links/linkDelta";
import { listeners } from "./listeners";
import { addEntry, dropEntries, listTokens, mapEntries } from "./listPatch";
import { mediaKind } from "./media";
import { isNoteFile, noteName } from "./paths";
import { readRecents } from "./shell/recentVaults";

const LINK_INDEX_DELAY = 1000;
/** A hidden webview may never paint. The same batch still flushes this soon, once. */
const FLUSH_LIMIT_MS = 50;

/** Prefix-segment steps in the latest disk-batch reduction. A full scan of every queued path shows up here. */
export let batchVisits = 0;

type Tomb = { removedAt: number; kids: Map<string, Tomb> | null };
type Stamp = { path: string; at: number };

function tomb(): Tomb {
  return { removedAt: 0, kids: null };
}

/** Walk one path. Each segment is one visit, whether or not the prefix was removed. */
function walk(root: Tomb, path: string, make: boolean): Tomb | null {
  let at = root;
  for (const part of path.split("/")) {
    batchVisits += 1;
    let kids = at.kids;
    if (!kids) {
      if (!make) return null;
      kids = at.kids = new Map();
    }
    let next = kids.get(part);
    if (!next) {
      if (!make) return null;
      next = tomb();
      kids.set(part, next);
    }
    at = next;
  }
  return at;
}

/** True when this path, or a folder above it, was removed after `addedAt`. */
function buried(root: Tomb, path: string, addedAt: number): boolean {
  let at = root;
  for (const part of path.split("/")) {
    batchVisits += 1;
    const next = at.kids?.get(part);
    if (!next) return false;
    if (next.removedAt > addedAt) return true;
    at = next;
  }
  return false;
}

/** Paths in first-seen order. A later recreate appends; a repeat while still live keeps its place. */
class Marks {
  private list: Stamp[] = [];
  private index = new Map<string, number>();

  add(path: string, at: number, tombs: Tomb) {
    const have = this.index.get(path);
    if (have === undefined || buried(tombs, path, this.list[have]!.at)) {
      this.index.set(path, this.list.length);
      this.list.push({ path, at });
    } else this.list[have]!.at = at;
  }

  live(tombs: Tomb): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const mark of this.list) {
      if (seen.has(mark.path) || buried(tombs, mark.path, mark.at)) continue;
      seen.add(mark.path);
      out.push(mark.path);
    }
    return out;
  }
}

/** In-place edits of a list the page already holds. A new array does not need this; assigning `files` or `notes` rebuilds. */
const listFlags = new WeakMap<object, { stale: boolean }>();

function watchList(list: { push: (...args: never[]) => unknown; pop: () => unknown; shift: () => unknown; unshift: (...args: never[]) => unknown; splice: (...args: never[]) => unknown }): { stale: boolean } {
  const existing = listFlags.get(list);
  if (existing) return existing;
  const flag = { stale: false };
  listFlags.set(list, flag);
  for (const method of ["push", "pop", "shift", "unshift", "splice"] as const) {
    const orig = list[method] as (this: unknown, ...args: unknown[]) => unknown;
    Object.defineProperty(list, method, {
      configurable: true,
      writable: true,
      value(this: unknown, ...args: unknown[]) {
        const out = orig.apply(this, args);
        flag.stale = true;
        return out;
      },
    });
  }
  return flag;
}

/** One disk batch's structural paths, and the media paths its direct signal already delivered. */
export interface MediaStructureBatch {
  id: number;
  paths: readonly string[];
  refreshed: readonly string[];
}

function reduceBatch(batch: { kind: string; paths: string[] }[]) {
  batchVisits = 0;
  let refresh = false;
  let seq = 0;
  const tombs = tomb();
  const touch = new Marks();
  const reload = new Marks();
  // Audio, video, and PDF paths in this batch, including one that ends removed.
  // Note reloads stay on `reload`. A modify is a touch, not a second signal.
  const media: string[] = [];
  const seenMedia = new Set<string>();
  const markMedia = (path: string) => {
    if (seenMedia.has(path) || !mediaKind(path)) return;
    seenMedia.add(path);
    media.push(path);
  };
  // Remove, rename, and create paths. A modify is not one of these: the file
  // list may only be catching up to a read the holder already did.
  const structure: string[] = [];
  const markStructure = (path: string) => {
    if (path) structure.push(path);
  };
  const bury = (path: string) => {
    const node = walk(tombs, path, true);
    if (node) node.removedAt = ++seq;
  };
  for (const change of batch) {
    if (change.kind !== "modify") refresh = true;
    if (change.kind === "remove") {
      for (const path of change.paths) {
        bury(path);
        markMedia(path);
        markStructure(path);
      }
    } else if (change.kind === "rename") {
      if (change.paths[0]) bury(change.paths[0]);
      for (const path of change.paths) {
        reload.add(path, ++seq, tombs);
        markMedia(path);
        markStructure(path);
      }
    } else if (change.kind === "modify") {
      for (const path of change.paths) {
        const at = ++seq;
        touch.add(path, at, tombs);
        reload.add(path, at, tombs);
      }
    } else {
      for (const path of change.paths) {
        reload.add(path, ++seq, tombs);
        markMedia(path);
        markStructure(path);
      }
    }
  }
  return { refresh, touch: touch.live(tombs), reload: reload.live(tombs), media, structure };
}

/** A folder answer: the path, and whether it is to be opened exactly (browsed, or the backend's). */
export type FolderAnswer = { path: string; exact: boolean };
/** Ask for the vault folder. `problem`: why the last answer failed; `exact`: `suggested` is an exact path. */
export type AskFolder = (suggested: string, problem?: string, exact?: boolean) => Promise<FolderAnswer | null>;

/**
 * Open `asked`. While it cannot be opened, ask again with the reason, offering the same path, and
 * still exactly if it was exact, so an untouched second Enter cannot turn a gone folder into its
 * trimmed sibling. Null once the question is dismissed (or answered empty).
 */
export async function openFirstVault(
  asked: FolderAnswer | null,
  askFolder: AskFolder,
  open: (path: string, exact: boolean) => Promise<VaultInfo> = (path, exact) => api.openVault(path, exact),
): Promise<VaultInfo | null> {
  while (asked?.path) {
    try {
      return await open(asked.path, asked.exact);
    } catch (err) {
      console.warn("Could not open the vault folder", err);
      const problem = `Could not open that folder (${err instanceof Error ? err.message : String(err)}). Choose another, or press Escape to start without a vault.`;
      asked = await askFolder(asked.path, problem, asked.exact);
    }
  }
  return null;
}

export class Vault {
  path = "";
  name = "";
  /** The current file list. Assigning a new array rebuilds the path lookup. */
  get files(): FileEntry[] {
    return this.fileList;
  }

  set files(files: FileEntry[]) {
    this.fileList = files;
    this.reindexFiles();
  }

  /** Notes derived from the file list, or assigned by a test. Replacing the array rebuilds the note lookup. */
  get notes(): NoteRef[] {
    return this.noteList;
  }

  set notes(notes: NoteRef[]) {
    this.noteList = notes;
    this.reindexNotes();
  }
  links: LinkIndex = { outgoing: {} };
  /**
   * The notes whose link entries the last "links" refresh changed: empty when it
   * changed none (a save that changed only prose). Null when that is not known
   * (a whole index was read): treat every note as changed.
   */
  linkTouch: ReadonlySet<string> | null = null;
  /** The link index before the last "links" refresh (what `linkTouch` is relative to). */
  linkPrev: LinkIndex = { outgoing: {} };
  /** Excluded files (Settings → Files and links): left out of the switcher, search, suggestions. */
  isExcluded: (path: string) => boolean = () => false;

  private fileList: FileEntry[] = [];
  private noteList: NoteRef[] = [];
  /** First entry wins when one path is listed twice, matching a list scan that stops at the first hit. */
  private byPath = new Map<string, FileEntry>();
  /** First entry whose path matches ignoring case. Same order as a `files.find` on `toLowerCase`. */
  private byLower = new Map<string, FileEntry>();
  private indexedFiles: FileEntry[] | null = null;
  private indexedFileLen = -1;
  private notePaths = new Set<string>();
  private indexedNotes: NoteRef[] | null = null;
  private indexedNoteLen = -1;
  /** Disk events waiting for this frame's single refresh. */
  private pending: { kind: string; paths: string[] }[] | null = null;
  /** Bumped when a pending flush must not apply: a new open, or the page going away. */
  private wave = 0;
  /** After the page goes away, disk events wait until it is shown again or the vault opens. */
  private suspended = false;
  /** Bumped when one of a batch's callbacks wins, so the other one does not run it again. */
  private ticket = 0;
  private frame: number | null = null;
  /** The batch being applied. Events that arrive meanwhile wait, then run as one batch after it. */
  private running: symbol | null = null;
  /** A finished batch left its link-index read to the batch that waited. The next one may not defer again. */
  private linksOwed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private listenEpoch = 0;
  private stopChanges: (() => void) | undefined;
  private linkTimer = 0;
  private filesRequest = 0;
  private linksRequest = 0;
  /** The link index read now in flight (its request number), or 0. */
  private linksReading = 0;
  /** Local edits a file-list read that started earlier must not be folded onto. */
  private deltas: { vault: string; request: number; apply: (files: FileEntry[]) => FileEntry[] | null }[] = [];
  /** A confirmation read is already running. A newer edit asks for another after it settles. */
  private confirming = false;
  /** The running confirmation is no longer newer than every local edit. */
  private confirmAgain = false;
  /** Advances when a disk read installs. Optimistic patches stay on the generation they started from. */
  private listEpoch = 0;
  /** Path pieces the last files change added or removed. Null means every open note may show a different link. */
  private pieces: readonly string[] | null = null;
  private modified = listeners<[string]>();
  /** Listen for a file being modified (on disk, or saved here); returns a function that stops. */
  readonly onModified = this.modified.on;
  private mediaPaths = listeners<[string, number]>();
  private diskChanges = listeners<[string, readonly string[]]>();
  /** Each change on disk that is not ours (the watcher's kind and paths), as it arrives, before any batching. */
  readonly onDiskChange = this.diskChanges.on;
  private outside = listeners<[readonly { kind: string; paths: string[] }[], readonly { kind: string; paths: string[] }[]]>();
  /**
   * Changes on disk that are not ours, in order, as soon as a file list that shows them is in and before open notes are read
   * again. With them, the changes that have come since that list was asked for: it may show those too, or not.
   */
  readonly onOutside = this.outside.on;
  /**
   * Batches no installed file list shows yet: their own read may be discarded for a newer one. `late`: the batch went on
   * without it, so what it reloaded after a rename was under a name the editors did not have yet.
   */
  private unlisted: { batch: { kind: string; paths: string[] }[]; late: boolean }[] = [];
  /**
   * An audio, video, or PDF path was created, removed, or renamed in one disk batch.
   * Fired once per path after that batch's file list is installed, or when that read is
   * discarded. The number is the batch. A modify uses `onModified`.
   */
  readonly onMediaPath = this.mediaPaths.on;
  /** Ancestor replacements waiting for the list read that actually installs, with their batch. */
  private pendingStructure: { id: number; paths: readonly string[] }[] = [];
  /** Next id for a batch that removes, renames, or creates. Zero is not a batch. */
  private nextStructure = 0;
  /**
   * Media paths a batch already signaled. Kept when its list read is discarded, then
   * delivered with the structure of the read that installs, and dropped after that.
   */
  private refreshedByStructure = new Map<number, Set<string>>();
  private structural = listeners<[readonly string[], readonly MediaStructureBatch[]]>();
  /**
   * Remove, rename, and create paths for the file list about to be installed.
   * Fired just before that list's `files` signal. A modify is not included.
   * A batch keeps its id across a discarded read. `refreshed` is the media paths
   * that batch's direct signal already delivered.
   */
  readonly onStructure = this.structural.on;
  private included: { notes: NoteRef[]; test: (path: string) => boolean; out: NoteRef[] } | null = null;
  private refs: { files: FileEntry[]; out: NoteRef[] } | null = null;
  private targets: { files: FileEntry[]; exists: ReturnType<typeof linkTargets> } | null = null;

  /** `changed` hears "files" and "links"; `reload` takes a loaded note's new text from disk. */
  constructor(
    private readonly changed: (change: "files" | "links") => void,
    private readonly reload: (path: string) => Promise<void>,
  ) {
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", () => this.abandon());
      window.addEventListener("pageshow", () => { this.suspended = false; });
    }
    // A root change invalidates a list that was started on the previous vault.
    // Rollback bumps the root again, so that reply still cannot install.
    onBackendRootChange(() => {
      this.filesRequest += 1;
      // A link read in flight is dropped. When the root became this vault (startup adopts the
      // vault open() just read, after its link read started), nothing else reads it again.
      const dropped = this.linksReading === this.linksRequest;
      this.linksRequest += 1;
      if (dropped && this.path && backendRoot() === this.path) queueMicrotask(() => void this.refreshLinks());
      this.deltas = [];
      this.confirmAgain = false;
      this.listEpoch += 1;
    });
  }

  /**
   * Open the last vault; a note's own window (`reuse`) joins the one the backend already has open.
   * With no last vault and none remembered (the first launch) `askFolder` asks for one, with an
   * empty path; null leaves the app without a vault. The app passes its folder prompt (with Browse),
   * which says whether its path is a browsed folder to open exactly. The last vault is a path
   * the backend gave back, so it is opened exactly too. A folder that cannot be opened (gone
   * since Browse, or not a folder) asks again with the reason (`openFirstVault`). Dismissed, the
   * window starts with no vault: nothing is listed or watched, and Manage vaults opens one.
   */
  async open(
    reuse = false,
    askFolder: AskFolder = async (suggested) => {
      const path = window.prompt("Vault folder to open", suggested);
      return path ? { path, exact: false } : null;
    },
  ) {
    this.abandon();
    this.suspended = false;
    this.stopChanges?.();
    this.stopChanges = undefined;
    const listen = ++this.listenEpoch;
    const last = await api.lastVault();
    let info = last;
    if (isTauri && !(reuse && last)) {
      // The backend forgets a last vault whose folder is gone (moved, renamed, on a drive that is
      // not connected). The vault opened most recently here is then tried, so the prompt comes up
      // with its path and the reason, not as if this were the first launch (S1208 TE).
      const known = last ?? readRecents()[0];
      const asked = known ? { path: known.path, exact: true } : await askFolder("");
      info = await openFirstVault(asked, askFolder);
    }
    if (listen !== this.listenEpoch) return;
    if (info) {
      this.path = info.path;
      this.name = info.name;
    }
    // No vault in this process (the question was dismissed): the backend has nothing to list or
    // watch ("no vault open"), so the window starts empty instead of failing its startup.
    if (isTauri && !info) return;
    await this.refreshFiles();
    if (listen !== this.listenEpoch) return;
    void this.refreshLinks();
    const stop = await api.onVaultChanged((change) => {
      if (listen !== this.listenEpoch) return;
      void this.onChanged(change.kind, change.paths);
    });
    if (listen !== this.listenEpoch) {
      stop();
      return;
    }
    this.stopChanges = stop;
  }

  async refreshFiles(structure?: readonly string[], structureId = 0) {
    if (structure?.length && structureId) this.pendingStructure.push({ id: structureId, paths: structure });
    const mine = ++this.filesRequest;
    const vault = backendRoot();
    const listed = await api.listFiles();
    // The reply is the vault that was current when the read ran. Install it
    // only if that vault is still this page's backend. A discarded reply keeps
    // the ancestor paths, and their batch id, for the read that does install.
    if (backendRoot() !== vault || !pageOwnsDisk()) {
      this.clearStructure();
      return;
    }
    if (mine !== this.filesRequest) return;
    // A read that began before a local edit cannot be ordered against it. The
    // snapshot may omit the edit, or it may already contain a later outside
    // change. Keep the patched list and read again after the edit. A further
    // edit during that confirmation schedules another read once it settles.
    if (this.deltas.some((delta) => delta.vault === vault && mine <= delta.request)) {
      this.confirmAgain = true;
      this.scheduleConfirm();
      return;
    }
    this.deltas = [];
    this.confirmAgain = false;
    this.listEpoch += 1;
    const pending = this.pendingStructure;
    this.pendingStructure = [];
    const notes: MediaStructureBatch[] = pending.map((item) => {
      const refreshed = this.refreshedByStructure.get(item.id);
      this.refreshedByStructure.delete(item.id);
      return { id: item.id, paths: item.paths, refreshed: refreshed ? [...refreshed] : [] };
    });
    this.show(listed, notes);
    this.tellOutside();
  }

  /** The list just installed was read after every batch still waiting here arrived. */
  private tellOutside() {
    const due = this.unlisted;
    if (!due.length) return;
    this.unlisted = [];
    this.outside.emit(due.flatMap(({ batch }) => batch), this.pending ?? []);
    for (const { batch, late } of due) {
      if (!late || !batch.some(({ kind }) => kind === "rename")) continue;
      const { touch, reload } = reduceBatch(batch);
      for (const path of touch) if (!mediaKind(path)) this.touch(path);
      for (const path of reload) void this.reload(path);
    }
  }

  /** Keep reading until a snapshot that started after the latest edit can install. */
  private scheduleConfirm() {
    if (this.confirming) return;
    this.confirming = true;
    void this.confirmLoop().finally(() => { this.confirming = false; });
  }

  private async confirmLoop() {
    while (this.confirmAgain && pageOwnsDisk()) {
      this.confirmAgain = false;
      await this.refreshFiles();
    }
  }

  /** Generation of the last file list installed from disk. */
  fileEpoch(): number {
    return this.listEpoch;
  }

  /**
   * Show one file the backend just created. False when this page does not own
   * the disk, a parent folder is not listed yet, or a disk read newer than
   * `epoch` has already installed (the caller reads the list).
   */
  adoptAdded(entry: FileEntry, epoch = this.listEpoch): boolean {
    return this.revise(epoch, (files) => addEntry(files, entry));
  }

  /**
   * Show a rename or move. False when this page does not own the disk, the
   * destination's parent folder is not listed yet, or `epoch` is no longer current.
   */
  adoptMapped(swap: (path: string) => string, epoch = this.listEpoch): boolean {
    return this.revise(epoch, (files) => mapEntries(files, swap));
  }

  /**
   * Drop paths a delete removed. False when this page does not own the disk,
   * or a disk read newer than `epoch` has already installed. `.trash` is not listed.
   */
  dropPaths(under: (path: string) => boolean, epoch = this.listEpoch): boolean {
    return this.revise(epoch, (files) => dropEntries(files, under));
  }

  /** Lowercased pieces of the paths the last files change added or removed. */
  fileTouch(): readonly string[] | null {
    return this.pieces;
  }

  /**
   * Show `apply` when `epoch` is still the installed disk generation.
   * A newer disk read wins instead, and the caller reads again.
   */
  private revise(epoch: number, apply: (files: FileEntry[]) => FileEntry[] | null): boolean {
    if (!pageOwnsDisk()) return false;
    if (epoch !== this.listEpoch) return false;
    const next = apply(this.files);
    if (!next) return false;
    this.deltas.push({ vault: backendRoot(), request: this.filesRequest, apply });
    if (next !== this.files) this.show(next);
    return true;
  }

  private show(files: FileEntry[], structure?: readonly MediaStructureBatch[]) {
    this.pieces = listTokens(this.fileList, files);
    this.files = files;
    this.notes = this.files
      .filter((f) => !f.is_dir && isNoteFile(f.path))
      .map((f) => ({ name: noteName(f.path), path: f.path }));
    if (structure?.length) {
      const paths: string[] = [];
      for (const batch of structure) for (const path of batch.paths) paths.push(path);
      this.structural.emit(paths, structure);
    }
    this.changed("files");
  }

  /** Drop structural batches that will never install. */
  private clearStructure() {
    this.unlisted = [];
    this.pendingStructure = [];
    this.refreshedByStructure.clear();
  }

  async refreshLinks() {
    const mine = ++this.linksRequest;
    const vault = backendRoot();
    this.linksOwed = false;
    this.linksReading = mine;
    let links: LinkIndex;
    try {
      links = await api.linkIndex();
    } finally {
      if (this.linksReading === mine) this.linksReading = 0;
    }
    if (mine !== this.linksRequest || backendRoot() !== vault || !pageOwnsDisk()) return;
    this.linkTouch = linkChanges(this.links, links);
    this.linkPrev = this.links;
    this.links = links;
    this.changed("links");
  }

  /** Every file (not folders) as a link target: notes by their name without ".md", other files by their whole name. */
  fileRefs(): NoteRef[] {
    this.syncFiles();
    if (this.refs?.files !== this.files) {
      const notes = new Map(this.notes.map((n) => [n.path, n]));
      this.refs = { files: this.files, out: this.files.filter((f) => !f.is_dir).map((f) => notes.get(f.path) ?? { name: noteName(f.path), path: f.path }) };
    }
    return this.refs.out;
  }

  /** The notes that aren't excluded (Settings → Files and links → Excluded files). */
  includedNotes(): NoteRef[] {
    this.syncNotes();
    const c = this.included;
    if (c && c.notes === this.notes && c.test === this.isExcluded) return c.out;
    const out = this.notes.filter((n) => !this.isExcluded(n.path));
    this.included = { notes: this.notes, test: this.isExcluded, out };
    return out;
  }

  /** Whether a link target points at a file (sets of names and paths, made once per file list). */
  linkExists(target: string, from: string | null): boolean {
    this.syncFiles();
    this.syncNotes();
    if (this.targets?.files !== this.files) this.targets = { files: this.files, exists: linkTargets(this.files, this.notes) };
    return this.targets.exists(target, from);
  }

  /** The list entry for `path`, or none. The first entry wins when a path is listed twice. */
  entry(path: string): FileEntry | undefined {
    this.syncFiles();
    return this.byPath.get(path);
  }

  /** The first entry whose path equals `path` ignoring case, or none. */
  matchPath(path: string): FileEntry | undefined {
    this.syncFiles();
    return this.byLower.get(path.toLowerCase());
  }

  /** Whether `path` is in the current note list. Comparison is case-sensitive, as a scan of `notes` is. */
  hasNote(path: string): boolean {
    this.syncNotes();
    return this.notePaths.has(path);
  }

  /** Whether `path` is a file (a note, board, picture...) in the current file list. */
  hasFile(path: string): boolean {
    return this.entry(path)?.is_dir === false;
  }

  isFolder(path: string) {
    return this.entry(path)?.is_dir === true;
  }

  /** Mark a file as just modified (our own saves, or a change on disk), for views that cache by modified time. */
  private touch(path: string) {
    const entry = this.entry(path);
    if (entry) entry.mtime_ms = Date.now();
    this.modified.emit(path);
  }

  /** Rebuild when the array is replaced, or when a push, splice, or length change edits it in place. */
  private syncFiles() {
    const flag = listFlags.get(this.fileList);
    if (!flag || flag.stale || this.indexedFiles !== this.fileList || this.indexedFileLen !== this.fileList.length) this.reindexFiles();
  }

  private reindexFiles() {
    const same = this.indexedFiles === this.fileList;
    const byPath = new Map<string, FileEntry>();
    const byLower = new Map<string, FileEntry>();
    for (const file of this.fileList) {
      if (!byPath.has(file.path)) byPath.set(file.path, file);
      const lower = file.path.toLowerCase();
      if (!byLower.has(lower)) byLower.set(lower, file);
    }
    this.byPath = byPath;
    this.byLower = byLower;
    this.indexedFiles = this.fileList;
    this.indexedFileLen = this.fileList.length;
    watchList(this.fileList).stale = false;
    // Identity-keyed caches keep the old contents when the same array is edited in place.
    if (same) {
      this.refs = null;
      this.targets = null;
    }
  }

  private syncNotes() {
    const flag = listFlags.get(this.noteList);
    if (!flag || flag.stale || this.indexedNotes !== this.noteList || this.indexedNoteLen !== this.noteList.length) this.reindexNotes();
  }

  private reindexNotes() {
    const paths = new Set<string>();
    for (const note of this.noteList) paths.add(note.path);
    this.notePaths = paths;
    this.indexedNotes = this.noteList;
    this.indexedNoteLen = this.noteList.length;
    watchList(this.noteList).stale = false;
    this.included = null;
  }

  /** We wrote a note to disk: it is modified now, and the link index is read again a moment later. */
  written(path: string) {
    this.touch(path);
    clearTimeout(this.linkTimer);
    this.linkTimer = window.setTimeout(() => void this.refreshLinks(), LINK_INDEX_DELAY);
  }

  /**
   * A change on disk, not ours. Events that arrive before the frame, or before
   * the fallback timer, share one file-list read (when any event is not a
   * modify), one touch per path that is still here, one reload per such path,
   * one signal per audio, video, or PDF path the batch created, removed, or renamed,
   * and one link-index read. A remove drops that path and everything inside
   * it; a later create, modify, or rename puts a path back. Events that arrive
   * while a batch is still being applied wait for it, then share the next batch.
   */
  private onChanged(kind: string, paths: string[]) {
    // A sealed page, or one whose vault is no longer the backend, must not
    // queue a refresh that would replace its models with the other vault.
    if (this.suspended || !pageOwnsDisk()) return;
    this.diskChanges.emit(kind, paths);
    const start = this.pending === null;
    (this.pending ??= []).push({ kind, paths });
    if (start && !this.running) this.armFlush();
  }

  /** One shot for this batch: the frame if it paints, otherwise the timer. */
  private armFlush() {
    const wave = this.wave;
    const ticket = this.ticket;
    const run = () => {
      if (wave !== this.wave || ticket !== this.ticket) return;
      this.ticket += 1;
      this.disarm();
      // A failed read ends this batch only. The error is still reported, and what waited runs next.
      this.flushChanges(wave).catch((error: unknown) => console.error("grove: applying outside changes failed", error));
    };
    if (typeof requestAnimationFrame === "function") this.frame = requestAnimationFrame(run);
    if (typeof setTimeout === "function") this.timer = setTimeout(run, FLUSH_LIMIT_MS);
    else if (this.frame === null) queueMicrotask(run);
  }

  private disarm() {
    if (this.frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.frame);
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.frame = null;
    this.timer = undefined;
  }

  /** Drop a queued or in-flight disk batch. A new open, or the page going away, must not apply it. */
  private abandon() {
    this.wave += 1;
    this.ticket += 1;
    this.suspended = true;
    this.pending = null;
    this.running = null;
    this.linksOwed = false;
    this.disarm();
    this.filesRequest += 1;
    this.linksRequest += 1;
    this.deltas = [];
    this.confirmAgain = false;
    this.clearStructure();
    this.listEpoch += 1;
  }

  private async flushChanges(wave: number) {
    if (wave !== this.wave) return;
    // Ownership can change while the file list is in flight. Drop the batch
    // instead of touching or reloading the page that no longer owns the disk.
    if (!pageOwnsDisk()) {
      this.pending = null;
      return;
    }
    const batch = this.pending;
    this.pending = null;
    if (!batch?.length) return;
    const mine = Symbol();
    this.running = mine;
    try {
      const { refresh, touch, reload, media, structure } = reduceBatch(batch);
      const structureId = structure.length ? ++this.nextStructure : 0;
      if (refresh) {
        const waiting = { batch, late: false };
        this.unlisted.push(waiting);
        try {
          await this.refreshFiles(structure, structureId);
        } finally {
          waiting.late = true;
        }
      }
      if (wave !== this.wave || !pageOwnsDisk()) return;
      const touched = new Set(touch);
      for (const path of touch) this.touch(path);
      // The list read may have been discarded. The id still names this batch when
      // the confirmation installs, so a path delivered here is not reloaded again.
      // A modify reloads through touch. When this batch also replaces an ancestor,
      // that delivery belongs to the same id.
      const waiting = structureId !== 0 && this.pendingStructure.some((item) => item.id === structureId);
      const remember = (path: string) => {
        if (!waiting || !mediaKind(path)) return;
        let done = this.refreshedByStructure.get(structureId);
        if (!done) this.refreshedByStructure.set(structureId, done = new Set());
        done.add(path);
      };
      for (const path of touch) remember(path);
      for (const path of media) if (!touched.has(path)) {
        remember(path);
        this.mediaPaths.emit(path, structureId);
      }
      for (const path of reload) {
        if (wave !== this.wave || !pageOwnsDisk()) return;
        await this.reload(path);
      }
      if (wave !== this.wave || !pageOwnsDisk()) return;
      // A batch that waited reads the link index for both, but only one batch
      // may defer, so a steady stream still reads it every second batch.
      if (!this.pending || this.linksOwed) void this.refreshLinks();
      else this.linksOwed = true;
    } finally {
      // An abandon already cleared `running` and dropped what was waiting.
      if (this.running === mine) {
        this.running = null;
        if (this.pending) this.armFlush();
        // A batch that failed must not leave an earlier batch's links unread.
        else if (this.linksOwed && wave === this.wave && pageOwnsDisk()) void this.refreshLinks();
      }
    }
  }
}
