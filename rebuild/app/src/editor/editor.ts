// Builds the EditorState for a note. Each open note keeps its own state (and
// undo history); panes swap states with view.setState, which is instant.

import { acceptCompletion, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, insertNewlineAndIndent } from "@codemirror/commands";
import { getSearchQuery, openSearchPanel, search, searchKeymap, searchPanelOpen, SearchQuery, setSearchQuery } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, type Extension, type SelectionRange, type StateCommand, type Text, type Transaction } from "@codemirror/state";
import { EditorView, type KeyBinding, keymap, layer, RectangleMarker, runScopeHandlers, ViewPlugin } from "@codemirror/view";
import { h } from "../shell/dom";
import { icon } from "../shell/icons";
import { blocks } from "./blocks";
import { clipboard } from "./clipboard";
import { codeHighlight } from "./codeHighlight";
import { configExtensions, keepingOddSpaces } from "./config";
import { type Counts, countsField } from "./counts";
import { type PdfGate, pdfStartGate } from "./embeds";
import { clearFindMarks, finding, markFinds, scrollToFind } from "./findMarks";
import { indentList, markdownHome, wrappedMarks } from "./format";
import { frontmatterField } from "./frontmatter";
import { type EditorHost, editorHost } from "./host";
import { lineBoundaryKeys } from "./lineBoundary";
import { livePreview } from "./livePreview";
import { propertiesBlock } from "./properties";
import { readingMode } from "./render";
import { readingPaging } from "./readingPage";
import { sourceMode } from "./sourceMode";
import { markdownSyntax } from "./syntax";
import { tableKeys, tableUpdates } from "./tables";
import { mathHelpers } from "./mathHelp";
import { wikilinkCompletion } from "./wikilinkComplete";

const baseTheme = EditorView.theme({
  "&": { color: "var(--text-normal)", backgroundColor: "transparent", fontSize: "var(--font-text-size)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-text)", lineHeight: "var(--line-height)", overflow: "visible" },
  ".cm-content": { padding: "0 0 50vh", caretColor: "var(--text-normal)" },
  ".cm-line": { padding: "0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text-normal)", borderLeftWidth: "1.5px" },
  // CodeMirror blinks this layer forever while focused, even with nothing in
  // it (the browser draws a plain caret). WebKitGTK's GPU path then redraws the
  // window every frame while the app sits idle.
  "&.cm-focused > .cm-scroller > .cm-cursorLayer:empty": { animation: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--text-selection) !important",
  },
});

// The browser draws the selection and the caret, as in Obsidian, so a
// selection hugs the text (no full-width bars on blank or wrapped lines, no
// tint over list bullets). Drawn here is only what the browser can't show:
// the other ranges of a multiple selection, and a cursor at the head of
// every range but a plain caret.
const drawn = (cls: string, above: boolean, mark: (view: EditorView, r: SelectionRange, main: boolean) => readonly RectangleMarker[]) =>
  layer({
    above,
    class: cls,
    update: (u) => u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged,
    markers: (view) => view.state.selection.ranges.flatMap((r) => mark(view, r, r === view.state.selection.main)),
  });
const drawnSelection = [
  drawn("cm-selectionLayer", false, (view, r, main) => (main ? [] : RectangleMarker.forRange(view, "cm-selectionBackground", r))),
  drawn("cm-cursorLayer", true, (view, r, main) => (main && r.empty ? [] : RectangleMarker.forRange(view, "cm-cursor", EditorSelection.cursor(r.head, r.head > r.anchor ? -1 : 1)))),
];

/**
 * How a tab shows its note, like Obsidian's: Live Preview (the default),
 * Source mode (raw markdown) or Reading view (everything rendered, read-only).
 */
export type ViewMode = "live" | "source" | "reading";

export const viewModeCompartment = new Compartment();
/** Holds a main state's undo history, so it can be dropped and started fresh. */
export const historyCompartment = new Compartment();

export const VIEW_MODES: Record<ViewMode, Extension> = {
  live: [livePreview, blocks, propertiesBlock, tableKeys, lineBoundaryKeys],
  source: [EditorView.editorAttributes.of({ class: "is-source-mode" }), sourceMode],
  reading: [
    livePreview,
    blocks,
    propertiesBlock,
    readingMode.of(true),
    readingPaging,
    tableUpdates,
    EditorView.editable.of(false),
    EditorView.contentAttributes.of({ tabindex: "0" }),
    EditorState.readOnly.of(true),
    EditorView.editorAttributes.of({ class: "is-reading-mode" }),
  ],
};

/** The mode a note's state is configured for. */
export function viewModeOf(state: EditorState): ViewMode {
  const ext = viewModeCompartment.get(state);
  return (Object.keys(VIEW_MODES) as ViewMode[]).find((m) => VIEW_MODES[m] === ext) ?? "live";
}

// Right-click: put the caret where the click was (unless it was inside the
// selection), then let the app show its menu. From the keyboard (the Menu
// key, Shift+F10) the menu opens at the caret instead, highlight on its
// first item.
const contextMenu = EditorView.domEventHandlers({
  contextmenu(event, view) {
    const host = view.state.facet(editorHost);
    if (!host?.contextMenu) return false;
    event.preventDefault();
    const keyboard = event.button !== 2;
    if (keyboard) {
      const head = view.state.selection.main.head;
      const at = view.coordsAtPos(head);
      host.contextMenu(view, { x: at?.left ?? event.clientX, y: at?.bottom ?? event.clientY }, head, true);
      return true;
    }
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos !== null && !view.state.selection.ranges.some((r) => r.from <= pos && r.to >= pos)) {
      view.dispatch({ selection: { anchor: pos } });
    }
    host.contextMenu(view, { x: event.clientX, y: event.clientY }, pos ?? view.state.selection.main.head, false);
    return true;
  },
});

/** Use the search query's own cursor so case, regex and word options agree with navigation. */
export function searchMatches(state: EditorState) {
  const query = getSearchQuery(state);
  const matches: { from: number; to: number }[] = [];
  if (query.valid) {
    const cursor = query.getCursor(state);
    for (let next = cursor.next(); !next.done; next = cursor.next()) matches.push(next.value);
  }
  return matches;
}

export function searchMatchIndex(matches: ReturnType<typeof searchMatches>, { from, to }: { from: number; to: number }) {
  return matches.findIndex((m) => (m.from === from && m.to === to) || (from === to && m.from <= from && from < m.to));
}

export function searchMatchAtOrAfter(matches: ReturnType<typeof searchMatches>, from: number) {
  return matches.find((m) => m.from >= from) ?? matches[0];
}

/** The lines a query was made from, when it is a selection of several: the find field has one line, and shows each break as `\n`. */
const pickedLines = new WeakMap<SearchQuery, string>();

/**
 * Text is searched for and put in as typed: CodeMirror reads `\n`, `\t` and `\\` as escapes also without the regular
 * expression option, so `\theta` was never found and replacing with `\nabla` broke the line (S1208 TI). Its panel makes
 * a query of its own at each key, so the literal one is set right after it. A selection of several lines is searched for
 * as it is, for as long as the find field is left as it was filled in; what replaces it is still as typed (review r1).
 */
export const literalSearch = EditorState.transactionExtender.of((tr) => {
  const query = tr.effects.findLast((e) => e.is(setSearchQuery))?.value as SearchQuery | undefined;
  if (!query || query.regexp || (query.literal && !query.search.includes("\n"))) return null;
  const { replace, caseSensitive, wholeWord, test } = query;
  const search = query.search.replace(/\n/g, "\\n"); // opened again on a selection, it has the breaks themselves
  const before = getSearchQuery(tr.startState), { from, to } = tr.startState.selection.main;
  const selected = to - from <= 100 ? tr.startState.sliceDoc(from, to) : "";
  const lines = query.literal ? query.search
    : before.search === search && pickedLines.has(before) ? pickedLines.get(before)!
    : selected.includes("\n") && selected.replace(/\n/g, "\\n") === search ? selected : null;
  const next = new SearchQuery({ search, replace, caseSensitive, wholeWord, test, literal: true });
  if (lines !== null) {
    // What its cursor looks for. CodeMirror fills it from `search`, which has to be what the field shows. `unquoted` is
    // internal to @codemirror/search (6.7.2): when that is updated, "replacing a selection of several lines" in
    // search.test.ts and the two-line replace in scripts/test-s1208-ti.mjs tell whether it still works this way.
    (next as unknown as { unquoted: string }).unquoted = lines;
    pickedLines.set(next, lines);
  }
  return { effects: setSearchQuery.of(next) };
});

/** Ctrl+F. From a button or toggle of the open panel it only goes back to the field: CodeMirror would replace the query with the match it selected. */
export function openFind(view: EditorView): boolean {
  if (!finding(view)) return openSearchPanel(view);
  view.dom.querySelector<HTMLInputElement>(".cm-search [name=search]")?.select();
  return true;
}

/** Rearrange the stock panel once, preserving its fields, handlers and keyboard scope. */
function styleSearchPanel(view: EditorView, panel: HTMLElement, field: HTMLInputElement) {
  const focused = document.activeElement === field;
  const selection = [field.selectionStart, field.selectionEnd] as const;
  const button = (name: string, label: string, glyph: Parameters<typeof icon>[0]) => {
    const el = panel.querySelector<HTMLButtonElement>(`button[name=${name}]`)!;
    el.className = "clickable-icon";
    el.setAttribute("aria-label", label);
    el.removeAttribute("title");
    el.replaceChildren(icon(glyph));
    return el;
  };
  const count = h("span", { class: "cm-search-count", "aria-live": "polite" });
  const options = [...panel.querySelectorAll("label")].map((label, i) => {
    const input = label.querySelector("input")!;
    const title = ["Match case", "Regular expression", "Whole word"][i];
    input.setAttribute("aria-label", title);
    label.className = "cm-search-option clickable-icon";
    label.setAttribute("aria-label", title);
    label.removeAttribute("title");
    label.replaceChildren(input, icon((["case-sensitive", "regex", "whole-word"] as const)[i]));
    return label;
  });
  const replace = panel.querySelector<HTMLInputElement>("[name=replace]");
  const toggle = h("button", { type: "button", class: "clickable-icon", "aria-label": "Replace", "aria-expanded": "false", onclick: () => {
    toggle.setAttribute("aria-expanded", String(panel.classList.toggle("is-replacing")));
  } }, icon("chevron-right"));
  toggle.setAttribute("name", "toggle-replace");
  const row = h("div", { class: "cm-search-row" }, replace && toggle,
    h("div", { class: "cm-search-input" }, field, count),
    button("prev", "Previous match", "arrow-up"), button("next", "Next match", "arrow-down"), ...options, button("close", "Close find", "x"));
  // The replace field gets the find field's box; its buttons read "Replace" and "Replace all".
  const textButton = (name: string, label: string) => {
    const el = panel.querySelector<HTMLButtonElement>(`button[name=${name}]`)!;
    el.className = "cm-search-text-button";
    el.textContent = label;
    return el;
  };
  const replacement = replace && h("div", { class: "cm-search-replace cm-search-row" }, h("div", { class: "cm-search-input" }, replace),
    textButton("replace", "Replace"), textButton("replaceAll", "Replace all"));
  panel.replaceChildren(row, ...(replacement ? [replacement] : []));
  if (focused) { field.focus(); field.setSelectionRange(...selection); }
  // CodeMirror reads a field on key-up and when it is left. Pasted by mouse or put in by an input method it has
  // had no key, and a click on a button below no longer leaves it: read it on every input.
  // After Replace or Replace all, undo and redo are the note's until a field is typed in: the last thing done was there.
  let replaced = false;
  panel.addEventListener("click", (e) => (replaced ||= !!(e.target as Element).closest("button[name^=replace]")));
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target === replace) replaced = true;
    if (!replaced || !(e.ctrlKey || e.metaKey) || !/^[zy]$/i.test(e.key) || !runScopeHandlers(view, e, "editor")) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  panel.addEventListener("input", (e) => {
    replaced = false;
    const t = e.target as HTMLInputElement;
    if (t.type !== "checkbox") t.dispatchEvent(new Event("change"));
  });
  // A click on a button or toggle leaves the keyboard in the field, so Enter goes on finding.
  panel.addEventListener("mousedown", (e) => {
    if (!(e.target as Element).closest("button, label")) return;
    e.preventDefault();
    const at = document.activeElement;
    const back = panel.contains(at) ? (at as HTMLElement) : field;
    panel.addEventListener("click", () => back.focus(), { once: true });
  });
}

const searchCounter = ViewPlugin.define((view) => {
  let doc: Text | null = null;
  let query: ReturnType<typeof getSearchQuery> | null = null;
  let matches: ReturnType<typeof searchMatches> = [];
  return { update(u) {
    if (!searchPanelOpen(u.state)) return clearFindMarks(view);
    const next = getSearchQuery(u.state);
    const changed = !query?.eq(next);
    if (doc !== u.state.doc || changed) {
      doc = u.state.doc;
      query = next;
      matches = searchMatches(u.state);
    }
    // Panels mount after plugins update. Keep CodeMirror's panel and its keyboard handling.
    queueMicrotask(() => {
      if (view.state !== u.state) return;
      const field = view.dom.querySelector<HTMLInputElement>(".cm-search [name=search]");
      if (!field) return;
      const selection = view.state.selection.main;
      if (changed && matches.length) {
        const match = searchMatchAtOrAfter(matches, selection.from);
        if (selection.from !== match.from || selection.to !== match.to) {
          view.dispatch({ selection: { anchor: match.from, head: match.to }, scrollIntoView: true });
          return;
        }
      }
      const panel = field.closest<HTMLElement>(".cm-search")!;
      if (!panel.querySelector(".cm-search-input")) styleSearchPanel(view, panel, field);
      const count = panel.querySelector(".cm-search-count")!;
      const at = searchMatchIndex(matches, selection);
      count.textContent = `${at + 1} / ${matches.length}`;
      markFinds(view, matches, at);
    });
  }, destroy: () => clearFindMarks(view) };
});

interface NoteStateOptions {
  doc: string | Text;
  host: EditorHost;
  /** Extra extensions from the workspace, e.g. a mirror's undo keys. */
  extensions?: Extension;
  /**
   * A note's main state keeps its undo history. A mirror (the same note in
   * a second pane) has none: its undo acts on the main state.
   */
  history?: boolean;
  selection?: EditorSelection;
  /** The word and character counts, when already known (a mirror copies its main state's). */
  counts?: Counts;
  /** The note's PDF gate: what waits for "Show PDF", and what was shown (a mirror copies its main state's, see `pdfGate`). */
  gate?: PdfGate;
}

/**
 * CodeMirror's defaults, minus the chords Obsidian leaves alone: Alt+Up/Down does not move a line, and Ctrl+Enter does nothing off a link.
 * Its Enter keeps a nonbreaking space next to the caret (S1208 SE r4): it would delete it with the blanks there.
 */
const quiet = new Set(["Alt-ArrowUp", "Alt-ArrowDown", "Mod-Enter"]);
const enter = keepingOddSpaces((target) => newlineAsIndented(target));

/**
 * CodeMirror's Enter writes the line's indent again in the unit set for Tab. With tabs (the default) that put a tab
 * under a line of code indented with four spaces, which Python refuses to read. Under a line indented with spaces
 * the new one is too, whatever Tab writes (S1208 TG).
 */
export const newlineAsIndented: StateCommand = ({ state, dispatch }) => {
  const spaced = (at: number) => /^ +(?=[^ \t]|$)/.test(state.doc.lineAt(at).text);
  if (!state.selection.ranges.some((range) => spaced(range.from))) return insertNewlineAndIndent({ state, dispatch });
  if (state.readOnly) return false;
  const edits = state.changeByRange((range) => {
    const made: Transaction[] = [];
    insertNewlineAndIndent({ state: state.update({ selection: EditorSelection.single(range.anchor, range.head) }).state, dispatch: (tr) => void made.push(tr) });
    const change = { from: range.from, to: range.to, insert: "" };
    made[0].changes.iterChanges((from, to, _fromB, _toB, text) => Object.assign(change, { from, to, insert: text.toString() }));
    const written = (text: string) => (spaced(range.from) ? text.replace(/\t/g, " ".repeat(state.tabSize)) : text);
    const caret = change.from + written(change.insert.slice(0, made[0].newSelection.main.head - change.from)).length;
    return { changes: { ...change, insert: written(change.insert) }, range: EditorSelection.cursor(caret) };
  });
  dispatch(state.update(edits, { scrollIntoView: true, userEvent: "input" }));
  return true;
};
export const noteKeymap: readonly KeyBinding[] = [
  { key: "Mod-Enter", run: () => true },
  { key: "Alt-ArrowUp", run: () => true },
  { key: "Alt-ArrowDown", run: () => true },
  ...defaultKeymap.filter((binding) => !quiet.has(binding.key ?? "")).map((b) => (b.run === insertNewlineAndIndent ? { ...b, run: enter, shift: enter } : b)),
];

export function createNoteState({ doc, host, extensions = [], history: withHistory = true, selection, counts, gate }: NoteStateOptions): EditorState {
  return EditorState.create({
    doc,
    selection,
    extensions: [
      editorHost.of(host),
      historyCompartment.of(withHistory ? history() : []),
      drawnSelection,
      EditorView.lineWrapping,
      EditorState.allowMultipleSelections.of(true),
      markdownSyntax,
      codeHighlight,
      frontmatterField,
      wrappedMarks,
      pdfStartGate(gate),
      // Settings → Editor: line numbers, folding, spellcheck, pairing, lists, indentation.
      configExtensions(),
      viewModeCompartment.of(VIEW_MODES.live),
      contextMenu,
      clipboard,
      search({ top: true }),
      literalSearch,
      EditorView.scrollHandler.of(scrollToFind),
      searchCounter,
      wikilinkCompletion,
      mathHelpers,
      counts ? countsField.init(() => counts) : countsField,
      keymap.of([
        ...completionKeymap,
        { key: "Tab", run: acceptCompletion },
        { key: "Home", run: markdownHome(), shift: markdownHome(true) },
        ...noteKeymap,
        ...historyKeymap,
        ...searchKeymap.map((b) => (b.run === openSearchPanel ? { ...b, run: openFind } : b)),
        { key: "Tab", run: indentList(), shift: indentList(true) },
      ]),
      baseTheme,
      extensions,
    ],
  });
}
