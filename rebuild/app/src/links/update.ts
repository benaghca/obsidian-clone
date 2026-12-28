// "Automatically update internal links": after a file or folder is renamed
// or moved, the links pointing at it are rewritten in every note that has
// them. That covers embeds of any file, such as ![[Sketch.excalidraw]] or
// ![[photo.png]], not only notes. With the setting off, Grove asks first, as
// Obsidian does.

import { api, type LinkIndex } from "../api";
import type { NoteRef } from "../editor/host";
import { TRACKED_EDIT, trackWork } from "../editGate";
import { peerSurfaces, type SurfaceSnapshot } from "../pathBarrier";
import { pathHeld } from "../holdDrain";
import { expectCanvasLinks, onCanvasCopy, retargetOpenCanvas, sendingCanvas, snapshotCanvases, stageCanvasLinks } from "../canvas/pending";
import { expectDrawingLinks, liveDrawingTexts, moveOpenDrawing, onDrawingCopy, sendingDrawing, snapshotDrawings, stageDrawingLinks } from "../drawing/pending";
import { isMoving, movesSettled, updateNoteText, writeRetargeted } from "../fileOps";
import { onSurfaceSave } from "../surfaceSaves";
import { writesSealed } from "../saveSeal";
import { isNoteFile, isUnder, movedPath, noteName, parentDir } from "../paths";
import type { Workspace } from "../workspace";
import { pathCmp } from "../listPatch";
import { type KeptFiles, type LinkMoves, type LinkSpan, type LinkStyle, type NoteLike, opens, type WrittenLink, rewriteLinks } from "./internal";
import { rewriteCanvasLinks, rewriteDrawingLinks, surfaceChange } from "./surface";

interface Branch { path: string; text: string }
export type BoardCopy = Branch | { path: string; kept: string };
type CopyListener = (path: string, text: string) => void;
// A journaled copy can outlive its pending edit but still be missing
// from fileRefs until the create reply is published.
const publishing = new Set<Branch & { ws: Workspace }>();
const listeners = new Set<(copy: Branch & { ws: Workspace }) => void>();
export function publishingBoardCopy(ws: Workspace, path: string, text: string) {
  const copy = { ws, path, text };
  publishing.add(copy);
  for (const listen of listeners) listen(copy);
  return () => { publishing.delete(copy); };
}

export function watchBoardCopies(ws: Workspace, listen: CopyListener) {
  const hear = (copy: Branch & { ws: Workspace }) => {
    if (copy.ws === ws) listen(copy.path, copy.text);
  };
  for (const copy of publishing) hear(copy);
  listeners.add(hear);
  const canvas = onCanvasCopy(listen), drawing = onDrawingCopy(listen);
  return () => { listeners.delete(hear); canvas(); drawing(); };
}

// Both the journal and the backend use conflictCopyStem's spelling,
// with a numeric suffix when two copies were made in the same minute.
function originalBoard(path: string) {
  return path.replace(/ \(conflicted copy [^/()]*\)(?: \d+)?(?=\.(?:canvas|excalidraw)$)/i, "");
}

/** Observe a new path even before the next file list. The saving window
 * gets a backend copy in the checked save reply instead of a create event. */
export function watchBoardPaths(ws: Workspace, changed: (path: string) => void, copy: (path: string, kept: string) => void) {
  const receive = (path: string) => {
    changed(path);
    const source = originalBoard(path);
    if (source !== path) copy(source, path);
  };
  const stop = ws.vault.onDiskChange?.((kind, paths) => {
    if (kind !== "remove") for (const path of paths) receive(path);
  });
  const modified = ws.vault.onModified?.(receive);
  const saved = onSurfaceSave((path, _text, kept) => { if (kept) copy(path, kept); });
  return () => { stop?.(); modified?.(); saved(); };
}

function visitMarkdown(path: string, text: string, add: (markdown: string) => void) {
  const visit = /\.canvas$/i.test(path) ? rewriteCanvasLinks : rewriteDrawingLinks;
  visit(text, markdown => {
    if (markdown.includes("[[") || markdown.includes("](")) add(markdown);
    return { text: markdown, count: 0 };
  });
}

/** Send only link-bearing Markdown, never the drawing's embedded images.
 * The other page can report an outstanding edit without ending live input. */
export function boardSnapshots(ws: Workspace): SurfaceSnapshot[] {
  const rows: SurfaceSnapshot[] = [];
  const fields = (path: string, text: string, copy = false) =>
    visitMarkdown(path, text, markdown => rows.push({ path, text: markdown, copy }));
  for (const { path, text } of [...snapshotCanvases(), ...snapshotDrawings()]) {
    fields(path, text);
    const sending = /\.canvas$/i.test(path) ? sendingCanvas(path) : sendingDrawing(path);
    if (sending !== null && sending !== text) fields(path, sending);
  }
  for (const { path, text } of liveDrawingTexts()) {
    if (text.includes("[[") || text.includes("](")) rows.push({ path, text });
  }
  // Registration replays the branches still being kept.
  watchBoardCopies(ws, (path, text) => fields(path, text, true))();
  return rows;
}

type MovePair = { old: string; now: string; note: boolean; order: number };

// Send path resolution once per batch, never the board JSON or image data.
// Most files stayed put and need just one path on the wire.
export interface BoardLinkRequest {
  id: string;
  plan?: { paths: (string | [string, string])[]; pairs: MovePair[]; boards: BoardSource[]; style: LinkStyle };
}

const batches = new Map<string, (confirm: boolean) => Promise<SurfaceSnapshot[]>>();

export async function peerBoardLinks(ws: Workspace, { id, plan }: BoardLinkRequest): Promise<SurfaceSnapshot[]> {
  if (!plan) return batches.get(id)?.(true) ?? [];
  const at = new Map(plan.paths.map(row => typeof row === "string" ? [row, row] : row));
  const before = [...at.keys()].map(path => ({ path, name: noteName(path) }));
  const after = moveFiles(before, path => at.get(path)!);
  const moves = movesFor(plan.pairs, before, after.filter(n => isNoteFile(n.path)), after);
  const finishes = plan.boards.map(({ kind, src, path }) => {
    const expect = kind === "canvas" ? expectCanvasLinks : expectDrawingLinks;
    return expect(path, surfaceChange(kind, src, path, moves, plan.style, { before, after, at }));
  });
  // A genuine conflict may have finished publishing before the last
  // snapshot and still be absent from the initiator's file list.
  const copies: SurfaceSnapshot[] = [];
  const stop = watchBoardCopies(ws, (path, text) => {
    visitMarkdown(path, text, markdown => copies.push({ path, text: markdown, copy: true }));
  });
  // An initiator that vanishes cannot leave future reads expecting a rename.
  const timer = setTimeout(() => void batches.get(id)?.(false), 60_000);
  batches.set(id, async confirm => {
    batches.delete(id);
    clearTimeout(timer);
    try {
      await Promise.all(finishes.map(finish => finish(confirm)));
      return copies;
    } finally { stop(); }
  });
  return [];
}

/** What `rewriteLinks` takes: notes resolve among the notes, other files among every file. */
function movesFor(pairs: readonly MovePair[], before: NoteRef[], notesAfter: NoteRef[], filesAfter: NoteRef[]): LinkMoves[] {
  const moved = (note: boolean) => new Map(pairs.filter((p) => p.note === note).map((p) => [p.old, { to: p.now, order: p.order }]));
  const out: LinkMoves[] = [];
  if (pairs.some((p) => p.note)) out.push({ moved: moved(true), before: before.filter((n) => isNoteFile(n.path)), after: notesAfter });
  if (pairs.some((p) => !p.note)) out.push({ moved: moved(false), before, after: filesAfter });
  return out;
}

/** `files` with each path changed by `swap`, in the order the vault lists them then: of two notes a link could open, the first wins. */
const moveFiles = (files: readonly NoteRef[], swap: (path: string) => string): NoteRef[] =>
  files.map((n) => { const path = swap(n.path); return path === n.path ? n : { name: noteName(path), path }; }).sort((a, b) => pathCmp(a.path, b.path));

/**
 * What a move of `from` to `to` can change besides the links to the moved files (S1208 TI), as arguments for
 * `linkSources` and as notes to read: files that share a name a moved file gets, whose `[[name]]` links would open
 * the moved one, and the moved notes themselves when they change folder, whose own `../` links are read from there.
 * Of those, only the ones that link to something that stays behind: by `links`, the page's link index, or when it
 * can't tell (no index yet, a note open in the editor).
 */
export function moveReach(before: readonly NoteRef[], from: string, to: string, links: LinkIndex | undefined, open: (path: string) => boolean): { rivals: string[]; movers: string[] } {
  const known = !!links && Object.keys(links.outgoing).length > 0;
  const linksOut = (path: string) =>
    !known || open(path) || [...(links.outgoing[path] ?? []), ...(links.markdown?.[path] ?? [])].some((target) => !isUnder(target, from));
  const names = new Set<string>(), movers: string[] = [];
  for (const { path } of before) {
    if (!isUnder(path, from)) continue;
    const now = movedPath(path, from, to);
    names.add(noteName(now).toLowerCase());
    if (isNoteFile(path) && parentDir(path) !== parentDir(now) && linksOut(path)) movers.push(path);
  }
  return { rivals: before.filter((n) => !isUnder(n.path, from) && names.has(noteName(n.path).toLowerCase())).map((n) => n.path), movers };
}

type Misread = { to: string; target: string; lands: string | null };

/**
 * A link `rewriteLinks` wrote from the note at `from` that would not open its file among `files`
 * (as they are after the move), or null. A wikilink fails if its
 * target holds `[ ] | #`, which end or split the link; any link fails if the lookup finds another
 * file or none: a folder named "Site%20A" is read as "Site A", and "plan.png" finds the note
 * "plan.png.md" first (S1208 SV review r3, r4). So does a note's name no link can hold ("Issue #12",
 * S1208 TI): left on the old name, the link works again once the note is renamed back. So does one that the YAML of
 * the note's properties can't hold where it is (review r3).
 */
function misread(link: WrittenLink, from: string, files: NoteLike[]): Misread | null {
  const lands = link.unwritable || (link.wiki && /[[\]|#]/.test(link.target)) ? null : opens(link.target, from, files, link.embed);
  return lands === link.to ? null : { to: link.to, target: link.target, lands };
}

/**
 * Before `from` (a file or folder) moves to `to`: the first link the update would write to a file
 * other than a note that would not open it once everything has moved, or null. Each linking note's
 * text is rewritten here as the update will rewrite it (its own syntax, the whole folder, the note's
 * new place), checked with `misread`, and nothing is written. A note that cannot be read here, or
 * that changes before the update reaches it, is checked again there (`updateLinks`, review r5).
 */
export async function wrongRewrite(
  ws: Workspace, from: string, to: string, before: NoteRef[], sources: readonly string[],
): Promise<Misread | null> {
  const swap = (p: string) => movedPath(p, from, to);
  const pairs = before.filter((n) => isUnder(n.path, from)).map((n, order) => ({ old: n.path, now: swap(n.path), note: isNoteFile(n.path), order }));
  if (!pairs.some((p) => !p.note) || !sources.length) return null;
  const filesAfter = moveFiles(before, swap);
  const keep: KeptFiles = { before, after: filesAfter, at: new Map(before.map((n) => [n.path, swap(n.path)])) };
  const moves = movesFor(pairs, before, filesAfter.filter((n) => isNoteFile(n.path)), filesAfter);
  const style = ws.linkStyle();
  for (const src of new Set(sources)) {
    // An open canvas or drawing keeps unsaved text outside the note editors.
    let text: string | null = snapshotCanvases().find((row) => row.path === src)?.text ?? snapshotDrawings().find((row) => row.path === src)?.text ?? null;
    if (text === null) text = ws.editors.doc(src)?.toString() ?? null;
    if (text === null) text = await ws.editors.text(src).catch(() => null);
    if (text === null) continue; // the update reports a note it cannot read
    let wrong: Misread | null = null;
    const hear = (link: WrittenLink) => void (isNoteFile(link.to) || (wrong ??= misread(link, swap(src), filesAfter)));
    // A canvas or drawing is not Markdown. Check the text cards and text elements the update will write.
    if (/\.canvas$/i.test(src)) rewriteCanvasLinks(text, (markdown, spans) => rewriteLinks(markdown, src, moves, style, swap(src), hear, keep, spans));
    else if (/\.excalidraw$/i.test(src)) rewriteDrawingLinks(text, (markdown, spans) => rewriteLinks(markdown, src, moves, style, swap(src), hear, keep, spans));
    else rewriteLinks(text, src, moves, style, swap(src), hear, keep);
    if (wrong) return wrong;
  }
  return null;
}

/**
 * Rewrite links after `from` moved to `to`. `before` is the vault's files as
 * they were (`Vault.fileRefs`; a list of only notes works for a note). `sources`
 * is every note that might link there, fetched with `link_sources` before the
 * backend rename. `ask` gets the number of links and notes and decides (it is
 * skipped when nothing links there). Returns the number of links changed.
 *
 * A link to a note resolves among the notes, as before. A link to another
 * file resolves among every file, by its whole name ("Sketch.excalidraw").
 *
 * The work yields to the page, so a note can be typed in, saved, or moved
 * again before its turn comes. Each note is checked just before it is
 * written: if its text changed since it was read, the links are rewritten in
 * the text as it is now. A later rename or move carries this update's paths,
 * targets and snapshots along with it, and no read or write is sent while one runs.
 *
 * Once the update is accepted (at once when nothing asks, else when `ask` says yes) it is
 * tracked work (S1208 RA review r9): a closing window waits for it to finish and saves what it
 * wrote before it is destroyed, and its editor edits pass the close's gate. A note it could not
 * change is not counted.
 *
 * Once accepted, every linking note it could not read or write is passed to `failed`, so the
 * user is told which notes still have the old links (S1208 RA review r10). So is a note whose
 * rewrite would write a link that opens another file or none (`misread`): every rewrite is checked,
 * as first read, read again after a change, or redone after a later move, and such a note is left
 * as it is. The check before the move saw the text then; this sees the text written (S1208 SV review r5).
 * The written links are checked against the vault's files as they are, once more just before each
 * write, so a file added while the question is open counts too (review r6).
 */
export async function updateLinks(
  ws: Workspace,
  from: string,
  to: string,
  before: NoteRef[],
  sources: readonly string[],
  style: LinkStyle,
  ask: ((links: number, notes: number) => Promise<boolean>) | null,
  failed?: (paths: string[]) => void,
  cancelled?: () => void,
  copies: readonly BoardCopy[] = [],
): Promise<number> {
  const swap = (p: string) => movedPath(p, from, to);
  const pairs: MovePair[] = before.filter((n) => isUnder(n.path, from)).map((n, order) => ({ old: n.path, now: swap(n.path), note: isNoteFile(n.path), order }));
  if (!pairs.length) return 0;

  // One pass per linking note. Notes resolve among the notes, as before;
  // other files among every file, which after the move are the same files, moved.
  // Each move keeps its place in `before`. A link that both groups resolve takes the move of the file it opens (`keep`),
  // a note first unless it is an embed, and not the earlier one: it would then open the other file (review r2).
  let notesAfter: NoteRef[] = ws.vault.notes;
  let filesAfter = moveFiles(before, swap);
  const build = () => movesFor(pairs, before, notesAfter, filesAfter);
  let moves = build();
  // Made once for each move, not for each note.
  let keep: KeptFiles = { before, after: filesAfter, at: new Map(before.map((n) => [n.path, swap(n.path)])) };
  // Sources were collected before the rename, so a note that moved with the
  // folder is still named by its old path: links resolve from `src`, and
  // `path` is where the note is now.
  const notes: Source[] = [...new Set(sources)].map((src) => ({ src, path: swap(src), read: null, seen: 0, result: null, links: [], generation: 0 }));
  // Canvases and drawings are not in the note index. Every one is read; a file with no link to
  // the move costs a read and changes nothing (S1208 TL).
  const surfaceKind = (path: string): "canvas" | "drawing" | null => /\.canvas$/i.test(path) ? "canvas" : /\.excalidraw$/i.test(path) ? "drawing" : null;
  const boards: BoardSource[] = before.flatMap((n) => {
    const kind = surfaceKind(n.path);
    return kind ? [{ src: n.path, path: swap(n.path), kind }] : [];
  });

  const byPath = new Map(boards.map(n => [n.path, n]));

  // Moves after this one, and changes to notes on disk (saves, outside edits).
  let generation = 0;
  let changes = 0;
  const changed = new Map<string, number>();
  const stopMoves = ws.onMove((later) => {
    generation++;
    for (const p of pairs) p.now = later(p.now);
    notesAfter = moveFiles(notesAfter, later);
    filesAfter = moveFiles(filesAfter, later);
    moves = build();
    keep = { before, after: filesAfter, at: new Map([...keep.at].map(([was, now]) => [was, later(now)])) };
    for (const n of notes) n.path = later(n.path);
    byPath.clear();
    for (const n of boards) {
      n.path = later(n.path);
      byPath.set(n.path, n);
    }
    const was = [...changed];
    changed.clear();
    for (const [path, at] of was) changed.set(later(path), at);
  });
  const dirty = new Set<BoardSource>();
  // A create can first appear in a save, live input, a watcher, or the
  // index. Register it once and inspect disk even if the edit was private.
  const discover = (path: string) => {
    const kind = surfaceKind(path);
    if (!kind) return;
    const known = byPath.get(path);
    if (known) return known;
    if (originalBoard(path) !== path) return;
    const board = { src: path, path, kind };
    boards.push(board);
    byPath.set(path, board);
    dirty.add(board);
    return board;
  };
  const label = `the links to “${noteName(to)}”`;
  const missed: string[] = [];
  let untrack = ask ? null : trackWork(label);
  // What a written link is checked against: the vault's files as Grove has them now. The move is
  // in that list before the update starts (fileOps awaits `followMove`), and a later move settles
  // before any write, so it is taken as it is: a file added since counts, one at an old path
  // included, and a destination that is gone fails (S1208 SV review r6, r7). Old links still
  // resolve in `before`. A workspace without the list (unit tests) uses the projection.
  const checkFiles = (): NoteLike[] => ws.vault.fileRefs?.() ?? filesAfter;
  /** Whether a link the note's last rewrite writes would open another file, or none, among the files now. */
  const unsafe = (n: { path: string; links: WrittenLink[] }) => {
    const files = checkFiles();
    return n.links.some((link) => misread(link, n.path, files) !== null);
  };
  const rewrite = (n: Source, text: string) => {
    n.read = text;
    n.generation = generation;
    n.links = [];
    const r = rewriteLinks(text, n.src, moves, style, n.path, (link) => void n.links.push(link), keep);
    return (n.result = unsafe(n) ? { text, count: 0, unsafe: true } : r);
  };

  /** The note's text: its editor's if it is loaded, else from disk. Null if it can't be read. */
  const read = async (n: Source): Promise<string | null> => {
    for (;;) {
      while (isMoving()) await movesSettled();
      const at = generation;
      n.seen = changes;
      const live = ws.editors.doc(n.path);
      if (live) return live.toString();
      try {
        const text = await ws.editors.text(n.path);
        return ws.editors.doc(n.path)?.toString() ?? text;
      } catch {
        if (at === generation) return null; // not moved meanwhile: it can't be read
      }
    }
  };

  /** Write the note's rewritten links into its text as it is now. Returns the links changed. */
  const write = async (n: Source): Promise<number> => {
    for (;;) {
      while (isMoving()) await movesSettled();
      const at = generation;
      const stale = () => (changed.get(n.path) ?? 0) > n.seen;
      let text = ws.editors.doc(n.path)?.toString();
      if (text === undefined && stale()) {
        const now = await read(n);
        if (now === null) {
          missed.push(n.path);
          return 0;
        }
        // A move, or another change while it was being read (that reply may predate it): read again.
        if (at !== generation || isMoving() || stale()) {
          rewrite(n, now);
          continue;
        }
        text = ws.editors.doc(n.path)?.toString() ?? now;
      }
      text ??= n.read!;
      // From here to the write nothing waits, so neither the editor nor the
      // change marks can move on in between.
      const r = text === n.read && n.generation === generation ? n.result! : rewrite(n, text);
      // Checked again with the files as they are now, a result kept from before included: a file
      // added since can take the name a link is written with (S1208 SV review r6).
      if ("unsafe" in r || (r.count && unsafe(n))) {
        missed.push(n.path);
        return 0;
      }
      if (!r.count) return 0;
      try {
        await updateNoteText(ws, n.path, r.text, text, `${TRACKED_EDIT}.links`);
        return r.count;
      } catch (err) {
        console.warn(`Could not update links in ${n.path}`, err);
        missed.push(n.path);
        return 0;
      }
    }
  };

  const heldSurface = (n: BoardSource): string | undefined =>
    (n.kind === "canvas" ? snapshotCanvases() : snapshotDrawings()).find((row) => row.path === n.path)?.text;
  // A pending edit can lack a link that is on disk, or vice versa.
  // Inspect both, counting the open version when both have links.
  const readBoard = async (n: BoardSource): Promise<string | null> => {
    for (;;) {
      while (isMoving()) await movesSettled();
      const at = generation;
      try {
        const text = await ws.editors.text(n.path);
        if (at !== generation || isMoving()) continue;
        // A test double can answer a non-string. A real read returns a string or throws.
        return typeof text === "string" ? text : "";
      } catch {
        if (at === generation) return null;
      }
    }
  };
  const rewriteBoard = (n: BoardSource, text: string, live = false) => {
    const links: WrittenLink[] = [];
    const apply = n.kind === "canvas" ? rewriteCanvasLinks : rewriteDrawingLinks;
    const rewrite = (markdown: string, spans?: LinkSpan[]) =>
      rewriteLinks(markdown, n.src, moves, style, n.path, (link) => void links.push(link), keep, spans);
    const result = live ? rewrite(text) : apply(text, rewrite);
    return result && unsafe({ path: n.path, links }) ? { count: 0, unsafe: true } : result ?? { count: 0 };
  };
  /** Moves and files as they are at the moment of the write, so a later rename is its own step. */
  const changeFor = (n: BoardSource) => surfaceChange(n.kind, n.src, n.path, moves.map((g) => ({ moved: new Map(g.moved), before: g.before, after: g.after })), style, { before: keep.before, after: keep.after, at: new Map(keep.at) });
  // A save can retire the pending snapshot after the batch read, or
  // even after this board's turn. Keep the latest bytes for discovery.
  const saved = new Map<BoardSource, string>();
  const writeBoard = async (n: BoardSource): Promise<number> => {
    while (isMoving()) await movesSettled();
    const path = n.path;
    const pending = heldSurface(n);
    const localCount = (text: string | null) => {
      const held = text === null ? null : rewriteBoard(n, text);
      if (held && "unsafe" in held) return null;
      let typing = 0;
      if (n.kind === "drawing") for (const input of liveDrawingTexts()) {
        if (input.path !== path) continue;
        const live = rewriteBoard(n, input.text, true);
        if ("unsafe" in live) return null;
        typing += live.count;
      }
      return held?.count || typing;
    };
    if (localCount(pending ?? null) === null) { missed.push(path); return 0; }
    // Even if the pending link disappeared while the question was up,
    // the accepted update still applies to the surviving disk version.
    const change = changeFor(n);
    if (pathHeld(path)) {
      // A hold forbids a disk write. Carry the link in an existing edit,
      // but report the unconfirmed update in case that edit later conflicts.
      if (pending !== undefined) {
        const move = n.kind === "canvas" ? retargetOpenCanvas : moveOpenDrawing;
        move(path, change);
      }
      missed.push(path);
      return 0;
    }
    const stage = n.kind === "canvas" ? stageCanvasLinks : stageDrawingLinks;
    let count = 0;
    const done = await writeRetargeted(ws, path, change, (disk, next) => {
      const diskResult = rewriteBoard(n, disk);
      if ("unsafe" in diskResult) throw new Error(`Unsafe link update in ${path}`);
      // A retry, watcher or keystroke may have removed the links we saw
      // during discovery. Count the pending version only if we change it.
      count = next === null ? 0 : diskResult.count;
      return stage(path, disk, next, change, text => {
        // The checked write supersedes any saves seen before this point.
        saved.delete(n);
        const local = localCount(text);
        if (local === null) { missed.push(path); return false; }
        if (local) count = local;
        return true;
      });
    });
    if (done !== "done") {
      missed.push(path);
      return 0;
    }
    return count;
  };

  // A copy can be created by reconciliation, or independently by a
  // watcher or a sibling while the user decides. Its path isn't in the
  // pre-move scan. Report any affected copy alongside the original file.
  const copied = new Map<BoardSource, number>();
  const copiedBranch = (path: string, text: string) => {
    const n = discover(path);
    if (!n) return;
    const r = rewriteBoard(n, text);
    if (r.count || "unsafe" in r) copied.set(n, r.count);
  };
  const stopSaves = onSurfaceSave((path, text) => {
    const board = discover(path);
    if (board) saved.set(board, text);
    else copiedBranch(originalBoard(path), text);
  });
  const stopCopies = watchBoardCopies(ws, copiedBranch);
  const newCopies = new Map<string, BoardSource>();
  const seenCopies = new Set<string>();
  const created = (path: string, kept: string) => {
    if (byPath.has(kept)) return; // already in the pre-move scan
    const board = discover(path);
    if (board) newCopies.set(kept, board);
  };
  const stopPaths = watchBoardPaths(ws, path => {
    changed.set(path, ++changes);
    const board = discover(path);
    if (board) dirty.add(board);
  }, created);
  try {
    for (const copy of copies) {
      if ("kept" in copy) created(swap(copy.path), swap(copy.kept));
      else copiedBranch(swap(copy.path), copy.text);
    }
    const edits: Source[] = [];
    const boardEdits = new Set<BoardSource>();
    const unread: string[] = [];
    let links = 0;
    let slice = performance.now();
    // Reads run off the main thread, so a few go at once; a note that can't be read is skipped.
    for (let i = 0; i < notes.length; i += READ_BATCH) {
      const batch = notes.slice(i, i + READ_BATCH);
      const texts = await Promise.all(batch.map(read));
      for (let k = 0; k < batch.length; k++) {
        const text = texts[k];
        if (text === null) {
          unread.push(batch[k].path);
          continue;
        }
        const r = rewrite(batch[k], text);
        if ("unsafe" in r) unread.push(batch[k].path);
        else if (r.count) {
          edits.push(batch[k]);
          links += r.count;
        }
        slice = await breathe(slice);
      }
    }
    for (let i = 0; i < boards.length; i += READ_BATCH) {
      const batch = boards.slice(i, i + READ_BATCH);
      const texts = await Promise.all(batch.map(readBoard));
      for (let k = 0; k < batch.length; k++) {
        const text = texts[k];
        if (text === null) {
          unread.push(batch[k].path);
          continue;
        }
        const live = heldSurface(batch[k]);
        let r = rewriteBoard(batch[k], live ?? text);
        if (!r.count && !("unsafe" in r) && live !== undefined) r = rewriteBoard(batch[k], text);
        if ("unsafe" in r && r.unsafe) unread.push(batch[k].path);
        else if (r.count) {
          boardEdits.add(batch[k]);
          links += r.count;
        }
        slice = await breathe(slice);
      }
    }
    const processed = new Set<BoardSource>();
    const consider = (n: BoardSource, text: string, live = false) => {
      if (boardEdits.has(n) || unread.includes(n.path)) return;
      const r = rewriteBoard(n, text, live);
      if ("unsafe" in r || (r.count && processed.has(n))) unread.push(n.path);
      else if (r.count) {
        boardEdits.add(n);
        links += r.count;
      }
    };

    // A peer's create can already be indexed while its watcher event
    // and the next file list are still outstanding.
    const remote = new Map<BoardSource, number>();
    let shared = false;
    const sample = (rows: SurfaceSnapshot[]) => {
      const branches = new Map<BoardSource, number>();
      for (const { path, text, copy } of rows) {
        const board = byPath.get(path) ?? byPath.get(swap(path)) ?? discover(path);
        const n = board ?? discover(originalBoard(path));
        if (!n) continue;
        const r = rewriteBoard(n, text, true);
        const found = copy || !board ? branches : remote;
        if (r.count || "unsafe" in r) found.set(n, r.count + (found.get(n) ?? 0));
      }
      for (const [n, count] of branches) copied.set(n, count);
    };
    const collect = async () => {
      // Clear each mark before awaiting its read. A save overtaking
      // that read, or another create during it, enqueues fresh work.
      for (const [kept, n] of newCopies) {
        newCopies.delete(kept);
        seenCopies.add(kept);
        const text = surfaceKind(kept) ? await readBoard({ ...n, path: kept }) : null;
        if (text === null) unread.push(n.path);
        else copiedBranch(n.path, text);
      }
      for (const n of dirty) {
        dirty.delete(n);
        if (boardEdits.has(n)) continue; // the checked write reads this one
        const text = await readBoard(n);
        if (dirty.has(n)) continue;
        if (text === null) unread.push(n.path);
        else consider(n, text);
      }
      // Sample peers and the index last: more branches can appear
      // while a changed board is being re-read.
      const peers = await peerSurfaces();
      shared ||= peers !== null;
      for (const file of shared ? await api.listFiles() : checkFiles()) {
        if ("is_dir" in file && file.is_dir) continue;
        const { path } = file;
        if (!surfaceKind(path) || byPath.has(path)) continue;
        const source = originalBoard(path);
        if (path === source) discover(path);
        else if (!seenCopies.has(path)) created(source, path);
      }
      // A private link disappearing across the index read may just have
      // saved. Verify those paths even if the watcher has yet to fire.
      if (peers) sample(peers);
      const earlier = [...remote.keys()];
      remote.clear();
      if (peers) sample(await peerSurfaces(undefined, path => {
        const n = discover(originalBoard(path));
        if (n) dirty.add(n);
      }) ?? []);
      for (const n of earlier) if (!remote.has(n)) dirty.add(n);
    };
    const collectLocal = () => {
      for (const { path, text } of [...snapshotCanvases(), ...snapshotDrawings()]) {
        const n = discover(path);
        const check = (value: string) => n ? consider(n, value) : copiedBranch(originalBoard(path), value);
        check(text);
        const sending = surfaceKind(path) === "canvas" ? sendingCanvas(path) : sendingDrawing(path);
        if (sending !== null && sending !== text) check(sending);
      }
      for (const { path, text } of liveDrawingTexts()) {
        const n = discover(path);
        if (n) consider(n, text, true);
        else sample([{ path, text, copy: true }]);
      }
      for (const [n, text] of saved) consider(n, text);
      saved.clear();
    };
    do { await collect(); collectLocal(); } while (dirty.size || newCopies.size);
    for (const [board, count] of [...copied, ...remote]) {
      if (!count || boardEdits.has(board) || unread.includes(board.path)) continue;
      boardEdits.add(board);
      links += count;
    }
    if (!links && !unread.length && !copied.size && !remote.size) return 0;
    if (links && ask && !(await ask(links, edits.length + boardEdits.size))) return 0;
    // A vault switch that has sealed this window (its last check passed, here or in the window
    // that started it) can reload the page at any moment, so the update does not start: it is
    // cancelled, and `cancelled` tells the user (S1208 RA review r11, r12). The app's question
    // refuses "Update" while sealed (`linkUpdateBlocked`); this covers a seal that came between
    // the click and here. Otherwise the update is tracked in this same turn, and a switch that
    // has not made its last check yet sees it and backs out.
    if (writesSealed()) {
      cancelled?.();
      return 0;
    }
    untrack ??= trackWork(label);

    // One write at a time: write_note runs on the window's main thread, and the
    // window paints between them.
    let written = 0;
    for (const n of edits) {
      written += await write(n);
      slice = await breathe(slice);
    }
    // Check again after each group of writes. If a user puts an old
    // link back on a board already updated, report it and keep their edit.
    collectLocal();
    do {
      if (boardEdits.size) {
        while (isMoving()) await movesSettled();
        // A pop-out may have opened while confirmation was up.
        if (!shared && ask) shared = await peerSurfaces() !== null;
        const at = generation;
        const id = shared ? `${Date.now()}-${Math.random()}` : null;
        try {
          if (id) await peerSurfaces({ id, plan: {
            paths: before.map(({ path }) => keep.at.get(path) === path ? path : [path, keep.at.get(path)!]),
            pairs, boards: [...boardEdits], style,
          } });
          for (const n of boardEdits) {
            if (at !== generation || isMoving()) break; // rebuild the plan after a later move
            written += await writeBoard(n);
            processed.add(n);
            boardEdits.delete(n);
            slice = await breathe(slice);
          }
        } finally {
          if (id) sample(await peerSurfaces({ id }) ?? []);
        }
      }
      do { await collect(); collectLocal(); } while (dirty.size || newCopies.size);
    } while (boardEdits.size);
    missed.push(...unread);
    for (const board of [...copied.keys(), ...remote.keys()]) missed.push(board.path);
    if (missed.length) failed?.([...new Set(missed)]);
    return written;
  } finally {
    stopPaths();
    stopCopies();
    stopSaves();
    untrack?.();
    stopMoves();
  }
}

/**
 * Why "Update" cannot be accepted now, or null when it can: a vault switch has this window sealed
 * and may reload it at any moment (S1208 RA review r12). The question stays open meanwhile.
 */
export function linkUpdateBlocked(): string | null {
  return writesSealed() ? "Grove is switching vaults and cannot update links until that is done. The question stays open: choose again once the switch has finished or stopped." : null;
}

/** The notice for an accepted update that a vault switch cancelled before it started (S1208 RA review r12). */
export function linkCancelLines(from: string, to: string): string[] {
  return [
    `Grove did not update the links to “${noteName(to)}”: a vault switch started first.`,
    `They still point at “${noteName(from)}”.`,
  ];
}

/** What the user is told about notes a link update could not change (S1208 RA review r10). */
export function linkFailureLines(from: string, to: string, failed: readonly string[]): string[] {
  const shown = failed.slice(0, 5).join(", ");
  const more = failed.length > 5 ? ` and ${failed.length - 5} more` : "";
  const word = failed.some((path) => !isNoteFile(path)) ? "file" : "note";
  const notes = failed.length === 1 ? `1 ${word}` : `${failed.length} ${word}s`;
  if (word === "file") return [
    `Grove could not update every link to “${noteName(to)}” in ${notes} or their conflicted copies.`,
    `Check ${shown}${more} and any copies for links to “${noteName(from)}”.`,
  ];
  return [
    `Grove could not update the links to “${noteName(to)}” in ${notes}: ${shown}${more}.`,
    `Their links may still point at “${noteName(from)}”.`,
  ];
}

interface BoardSource {
  /** Where the file was when its links were written, which a relative link resolves from. */
  src: string;
  /** Where the file is now. */
  path: string;
  kind: "canvas" | "drawing";
}

interface Source {
  /** The note's path when the links were collected, which they resolve from. */
  src: string;
  /** Where the note is now. */
  path: string;
  /** The text the links were last rewritten in, and the result. */
  read: string | null;
  /** `unsafe`: it would write a link that opens another file or none, so the note is left as it is. */
  result: { text: string; count: number; unsafe?: true } | null;
  /** The links the last rewrite writes, checked again just before the write. */
  links: WrittenLink[];
  /** The change count when it was read, and the move generation it was rewritten for. */
  seen: number;
  generation: number;
}

/**
 * Let the page paint between notes. Reads of loaded notes (and the browser
 * mock's replies) settle without a task boundary, so a big folder move would
 * otherwise run as one long task. Returns when the next slice started.
 */
async function breathe(since: number): Promise<number> {
  if (performance.now() - since < SLICE_MS) return since;
  await new Promise((resolve) => setTimeout(resolve, 0));
  return performance.now();
}
const SLICE_MS = 8;
const READ_BATCH = 16;
