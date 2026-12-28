// Changing the vault's files: new notes and folders, rename, move, copy,
// merge and delete, and rewriting a note's text from outside its editors.
// Each goes to the backend first; then the editors and the open tabs follow
// (Workspace.followMove, Workspace.forget).

import { api, type FileEntry } from "./api";
import { retargetFileCards } from "./canvas/document";
import { discardCanvases, fileCardsUnchanged, fileCardsWritten, holdCanvases, moveOpenCanvases, releaseCanvases, retargetCanvases, saveCanvases, snapshotCanvases } from "./canvas/pending";
import { notice } from "./shell/notice";
import { trackWork } from "./editGate";
import { beginHoldDrain } from "./holdDrain";
import { coordinatePaths } from "./pathBarrier";
import { onSurfaceSave } from "./surfaceSaves";
import { writesSealed } from "./saveSeal";
import { backendRoot, sourceVault } from "./vaultRoot";
import { changedSinceRead, discardHandoff, isDiskConflict, keptOtherVersion, flushHandoff, journalVaultCreate, queueVaultCopy, queueVaultCreate, queuedBytes, reservedPaths, retargetHandoff, submitBytes, writeOverBase, writeVaultNote } from "./vaultWrite";
import { discardDrawings, holdDrawings, releaseDrawings, retargetDrawings, saveDrawings, snapshotDrawings } from "./drawing/pending";
import { emptyDrawing } from "./drawing/scene";
import type { ViewMode } from "./editor/editor";
import type { NoteRef } from "./editor/host";
import { fileName, isNoteFile, isUnder, movedPath, noteName, parentDir, viewFileExt } from "./paths";
import { type BoardCopy, moveReach, publishingBoardCopy, watchBoardCopies, watchBoardPaths, wrongRewrite } from "./links/update";
import type { OpenWhere } from "./tabs";
import type { Workspace } from "./workspace";
import { conflictCopyStem } from "./editor/merge3";

/** What these ask of the settings (Settings → Editor, Files and links, Note composer); set by the app. */
export const fileSettings = {
  /** Where "Create new note" puts a note when no folder is given. */
  newNoteFolder: () => "",
  /** The editing mode new notes open in (Live Preview or Source mode). */
  editingMode: (): ViewMode => "live",
  /** Whether deleting removes for good instead of moving to the vault's .trash. */
  permanentDelete: () => false,
  /** Asked before a delete that wasn't confirmed already; false cancels it. */
  confirmDelete: (_path: string): Promise<boolean> => Promise.resolve(true),
  /** Asked before merging one note into another; false cancels. */
  confirmMerge: (_from: string, _into: string): Promise<boolean> => Promise.resolve(true),
  /** Set in a window with no vault: tells the user why nothing was created. */
  noVault: null as (() => void) | null,
  /** Told after a move, with the files (`Vault.fileRefs`) and link-source paths from before it (to update links). */
  renamed: (_from: string, _to: string, _before: NoteRef[], _sources: readonly string[], _copies: readonly BoardCopy[]) => {},
};

/** Show `entry` from the create reply. Read the whole list when a parent is missing or a newer disk read already landed. */
async function showNewFile(ws: Workspace, entry: FileEntry, epoch?: number): Promise<void> {
  if (ws.vault.adoptAdded?.(entry, epoch)) return;
  await ws.vault.refreshFiles();
}

async function publish(ws: Workspace, entry: FileEntry, epoch?: number): Promise<FileEntry> {
  await showNewFile(ws, entry, epoch);
  // A copy or a daily note from a template can already contain links. Without
  // this, the link index waits for a later save and those backlinks never appear.
  ws.vault.written(entry.path);
  return entry;
}

/** What stops a create in a window with no vault, once `fileSettings.noVault` has told the user. */
export const NO_VAULT = new Error("no vault open");

function needVault() {
  if (!fileSettings.noVault) return;
  fileSettings.noVault();
  throw NO_VAULT;
}

export async function createNote(ws: Workspace, path: string, content = "", source = sourceVault(), bindVault?: string): Promise<FileEntry> {
  needVault();
  const epoch = ws.vault?.fileEpoch?.() ?? 0;
  // The vault captured by the caller is checked in the same turn as the create.
  // `bindVault` is set only by a restore, so ordinary creates omit it.
  if (writesSealed() || backendRoot() !== source) {
    return publish(ws, await queueVaultCreate("note", path, content, source), epoch);
  }
  const created = bindVault !== undefined ? api.createNote(path, content, bindVault) : api.createNote(path, content);
  return publish(ws, await created, epoch);
}

/**
 * A version from disk the editor could not merge with its typing, kept as a new note next to the
 * one it came from (S1208 RA review). Created like any note, so the explorer shows it at once.
 */
export async function keepConflictCopy(ws: Workspace, path: string, text: string): Promise<string> {
  const slash = path.lastIndexOf("/"), dot = path.lastIndexOf(".");
  const ext = dot > slash ? path.slice(dot) : "";
  const stem = conflictCopyStem(path, new Date());
  // The file list can lag behind the disk (a copy another device made this minute): a name the
  // backend refuses is skipped, and the next free one is tried.
  const taken = new Set<string>();
  for (;;) {
    const name = freeName(ws, stem, ext, false, taken);
    try {
      return (await createNote(ws, name, text)).path;
    } catch (err) {
      if (taken.size >= 50 || !/already exists/i.test(String(err))) throw err;
      taken.add(name.toLowerCase());
    }
  }
}

/** Conflicted copies of boards asked for in this page that the file list may not show yet. */
const boardCopies = new Set<string>();

/**
 * Unsaved board text that a newer board on disk replaces, kept as a new board next to it (S1208 SK
 * review r3). True when the copy's record is in the write journal now, in the same turn, so it is
 * kept even if the window closes before the create lands. When storage refused the record (review
 * r4), the promise says when the create landed (true) instead; until then nothing is kept but the
 * caller's own text, which it must not drop.
 */
export function keepCanvasCopy(ws: Workspace, path: string, text: string, source = sourceVault()): true | Promise<boolean> {
  const slash = path.lastIndexOf("/"), dot = path.lastIndexOf(".");
  const ext = dot > slash ? path.slice(dot) : "";
  const name = freeName(ws, conflictCopyStem(path, new Date()), ext, false, boardCopies);
  boardCopies.add(name.toLowerCase());
  const epoch = ws.vault?.fileEpoch?.() ?? 0;
  const { journaled, landed } = journalVaultCreate("note", name, text, source);
  void flushHandoff();
  // The notice names the file the copy landed in: a create that met a file of that name lands
  // under the next free one (S1208 SK review r5). A journaled copy that has not landed yet is
  // named as reserved; its replay creates it.
  const told = (copy: string) => notice([`“${fileName(path)}” changed elsewhere while you were editing it. Your version is kept in “${fileName(copy)}”.`]);
  const published = publishingBoardCopy(ws, path, text);
  const shown = landed.then((entry) => {
    told(entry.path);
    void publish(ws, entry, epoch).catch((err) => console.warn(`Could not show the conflicted copy ${name}`, err)).finally(published);
    return true;
  }, (err) => {
    published();
    console.warn(`Could not keep the conflicted copy ${name}`, err);
    if (journaled) told(name);
    return false;
  });
  return journaled ? true : shown;
}

async function makeFolder(path: string, source = sourceVault()): Promise<FileEntry> {
  if (writesSealed() || backendRoot() !== source) return queueVaultCreate("folder", path, "", source);
  return api.createFolder(path);
}

/**
 * Create "Untitled.md" (or "Untitled 1.md", ...) in a folder (by default
 * where Settings → Files and links puts new notes) and open it for editing.
 */
export async function newNote(ws: Workspace, folder: string = fileSettings.newNoteFolder(), where?: OpenWhere): Promise<string> {
  if (folder && !ws.vault.isFolder(folder)) await makeFolder(folder).catch(() => {});
  const entry = await createNote(ws, freeName(ws, `${folder ? `${folder}/` : ""}Untitled`, ".md"));
  await ws.open(entry.path, { where: where ?? (ws.active.path !== null || ws.active.type ? "tab" : false) });
  // A new note is for writing in, even when new tabs open in Reading view.
  if (ws.active.path === entry.path && ws.active.mode === "reading") ws.setMode(fileSettings.editingMode());
  return entry.path;
}

// Serialize creation so two stationary clicks cannot choose the same free name.
let creatingCanvas = Promise.resolve();
export function newCanvas(ws: Workspace, folder = fileSettings.newNoteFolder(), kind: "canvas" | "base" = "canvas"): Promise<string> {
  const next = creatingCanvas.then(async () => {
    if (folder && !ws.vault.isFolder(folder)) await makeFolder(folder).catch(() => {});
    const entry = await createNote(ws, freeName(ws, `${folder ? `${folder}/` : ""}Untitled`, `.${kind}`), kind === "base" ? "views:\n  - type: table\n    name: View\n" : '{}');
    await ws.open(entry.path, { where: ws.active.path !== null || ws.active.type ? "tab" : false });
    return entry.path;
  });
  creatingCanvas = next.then(() => {}, () => {});
  return next;
}

/** "Drawing 2026-11-05 14.30.05": a new drawing's name, from when it is made. */
export function drawingStem(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `Drawing ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
}

let creatingDrawing = Promise.resolve();
/** Create an empty drawing in a folder; returns its path. Two at once get different names. */
export function createDrawing(ws: Workspace, folder: string): Promise<string> {
  const next = creatingDrawing.then(async () => {
    if (folder && !ws.vault.isFolder(folder)) await makeFolder(folder).catch(() => {});
    const entry = await createNote(ws, freeName(ws, `${folder ? `${folder}/` : ""}${drawingStem()}`, ".excalidraw"), emptyDrawing());
    return entry.path;
  });
  creatingDrawing = next.then(() => {}, () => {});
  return next;
}

/**
 * Create an empty drawing in a folder (by default where new notes go) and
 * open it in a new tab when this one shows something. Returns its path.
 */
export async function newDrawing(ws: Workspace, folder = fileSettings.newNoteFolder()): Promise<string> {
  const path = await createDrawing(ws, folder);
  await ws.open(path, { where: ws.active.path !== null || ws.active.type ? "tab" : false });
  return path;
}

/** Create an empty "Untitled" folder; returns its path. */
export async function newFolder(ws: Workspace, parent = ""): Promise<string> {
  needVault();
  const epoch = ws.vault?.fileEpoch?.() ?? 0;
  const entry = await makeFolder(freeName(ws, `${parent ? `${parent}/` : ""}Untitled`, ""));
  await showNewFile(ws, entry, epoch);
  return entry.path;
}

/** A path no file has: `stem` and `ext`, else with " 1", " 2", ... after the stem (only those, if `numbered`). */
function freeName(ws: Workspace, stem: string, ext: string, numbered = false, refused?: ReadonlySet<string>) {
  for (let i = Number(numbered); ; i++) {
    const path = `${stem}${i ? ` ${i}` : ""}${ext}`;
    if (!pathTaken(ws.vault, path) && !refused?.has(path.toLowerCase())) return path;
  }
}

/** The file at `path`, ignoring case. The real vault answers from its path map; a test double still scans. */
function fileAt(vault: { files: readonly FileEntry[]; matchPath?: (path: string) => FileEntry | undefined }, path: string): FileEntry | undefined {
  if (typeof vault.matchPath === "function") return vault.matchPath(path);
  const lower = path.toLowerCase();
  return vault.files.find((file) => file.path.toLowerCase() === lower);
}

function pathTaken(vault: { files: readonly FileEntry[]; matchPath?: (path: string) => FileEntry | undefined }, path: string): boolean {
  return fileAt(vault, path) !== undefined;
}

/**
 * The typed name and where it renames `path` to (null when it is the same name). A file keeps its folder and
 * extension. A note, board, base or drawing shows only its name, so what is typed is the whole name: "Plans.base"
 * for a base gives "Plans.base.base", and a dotted name like "v1.2" stays as typed. Any other file shows its
 * extension, so typing it again ("network.png") does not double it. Before S1208 SV a picture got ".md".
 */
function renameTarget(ws: Workspace, path: string, newName: string): { name: string; to: string | null } {
  let name = newName.trim();
  const isDir = ws.vault.isFolder(path);
  const own = isDir || viewFileExt(path) || isNoteFile(path) ? "" : /\.[^.]+$/.exec(fileName(path))?.[0] ?? "";
  if (own && name.toLowerCase().endsWith(own.toLowerCase())) name = name.slice(0, -own.length);
  const ext = isDir ? "" : viewFileExt(path) || own || (isNoteFile(path) ? ".md" : "");
  if (name === (ext ? fileName(path).slice(0, -ext.length) : fileName(path))) return { name, to: null };
  const dir = parentDir(path);
  return { name, to: `${dir ? dir + "/" : ""}${name}${ext}` };
}

const LINK_CHARS = "Links will not work with file names containing any of these characters: # ^ [ ] |";

/** Why a rename is refused, or "" when it can be committed. An empty draft is only an error on commit. */
export function renameError(ws: Workspace, path: string, newName: string, commit = false): string {
  const { name, to } = renameTarget(ws, path, newName);
  if (!name || name === "." || name === "..") return commit ? "Enter a file or folder name." : "";
  if (/[\\/:\x00-\x1f]/.test(name)) return "File name cannot contain any of these characters: \\ / :";
  // Grove's links stop at these, so a renamed attachment's updated embeds would stop working (Obsidian
  // warns with these words and goes on). Notes are left as they were (S1208 SV review r1).
  if (!ws.vault.isFolder(path) && !isNoteFile(path)) {
    if (/[#^[\]|]/.test(name)) return LINK_CHARS;
    // Grove's link lookup decodes "%20" and the like, so ![[Site%20plan.png]] would show "Site plan.png"
    // (Obsidian reads it as written). Only a name the lookup would decode is refused: "50%" and "%e9" alone
    // (not UTF-8, so read as written) are fine (S1208 SV review r2, r3).
    const escape = /%[0-9a-f]{2}/i.exec(name)?.[0];
    if (escape && decoded(name) !== name) return `Links will not work with file names containing “${escape}”: links read it as an escaped character.`;
  }
  const clash = to && fileAt(ws.vault, to);
  if (clash && clash.path !== path) return "There's already a file with the same name";
  return "";
}

/** `name` as the link lookup reads it (`bareTarget`): percent escapes decoded, unless they are not UTF-8. */
function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Rename a file (keeping its folder and extension) or a folder. */
export async function renameFile(ws: Workspace, path: string, newName: string) {
  const problem = renameError(ws, path, newName, true);
  if (problem) throw new Error(problem);
  const { to } = renameTarget(ws, path, newName);
  if (!to) return;
  await relocate(ws, path, to);
  // A note may have such a name, as in Obsidian ("Issue #12"), but its links stay as they are (links/update.ts).
  const unlinkable = /[#[\]|]/;
  if (isNoteFile(to) && unlinkable.test(fileName(to)) && !unlinkable.test(fileName(path))) notice([LINK_CHARS], 8000);
}

/** Move a note or folder into another folder ("" for the vault root). */
export async function moveFile(ws: Workspace, path: string, folder: string) {
  if (folder === parentDir(path)) return;
  const isDir = ws.vault.isFolder(path);
  if (isDir && isUnder(folder.toLowerCase(), path.toLowerCase())) return;
  const name = fileName(path);
  const to = folder ? `${folder}/${name}` : name;
  const clash = pathTaken(ws.vault, to);
  const ext = isDir ? "" : /\.[^.]+$/.exec(name)?.[0] ?? "";
  try {
    await relocate(ws, path, clash ? freeName(ws, to.slice(0, to.length - ext.length), ext, true) : to);
  } catch (err) {
    if (err instanceof LinkRedirect) notice([err.message], 8000); // the move prompt and a drag only log a failed move
    throw err;
  }
}

/** A move refused because a link it would write would open another file, or none (S1208 SV review r3, r4). */
class LinkRedirect extends Error {}

// A move waits for note writes already sent, and a link update holds its next
// read or write while a move runs, so neither works on a path that is moving.
const moving = new Set<Promise<unknown>>();
const writing = new Set<Promise<unknown>>();
function track<T>(set: Set<Promise<unknown>>, task: Promise<T>): Promise<T> {
  set.add(task);
  const done = () => void set.delete(task);
  task.then(done, done);
  return task;
}

/** Whether a rename or move is under way. Check it just before sending a read or write. */
export const isMoving = () => moving.size > 0;

/** Settles once no rename or move is under way. */
export async function movesSettled() {
  while (moving.size) await Promise.allSettled([...moving]);
}

/** Move a file or folder; the loaded notes and everything open follow. */
function relocate(ws: Workspace, from: string, to: string): Promise<void> {
  return track(moving, (async () => {
    while (writing.size) await Promise.allSettled([...writing]);
    await relocateNow(ws, from, to);
  })());
}

function staleRoot(vault: string): boolean {
  return writesSealed() || backendRoot() !== vault;
}

async function relocateNow(ws: Workspace, from: string, to: string) {
  const vault = sourceVault();
  if (writesSealed()) {
    console.warn("Could not rename while a vault switch is saving");
    return;
  }
  if (ws.vault.isFolder(from) && isUnder(parentDir(to).toLowerCase(), from.toLowerCase())) throw new Error("A folder cannot move into itself.");
  const clash = fileAt(ws.vault, to);
  if (clash && clash.path !== from) throw new Error(`"${to}" already exists`);
  // Other windows flush and hold this path before the rename. A failed peer
  // save aborts quietly: there is no dialog, and the file stays where it is.
  // The vault captured here is checked again in the same turn as renamePath.
  // The whole rename is work the user accepted, from asking the other windows to hold until they
  // are told it is done and this window's tabs and bookmarks follow (Workspace.onMove): a close
  // waits for it and counts it, so its bookmark move is in the close's flush and durable keep,
  // and the other windows are not left holding the path (S1208 RA review r14, r15).
  const untrack = trackWork(`the tabs and bookmarks for “${fileName(to)}”`);
  // An error after the backend rename landed does not make the move an abort: the other windows
  // are told it moved (DONE ok), and the error is reported once they have been (review r16).
  let afterMove: { err: unknown } | null = null;
  try {
    await coordinatePaths(from, to, () => relocateHeld(ws, from, to, vault, (err) => { afterMove ??= { err }; }));
  } finally {
    untrack();
  }
  if (afterMove) throw (afterMove as { err: unknown }).err;
}

async function relocateHeld(ws: Workspace, from: string, to: string, vault: string, failedAfter: (err: unknown) => void): Promise<boolean> {
  const under = (p: string) => isUnder(p, from);
  // Hold before the gap, after draining writes that already left. A keystroke
  // or a retry during linkSources/renamePath stays dirty and does not recreate
  // the source once the rename has removed it. Only this drain may write through the hold.
  holdSaves(ws, under);
  let moved = false;
  let stopCopies: (() => void) | undefined;
  try {
    const endDrain = beginHoldDrain(under);
    try { await flushSaves(ws, under); await flushHandoff(); } finally { endDrain(); }
    // A failed queue stays put and is retargeted with the file. It cannot recreate the source.
    const before = ws.vault.fileRefs();
    // A watcher can preserve the only link while linkSources, renamePath
    // or followMove is pending. Bridge the gap to the updater's listeners.
    const copies: BoardCopy[] = [];
    const stopBranches = watchBoardCopies(ws, (path, text) => copies.push({ path, text }));
    const stopPaths = watchBoardPaths(ws, () => {}, (path, kept) => copies.push({ path, kept }));
    stopCopies = () => { stopBranches(); stopPaths(); };
    // Old-name links can stop resolving as soon as renamePath returns.
    const targets = before.filter((n) => under(n.path)).map((n) => n.path);
    const { rivals, movers } = moveReach(before, from, to, ws.vault.links, (path) => !!ws.editors.doc(path));
    const linkers = targets.length ? await api.linkSources([...targets, ...rivals]) : [];
    // Typed or pasted and not saved yet, a link is not in the backend's index (S1208 TI review r2).
    const open = before.filter((n) => isNoteFile(n.path) && !under(n.path) && ws.editors.doc(n.path)).map((n) => n.path);
    const sources = [...new Set([...linkers, ...open, ...movers])];
    const switched = () => {
      if (!staleRoot(vault)) return false;
      releaseSaves(ws, under);
      console.warn("Could not rename while a vault switch is saving");
      return true;
    };
    if (switched()) return false;
    // With the same files and linking notes the update will use: a link it would write to a moved
    // file other than a note must still open that file. Nothing has moved yet (S1208 SV review r3, r4).
    // A canvas or drawing can link to a moved file too. A note-only move is checked in the update
    // itself; this pre-check reads them when a picture or other file moves (S1208 TL).
    const surfaces = before.filter((n) => /\.(canvas|excalidraw)$/i.test(n.path)).map((n) => n.path);
    const wrong = await wrongRewrite(ws, from, to, before, [...linkers, ...open, ...surfaces]);
    // Its reads wait, so the vault is checked again here, in the same turn as renamePath (review r5).
    if (switched()) return false;
    if (wrong) {
      const now = `“${fileName(wrong.to)}” at “${wrong.to}”`;
      throw new LinkRedirect(wrong.lands
        ? `A link to ${now} would be written as “${wrong.target}”, which would open “${wrong.lands}”, so nothing was moved.`
        : `A link to ${now} would be written as “${wrong.target}”, which would not open it, so nothing was moved.`);
    }
    const epoch = ws.vault?.fileEpoch?.() ?? 0;
    await api.renamePath(from, to);
    // The file has moved: from the backend's reply nothing undoes that (S1208 RA review r15, r16,
    // r17). Each step after it runs whatever the others do: editors, canvases, drawings and the
    // queue follow it, the hold is released, tabs and bookmarks follow, the other windows are
    // told it moved, and links are offered. An error is handed to the caller, reported after the
    // others were told. The hold blocked a retry of the old path. The queue now names the new one.
    moved = true;
    const swap = (p: string) => movedPath(p, from, to);
    // These five stay in the backend reply's turn, as before.
    const now = (run: () => void) => {
      try {
        run();
      } catch (err) {
        failedAfter(err);
      }
    };
    const step = async (run: () => unknown) => {
      try {
        await run();
      } catch (err) {
        failedAfter(err);
      }
    };
    now(() => ws.editors.move(under, swap));
    now(() => retargetCanvases(under, swap));
    // Open boards, their undo and redo and their unsaved text take the move in this turn (S1208 SK).
    now(() => followBoardMove(from, to));
    now(() => retargetDrawings(under, swap));
    now(() => retargetHandoff(vault, under, swap));
    now(() => releaseSaves(ws, under));
    // Boards follow in the order the moves landed, once the file list has this one (S1208 SK).
    let listed!: () => void;
    now(() => queueBoards(ws, from, to, vault, new Promise<void>((resolve) => { listed = resolve; })));
    await step(async () => {
      await flushHandoff();
      await flushSaves(ws, (p) => isUnder(p, to));
    });
    await step(() => ws.followMove(swap, epoch));
    listed?.();
    // Asks first; the link updates the user accepts are tracked on their own (links/update.ts).
    await step(() => fileSettings.renamed(from, to, before, sources, copies));
    return true;
  } catch (err) {
    if (!moved) releaseSaves(ws, under);
    throw err;
  } finally {
    stopCopies?.();
  }
}

/** The part of a path a move outside must keep for Grove to take it as the same file: a note stays a note. */
const extensionOf = (path: string) => (/\.[^./]+$/.exec(path)?.[0] ?? "").toLowerCase();

type OutsideChange = { kind: string; paths: string[] };
/** Renames made outside, by the change's own `paths`: saves to the old name wait until `followOutside` has moved them on. */
const outsideHolds = new Map<readonly string[], () => void>();
/** A file list, or the next rename, that never comes must not keep a note from being saved. */
const OUTSIDE_HOLD_MS = 10_000;
/**
 * Open and renamed files, by their old path, that the last file list had neither there nor at `to`, where the renames so
 * far took them, or that a change still to be followed takes from `to`, where another file may be by now: a later batch
 * says where they are (S1208 TI review r2, r3, r4). A `to` of null: its file is lost for good. Saves to them wait.
 */
const adrift = new Map<string, { to: string | null; end: () => void }>();

/**
 * A change made outside Grove, as it arrives. Until the file list shows a rename, a save to the old name would make
 * that file again, and the tab would stay on it (S1208 TI review r1).
 */
export function holdOutside(ws: Workspace, kind: string, paths: readonly string[]) {
  const [from, to] = paths;
  if (kind !== "rename" || !from || !to) return;
  const under = (p: string) => isUnder(p, from);
  const end = () => {
    if (!outsideHolds.delete(paths)) return;
    clearTimeout(timer);
    releaseSaves(ws, under);
  };
  const timer = setTimeout(end, OUTSIDE_HOLD_MS);
  holdSaves(ws, under);
  outsideHolds.set(paths, end);
}

/**
 * Changes made outside Grove, once the file list shows them (S1208 TI). A file or folder renamed there takes its open
 * tabs, unsaved text, history and bookmarks with it. Before, the tab stayed on the old name, and the next key wrote a
 * second note there. Links are left as they are: whoever renamed the file may be updating them too. A note that was
 * deleted stays open with its text, which may be the only copy left, and a notice says so. `coming`: the changes of the
 * next batch so far.
 */
export function followOutside(ws: Workspace, batch: readonly OutsideChange[], coming: readonly OutsideChange[] = []) {
  try {
    const vault = sourceVault();
    if (!staleRoot(vault)) followChanges(ws, batch, coming, vault);
    else for (const { end } of [...adrift.values()]) end();
  } finally {
    for (const { paths } of batch) outsideHolds.get(paths)?.();
  }
}

function followChanges(ws: Workspace, batch: readonly OutsideChange[], coming: readonly OutsideChange[], vault: string) {
  const renames = batch.flatMap(({ kind, paths: [from, to] }) => (kind === "rename" && from && to ? [[from, to] as const] : []));
  /** What the batches before this one left open, the deepest first. */
  const carried = [...adrift].map(([from, { to }]) => [from, to] as const).sort(([a], [b]) => b.length - a.length);
  const open = [...new Set([...ws.editors.loaded(), ...ws.layout.tabs().flatMap((tab) => tab.path ?? [])])];
  /** Where a file is after some of the batch's changes. `moved`: not under its first name any more. */
  type Spot = { path: string; moved: boolean; gone: boolean };
  /** After one change more. Null: another file took its place. `landed`: where the change put notes that are open here. */
  const step = (spot: Spot, { kind, paths }: OutsideChange, landed: ReadonlySet<string>): Spot | null => {
    const [from, to] = paths;
    if (kind === "rename" && from && to && isUnder(spot.path, from)) return { path: movedPath(spot.path, from, to), moved: true, gone: false };
    if (!paths.some((p) => isUnder(spot.path, p))) return spot;
    // One made again under the note's own name is the same note: programs save that way. Another open note is not (review r6).
    if (spot.moved ? kind === "remove" || kind === "rename" : landed.has(spot.path)) return null;
    return { ...spot, gone: kind === "remove" };
  };
  const farOf = (path: string) => carried.find(([from]) => isUnder(path, from));
  /** Names that open notes had come to before this batch. */
  const held = new Set(open.flatMap((path) => { const far = farOf(path); return far && far[1] !== null ? [movedPath(path, far[0], far[1])] : []; }));
  const own = (path: string): Spot | null => (held.has(path) ? null : { path, moved: false, gone: false });
  const start = (path: string): Spot | null => {
    const far = farOf(path);
    if (!far) return own(path);
    return far[1] === null ? null : { path: movedPath(path, far[0], far[1]), moved: true, gone: false };
  };
  // All open notes together, one change at a time.
  let spots = open.map(start);
  const landings = batch.map((change) => {
    const { kind, paths: [from, to] } = change;
    const landed = new Set(kind === "rename" && from && to ? spots.flatMap((spot) => (spot && isUnder(spot.path, from) ? [movedPath(spot.path, from, to)] : [])) : []);
    spots = spots.map((spot) => spot && step(spot, change, landed));
    return landed;
  });
  const last = (spot: Spot | null) => batch.reduce((at, change, i) => at && step(at, change, landings[i]), spot);
  const walk = (spot: Spot | null): string | null => {
    const end = last(spot);
    return end && !end.gone ? end.path : null;
  };
  /**
   * Where the renames so far, one after another ("A" to "B" to "C"), took the file that was at `path`. Null: it was deleted,
   * or another took its place.
   */
  const taken = (path: string): string | null => {
    const far = farOf(path), to = walk(start(path));
    // It is nowhere there, but it, or a folder that went with it, was renamed from the old name again: it had come back.
    const again = far && to !== null && !ws.vault.entry(to) && renames.some(([from]) => isUnder(path, from) && isUnder(from, far[0]));
    return again ? walk(own(path)) : to;
  };
  /** Whether a change still to be followed takes the file at `path` on, deletes it or puts another in its place: the list may have that one there. */
  const leaves = (path: string) => coming.some(({ kind, paths }) => (kind === "remove" || (kind === "rename" && paths.length > 1)) && paths.some((p) => isUnder(path, p)));
  const known = new Map<string, string>();
  /** Where open notes go: never two to one name, which would drop one's text and undo. */
  const claimed = new Set<string>();
  /** The path a tab, a buffer or a bookmark at `path` goes on with. Asked again after the move, it answers as before it. */
  const swap = (path: string): string => {
    let now = known.get(path);
    if (now !== undefined) return now;
    now = path;
    // Only a finished move: "Note.md" set aside and written again (a safe save, a sync) is still where it was.
    if (!ws.vault.entry(path)) {
      const to = taken(path), there = to === null || leaves(to) ? undefined : ws.vault.entry(to);
      // Where a note that is open too was, that tab shows what is there now, and this one's file is gone.
      if (to !== null && there && (there.is_dir || extensionOf(path) === extensionOf(to)) && !(ws.editors.isLoaded(path) && ws.editors.isLoaded(to))) now = to;
    }
    if (now !== path && open.includes(path)) {
      if (claimed.has(now)) now = path;
      else claimed.add(now);
    }
    known.set(path, now);
    return now;
  };
  const under = (path: string) => swap(path) !== path;
  /** Each rename's own file by its first name. The deepest first: a note renamed in a renamed folder goes its own way. */
  const first = renames.map(([from], i) => [...carried, ...renames.slice(0, i)].reduceRight((path, [was, now]) => (now !== null && isUnder(path, now) ? movedPath(path, now, was) : path), from));
  const sources = [...new Set([...first, ...adrift.keys()])];
  const waiting = new Map<string, string | null>();
  for (const path of [...sources, ...open]) {
    const to = taken(path);
    if (to !== null && to !== path && !ws.vault.entry(path) && (leaves(to) || !ws.vault.entry(to))) waiting.set(path, to);
  }
  // A note whose file is another's now, or went where another open note is, stays lost: neither its folder's way nor a new
  // file under its name, which changes still to come may move, takes it along later.
  for (const path of open) {
    if (ws.vault.entry(path) || waiting.has(path)) continue;
    const to = taken(path), lost = to === null ? last(start(path)) === null : to !== path && !under(path);
    if ((lost && coming.some(({ paths }) => paths.some((p) => isUnder(path, p)))) || (to === null && [...waiting].some(([from, now]) => now !== null && from !== path && isUnder(path, from)))) waiting.set(path, null);
  }
  // The open files as well as what was renamed: a renamed folder's old name may be in use again, and they are not in it.
  const moved = [...new Set([...sources, ...open])].sort((a, b) => b.length - a.length).flatMap((from) => (under(from) ? [[from, swap(from)] as const] : []));
  const moves = moved.filter(([path, now]) => !moved.some(([from, to]) => from !== path && isUnder(path, from) && movedPath(path, from, to) === now));
  if (moves.length) {
    ws.editors.move(under, swap);
    retargetCanvases(under, swap);
    for (const [from, to] of moves) followBoardMove(from, to);
    retargetDrawings(under, swap);
    retargetHandoff(vault, under, swap);
    void track(moving, ws.followMove(swap)).catch((err) => console.warn("Could not follow a rename made outside Grove", err));
  }
  for (const [path, { end }] of [...adrift]) if (!waiting.has(path)) end();
  for (const [path, to] of waiting) awaitRename(ws, path, to);
  tellGone(ws, (path) => !waiting.has(path) && taken(path) !== path);
}

/** Holds saves to `path` until a later change says where the file went from `to`, or until none has come for too long. */
function awaitRename(ws: Workspace, path: string, to: string | null) {
  const known = adrift.get(path);
  if (known) return void (known.to = to);
  const under = (p: string) => isUnder(p, path);
  const end = () => {
    if (!adrift.delete(path)) return;
    clearTimeout(timer);
    releaseSaves(ws, under);
  };
  const timer = setTimeout(() => {
    end();
    if (!writesSealed()) tellGone(ws, under);
  }, OUTSIDE_HOLD_MS);
  holdSaves(ws, under);
  adrift.set(path, { to, end });
}

/** Names the open notes that `lost` picks and that are not in the file list, except those with unsaved text: they are saved again. */
function tellGone(ws: Workspace, lost: (path: string) => boolean) {
  const gone = new Set(ws.layout.tabs().flatMap(({ path }) => (path && !ws.vault.entry(path) && lost(path) && !ws.editors.recoveryStatus(path).dirty ? [path] : [])));
  if (!gone.size) return;
  const names = [...gone].map((path) => `“${noteName(path)}”`), one = names.length === 1;
  const shown = names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");
  notice([`${shown} ${one ? "was" : "were"} deleted outside Grove.`, `${one ? "It is" : "They are"} still open here. Typing in ${one ? "it" : "one"} saves it again.`], 12000);
}

let boardQueue: Promise<void> = Promise.resolve();

/**
 * A file or folder moved, in this window or another (S1208 SK review r3): every board this page
 * has open or unsaved takes it now, in one turn: its unsaved text once, then each view's board, undo
 * and redo. Nothing is written here; the unsaved text saves as the user's own edit always does.
 */
export function followBoardMove(from: string, to: string): void {
  moveOpenCanvases((text) => retargetFileCards(text, from, to));
}

/**
 * Point every board's file cards at a moved file or folder, as Obsidian does (S1208 SK): a
 * card left on the old path only says "File not found". The moves' updates run one after
 * another, in the order the moves landed, so a quick second rename sees the first one's boards.
 * A later move and a closing window wait for them. The rename itself does not.
 */
function queueBoards(ws: Workspace, from: string, to: string, vault: string, listed: Promise<void>) {
  const untrack = trackWork(`the boards that show “${fileName(to)}”`);
  const run = boardQueue
    .then(() => listed)
    .then(() => retargetBoards(ws, from, to, vault))
    .catch((err) => console.warn("Could not point the boards' file cards at the new path", err))
    .finally(untrack);
  boardQueue = run;
  void track(writing, run);
}

async function retargetBoards(ws: Workspace, from: string, to: string, vault: string) {
  const change = (text: string) => retargetFileCards(text, from, to);
  const boards = ws.vault.fileRefs().map((f) => f.path).filter((path) => /\.canvas$/i.test(path));
  const left: string[] = [];
  let next = 0;
  // A few reads at a time: a vault with many boards does not flood the backend.
  const worker = async () => {
    while (next < boards.length) {
      const path = boards[next++];
      let done: BoardUpdate = "failed";
      try { done = await retargetBoard(ws, path, change, vault); } catch (err) { console.warn(err); }
      if (done !== "done") left.push(`${fileName(path)}${done === "too large" ? " (too large to update)" : ""}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, boards.length) }, worker));
  // The move itself succeeded; such a board shows "File not found" on its card, as before.
  if (left.length) {
    console.warn(`Could not point the file cards of ${left.join(", ")} at the new path`);
    notice([`Some boards still show “${fileName(from)}” on their cards: ${left.join(", ")}.`]);
  }
}

type BoardUpdate = "done" | "too large" | "failed";
type StageBoard = (disk: string, next: string | null) => void | ((landed: boolean) => void);

/**
 * One board on disk follows a move (S1208 SK review r3). It is written only over the disk version
 * it read, checked by the backend at the write (`expected`). A board changed since is read again;
 * one deleted since is not created. The backend's exchange has its own limit, in the notes. A board
 * too large to read with its version is reported, not counted as done. Unsaved text of the board,
 * in this window already followed the move. Reconcile the actual card destinations after the
 * checked write, even if the watcher arrives late or the scan found a redirected card.
 */
async function retargetBoard(ws: Workspace, path: string, change: (text: string) => string | null, vault: string, stage?: StageBoard): Promise<BoardUpdate> {
  for (let tries = 0; tries < 3; tries++) {
    if (staleRoot(vault)) return stage ? "failed" : "done";
    // File cards scan every board. Link updates have already selected their boards and
    // need the versioned text even if another writer has since updated the link.
    if (!stage) {
      let text: string;
      try { text = await api.readNote(path); } catch { return "done"; }
      if (change(text) === null) { fileCardsUnchanged(path, text); return "done"; }
    }
    // Even a no-op can adopt the returned text. It gets no checked
    // write to reject a stale reply. A peer's save can arrive before
    // the next frame delivers the vault's batched modification.
    let disk, stale = false;
    const invalidate = (saved: string) => { if (saved === path) stale = true; };
    const stop = onSurfaceSave(invalidate);
    const modified = ws.vault.onModified?.(invalidate);
    const diskChange = ws.vault.onDiskChange?.((_kind, paths) => paths.forEach(invalidate));
    try { disk = await api.noteVersion(vault, path); } catch { return "failed"; }
    finally { stop(); modified?.(); diskChange?.(); }
    if (stale) continue;
    if (!disk) return stage ? "failed" : "done"; // deleted meanwhile
    if (disk.text === null) return "too large";
    const next = change(disk.text);
    if (staleRoot(vault)) return stage ? "failed" : "done";
    // Before the write, so the echo meets the text this page already expects.
    let finish;
    try { finish = stage?.(disk.text, next); }
    catch (err) { console.warn(err); return "failed"; }
    if (next === null) {
      if (!stage) fileCardsUnchanged(path, disk.text);
      return "done";
    }
    let status;
    try {
      status = await writeVaultNote(path, next, () => ws.vault.written(path), undefined, vault, disk.version);
    } catch (err) {
      finish?.(false);
      if (!isDiskConflict(err)) return "failed";
      continue;
    }
    finish?.(status === "sent");
    if (!stage && status === "sent") fileCardsWritten(path, next);
    return status === "sent" ? "done" : "failed";
  }
  return "failed";
}

/**
 * Write one canvas or drawing after a link update, over the disk version just read.
 * `stage` sees the versioned source and proposed bytes before each attempt, so a view can
 * recognize the echo. Its completion runs after each attempt, including before a retry.
 */
export function writeRetargeted(ws: Workspace, path: string, change: (text: string) => string | null, stage?: StageBoard): Promise<BoardUpdate> {
  return track(writing, retargetBoard(ws, path, change, sourceVault(), stage));
}

function holdSaves(ws: Workspace, under: (path: string) => boolean) {
  ws.editors.hold(under);
  holdCanvases(under);
  holdDrawings(under);
}

function releaseSaves(ws: Workspace, under: (path: string) => boolean) {
  ws.editors.release(under);
  releaseCanvases(under);
  releaseDrawings(under);
}

async function flushSaves(ws: Workspace, which: (path: string) => boolean): Promise<boolean> {
  const results = await Promise.all([ws.editors.flush(which), saveCanvases(which), saveDrawings(which)]);
  return results.every((ok) => ok !== false);
}

/** Text this page already holds for `path`, so a copy does not read another vault. */
function loadedCopy(ws: Workspace, path: string, ext: string): string | undefined {
  if (ext === ".md") return ws.editors.doc(path)?.toString();
  const rows = ext === ".canvas" ? snapshotCanvases() : snapshotDrawings();
  return rows.find((row) => row.path === path)?.text;
}

/** Obsidian's "Make a copy": number the name beside the file, keeping its extension and exact contents. */
export async function copyNote(ws: Workspace, path: string): Promise<string> {
  if (!isNoteFile(path) && !viewFileExt(path)) return copyBytes(ws, path);
  const source = sourceVault();
  await Promise.all([ws.saveNow(path), saveCanvases((p) => p === path), saveDrawings((p) => p === path)]);
  const ext = viewFileExt(path) || ".md";
  const dest = freeName(ws, path.slice(0, -ext.length), ext, true);
  const snap = loadedCopy(ws, path, ext);
  // A loaded note or canvas is this page's text, even while a switch is sealed.
  if (snap !== undefined) {
    const entry = await createNote(ws, dest, snap, source);
    await ws.open(entry.path);
    return entry.path;
  }
  // A closed file is read only while `source` is still the backend, in the
  // same turn as the read. Otherwise the read waits until that vault is current.
  let content: string | null = null;
  if (backendRoot() === source && !writesSealed()) content = await api.readNote(path);
  if (content === null || backendRoot() !== source || writesSealed()) {
    const epoch = ws.vault?.fileEpoch?.() ?? 0;
    const entry = await queueVaultCopy(source, path, dest);
    await showNewFile(ws, entry, epoch);
    ws.vault.written(entry.path);
    await ws.open(entry.path);
    return entry.path;
  }
  const entry = await createNote(ws, dest, content, source);
  await ws.open(entry.path);
  return entry.path;
}

/**
 * "Make a copy" of a picture, audio, video or PDF (S1208 SX): the same bytes under the next free
 * numbered name ("diagram-0 1.png", as in Obsidian), then opened. The bytes are read only while their
 * vault is the backend's; the write is handed off as an attachment's is if the vault changes meanwhile.
 */
async function copyBytes(ws: Workspace, path: string): Promise<string> {
  const source = sourceVault();
  if (backendRoot() !== source || writesSealed()) throw new Error(`the vault is changing; ${path} was not copied`);
  const bytes = new Uint8Array(await api.readFileBytes(path));
  if (backendRoot() !== source) throw new Error(`the vault changed; ${path} was not copied`);
  const ext = /\.[^./]+$/.exec(path)?.[0] ?? "";
  const listed = ws.vault.files.map((file) => file.path);
  const reserved = new Set(reservedPaths(source, listed).map((p) => p.toLowerCase()));
  const dest = freeName(ws, path.slice(0, path.length - ext.length), ext, true, reserved);
  const written = submitBytes(source, dest, bytes, "write");
  // Queued for a vault that is no longer open: it lands there, and there is nothing to show here.
  if (queuedBytes(source, dest) !== undefined) return dest;
  await written;
  await ws.vault.refreshFiles();
  await ws.open(dest);
  return dest;
}

/**
 * Obsidian's "Merge entire file with...": append this note's text to
 * another note (after a blank line), then delete this one. The other note
 * opens where this one was.
 */
export async function mergeNote(ws: Workspace, path: string, into: string) {
  if (path === into) return;
  if (!(await fileSettings.confirmMerge(path, into))) return;
  const [text, target] = await Promise.all([ws.editors.text(path), ws.editors.load(into)]);
  if (!target) return;
  const doc = ws.editors.doc(into) ?? target.doc;
  const sep = !doc.length ? "" : doc.sliceString(doc.length - 1) === "\n" ? "\n" : "\n\n";
  ws.editors.change(into, { changes: { from: doc.length, insert: sep + text } });
  // A failed save leaves the merged text in the target and the source on disk.
  if (!(await ws.saveNow(into))) return;
  const showing = ws.layout.tabs().filter((t) => t.path === path);
  await deleteFile(ws, path, { confirmed: true });
  ws.reopen(showing, into);
}

/**
 * Delete a note or folder: to the vault's .trash, or for good, as Settings
 * → Files and links says, after asking if it says to ask. Returns whether
 * it was deleted.
 */
export async function deleteFile(ws: Workspace, path: string, opts: { confirmed?: boolean } = {}): Promise<boolean> {
  if (!opts.confirmed && !(await fileSettings.confirmDelete(path))) return false;
  const vault = sourceVault();
  if (writesSealed()) return false;
  const under = (p: string) => isUnder(p, path);
  // Peers flush first. A failed flush here does not delete: the newest text
  // would be missing from the trash. The hold stops a retry from recreating
  // the file only after the delete has succeeded.
  return coordinatePaths(path, null, () => deleteHeld(ws, path, under, vault));
}

async function deleteHeld(ws: Workspace, path: string, under: (p: string) => boolean, vault: string): Promise<boolean> {
  holdSaves(ws, under);
  let epoch = 0;
  try {
    const endDrain = beginHoldDrain(under);
    let flushed = false;
    try {
      // The queued snapshot first, so a newer direct write is in the file before it is trashed.
      const handed = await flushHandoff();
      flushed = handed && await flushSaves(ws, under);
    } finally { endDrain(); }
    if (!flushed) {
      releaseSaves(ws, under);
      return false;
    }
    if (staleRoot(vault)) {
      releaseSaves(ws, under);
      console.warn("Could not delete while a vault switch is saving");
      return false;
    }
    epoch = ws.vault?.fileEpoch?.() ?? 0;
    await api.deletePath(path, fileSettings.permanentDelete());
  } catch (err) {
    releaseSaves(ws, under);
    throw err;
  }
  ws.editors.forget(under);
  discardCanvases(under);
  discardDrawings(under);
  discardHandoff(vault, under);
  releaseSaves(ws, under);
  await ws.forget(under, epoch);
  return true;
}

/**
 * Change a note's text from outside its editors (link updates after a
 * rename): only the lines that differ are replaced, through the editor if
 * the note is loaded (so it is undoable and saved as usual), else on disk.
 * `base` is the text `next` was computed from. On disk the write then replaces
 * only that text: a newer version from another writer is merged in (or kept as
 * a conflicted copy), as an editor save does (S1208 RA review r2).
 */
export async function updateNoteText(ws: Workspace, path: string, next: string, base?: string, userEvent?: string) {
  const source = sourceVault();
  const doc = ws.editors.doc(path);
  if (!doc) {
    try {
      await track(writing, writeVaultNote(path, next, () => ws.vault.written(path), undefined, source, undefined, undefined, undefined, base));
    } catch (err) {
      if (keptOtherVersion(err) !== null) {
        ws.vault.written(path);
        return;
      }
      if (base === undefined || changedSinceRead(err) === null) throw err;
      // Another writer's version reached the note after `next` was computed from `base`.
      await track(writing, writeOverBase(path, next, base));
      ws.vault.written(path);
    }
    return;
  }
  // A closing window refuses edits (S1208 RA review r8); the caller hears of it, not of success.
  const apply = (changes: { from: number; to: number; insert: string }[]) => {
    if (!ws.editors.change(path, { changes, userEvent })) throw new Error(`${path} was not changed: Grove is closing`);
  };
  const lines = next.split("\n");
  if (lines.length !== doc.lines) {
    apply([{ from: 0, to: doc.length, insert: next }]);
    return;
  }
  const changes: { from: number; to: number; insert: string }[] = [];
  lines.forEach((text, i) => {
    const line = doc.line(i + 1);
    if (line.text !== text) changes.push({ from: line.from, to: line.to, insert: text });
  });
  if (changes.length) apply(changes);
}
