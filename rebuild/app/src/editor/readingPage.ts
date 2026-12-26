// Page Down / Page Up in Reading view page the note by a screen, as Obsidian's reading view does,
// and Ctrl+Home and Ctrl+End go to its ends.
// The note scrolls in the view around the editor (the inline title scrolls with it), so
// CodeMirror's page motion, which moves the caret by the window's height and then scrolls only
// enough to show it, moved Reading view an unpredictable amount (+377px, then +753px, then
// -117px for Page Up on a 722px view), and nothing at all without a focused caret.
import { Prec } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";

/** How far a page moves: the view's height less a little overlap, as WebKit and Chromium page. */
export const pageStep = (height: number) => Math.max(height * 0.875, height - 40);

/** How long a page glides. WebKitGTK's own smooth `scrollTo` stalled after one frame in the app. */
const GLIDE_MS = 120;
/** Input that scrolls the note itself, and so takes over from a glide. */
const INTERRUPTS = ["wheel", "pointerdown", "touchstart"] as const;

function scrollerOf(view: EditorView): HTMLElement | null {
  for (let el: HTMLElement | null = view.scrollDOM; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

/**
 * The note's glide belongs to its Reading view: a new note in the pane (the editor's state is
 * replaced), leaving Reading view and closing the pane destroy this plugin and stop it, so it
 * never scrolls another note. A wheel, touch or press on the scroller (its scrollbar) stops it
 * too. CodeMirror's own small corrections while it measures lines do not: the glide overrides them.
 */
class Paging {
  private glide: { scroller: HTMLElement; to: number; frame: number } | null = null;
  private readonly interrupt = () => this.stop();

  page(down: boolean): boolean {
    const scroller = scrollerOf(this.view);
    if (!scroller) return false;
    // A key held down repeats faster than a glide ends: each press pages on from the last target.
    const from = this.glide?.scroller === scroller ? this.glide.to : scroller.scrollTop;
    const max = scroller.scrollHeight - scroller.clientHeight;
    const to = Math.round(Math.min(max, Math.max(0, from + (down ? 1 : -1) * pageStep(scroller.clientHeight))));
    this.stop();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      scroller.scrollTop = to;
      return true;
    }
    const start = performance.now(), top = scroller.scrollTop;
    const glide = { scroller, to, frame: 0 };
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / GLIDE_MS);
      scroller.scrollTop = top + (to - top) * (1 - (1 - t) ** 3);
      if (t < 1) glide.frame = requestAnimationFrame(step);
      else this.stop();
    };
    glide.frame = requestAnimationFrame(step);
    this.glide = glide;
    for (const type of INTERRUPTS) scroller.addEventListener(type, this.interrupt, { passive: true });
    return true;
  }

  stop() {
    if (!this.glide) return;
    cancelAnimationFrame(this.glide.frame);
    for (const type of INTERRUPTS) this.glide.scroller.removeEventListener(type, this.interrupt);
    this.glide = null;
  }

  constructor(readonly view: EditorView) {}

  destroy() {
    this.stop();
  }
}

export const readingPaging = Prec.highest(
  ViewPlugin.fromClass(Paging, {
    eventHandlers: {
      keydown(event) {
        // The very top, title and all, and the very end, footnotes too: moving the caret to the text's ends left them out of view.
        if ((event.key === "Home" || event.key === "End") && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
          this.stop();
          const scroller = scrollerOf(this.view);
          if (scroller) scroller.scrollTop = event.key === "Home" ? 0 : scroller.scrollHeight;
          event.preventDefault();
          return true;
        }
        if ((event.key !== "PageDown" && event.key !== "PageUp") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
        if (!this.page(event.key === "PageDown")) return false;
        event.preventDefault();
        return true;
      },
    },
  }),
);
