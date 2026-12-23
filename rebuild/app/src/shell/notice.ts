// A notice in the window's top right corner: a few lines of plain text that
// go away after a while or when clicked. Notices stack in arrival order.

import { h } from "./dom";

const closers = new WeakMap<HTMLElement, () => void>();

/** Close a notice `notice()` returned (nothing if it is already gone). */
export function closeNotice(el: HTMLElement) {
  closers.get(el)?.();
}

/**
 * `ms` 0 or less: the notice stays until it is dismissed with its close button or `onClick`
 * succeeds. `onClick`: run when the notice is clicked; returning false keeps the notice up.
 * `action`: the label of a button for `onClick`, so the keyboard can reach it too.
 */
export function notice(lines: string[], ms = 6000, onClick?: (e: MouseEvent) => boolean | void, action?: string): HTMLElement {
  let stack = document.querySelector<HTMLElement>(".notice-container");
  if (!stack) {
    stack = h("div", { class: "notice-container" });
    document.body.append(stack);
  }
  const el = h("div", { class: "notice", role: "status", "aria-live": "polite" }, ...lines.map((line) => h("div", { class: "notice-line" }, line)));
  const close = () => {
    clearTimeout(timer);
    el.remove();
    if (!stack.childElementCount) stack.remove();
  };
  // A click on a notice leaves focus where it was (a note, Settings), so the keyboard is not lost
  // to the page and Escape still reaches an open modal (S1208 SP review r5).
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => {
    if (onClick?.(e) !== false) close();
  });
  closers.set(el, close);
  if (action) el.append(h("button", { class: "notice-action" }, action));
  const timer = ms > 0 ? window.setTimeout(close, ms) : 0;
  if (ms <= 0) {
    const dismiss = h("button", { class: "notice-dismiss", "aria-label": "Dismiss" }, "×");
    dismiss.addEventListener("click", (e) => {
      e.stopPropagation();
      close();
    });
    el.prepend(dismiss);
  }
  stack.append(el);
  return el;
}
