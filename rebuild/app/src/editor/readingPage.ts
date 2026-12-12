// Page Down / Page Up in Reading view page the note by a screen, as Obsidian's reading view does.
// The note scrolls in the view around the editor (the inline title scrolls with it), so
// CodeMirror's page motion, which moves the caret by the window's height and then scrolls only
// enough to show it, moved Reading view an unpredictable amount (+377px, then +753px, then
// -117px for Page Up on a 722px view), and nothing at all without a focused caret.
import { Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** How far a page moves: the view's height less a little overlap, as WebKit and Chromium page. */
export const pageStep = (height: number) => Math.max(height * 0.875, height - 40);

/** How long a page glides. WebKitGTK's own smooth `scrollTo` stalled after one frame in the app. */
const GLIDE_MS = 120;
/** A glide still running: a key held down repeats faster, and each press pages on from its target. */
const gliding = new WeakMap<HTMLElement, { to: number; frame: number }>();

function glide(scroller: HTMLElement, to: number) {
  const running = gliding.get(scroller);
  if (running) cancelAnimationFrame(running.frame);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    gliding.delete(scroller);
    scroller.scrollTop = to;
    return;
  }
  const from = scroller.scrollTop, start = performance.now();
  const state = { to, frame: 0 };
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / GLIDE_MS);
    scroller.scrollTop = from + (to - from) * (1 - (1 - t) ** 3);
    if (t < 1) state.frame = requestAnimationFrame(step);
    else gliding.delete(scroller);
  };
  state.frame = requestAnimationFrame(step);
  gliding.set(scroller, state);
}

function scrollerOf(view: EditorView): HTMLElement | null {
  for (let el: HTMLElement | null = view.scrollDOM; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

export const readingPaging = Prec.highest(
  EditorView.domEventHandlers({
    keydown(event, view) {
      if ((event.key !== "PageDown" && event.key !== "PageUp") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
      const scroller = scrollerOf(view);
      if (!scroller) return false;
      event.preventDefault();
      const from = gliding.get(scroller)?.to ?? scroller.scrollTop;
      const max = scroller.scrollHeight - scroller.clientHeight;
      glide(scroller, Math.round(Math.min(max, Math.max(0, from + (event.key === "PageDown" ? 1 : -1) * pageStep(scroller.clientHeight)))));
      return true;
    },
  }),
);
