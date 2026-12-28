// The editors: one CodeMirror view per tab group, showing its active tab,
// and one EditorState per open note. Switching swaps states, so it costs no
// re-parse or re-render of unchanged notes. Notes load the first time they
// are shown and save a moment after each change.
//
// The same note in two panes: the note's main state (with its undo history)
// is shown by exactly one of them. Every other pane showing that note gets a
// light mirror state of the same document without a history of its own.
// Whatever pane a change is typed in, it is applied there and then forwarded
// to the other panes as a transaction annotated as a copy, so all of them
// stay in step, each with its own selection and scroll position. Undo in a
// mirror runs on the main state. Saving and the "changed" event follow the
// original change only, so a note is still saved once.

import { history, historyField, isolateHistory, redo, undo } from "@codemirror/commands";
import { Annotation, ChangeSet, EditorSelection, type EditorState, Prec, type Text, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { foldedRanges, syntaxTree } from "@codemirror/language";
import { api, type DiskVersion } from "./api";
import { configEffects } from "./editor/config";
import { retryDelay } from "./fileSave";
import { drainAllows, pathHeld, popPathHold, pushPathHold } from "./holdDrain";
import { createSaveNotices, saveFailureReason } from "./saveNotices";
import { writesSealed } from "./saveSeal";
import { notice } from "./shell/notice";
import { bumpPathGen, pageOwnsDisk, pageVault, pathGen, sourceVault } from "./vaultRoot";
import { authoritativeNote, changedSinceRead, isDiskConflict, keepConflictCopy, keptOtherVersion, noteReplaying, queuedNote, writeVaultNote } from "./vaultWrite";
import { countsField } from "./editor/counts";
import { gateEffects, gateOf } from "./editor/embeds";
import { minimalChanges, normalizeLineBreaks } from "./editor/minimalChange";
import { merge3, mergeLate, mergeTyped } from "./editor/merge3";
import { fileName } from "./paths";
import { calloutHeader } from "./editor/callouts";
import { moveFolds, rememberFolds, withFolds } from "./editor/foldMemory";
import { createNoteState, historyCompartment, VIEW_MODES, type ViewMode, viewModeCompartment, viewModeOf } from "./editor/editor";
import { commitPropertyDraft, leaveDate } from "./editor/properties";
import { historyAfter } from "./editor/reloadHistory";
import type { EditorHost } from "./editor/host";
import { editsFrozen, freezeEdits, TRACKED_EDIT } from "./editGate";
import { kept } from "./memo";
import { type Group, memoryOf, type Tab } from "./tabs";

const SAVE_DELAY = 300;

/** Marks a change copied from the pane it was typed in to another pane showing the same note. */
const copied = Annotation.define<boolean>();

/** A tab group's editor and what it shows. */
/** A place to keep on screen across a mode switch: position `pos` (on `side`) `offset` px below the scroller's top. */
interface Hold {
  scroller: HTMLElement;
  pos: number;
  side: -1 | 1;
  offset: number;
}

interface Pane {
  group: Group;
  view: EditorView;
  scroller: HTMLElement | null;
  /** The tab and note on screen (null: the empty "New tab" state). */
  tab: Tab | null;
  path: string | null;
}

/** A note's path while a save is in flight. `move` updates `path` so the write follows a rename. */
interface SaveSlot {
  path: string;
  job?: Promise<boolean>;
  /** Generation of the edit this slot is saving. A newer one wins. */
  gen?: number;
  /** Disk identity the restore save must still match. Kept until that save lands or aborts. */
  expected?: DiskVersion;
  /** Vault the restore was opened for. Ordinary saves leave this unset. */
  vault?: string;
  /** Texts already kept, so a raced copy of one of them is not stored again. */
  approved?: string[];
  /** `gen` the expected version belongs to. A newer edit does not clear `expected`. */
  expectedGen?: number;
  /** Set just before the restore edit. The next local change binds `expected`. */
  expectPending?: boolean;
}

/** A note's text as one of Grove's windows has it, and the one it was made from. */
export interface NoteVersion {
  id: string;
  at: number;
  path: string;
  base: string;
  text: string;
}
/** How long a version from another window may take to arrive, once the disk has it. */
const TOLD_MS = 1000;
/** How long another window has to save what it told of. After that this one, which shows it, saves it too. */
const TAKE_OVER_MS = 5_000;

/** What the editors tell the workspace. */
interface EditorEvents {
  /** A pane now shows another tab or note (`path` null: none). */
  shown(group: Group, path: string | null): void;
  /** A note a pane was waiting for has loaded and is on screen. */
  loaded(): void;
  /** A note's text changed in an editor. */
  changed(): void;
  /** An editor's selection was set or its text changed (the outline ends a heading jump when the caret leaves it). */
  selected?(view: EditorView): void;
  /** A note's disk text changed (save or external reload). */
  saved(path: string): void;
  /**
   * Keep `text` (a version from disk the editor could not merge) as a new file next to `path`.
   * Resolves to the new file's path. Without it the copy is created through the API directly.
   */
  keepCopy?(path: string, text: string): Promise<string>;
  /** A conflicted copy the backend made: the file list should show it. */
  copied?(path: string): void;
}

/** A saved selection, kept inside a (possibly shorter) document. */
function clampSelection(sel: EditorSelection, length: number): EditorSelection {
  return EditorSelection.create(
    sel.ranges.map((r) => EditorSelection.range(Math.min(r.anchor, length), Math.min(r.head, length))),
    sel.mainIndex,
  );
}

/** Edits a shut close gate still takes: text from disk, and edits of tracked work (S1208 RA r8, r9). */
function admitted(tr: Transaction): boolean {
  return tr.isUserEvent("external") || tr.isUserEvent(TRACKED_EDIT);
}

export class NoteEditors {
  private panes = new Map<Group, Pane>();
  private paneOfView = new Map<EditorView, Pane>();
  /** Each loaded note's main state: the source of truth, holding its undo history. */
  private states = new Map<string, EditorState>();
  /** The view showing a note's main state, while any pane shows the note. */
  private owners = new Map<string, EditorView>();
  /** Last scroll position per note, for a tab arriving at it through history. */
  private scrollTops = new Map<string, number>();
  private saveTimers = new Map<string, number>();
  private retryTimers = new Map<string, number>();
  private retryAttempt = new Map<string, number>();
  /** Speaks once when saves keep failing. It does not choose the retry. */
  private saveNotices = createSaveNotices((lines) => {
    if (typeof document === "undefined" || !document.body) return;
    notice(lines);
  });
  /** Latest text is not on disk. Kept apart from the timers: a failed save has no timer until its retry is armed. */
  private dirty = new Set<string>();
  /** Path identity for an in-flight save, so a rename can retarget it. */
  private slots = new Map<string, SaveSlot>();
  /** Renames and deletes hold these paths so a new save cannot use the old name. */
  private holds: Array<(path: string) => boolean> = [];
  private reloads = new Map<string, symbol>();
  /**
   * The text each loaded note last had on disk, as far as this page knows: what it read, wrote or
   * took from an outside change. It is the base an outside change is merged against while the
   * editor holds typing that is not saved yet.
   */
  private disk = new Map<string, string>();
  /**
   * Versions of a note newer than the disk's that this window told Grove's others or heard from them, oldest first.
   * This window's text is made from the last of them. So one that then turns up on disk is no outside change, whichever
   * window's save was first (S1208 TJ review r1).
   */
  private told = new Map<string, string[]>();
  // Keep consecutive local branches even after a fast save. A concurrent blur can still be in transit.
  private sent = new Map<string, (NoteVersion & { peerFirst?: boolean })[]>();
  /**
   * Disk text taken while an equal overlap may still be an independent insertion from another window.
   * The disk parent has moved, so the late message no longer matches it; `base` is the parent it was made from.
   * `local` is the note before `merge3` applied that disk text. The late message is merged against it,
   * so a remote-only insertion already in the editor is not inserted again.
   */
  private pendingPeer = new Map<string, { base: string; diskText: string; local: string }>();
  private seen = new Set<string>();
  /** Ambiguity copies still being written, by operation id. A failure leaves the id unseen so a redelivery can retry. */
  private copyingPeer = new Set<string>();
  // absorb() serializes reads per path, so only one can be waiting for its message.
  private awaitingVersion = new Map<string, (text: string) => void>();
  /** Tell the other windows of a version; false when there are none. */
  tell: ((version: NoteVersion) => boolean) | null = null;
  /** One merge of an outside version at a time per note, so two cannot both keep a copy of it. */
  private absorbing = new Map<string, Promise<void>>();
  /** Bumped when a note changes on disk, so an in-flight `load` does not publish the old text. */
  private loadEpoch = new Map<string, number>();
  /** One disk read per path. Callers that arrive while it runs share the result. */
  private loading = new Map<string, Promise<EditorState | null>>();
  /** Mirrors have no history: undo and redo there act on the note's main state. */
  private readonly mirrorKeys = Prec.high(
    keymap.of([
      { key: "Mod-z", run: (v) => this.historyCommand(v, false), preventDefault: true },
      { key: "Mod-y", mac: "Mod-Shift-z", run: (v) => this.historyCommand(v, true), preventDefault: true },
      { linux: "Mod-Shift-z", win: "Mod-Shift-z", run: (v) => this.historyCommand(v, true), preventDefault: true },
    ]),
  );

  constructor(
    private readonly host: EditorHost,
    private readonly events: EditorEvents,
  ) {}

  /** The tab group's editor, created with the group. */
  private pane(group: Group): Pane {
    return kept(this.panes, group, () => {
      const view = new EditorView({ dispatchTransactions: (trs, v) => this.dispatch(trs, v) });
      // A note in Reading view is focused without scrolling. WebKitGTK's user agent says
      // "Version/60.5", so CodeMirror's Safari 26 workaround never passes preventScroll: it focuses
      // plainly and restores the scroll, and WebKit then scrolls the content's top edge to the top
      // a moment later, hiding the inline title of every note opened in Reading view (S1208 SK).
      // Editable content keeps CodeMirror's own focus: the browser scrolls to its caret, which the
      // view keeps in sight.
      const focus = view.focus.bind(view);
      view.focus = () => {
        if (!view.contentDOM.isContentEditable && document.activeElement !== view.contentDOM) view.contentDOM.focus({ preventScroll: true });
        focus();
      };
      const pane = { group, view, scroller: null, tab: null, path: null };
      this.paneOfView.set(view, pane);
      return pane;
    });
  }

  viewOf(group: Group): EditorView {
    return this.pane(group).view;
  }

  /** A temporary embedded view uses the same document, history, mirrors and save path. Load first. */
  embed(group: Group, path: string, parent: HTMLElement, scroller: HTMLElement) {
    const key = { ...group, active: { ...group.active, path, type: undefined, mode: "live" as const, memory: null } };
    const view = this.viewOf(key);
    this.present(key);
    this.panes.get(key)!.group = group; // Links and editor menus belong to the real pane.
    parent.append(view.dom); this.setScroller(key, scroller);
    return { view, dispose: () => this.drop(key) };
  }

  groupOfView(view: EditorView): Group | undefined {
    return this.paneOfView.get(view)?.group;
  }

  /** The note on screen in a view. */
  pathOf(view: EditorView): string | null {
    return this.paneOfView.get(view)?.path ?? null;
  }

  has(group: Group): boolean {
    return this.panes.has(group);
  }

  /** Whether a group's editor has `tab` on screen. */
  shows(group: Group, tab: Tab): boolean {
    return this.panes.get(group)?.tab === tab;
  }

  /** The pane (UI) hands over the element that scrolls a group's note; its scroll is restored. */
  setScroller(group: Group, el: HTMLElement) {
    const pane = this.pane(group);
    pane.scroller = el;
    const memory = pane.tab?.memory;
    if (memory && memory.path === pane.path && memory.scrollTop !== null) el.scrollTop = memory.scrollTop;
  }

  /**
   * Make a group's editor show its active tab. A note already on screen in
   * another pane gets a mirror state here; otherwise this pane takes the
   * note's main state. Returns false when it already showed that tab.
   */
  present(group: Group): boolean {
    const pane = this.pane(group);
    const tab = group.active;
    const path = tab.path;
    if (pane.tab === tab && pane.path === path) {
      if (path) this.applyMode(pane.view, tab.mode);
      return false;
    }
    if (path && !this.states.has(path)) {
      // A restored tab whose note isn't loaded yet: show it once it is.
      void this.load(path).then((state) => {
        if (state && group.active === tab && this.panes.get(group) === pane && this.present(group)) this.events.loaded();
      });
      return false;
    }
    // A date typed into this note's properties is written to it before the note goes.
    leaveDate(pane.view);
    this.stash(pane);
    pane.tab = tab;
    pane.path = path;
    if (path) {
      const memory = memoryOf(tab, path);
      const owner = this.owners.get(path);
      if (!owner) {
        let state = this.states.get(path)!;
        if (memory?.selection && !memory.selection.eq(state.selection)) {
          state = state.update({ selection: clampSelection(memory.selection, state.doc.length) }).state;
        }
        this.states.set(path, state);
        if (pane.view.state !== state) pane.view.setState(state);
        this.owners.set(path, pane.view);
      } else {
        const doc = owner.state.doc;
        pane.view.setState(
          createNoteState({
            doc,
            host: this.host,
            history: false,
            extensions: this.mirrorKeys,
            selection: clampSelection(memory?.selection ?? owner.state.selection, doc.length),
            counts: owner.state.field(countsField, false),
            gate: gateOf(owner.state),
          }),
        );
      }
      this.applyMode(pane.view, tab.mode);
      this.applyConfig(pane.view);
    } else pane.view.setState(createNoteState({ doc: "", host: this.host, extensions: this.mirrorKeys }));
    this.events.shown(group, path);
    if (path && pane.scroller) {
      const top = memoryOf(tab, path)?.scrollTop;
      if (top !== null) this.scrollTo(group, top ?? this.scrollTops.get(path) ?? 0);
    }
    return true;
  }

  /** Remember where a pane's tab is in its note, and let go of the note. */
  private stash(pane: Pane) {
    if (pane.path) commitPropertyDraft(pane.view);
    this.rememberPane(pane);
    this.releasePane(pane);
  }

  private rememberPane(pane: Pane) {
    if (!pane.tab || !pane.path) return;
    const scrollTop = pane.scroller?.scrollTop ?? 0;
    pane.tab.memory = { path: pane.path, scrollTop, selection: pane.view.state.selection };
    this.scrollTops.set(pane.path, scrollTop);
  }

  /** Note where a group's editor is in its note (scroll, selection), in the tab it shows. */
  remember(group: Group) {
    const pane = this.panes.get(group);
    if (pane) this.rememberPane(pane);
  }

  /** The same, for whichever editor has `tab` on screen. */
  rememberTab(tab: Tab) {
    const pane = [...this.panes.values()].find((p) => p.tab === tab);
    if (pane) this.rememberPane(pane);
  }

  /**
   * The pane stops showing its note. If it held the main state and another
   * pane still shows the note, that pane takes the main state over (keeping
   * its own selection and scroll), so a note on screen always has its main
   * state on screen and edits never have to update a hidden copy.
   */
  private releasePane(pane: Pane) {
    const path = pane.path;
    pane.tab = null;
    pane.path = null;
    if (!path || this.owners.get(path) !== pane.view) return;
    this.owners.delete(path);
    this.states.set(path, pane.view.state);
    const heir = [...this.panes.values()].find((p) => p !== pane && p.path === path);
    if (!heir) return;
    const scrollTop = heir.scroller?.scrollTop;
    const main = this.states.get(path)!;
    const state = main.update({ selection: clampSelection(heir.view.state.selection, main.doc.length) }).state;
    this.states.set(path, state);
    heir.view.setState(state);
    this.owners.set(path, heir.view);
    if (heir.tab) this.applyMode(heir.view, heir.tab.mode);
    this.applyConfig(heir.view);
    if (heir.scroller && scrollTop !== undefined) heir.scroller.scrollTop = scrollTop;
  }

  /** Remove a group's editor (its group left the layout). */
  drop(group: Group) {
    const pane = this.panes.get(group);
    if (!pane) return;
    // A date typed into its note's properties (inline, or in File properties) is written to it first.
    leaveDate(pane.view);
    this.stash(pane);
    this.panes.delete(group);
    this.paneOfView.delete(pane.view);
    pane.view.destroy();
  }

  dropAll() {
    for (const group of [...this.panes.keys()]) this.drop(group);
  }

  /** Hand a group's editor, as it is, to another group (its only tab moved there). */
  rehome(from: Group, to: Group): boolean {
    const pane = this.panes.get(from);
    if (!pane) return false;
    this.panes.delete(from);
    pane.group = to;
    this.panes.set(to, pane);
    return true;
  }

  /** Configure a view's state for its tab's mode (a no-op when it already is). */
  private applyMode(view: EditorView, mode: ViewMode, hold?: Hold | null) {
    if (viewModeOf(view.state) === mode) return;
    view.dispatch({ effects: viewModeCompartment.reconfigure(VIEW_MODES[mode]) });
    if (hold) this.restore(view, hold);
  }

  /**
   * Put the held text back at its height in the pane, now, in the key's own task: not left to a
   * later frame, where it would undo a scroll made in between (a wheel, a scrollbar drag, a
   * script). Before anything is drawn. A layout read makes CodeMirror measure the new mode's
   * lines first; when the held line is not drawn (it moved out of the drawn stretch), CodeMirror's
   * estimate brings it in, and the next round measures it.
   */
  private restore(view: EditorView, { scroller, pos, side, offset }: Hold) {
    for (let round = 0; round < 4; round++) {
      view.requestMeasure();
      const at = view.coordsAtPos(pos, side);
      const top = scroller.getBoundingClientRect().top;
      const off = (at ? at.top : view.documentTop + view.lineBlockAt(pos).top) - top - offset;
      if (Math.abs(off) < 1) return;
      const was = scroller.scrollTop;
      scroller.scrollTop = was + off;
      if (Math.abs(scroller.scrollTop - was) < 1) return; // at an end of the note: as far as it goes
    }
  }

  /**
   * A tab switched modes: the editor showing it follows, and the text you were
   * reading stays where it was on screen (Ctrl+E must not jump). Headings, embeds
   * and blank lines are not the same height in both modes.
   */
  showMode(tab: Tab) {
    for (const pane of this.panes.values()) if (pane.tab === tab && tab.path) this.applyMode(pane.view, tab.mode, this.holdTop(pane));
  }

  /**
   * What to keep in place: the first block of text starting in the pane (or the one covering its
   * top, when that fills the upper half), where its text starts and how far below the pane's top.
   * In place of CodeMirror's own anchoring, which only holds a focused editor, and Reading view is
   * not editable.
   */
  private holdTop({ view, scroller }: Pane): Hold | null {
    if (!scroller || scroller.scrollTop <= 0) return null;
    const top = scroller.getBoundingClientRect().top;
    const height = top - view.documentTop;
    let block = view.lineBlockAtHeight(Math.max(0, height));
    const doc = view.state.doc;
    // Cut off by the pane's top and mostly above it: the next block, unless the caret is in this one
    // (being edited, it is what the reader is on, and may grow into its source on the way back).
    const head = view.state.selection.main.head;
    if (block.top < height - 1 && block.bottom < height + scroller.clientHeight / 2 && block.to < doc.length && !(head >= block.from && head <= block.to)) {
      block = view.lineBlockAt(block.to + 1);
    }
    // Not a blank line: blank lines are what changes height (Reading view's rhythm).
    while (!doc.sliceString(block.from, block.to).trim() && block.to < doc.length && block.bottom < height + scroller.clientHeight / 2) {
      block = view.lineBlockAt(block.to + 1);
    }
    // Inside a block one view draws differently (a formula, callout, table, base or query block
    // being edited, drawn as a widget in the other view; a comment or footnote definition, which
    // Reading view hides): its first line, which the widget takes the place of. An ordinary quote,
    // list or code block keeps its lines in both views, so the visible line stays the anchor; and
    // it is the fallback when the first line is not drawn (far above, out of CodeMirror's viewport).
    const line = doc.lineAt(block.from);
    let node = syntaxTree(view.state).resolve(line.from + /^\s*/.exec(line.text)![0].length, 1);
    while (node.parent?.parent) node = node.parent;
    const opener = doc.lineAt(node.from).text;
    const redrawn = node.name === "FencedCode" ? /^\s*(`{3,}|~{3,})\s*(base|query)\b/.test(opener)
      : node.name === "Blockquote" ? !!calloutHeader(opener) : /^(MathBlock|Table|CommentBlock|FootnoteDef)$/.test(node.name);
    const candidates = node.parent && node.from < line.from && redrawn ? [view.lineBlockAt(node.from), block] : [block];
    // Where a block's text (or drawing) starts. A line that is only a block-level embed gives no
    // box at its start (its text span has none: blocks.css), only at its end: then the end, side -1.
    const anchor = (b: typeof block) => {
      const inside = (r: { top: number } | null) => !!r && r.top >= view.documentTop + b.top - 1 && r.top <= view.documentTop + b.bottom;
      const start = view.coordsAtPos(b.from, 1);
      if (inside(start)) return { pos: b.from, side: 1 as const, at: start! };
      const end = view.coordsAtPos(b.to, -1);
      if (inside(end)) return { pos: b.to, side: -1 as const, at: end! };
      return null;
    };
    let found: ReturnType<typeof anchor> = null;
    for (const b of candidates) if ((found = anchor(b))) break;
    if (!found) return null;
    // Measured again the same way (the same position and side).
    return { scroller, pos: found.pos, side: found.side, offset: found.at.top - top };
  }

  /** Bring a view's state up to the current editor settings (a no-op when it already is). */
  private applyConfig(view: EditorView) {
    const effects = configEffects(view.state);
    if (effects.length) view.dispatch({ effects });
  }

  /**
   * The editor settings changed: reconfigure every editor on screen in place
   * (one transaction each, nothing re-created). Notes off screen catch up
   * when they are next shown.
   */
  reconfigure() {
    for (const pane of this.panes.values()) if (pane.path) this.applyConfig(pane.view);
  }

  /** How far a group's note is scrolled, and back there. */
  scrollTop(group: Group): number | undefined {
    return this.pane(group).scroller?.scrollTop;
  }
  scrollTo(group: Group, top: number) {
    const { scroller, view } = this.pane(group);
    if (!scroller) return;
    scroller.scrollTop = top;
    // A note just swapped in is not measured yet, and its first layout can clamp the scroll: again once it is, before it is drawn.
    view.requestMeasure({ read: () => scroller.scrollTop, write: (at) => { if (at < top) scroller.scrollTop = top; } });
  }

  /** The start of the first line in view in a group's editor, or null at the very top. */
  topLine(group: Group): number | null {
    const { scroller, view } = this.pane(group);
    if (!scroller || scroller.scrollTop <= 0) return null;
    const docTop = view.documentTop - scroller.getBoundingClientRect().top;
    if (docTop >= 0) return null; // the title is still in view
    return view.lineBlockAtHeight(-docTop).from;
  }

  /**
   * Scroll a document position into a group's editor: to the middle, or for a heading
   * (`y: "start"`) to the top, as Obsidian does, so the section reads from its heading down.
   */
  glide(group: Group, pos: number, y: "center" | "start" = "center") {
    this.pane(group).view.dispatch({ effects: EditorView.scrollIntoView(pos, y === "start" ? { y, yMargin: 0 } : { y }) });
  }

  /** Every transaction of every pane's editor comes through here. */
  private dispatch(trs: readonly Transaction[], view: EditorView) {
    // Frozen: an edit is not applied. CodeMirror puts back any DOM the browser changed.
    if (editsFrozen() && trs.some((tr) => tr.docChanged && !admitted(tr))) return;
    const folds = foldedRanges(view.state);
    view.update(trs);
    if (trs.some((tr) => tr.selection || tr.docChanged)) this.events.selected?.(view);
    // Folded or unfolded: remembered now. Folds an edit moved are remembered with the note's save.
    if (foldedRanges(view.state) !== folds && !trs.some((tr) => tr.docChanged)) this.keepFolds(this.paneOfView.get(view)?.path, view.state);
    // A PDF embed held or shown in one pane is held or shown in every pane of the note.
    const gate = trs.flatMap((tr) => (tr.annotation(copied) ? [] : gateEffects(tr)));
    if (!trs.some((tr) => tr.docChanged || gateEffects(tr).length)) return;
    const path = this.paneOfView.get(view)?.path;
    if (!path) return;
    if (this.owners.get(path) === view) this.states.set(path, view.state);
    if (gate.length) {
      for (const pane of this.panes.values()) if (pane.path === path && pane.view !== view) pane.view.dispatch({ effects: gate, annotations: copied.of(true) });
    }
    if (!trs.some((tr) => tr.docChanged)) return;
    for (const tr of trs) {
      if (!tr.docChanged || tr.annotation(copied)) continue;
      this.forward(path, tr, view);
      if (!tr.isUserEvent("external")) this.noteEdited(path);
    }
    this.events.changed();
  }

  private keepFolds(path: string | null | undefined, state = path ? (this.owners.get(path)?.state ?? this.states.get(path)) : undefined) {
    if (path && state) rememberFolds(pageVault(), path, state);
  }

  /** Copy a change to every other pane showing the note. */
  private forward(path: string, tr: Transaction, from: EditorView) {
    let spec: TransactionSpec | null = null;
    for (const pane of this.panes.values()) {
      if (pane.path !== path || pane.view === from) continue;
      if (!spec) {
        const userEvent = tr.annotation(Transaction.userEvent);
        spec = {
          changes: tr.changes,
          annotations: userEvent ? [copied.of(true), Transaction.userEvent.of(userEvent)] : [copied.of(true)],
        };
      }
      pane.view.dispatch(spec);
    }
  }

  /** Undo or redo from a mirror: run it on the note's main state, which forwards the result. */
  private historyCommand(view: EditorView, isRedo: boolean): boolean {
    const path = this.paneOfView.get(view)?.path;
    const owner = path ? this.owners.get(path) : undefined;
    if (!owner || owner === view && !owner.state.readOnly) return false;
    const mode = viewModeOf(owner.state);
    // An editable mirror may share its history with a Reading tab.
    if (owner.state.readOnly) this.applyMode(owner, "live");
    try { return (isRedo ? redo : undo)(owner); }
    finally { this.applyMode(owner, mode); }
  }

  // ----- the same note in another of Grove's windows -----

  /** `text` is what the disk has: the versions told up to it are done with, or all, when it is none of them. */
  private nowOnDisk(path: string, text: string) {
    const told = this.told.get(path), at = told?.lastIndexOf(text) ?? -1;
    if (told && at >= 0 && at < told.length - 1) told.splice(0, at + 1);
    else this.told.delete(path);
    this.disk.set(path, text);
  }

  /** The version this window's text is made from. */
  private origin(path: string): string | undefined {
    return this.told.get(path)?.at(-1) ?? this.disk.get(path);
  }

  private share(path: string) {
    const base = this.origin(path), text = this.doc(path)?.toString();
    if (!this.tell || base === undefined || text === undefined || text === base) return;
    const version = { path, base, text, id: crypto.randomUUID(), at: performance.timeOrigin + performance.now() };
    if (!this.tell(version)) return;
    const history = this.sent.get(path) ?? [];
    // Only a contiguous chain can share a parent. Bound retention of whole note texts.
    this.sent.set(path, history.at(-1)?.text === base ? [...history.slice(-15), version] : [version]);
    this.told.set(path, [...(this.told.get(path) ?? []), text]);
  }

  /** The keyboard leaves this window: the others have what was typed here at once, before any save of it has landed. */
  shareUnsaved() {
    for (const path of this.pending(() => true)) this.share(path);
  }

  private rememberSeen(id: string) {
    this.seen.add(id);
    if (this.seen.size > 512) this.seen.delete(this.seen.values().next().value!);
  }

  /**
   * The other window's text cannot be merged. Keep it beside the note instead of dropping it.
   * The operation stays unseen, and the pending parent stays, until the copy exists: a failed
   * copy must be retryable when the same message is delivered again. Matches the disk-conflict
   * path, which does not adopt the outside text when `keepCopy` throws.
   */
  private flagAmbiguousPeer(path: string, text: string, id: string) {
    if (this.copyingPeer.has(id)) return;
    this.copyingPeer.add(id);
    void this.keepCopy(path, text).then((copy) => {
      this.copyingPeer.delete(id);
      this.rememberSeen(id);
      this.pendingPeer.delete(path);
      this.events.copied?.(copy);
      this.tellSaveNotice(() => notice([
        `${fileName(path)} also changed in another window, and the two edits could not be combined.`,
        `Your text was kept. The other window's version is in ${fileName(copy)}.`,
      ], 12000));
    }).catch((err) => {
      this.copyingPeer.delete(id);
      console.error(`Could not keep the other window's version of ${path}`, err);
    });
  }

  /** Concurrent blurs have the same parent. Order their insertions identically at both ends. */
  hear({ path, base, text, id, at }: NoteVersion) {
    const doc = this.doc(path);
    if (!doc || !pageOwnsDisk() || editsFrozen() || this.seen.has(id)) return;
    const origin = this.origin(path), sent = this.sent.get(path);
    const concurrent = sent && sent.at(-1)?.text === origin ? sent.find((v) => v.base === base) : undefined;
    const pending = this.pendingPeer.get(path);
    // The watcher already took this save. Merge against the note from before that merge, not the
    // adopted text: remote-only insertions are already in it, and only an equal insertion is not.
    const late = !concurrent && origin !== base && pending?.base === base && pending.diskText === text;
    if (origin !== base && !concurrent && !late) return;
    const anchor = late && pending ? pending.base : base;
    const local = doc.toString();
    const before = concurrent?.peerFirst ?? (!concurrent || at < concurrent.at || at === concurrent.at && id < concurrent.id);
    const changes = late && pending ? mergeLate(pending.base, pending.local, local, text, before)
      : local === anchor ? ChangeSet.of(minimalChanges(anchor, text, () => this.places(path)), anchor.length)
      : mergeTyped(anchor, local, text, before);
    if (!changes) {
      if (late) this.flagAmbiguousPeer(path, text, id);
      return;
    }
    this.rememberSeen(id);
    if (late) {
      this.sent.delete(path);
      this.pendingPeer.delete(path);
      if (!changes.empty) {
        this.applyOutside(path, changes);
        // The disk text had only one of two equal insertions. The restored one still has to be saved.
        this.noteEdited(path);
      }
      this.awaitingVersion.get(path)?.(text);
      return;
    }
    this.sent.delete(path);
    const versions = [...(this.told.get(path) ?? []), text];
    if (concurrent) {
      // Record the common result as the next parent so neither save rebroadcasts the other insertion.
      const merged = changes.apply(doc).toString();
      versions.push(merged);
      // A second send from the peer extends its first text. Keep the local
      // contribution relative to that parent, with the original tie breaker.
      this.sent.set(path, [{ ...concurrent, base: text, text: merged, peerFirst: before }]);
      this.noteEdited(path);
    }
    this.told.set(path, versions);
    if (!changes.empty) this.applyOutside(path, changes);
    this.awaitingVersion.get(path)?.(text);
    // That window may be gone by then, or have dropped it: nothing on screen here stays unsaved without a word.
    window.setTimeout(() => {
      if (this.told.get(path)?.includes(text) && !this.unsaved(path)) this.scheduleSave(path);
    }, TAKE_OVER_MS);
  }

  // ----- notes -----

  async load(path: string): Promise<EditorState | null> {
    const state = this.states.get(path);
    if (state) return state;
    let pending = this.loading.get(path);
    if (!pending) {
      pending = this.loadFromDisk(path);
      this.loading.set(path, pending);
      void pending.finally(() => {
        if (this.loading.get(path) === pending) this.loading.delete(path);
      });
    }
    return pending;
  }

  /**
   * Read `path` and publish it. A disk change (`reload`) during the read starts
   * it again, so the note that appears is not an older snapshot.
   */
  private async loadFromDisk(path: string): Promise<EditorState | null> {
    for (;;) {
      const generation = this.loadEpoch.get(path) ?? 0;
      let doc: string;
      try {
        doc = await api.readNote(path);
      } catch (err) {
        console.error(`Could not open ${path}`, err);
        return null;
      }
      // A recovery write still in flight wins over the disk snapshot this read just took.
      const recovered = authoritativeNote(pageVault() || sourceVault(), path);
      if (recovered !== undefined) doc = recovered;
      const installed = this.states.get(path);
      if (installed) return installed;
      if ((this.loadEpoch.get(path) ?? 0) !== generation) continue;
      const created = withFolds(pageVault(), path, createNoteState({ doc, host: this.host, extensions: this.mirrorKeys }));
      const raced = this.states.get(path);
      if (raced) return raced;
      if ((this.loadEpoch.get(path) ?? 0) !== generation) continue;
      this.states.set(path, created);
      this.nowOnDisk(path, created.doc.toString());
      return created;
    }
  }

  /** The notes loaded in the editor, shown or not. */
  loaded(): string[] {
    return [...this.states.keys()];
  }

  /** Whether a note is loaded in the editor (its text may hold unsaved edits). */
  isLoaded(path: string) {
    return this.states.has(path);
  }

  /** A loaded note's text as it is now (wherever it is shown). */
  doc(path: string): Text | undefined {
    return this.owners.get(path)?.state.doc ?? this.states.get(path)?.doc;
  }

  /** Dirty flag, in-flight save, and edit generation, for a restore that must not drop unsaved text. */
  recoveryStatus(path: string): { text: string | null; dirty: boolean; inFlight: boolean; revision: number } {
    const slot = this.slots.get(path);
    return {
      text: this.doc(path)?.toString() ?? null,
      dirty: this.dirty.has(path),
      inFlight: !!slot?.job || this.saveTimers.has(path) || this.retryTimers.has(path),
      revision: pathGen(path),
    };
  }

  /** The text of a note: from the editor if it is loaded (unsaved edits included), else from disk. */
  async text(path: string): Promise<string> {
    return this.states.get(path)?.doc.toString() ?? (await api.readNote(path));
  }

  /** Apply a change to a note from outside its editors (wherever it is shown, or just its state). */
  change(path: string, spec: TransactionSpec): boolean {
    const owner = this.owners.get(path);
    if (owner) {
      const tr = owner.state.update(spec);
      owner.dispatch(tr);
      // False when a closing window's gate refused it (S1208 RA review r9).
      return !tr.docChanged || owner.state.doc === tr.state.doc || owner.state.doc.eq(tr.state.doc);
    }
    const state = this.states.get(path);
    if (!state) return true;
    const tr = state.update(spec);
    if (editsFrozen() && tr.docChanged && !admitted(tr)) return false;
    this.states.set(path, tr.state);
    if (tr.docChanged && !tr.isUserEvent("external")) this.noteEdited(path);
    return true;
  }

  /**
   * The next save of `path` must still match `expected`. Called immediately
   * before the restore edit, so the debounced save and a flush both see it.
   */
  armRestore(path: string, expected: DiskVersion, vault?: string, approved?: string[]) {
    const slot = this.slot(path);
    slot.expected = expected;
    slot.vault = vault;
    slot.approved = approved;
    slot.expectedGen = undefined;
    slot.expectPending = true;
  }

  /**
   * Take `text` from disk. It does not schedule a save of its own.
   * A `revision` that is no longer current leaves the newer document dirty.
   */
  acceptDisk(path: string, text: string, revision?: number) {
    if (revision !== undefined && pathGen(path) !== revision) return;
    if (this.states.has(path)) this.nowOnDisk(path, normalizeLineBreaks(text));
    const doc = this.doc(path);
    if (doc && doc.toString() !== text) {
      this.change(path, { changes: { from: 0, to: doc.length, insert: text }, userEvent: "external" });
    }
    this.dirty.delete(path);
    this.clearTimer(this.saveTimers, path);
    this.clearTimer(this.retryTimers, path);
    this.retryAttempt.delete(path);
    const slot = this.slots.get(path);
    if (!slot) return;
    slot.expected = undefined;
    slot.vault = undefined;
    slot.approved = undefined;
    slot.expectedGen = undefined;
    slot.expectPending = false;
  }

  private noteEdited(path: string) {
    const slot = this.slot(path);
    slot.gen = bumpPathGen(path);
    if (slot.expectPending) {
      slot.expectedGen = slot.gen;
      slot.expectPending = false;
    }
    this.scheduleSave(path);
  }

  /**
   * A loaded note changed on disk (not by us): take the new text. With typing that is not on disk
   * yet, the outside change is merged into it (see `absorb`), and the next save writes both.
   * Before, the outside change was dropped and that save wrote over it (S1208 RA).
   */
  async reload(path: string) {
    // A batch queued against the old vault must not replace this page once the backend has moved.
    if (!pageOwnsDisk()) return;
    // Even when this note is not loaded yet: the open that is in flight must not keep the old text.
    this.loadEpoch.set(path, (this.loadEpoch.get(path) ?? 0) + 1);
    if (!this.states.has(path)) return;
    const mine = Symbol();
    this.reloads.set(path, mine);
    // Typing during the reads below makes the editor's text the newer side of a merge too.
    const before = this.doc(path);
    const cleanBefore = before !== undefined && !this.unsaved(path);
    let read: string | null = null;
    for (let tries = 0; ; tries++) {
      // A write in flight first, so the read below sees whether it landed after the outside change.
      const job = this.slots.get(path)?.job;
      if (job) await job.catch(() => false);
      if (this.reloads.get(path) !== mine) return;
      const known = this.disk.get(path);
      read = await api.readNote(path).catch(() => null);
      if (this.reloads.get(path) !== mine) return;
      // A save of this page landed or merged while the read ran, so the read may be older than it.
      // That save only replaced what this page had seen (or merged what it found), so read again.
      if (this.disk.get(path) === known) break;
      if (tries >= 3) {
        this.reloads.delete(path);
        return;
      }
    }
    this.reloads.delete(path);
    if (read === null || !before) return;
    await this.takeOutside(path, read, before, cleanBefore);
  }

  /**
   * A write made outside the editor by this page (a Bases cell's) landed with `text`: taken as a
   * reload takes a change it read, typing kept, but with no read that could fail or come after
   * another change. A load still reading reads again, and a reload still reading gives way. With a
   * save of the editor's own out, a reload instead, which waits for it (S1208 RY review r29).
   */
  async wrote(path: string, text: string) {
    if (!pageOwnsDisk()) return;
    this.loadEpoch.set(path, (this.loadEpoch.get(path) ?? 0) + 1);
    if (!this.states.has(path)) return;
    if (this.slots.get(path)?.job) return this.reload(path);
    this.reloads.delete(path);
    const before = this.doc(path);
    if (before) await this.takeOutside(path, text, before, !this.unsaved(path));
  }

  /** The note's text on disk now (`read`), into its loaded editor, which held `before` when it was read. */
  private async takeOutside(path: string, read: string, before: Text, cleanBefore: boolean) {
    const current = this.doc(path);
    if (!current) return;
    // The editor holds "\n" line breaks; a CRLF file with the same text is not a change.
    // Checked before anything else, so a watcher event for an unchanged note reads no layout.
    const text = normalizeLineBreaks(read), was = current.toString();
    if (text === was) {
      if (!this.unsaved(path)) this.nowOnDisk(path, text);
      return;
    }
    const told = this.told.get(path);
    if (told?.includes(text)) return this.nowOnDisk(path, text);
    // Heard from another window, whose save has not landed yet.
    if (told && text === this.disk.get(path)) return;
    if (this.unsaved(path) || current !== before) {
      await this.absorb(path, text, cleanBefore ? before.toString() : undefined).catch((err) => {
        // The outside version could not be kept, so it was not merged; the next save finds it again.
        console.error(`Could not merge the outside change to ${path}`, err);
      });
      return;
    }
    // The cursor and scroll positions are read only when an edit inserts text, which could land on one.
    const sync = ChangeSet.of(minimalChanges(was, text, () => this.places(path)), was.length);
    this.nowOnDisk(path, text);
    if (sync.empty) return;
    this.applyOutside(path, sync);
  }

  /**
   * Apply an outside change. Only what changed is replaced, so every pane's cursor, selection and
   * scroll map across it. It stays out of undo (history maps across it), so Ctrl+Z cannot put the
   * old text back and save it.
   */
  private applyOutside(path: string, sync: ChangeSet) {
    this.change(path, {
      changes: sync,
      userEvent: "external",
      annotations: [Transaction.addToHistory.of(false), isolateHistory.of("full")],
    });
    // Undo and redo steps that overlap or touch the outside edit cannot be mapped across it safely.
    this.keepHistory(path, sync);
    this.keepFolds(path);
    this.events.saved(path); // Refresh cached previews after canonical text has reloaded.
  }

  /**
   * `text` is on disk now, and the editor holds typing that is not (S1208 RA). Merge it in against
   * the text this page last knew on disk (`fallback` when it knows none): see editor/merge3.ts.
   * Where both sides changed the same lines differently the editor keeps its own lines, and the
   * whole outside version is first kept as a conflicted copy next to the note. Only then is it
   * taken as the disk text, so the next save may replace it. When the copy fails this throws and
   * the disk text stays as it was, so the next save is refused again and the merge runs again.
   */
  private absorb(path: string, text: string, fallback?: string): Promise<void> {
    const run = (this.absorbing.get(path) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.absorbNow(path, text, fallback));
    this.absorbing.set(path, run);
    void run.catch(() => {}).finally(() => {
      if (this.absorbing.get(path) === run) this.absorbing.delete(path);
    });
    return run;
  }

  private async absorbNow(path: string, text: string, fallback?: string): Promise<void> {
    const base = this.disk.get(path) ?? fallback;
    // Nothing new on disk since this page's own read or write (or no base to merge against).
    if (base === undefined || base === text || !this.doc(path)) return;
    const ours = () => !!this.told.get(path)?.includes(text);
    const conflicts = () => !ours() && merge3(base, this.doc(path)!.toString(), text).conflicts > 0;
    // It may be another window's of Grove, with word of it still on its way.
    if (this.tell && !ours() && merge3(base, this.doc(path)!.toString(), text).overlaps) await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.awaitingVersion.delete(path);
        resolve();
      };
      const timer = setTimeout(done, TOLD_MS);
      this.awaitingVersion.set(path, (received) => { if (received === text) done(); });
    });
    if (ours()) {
      // A told version is already this window's text. Clearing the peer note must not skip taking the disk text.
      this.pendingPeer?.delete(path);
      return this.nowOnDisk(path, text);
    }
    if (!this.doc(path) || this.disk.get(path) !== undefined && this.disk.get(path) !== base) return;
    if (conflicts()) {
      const copy = await this.keepCopy(path, text);
      this.tellSaveNotice(() => notice([
        `${fileName(path)} changed on disk while you were typing, and both changed the same lines.`,
        `Your lines were kept. The version from disk is in ${fileName(copy)}.`,
      ], 12000));
    }
    const doc = this.doc(path), known = this.disk.get(path);
    // A save landed meanwhile with a merge of its own: that merge already took this version.
    if (!doc || (known !== undefined && known !== base)) return;
    // Typing during the copy's write is in `doc` too: merge against the text as it is now.
    const localBefore = doc.toString();
    const settled = merge3(base, localBefore, text);
    // No conflict means the shared lines already read the same, which is also how two independent
    // insertions of the same characters look. Remember the old parent and the note before this
    // merge, so a late message can put back only the equal insertion. A real conflict still keeps
    // a copy above; an outside edit with no peer message is unchanged.
    // The map is only there for that later message. Touching it must not fail the merge or skip the save.
    if (this.pendingPeer) {
      if (this.tell && settled.overlaps && settled.conflicts === 0) this.pendingPeer.set(path, { base, diskText: text, local: localBefore });
      else this.pendingPeer.delete(path);
    }
    this.nowOnDisk(path, text);
    if (!settled.changes.empty) this.applyOutside(path, settled.changes);
    // The merged text is not on disk yet. A reload (no save pending) must still write it.
    if (this.doc(path)!.toString() !== text && !this.unsaved(path)) this.scheduleSave(path);
  }

  private tellKept(path: string, copy: string) {
    this.events.copied?.(copy);
    this.tellSaveNotice(() => notice([
      `Another app saved ${fileName(path)} at the same moment as Grove.`,
      `Your text was saved. The other version is in ${fileName(copy)}.`,
    ], 12000));
  }

  private keepCopy(path: string, text: string): Promise<string> {
    return this.events.keepCopy ? this.events.keepCopy(path, text) : keepConflictCopy(path, text);
  }

  /** Whether the editor holds text for `path` that is not on disk yet (or a write of it is pending). */
  private unsaved(path: string): boolean {
    return this.dirty.has(path) || this.saveTimers.has(path) || this.retryTimers.has(path) || !!this.slots.get(path)?.job;
  }

  /**
   * Positions in a note an outside change should keep on their own text: the
   * main state's selection, and in every pane showing the note its selection
   * and the lines CodeMirror holds the scroll by (the line at the top of the
   * view). The diff keeps the text around them even where it falls back to one
   * large edit.
   */
  private places(path: string): number[] {
    const out: number[] = [];
    const state = this.owners.get(path)?.state ?? this.states.get(path);
    if (state) for (const r of state.selection.ranges) out.push(r.anchor, r.head);
    for (const pane of this.panes.values()) {
      if (pane.path !== path) continue;
      const { view, scroller } = pane;
      for (const r of view.state.selection.ranges) out.push(r.anchor, r.head);
      if (!scroller) continue;
      const height = scroller.getBoundingClientRect().top - view.contentDOM.getBoundingClientRect().top;
      if (height <= 0) continue;
      const top = view.lineBlockAtHeight(height);
      out.push(top.from, view.lineBlockAtHeight(top.bottom + 1).from);
    }
    // Many cursors: the first ones are enough to bound the work.
    return out.slice(0, 64);
  }

  /**
   * Keep the undo and redo steps the outside change can be moved past (its
   * main state; mirrors have none); see reloadHistory.ts. When any had to go,
   * the history is swapped by taking it out of its compartment and putting it
   * back seeded with the rebuilt steps.
   */
  private keepHistory(path: string, sync: ChangeSet) {
    const owner = this.owners.get(path);
    const state = owner?.state ?? this.states.get(path);
    if (!state) return;
    const value = historyAfter(state, sync);
    if (!value) return;
    const off = { effects: historyCompartment.reconfigure([]) };
    const on = { effects: historyCompartment.reconfigure([historyField.init(() => value), history()]) };
    if (owner) {
      owner.dispatch(off);
      owner.dispatch(on);
      return;
    }
    this.states.set(path, state.update(off).state.update(on).state);
  }

  /** Paths under a moved folder (or a moved note) follow it. */
  move(under: (path: string) => boolean, swap: (path: string) => string) {
    this.rekey(this.states, under, swap);
    this.rekey(this.scrollTops, under, swap);
    this.rekey(this.disk, under, swap);
    this.rekey(this.sent, under, swap);
    this.rekey(this.told, under, swap);
    this.rekey(this.pendingPeer, under, swap);
    this.rekey(this.owners, under, swap);
    this.rekey(this.saveTimers, under, swap);
    this.rekey(this.retryTimers, under, swap);
    this.rekey(this.retryAttempt, under, swap);
    this.tellSaveNotice(() => this.saveNotices.rekey(under, swap));
    const dirty = new Set<string>();
    for (const path of this.dirty) dirty.add(under(path) ? swap(path) : path);
    this.dirty = dirty;
    for (const [key, slot] of [...this.slots]) {
      if (!under(key)) continue;
      this.slots.delete(key);
      slot.path = swap(key);
      this.slots.set(slot.path, slot);
    }
    for (const pane of this.panes.values()) if (pane.path) pane.path = swap(pane.path);
    moveFolds(pageVault(), (path) => (under(path) ? swap(path) : path));
  }

  private rekey<T>(map: Map<string, T>, under: (path: string) => boolean, swap: (path: string) => string) {
    for (const [key, value] of [...map]) {
      if (!under(key)) continue;
      map.delete(key);
      map.set(swap(key), value);
    }
  }

  /** Notes that were deleted: no pane shows them and nothing is kept. */
  forget(under: (path: string) => boolean) {
    for (const pane of this.panes.values()) if (pane.path && under(pane.path)) this.releasePane(pane);
    for (const p of [...this.states.keys()].filter(under)) this.states.delete(p);
    for (const p of [...this.scrollTops.keys()].filter(under)) this.scrollTops.delete(p);
    for (const p of [...this.disk.keys()].filter(under)) this.disk.delete(p);
    for (const p of [...this.sent.keys()].filter(under)) this.sent.delete(p);
    for (const p of [...this.told.keys()].filter(under)) this.told.delete(p);
    for (const p of [...this.pendingPeer.keys()].filter(under)) this.pendingPeer.delete(p);
    this.dropSaves(under);
    moveFolds(pageVault(), (path) => (under(path) ? null : path));
  }

  private dropSaves(under: (path: string) => boolean) {
    for (const path of [...this.saveTimers.keys()]) if (under(path)) this.clearTimer(this.saveTimers, path);
    for (const path of [...this.retryTimers.keys()]) if (under(path)) this.clearTimer(this.retryTimers, path);
    for (const path of [...this.retryAttempt.keys()]) if (under(path)) this.retryAttempt.delete(path);
    for (const path of [...this.dirty]) if (under(path)) this.dirty.delete(path);
    this.tellSaveNotice(() => this.saveNotices.drop(under));
    for (const path of [...this.slots.keys()]) if (under(path)) this.slots.delete(path);
  }

  private clearTimer(map: Map<string, number>, path: string) {
    clearTimeout(map.get(path));
    map.delete(path);
  }

  private slot(path: string): SaveSlot {
    let slot = this.slots.get(path);
    if (!slot) {
      slot = { path };
      this.slots.set(path, slot);
    }
    return slot;
  }

  // ----- saving -----

  /** Block new writes for these paths until release. In-flight writes still finish. */
  hold(under: (path: string) => boolean): void {
    this.holds.push(under);
    pushPathHold(under);
  }

  /** Drop one hold taken with the same function. */
  release(under: (path: string) => boolean): void {
    const at = this.holds.lastIndexOf(under);
    if (at >= 0) this.holds.splice(at, 1);
    popPathHold(under);
  }

  /**
   * Take no edit, in any editor or through `change`, until the returned function is called.
   * Text from disk is still taken. A closing window freezes before its last check for unsaved
   * text and stays frozen through its destruction, which completes after the page asked for it.
   * This is the app's one edit gate (`editGate.ts`), which canvases, drawings and settings
   * check as well (S1208 RA review r7, r8).
   */
  freeze(): () => void {
    return freezeEdits();
  }

  /** The notes whose text has not reached disk yet. */
  unsavedPaths(): string[] {
    return [...this.pending(() => true)].sort();
  }

  /** True when a note still has text that has not reached disk. */
  hasUnsaved(which: (path: string) => boolean = () => true): boolean {
    return this.pending(which).size > 0;
  }

  /** A seal blocks every write. A hold blocks every write except the drain that runs before the rename or delete. */
  private blocked(path: string): boolean {
    if (writesSealed()) return true;
    if (drainAllows(path)) return false;
    return this.holds.some((under) => under(path)) || pathHeld(path);
  }

  /** A notice problem must not change the save's result or its retry. */
  private tellSaveNotice(run: () => void) {
    try { run(); }
    catch (err) { console.error("Could not show a save notice", err); }
  }

  private scheduleSave(path: string) {
    const slot = this.slot(path);
    this.dirty.add(slot.path);
    this.retryAttempt.delete(slot.path);
    this.clearTimer(this.retryTimers, slot.path);
    this.clearTimer(this.saveTimers, slot.path);
    // The callback reads slot.path when it fires, so a rename in between saves the new path.
    this.saveTimers.set(slot.path, window.setTimeout(() => {
      this.saveTimers.delete(slot.path);
      void this.save(slot.path);
    }, SAVE_DELAY));
  }

  private scheduleRetry(slot: SaveSlot) {
    const n = this.retryAttempt.get(slot.path) ?? 0;
    this.retryAttempt.set(slot.path, n + 1);
    this.clearTimer(this.retryTimers, slot.path);
    this.retryTimers.set(slot.path, window.setTimeout(() => {
      this.retryTimers.delete(slot.path);
      void this.save(slot.path);
    }, retryDelay(n)));
  }

  /**
   * Write `path` now. False: the write failed, or the path moved and the follow-up has not finished.
   * A timer-driven follow-up (`eager` false) leaves a debounce that has not elapsed yet; flush does not.
   */
  private save(path: string, eager = false): Promise<boolean> {
    const slot = this.slot(path);
    if (slot.job) {
      return slot.job.then(() => {
        const at = slot.path;
        if (!eager && this.saveTimers.has(at)) return true;
        return this.dirty.has(at) || this.saveTimers.has(at) || this.retryTimers.has(at) ? this.save(at, eager) : true;
      });
    }
    let job!: Promise<boolean>;
    const written = this.write(slot).finally(() => {
      if (slot.job === job) slot.job = undefined;
    });
    job = written.then((ok) => {
      // The file was renamed while this write was in flight: put the same text at the new path.
      // A timer-driven save still waits out the debounce a newer keystroke just armed.
      if (slot.path !== path && this.dirty.has(slot.path)) {
        if (!eager && this.saveTimers.has(slot.path)) return true;
        return this.save(slot.path, eager);
      }
      return ok;
    });
    slot.job = job;
    return job;
  }

  private async write(slot: SaveSlot, merges = 0): Promise<boolean> {
    this.clearTimer(this.saveTimers, slot.path);
    this.clearTimer(this.retryTimers, slot.path);
    const path = slot.path;
    const state = this.states.get(path);
    if (!state) {
      this.dirty.delete(path);
      this.tellSaveNotice(() => this.saveNotices.drop((candidate) => candidate === path));
      return true;
    }
    if (this.blocked(path)) {
      this.dirty.add(path);
      this.scheduleSave(path);
      return false;
    }
    // A replay of the queue still out at this note (one moved here from another path included) goes
    // first. Saved ahead of it, this text would be merged over by it and its older text written back
    // on top (S1208 RY review r32). It waits for nothing of this editor's: its landing only starts
    // the editor's reconciling. Then all is checked again: the path, the editor, whether it is dirty.
    const out = noteReplaying(slot.vault || sourceVault(), path);
    if (out) {
      await out;
      if (slot.path === path && !this.dirty.has(path)) return true;
      return this.write(slot, merges);
    }
    // A direct write accepted after this edit owns the path. Do not put the older text back.
    // Leave it dirty when that write is still queued, so a delete will not skip it.
    // This generation will not be retried. Drop its streak, and do not say it saved:
    // this write did not land the editor text.
    if (slot.gen !== undefined && pathGen(path) > slot.gen) {
      const queued = queuedNote(pageVault() || sourceVault(), path);
      if (!queued) this.dirty.delete(path);
      this.tellSaveNotice(() => this.saveNotices.drop((candidate) => candidate === path));
      return !queued;
    }
    const text = state.doc.toString();
    const genAtWrite = slot.gen;
    const expected = slot.expected;
    // An ordinary save replaces only the text this page last read or wrote (S1208 RA). Another
    // writer's version that reached disk first, before the watcher told this page, is merged in
    // below instead of overwritten. A restore save checks the file's identity instead.
    const base = expected ? undefined : this.disk.get(path);
    if (!expected) this.share(path);
    const source = slot.vault || sourceVault();
    let failed = false;
    let rejection: unknown;
    try {
      const status = await writeVaultNote(path, text, undefined, genAtWrite, source, expected, slot.vault, slot.approved, base);
      if (status !== "sent") {
        this.dirty.add(path);
        this.scheduleSave(path);
        return false;
      }
    } catch (err) {
      const kept = keptOtherVersion(err);
      // Saved. Another writer's version had replaced the note in the instant before the write;
      // the backend kept it, as it was, in a conflicted copy (S1208 RA review r3).
      if (kept !== null) this.tellKept(path, kept);
      else {
        const found = changedSinceRead(err);
        if (found === null && isDiskConflict(err)) {
          slot.expected = undefined;
          slot.vault = undefined;
          slot.approved = undefined;
          slot.expectedGen = undefined;
          slot.expectPending = false;
          if (pathGen(path) === genAtWrite) {
            this.dirty.delete(path);
            this.retryAttempt.delete(path);
            this.clearTimer(this.saveTimers, path);
            this.clearTimer(this.retryTimers, path);
          }
          throw err;
        }
        if (found !== null && merges < 4) {
          try {
            await this.absorb(path, normalizeLineBreaks(found));
            return await this.write(slot, merges + 1);
          } catch (mergeErr) {
            err = mergeErr;
          }
        }
        console.error(`Could not save ${path}`, err);
        failed = true;
        rejection = err;
      }
    }
    const landed = slot.path;
    if (!this.states.has(landed)) {
      this.dirty.delete(landed);
      this.tellSaveNotice(() => this.saveNotices.drop((candidate) => candidate === path || candidate === landed));
      return true;
    }
    if (landed !== path) {
      this.dirty.add(landed);
      return false;
    }
    const latest = this.states.get(landed);
    const moved = !!latest && latest.doc.toString() !== text;
    if (!failed) this.nowOnDisk(landed, text);
    if (failed) {
      this.dirty.add(landed);
      // Arm the next write before reading the rejection. A notice problem must not cancel the retry.
      const report = () => this.tellSaveNotice(() => this.saveNotices.reject(landed, saveFailureReason(rejection)));
      // A newer keystroke is written on the next pass. Backoff waits only when this text itself failed.
      if (moved) {
        if (!this.saveTimers.has(landed)) this.scheduleSave(landed);
        report();
        return false;
      }
      this.scheduleRetry(slot);
      report();
      return false;
    }
    if (moved) {
      this.dirty.add(landed);
      if (!this.saveTimers.has(landed) && !this.retryTimers.has(landed)) this.scheduleSave(landed);
      // These bytes are on disk. Newer typing is still dirty, so do not say "saved" yet.
      this.tellSaveNotice(() => this.saveNotices.confirmed(landed));
      return false;
    }
    slot.expected = undefined;
    slot.vault = undefined;
    slot.approved = undefined;
    slot.expectedGen = undefined;
    slot.expectPending = false;
    this.dirty.delete(landed);
    this.retryAttempt.delete(landed);
    this.keepFolds(landed);
    this.events.saved(landed);
    this.tellSaveNotice(() => this.saveNotices.landed(landed));
    return true;
  }

  /** Dirty note text, for a vault handoff that has to survive reload. */
  snapshot(): { path: string; text: string; gen: number; expected?: DiskVersion; approved?: string[]; base?: string }[] {
    const out: { path: string; text: string; gen: number; expected?: DiskVersion; approved?: string[]; base?: string }[] = [];
    for (const path of this.dirty) {
      const text = this.states.get(path)?.doc.toString();
      if (text === undefined) continue;
      const slot = this.slots.get(path);
      const snap: { path: string; text: string; gen: number; expected?: DiskVersion; approved?: string[]; base?: string } = {
        path,
        text,
        gen: slot?.gen ?? pathGen(path),
      };
      if (slot?.expected) snap.expected = slot.expected;
      if (slot?.approved) snap.approved = slot.approved;
      // The text it may replace, so a replay after a vault switch is guarded like a save.
      const base = this.disk.get(path);
      if (!slot?.expected && base !== undefined) snap.base = base;
      out.push(snap);
    }
    return out;
  }

  /** Paths with a waiting edit, a timer, or a write still in flight. */
  private pending(which: (path: string) => boolean): Set<string> {
    const paths = new Set<string>();
    for (const path of this.dirty) if (which(path)) paths.add(path);
    for (const path of this.saveTimers.keys()) if (which(path)) paths.add(path);
    for (const path of this.retryTimers.keys()) if (which(path)) paths.add(path);
    for (const [path, slot] of this.slots) if (slot.job && which(path)) paths.add(path);
    return paths;
  }

  /**
   * Save now whatever is waiting, for the notes `which` picks (all by default).
   * A keystroke that lands while the write is in flight is written too.
   * Resolves false when a write failed and that note is still dirty.
   */
  async flush(which: (path: string) => boolean = () => true): Promise<boolean> {
    // A failed write is tried once per flush, then left on its backoff. A newer keystroke is written in the next pass.
    const backedOff = new Set<string>();
    for (let pass = 0; pass < 8; pass++) {
      const paths = [...this.pending(which)].filter((path) => !backedOff.has(path));
      if (!paths.length) return ![...this.retryTimers.keys()].some(which);
      await Promise.all(paths.map((path) => this.save(path, true)));
      for (const path of this.retryTimers.keys()) if (which(path)) backedOff.add(path);
    }
    return !this.pending(which).size;
  }
}
