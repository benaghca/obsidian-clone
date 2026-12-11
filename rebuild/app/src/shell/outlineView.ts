// Outline view for the right sidebar: the open note's headings as an
// indented tree. Click one to glide to it. The heading at the top of the
// editor stays highlighted whether or not Auto-scroll is on. Auto-scroll
// only scrolls the list to keep that heading in view, and it starts off.
// A heading with children folds them; Collapse all folds every such heading.
// The filter hides rows whose text does not contain it.
//
// The tree is not rebuilt on a keystroke. Edits only (re)start a 300ms idle
// timer; then the headings are read from the syntax tree, which CodeMirror
// re-parses incrementally, so only the edited stretch is parsed again. A long
// note whose tree does not reach the end yet (CodeMirror parses ahead of the
// viewport only so far) is parsed to the end in small idle slices first.

import { ensureSyntaxTree } from "@codemirror/language";
import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { frontmatterField } from "../editor/frontmatter";
import { type Heading, headingsFromTree, outlineDepths } from "../editor/outline";
import type { Workspace } from "../workspace";
import { h, iconButton } from "./dom";
import { autoScrollGlyph, icon } from "./icons";
import { scrollbarHit } from "./scrollbar";
import { afterPaint, type SideView } from "./sideView";

const IDLE_MS = 300;
const SLICE_MS = 4;

export function createOutlineView(ws: Workspace): SideView {
  const query = h("input", { class: "outline-filter", type: "search", placeholder: "Filter...", "aria-label": "Filter outline" });
  query.hidden = true;
  let followOn = false;
  const filterBtn = iconButton(icon("search", 16), "Show search filter", () => {
    const on = query.hidden !== false;
    filterBtn.classList.toggle("is-active", on);
    query.hidden = !on;
    if (!on) {
      query.value = "";
      paint();
    } else query.focus();
  });
  const followBtn = iconButton(autoScrollGlyph(), "Auto-scroll to current section", () => {
    followOn = !followOn;
    followBtn.classList.toggle("is-active", followOn);
    if (followOn) follow();
  });
  const toggle = iconButton(icon("chevrons-down-up", 16), "Collapse all", () => foldAll());
  const list = h("div", { class: "outline-list" });
  const empty = h("div", { class: "pane-empty" });
  const el = h(
    "div",
    { class: "outline-view" },
    h("div", { class: "nav-header" }, h("div", { class: "nav-buttons-container outline-toolbar" }, filterBtn, followBtn, toggle), query),
    list,
    empty,
  );

  let active = false;
  let headings: Heading[] = [];
  let emptyText = "No headings in this note.";
  let shownDoc: Text | null = null;
  let lastEdit = 0;
  let timer = 0;
  /** Indexes of headings whose children are folded. */
  const collapsed = new Set<number>();
  let scroller: HTMLElement | null = null;

  function schedule(ms: number) {
    clearTimeout(timer);
    timer = window.setTimeout(update, ms);
  }

  function update() {
    if (!active) return;
    const path = ws.active.path;
    const state = ws.view.state;
    if (!path) return show([], "No file is open.");
    if (state.doc === shownDoc) return follow();
    const sinceEdit = performance.now() - lastEdit;
    if (sinceEdit < IDLE_MS) return schedule(IDLE_MS - sinceEdit);
    // null until the parse reaches the end; each call parses a few more ms.
    const tree = ensureSyntaxTree(state, state.doc.length, SLICE_MS);
    if (!tree) return schedule(0);
    shownDoc = state.doc;
    // The closing --- of a frontmatter is a setext underline to the parser. It is not a heading.
    const body = state.field(frontmatterField, false)?.end ?? 0;
    show(headingsFromTree(tree, state.doc).filter((hd) => hd.from >= body), "No headings in this note.");
  }

  const hasChildren = (i: number) => {
    const level = headings[i]?.level ?? 0;
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].level <= level) return false;
      return true;
    }
    return false;
  };

  // Rows are rebuilt only when the list of headings changes; edits that just
  // move headings around update the positions behind them.
  function show(next: Heading[], nextEmpty: string) {
    const same = next.length === headings.length && next.every((hd, i) => hd.level === headings[i].level && hd.text === headings[i].text);
    headings = next;
    emptyText = nextEmpty;
    if (same) return follow();
    collapsed.clear();
    paint();
  }

  function paint() {
    const depths = outlineDepths(headings);
    const words = query.value.trim().toLowerCase();
    const hidden = new Set<number>();
    if (!words) {
      for (const i of collapsed) {
        const level = headings[i]?.level;
        if (level === undefined) continue;
        for (let j = i + 1; j < headings.length && headings[j].level > level; j++) hidden.add(j);
      }
    }
    const rows: HTMLElement[] = [];
    for (let i = 0; i < headings.length; i++) {
      if (hidden.has(i) || (words && !headings[i].text.toLowerCase().includes(words))) continue;
      const kids = !words && hasChildren(i);
      const row = h(
        "div",
        { class: "tree-item-self outline-item", "data-level": String(headings[i].level), "data-index": String(i), onclick: () => jump(i) },
        kids ? chevron(i) : null,
        h("span", { class: "tree-item-inner" }, headings[i].text),
      );
      row.style.setProperty("--depth", String(depths[i]));
      rows.push(row);
    }
    list.replaceChildren(...rows);
    const none = rows.length === 0;
    empty.textContent = words && headings.length ? "No matches." : emptyText;
    empty.hidden = !none;
    follow();
  }

  function chevron(i: number) {
    return h(
      "div",
      {
        class: `tree-item-icon collapse-icon${collapsed.has(i) ? " is-collapsed" : ""}`,
        onclick: (e: MouseEvent) => {
          e.stopPropagation();
          if (collapsed.has(i)) collapsed.delete(i);
          else collapsed.add(i);
          paint();
        },
      },
      icon("chevron-down", 14),
    );
  }

  function foldAll() {
    const parents = headings.map((_, i) => i).filter(hasChildren);
    const all = parents.length > 0 && parents.every((i) => collapsed.has(i));
    collapsed.clear();
    if (!all) for (const i of parents) collapsed.add(i);
    toggle.setAttribute("aria-label", all ? "Collapse all" : "Expand all");
    toggle.replaceChildren(icon(all ? "chevrons-down-up" : "chevrons-up-down", 16));
    paint();
  }

  function jump(i: number) {
    const hd = headings[i];
    if (!hd) return;
    ws.jumpTo({ anchor: Math.min(hd.from, ws.view.state.doc.length) }, "start");
  }

  /**
   * The last heading jumped to (outline click or heading link) while the outline is shown, as long as that jump
   * stands: its editor and the heading's position. It ends when the caret leaves the heading (any selection
   * change), when the user scrolls the note themselves (wheel, touch, a scroll key outside the editor and fields,
   * all three also at the scroll limit; a scrollbar drag or click), when the pane shows another note, and when
   * the outline is hidden. A scroll the user did not make (CodeMirror keeping its place as line heights settle)
   * does not end it, and nor does a key the editor or a field takes without moving the caret, or a press on the
   * note's side padding.
   */
  let jumped: { view: EditorView; pos: number } | null = null;

  function endJump() {
    if (!jumped) return;
    jumped = null;
    if (active) requestAnimationFrame(follow);
  }

  /**
   * The last heading at or above the line at the top of the note. Highlight always; scroll only while auto-scroll is on.
   * A heading in the last screenful cannot reach the top: after a jump to one, while the view cannot scroll any
   * further (or the note has no scroll range at all), that heading is marked instead, when it is on screen.
   */
  function follow() {
    if (!active || !headings.length) return;
    const view = ws.view;
    // The note scrolls in .view-content. .cm-scroller is overflow: visible, so its scrollTop stays 0.
    const scroller = view.dom.closest<HTMLElement>(".view-content") ?? view.scrollDOM;
    const box = scroller.getBoundingClientRect();
    const docTop = view.documentTop - box.top;
    const pos = docTop >= 0 ? 0 : view.lineBlockAtHeight(-docTop).from;
    let current = 0;
    for (let n = 0; n < headings.length; n++) if (headings[n].from <= pos) current = n;
    if (jumped && (jumped.view !== view || view.state.selection.main.head !== jumped.pos)) jumped = null;
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    if (jumped && atEnd) {
      const at = headings.findIndex((hd) => hd.from === jumped!.pos);
      const top = at > current ? view.lineBlockAt(headings[at].from).top + view.documentTop : NaN;
      if (top >= box.top - 1 && top < box.bottom) current = at;
    }
    let marked: HTMLElement | null = null;
    for (const row of list.querySelectorAll<HTMLElement>(".outline-item")) {
      const on = Number(row.dataset.index) === current;
      row.classList.toggle("is-active", on);
      if (on) marked = row;
    }
    if (!followOn || !marked) return;
    const shown = list.getBoundingClientRect();
    const r = marked.getBoundingClientRect();
    if (r.top < shown.top) list.scrollTop -= shown.top - r.top;
    else if (r.bottom > shown.bottom) list.scrollTop += r.bottom - shown.bottom;
  }

  function watchScroll() {
    const next = active ? ws.view.dom.closest<HTMLElement>(".view-content") ?? ws.view.scrollDOM : null;
    if (next === scroller) return;
    scroller?.removeEventListener("scroll", follow);
    scroller?.removeEventListener("wheel", endJump);
    scroller?.removeEventListener("touchmove", endJump);
    scroller?.removeEventListener("keydown", onKey);
    scroller?.removeEventListener("pointerdown", onPress);
    scroller = next;
    scroller?.addEventListener("scroll", follow, { passive: true });
    // The user's own scroll gestures end a jump, even at the scroll limit where the offset does not change.
    scroller?.addEventListener("wheel", endJump, { passive: true });
    scroller?.addEventListener("touchmove", endJump, { passive: true });
    scroller?.addEventListener("keydown", onKey);
    scroller?.addEventListener("pointerdown", onPress);
  }

  /** A press on the scroller's scrollbar (a drag or a click on its track) ends a jump; one on its side padding does not. */
  function onPress(e: PointerEvent) {
    if (scroller && e.target === scroller && scrollbarHit(scroller, e)) endJump();
  }

  /** Keys whose default action scrolls the page when the focus is not in a field: what a reader uses to scroll. */
  const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
  /** Fields that take these keys for typing, a caret move, a value or a selection of their own (not the
   *  input types that are only pressed). */
  const FIELDS = "textarea, select, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=image], [type=color], [type=file])";
  /** Controls that Space presses instead of scrolling. */
  const PRESSED_BY_SPACE =
    "button, summary, input, [role=button], [role=checkbox], [role=switch], [role=menuitem], [role=tab], [role=option]";

  /**
   * A key in the note ends the jump when it is a keyboard scroll, judged by what the key means where it was
   * pressed, not by whether something moved afterwards (a layout correction can move the view at any time, and
   * a smooth scroll can start late). The key's target is the focused element, and that decides:
   * - an editing host (the editor in Live Preview or Source, the inline title) or a field such as find: the key
   *   is the field's. CodeMirror keeps the caret in view, so a key that scrolls there moves the caret, and the
   *   caret rule decides; a key that moves nothing (Home at the heading's start, typing in find) keeps the jump.
   *   `isContentEditable` is the element's own state, so a widget CodeMirror draws inside its editable content
   *   (`contenteditable=false`) is not counted as the editor;
   * - CodeMirror's content when it is only read (Reading view), the surface itself: a plain scroll key ends the
   *   jump at once, also at the scroll limit where nothing moves (CodeMirror or the browser does the scrolling,
   *   so its own `preventDefault` says nothing here);
   * - anything else is a control: a widget's button or heading inside the note's content (Reading view's Copy,
   *   the Properties heading), a link. A plain scroll key whose default action is still to come scrolls the
   *   note, so it ends the jump, however late that scroll lands; not when a handler took the key
   *   (`defaultPrevented`, as the Properties heading does with Space to fold) or Space presses the control.
   * Keys with Ctrl, Alt or Meta, Shift other than Shift+Space, and a modifier pressed alone never end it here.
   * The left and right arrows are left out: a sideways scroll does not change which heading is on screen.
   */
  function onKey(e: KeyboardEvent) {
    if (!jumped || e.isComposing) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey && (!e.shiftKey || e.key === " ");
    if (!plain || !SCROLL_KEYS.has(e.key)) return;
    const target = e.target as HTMLElement;
    if (target.isContentEditable || target.matches(FIELDS)) return;
    if (target.matches(".cm-content")) return endJump();
    if (e.defaultPrevented || (e.key === " " && target.closest(PRESSED_BY_SPACE))) return;
    endJump();
  }

  query.addEventListener("input", paint);
  // After the jump's scroll (CodeMirror measures and scrolls in the frame the dispatch asked for).
  ws.onHeadingJump((view, pos) => {
    if (!active) return;
    jumped = { view, pos };
    requestAnimationFrame(follow);
  });
  ws.onSelection((view) => {
    if (jumped && view === jumped.view && view.state.selection.main.head !== jumped.pos) endJump();
  });
  ws.on((change) => {
    if (change === "show" || change === "pane") jumped = null;
    if (!active) return;
    watchScroll();
    if (change === "doc") {
      lastEdit = performance.now();
      schedule(IDLE_MS);
    } else if (change === "show") {
      clearTimeout(timer);
      shownDoc = null;
      afterPaint(update);
    } else if (change === "mode") follow();
  });

  return {
    el,
    setActive(next) {
      if (next === active) return;
      active = next;
      // Hidden, the outline stops noticing scrolls: a jump made before does not survive it.
      if (!active) jumped = null;
      watchScroll();
      if (active) {
        shownDoc = null;
        afterPaint(update);
      } else clearTimeout(timer);
    },
  };
}
