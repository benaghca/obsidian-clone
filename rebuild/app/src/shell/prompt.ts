// The shared Obsidian prompt: a centred modal over a dim overlay with an
// input, a list of suggestions (first one highlighted) and a footer of key
// hints. The quick switcher, the command palette and "Move file to..." are
// all this one component with different items.

import { h } from "./dom";
import { fuzzyRank, highlight } from "./fuzzy";
import { icon } from "./icons";

export interface PromptOptions<T> {
  placeholder: string;
  /** Footer hints: [keys, what they do]. */
  instructions: [string, string][];
  /** The suggestions for a query, best first. Runs on each keystroke, so keep it cheap. */
  items(query: string): T[];
  /**
   * Something `items` reads is still loading: the list is made again once this settles. A row the
   * user went to stays selected. Enter on the first row, not gone to but only the best so far, waits
   * for it and takes the first row of the new list; Escape, typing or an arrow key calls that off.
   */
  loading?: Promise<unknown>;
  /** While `loading`: `first` stays the first row for this query whatever arrives, so Enter needn't wait. */
  settled?(first: T, query: string): boolean;
  /** The same choice in two lists, for `loading`. */
  same?(a: T, b: T): boolean;
  /** Fill a row for an item. */
  render(item: T, row: HTMLElement): void;
  choose(item: T, e: KeyboardEvent | MouseEvent): void;
  emptyText: string;
  /** Extra keys (Shift+Enter to create, ...). Return true if handled. */
  onKey?(e: KeyboardEvent, selected: T | undefined, query: string, close: (restoreFocus?: boolean) => void, setQuery: (query: string, keep?: (item: T) => boolean) => void): boolean;
  className?: string;
  /** Give focus back to where it was before running the choice (commands act on the editor). */
  restoreFocusOnChoose?: boolean;
  /**
   * Where focus goes back to on close (default: what had it when the prompt opened). Given, it is
   * kept even if it has left the page by the time the prompt opens, so `fallbackFocus` can stand in.
   */
  returnFocus?: HTMLElement | null;
  /**
   * Focus on close when the element focus would go back to cannot take it any more (gone, hidden,
   * or refused): never when the prompt was opened from the page itself (the body, or nothing).
   */
  fallbackFocus?(): HTMLElement | null;
  /** The text the input starts with (empty by default). */
  query?: string;
  /** A control beside the input (the vault path prompts' Browse button). Tab reaches it from the input. */
  accessory?(prompt: PromptAccess): HTMLElement;
  /** Closed without a choice: Escape, a click outside, or the accessory closing it. */
  onDismiss?(): void;
  /** The user changed the text (typed, pasted, deleted or cleared it), before `items` runs. */
  onEdit?(): void;
}

/** What an accessory may do with the prompt it sits in. */
export interface PromptAccess {
  query(): string;
  setQuery(query: string): void;
  /** Put the keyboard back in the input, its text and selection as they were. */
  focus(): void;
  isOpen(): boolean;
}

/** The usual footer: navigate, what Enter does, dismiss. */
export const hints = (enter: string): [string, string][] => [
  ["↑↓", "to navigate"],
  ["↵", enter],
  ["esc", "to dismiss"],
];

/** A suggestion's title and a muted note under it (a folder) if given, the matched letters of each bold. */
export function suggestionText(row: HTMLElement, title: string, indices: number[], note = "", noteIndices: number[] = []) {
  const content = h("div", { class: "suggestion-content" }, h("div", { class: "suggestion-title" }, highlight(title, indices)));
  if (note) content.append(h("div", { class: "suggestion-note" }, highlight(note, noteIndices)));
  row.append(content);
}

/**
 * The prompt over a list, fuzzy-filtered by each item's label (the whole
 * list, in its order, before anything is typed): "Move file to...", "Insert
 * template", an image's "Swap file...".
 */
export function pickFrom<T>(
  list: readonly T[],
  label: (item: T) => string,
  opts: Pick<PromptOptions<T>, "placeholder" | "emptyText" | "restoreFocusOnChoose"> & { enter: string; choose(item: T): void },
) {
  openPrompt<{ item: T; indices: number[] }>({
    ...opts,
    instructions: hints(opts.enter),
    items: (query) => (query.trim() ? fuzzyRank(query, list, label) : list.map((item) => ({ item, indices: [] }))),
    render: ({ item, indices }, row) => suggestionText(row, label(item), indices),
    choose: ({ item }) => opts.choose(item),
  });
}

let openCount = 0;

/** Whether a prompt is open (hotkeys and menus leave the keyboard to it). */
export const isPromptOpen = () => openCount > 0;

/** Whether a modal is up (a prompt opened now would not show). */
export const isModalOpen = () => !!document.querySelector(".modal-container:not(.is-closing)");

export function openPrompt<T>(opts: PromptOptions<T>) {
  if (isModalOpen()) return;
  const restoreFocus = opts.returnFocus !== undefined ? opts.returnFocus : (document.activeElement as HTMLElement | null);

  const input = h("input", { class: "prompt-input", placeholder: opts.placeholder, spellcheck: "false", "aria-label": opts.placeholder });
  const clear = h(
    "div",
    { class: "search-input-clear-button", "aria-label": "Clear search", onclick: () => { opts.onEdit?.(); setQuery(""); } },
    icon("circle-x", 16),
  );
  const results = h("div", { class: "prompt-results" });
  const prompt = h(
    "div",
    { class: `prompt${opts.className ? ` ${opts.className}` : ""}` },
    h("div", { class: "prompt-input-container" }, input, clear),
    results,
    h(
      "div",
      { class: "prompt-instructions" },
      ...opts.instructions.map(([keys, text]) =>
        h("div", { class: "prompt-instruction" }, h("span", { class: "prompt-instruction-command" }, keys), h("span", null, text)),
      ),
    ),
  );
  const overlay = h("div", { class: "modal-container" }, h("div", { class: "modal-bg", onclick: () => close() }), prompt);

  let items: T[] = [];
  let selected = 0;
  let closed = false;
  let chosen = false;
  let loading = !!opts.loading;
  // The selected row is one the user went to (an arrow key, the mouse, Tab), not just the first.
  let picked = false;
  // Enter on the first row while the list was still loading.
  let entered: KeyboardEvent | null = null;

  function render() {
    results.replaceChildren(
      ...items.map((item, i) => {
        const row = h("div", {
          class: `suggestion-item${i === selected ? " is-selected" : ""}`,
          onmousemove: () => { picked ||= i !== selected; select(i); },
          onclick: (e: MouseEvent) => choose(i, e),
        });
        opts.render(item, row);
        return row;
      }),
    );
    if (!items.length) results.append(h("div", { class: "suggestion-empty" }, opts.emptyText));
    clear.hidden = !input.value;
  }

  function select(i: number) {
    if (i === selected || !items.length) return;
    results.children[selected]?.classList.remove("is-selected");
    selected = i;
    const row = results.children[selected] as HTMLElement | undefined;
    row?.classList.add("is-selected");
    row?.scrollIntoView({ block: "nearest" });
  }

  function update(keep?: (item: T) => boolean) {
    const previous = items[selected];
    items = opts.items(input.value);
    if (keep && previous && keep(previous) && !items.some(keep)) items = [previous, ...items.slice(0, -1)];
    selected = keep ? Math.max(0, items.findIndex(keep)) : 0;
    picked = !!keep;
    entered = null;
    render();
  }

  function setQuery(q: string, keep?: (item: T) => boolean) {
    input.value = q;
    update(keep);
    input.focus();
    if (keep) (results.children[selected] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }

  /** Go to the row `by` further on, round the ends. */
  function step(by: number) {
    picked = items.length > 0;
    entered = null;
    select(items.length ? (selected + by + items.length) % items.length : 0);
  }

  function enter(e: KeyboardEvent) {
    const item = items[selected];
    if (loading && !picked && !(item !== undefined && opts.settled?.(item, input.value))) entered = e;
    else choose(selected, e);
  }

  function choose(i: number, e: KeyboardEvent | MouseEvent) {
    const item = items[i];
    if (item === undefined) return;
    chosen = true;
    close(!!opts.restoreFocusOnChoose);
    opts.choose(item, e);
  }

  /** Focus `el` if it is in the page and drawn, and say whether it now has focus. */
  function focusInto(el: HTMLElement): boolean {
    if (!el.isConnected || !el.getClientRects().length || getComputedStyle(el).visibility !== "visible") return false;
    el.focus({ preventScroll: true });
    return el === document.activeElement || el.contains(document.activeElement);
  }

  function close(restore = true) {
    if (closed) return;
    closed = true;
    openCount--;
    overlay.remove();
    // preventScroll: focusing a long note's content would scroll its top into view.
    // A target that was the page itself stays so; one that cannot take focus now hands over to the
    // fallback, which must take it too (S1208 SP review r3).
    if (restore && restoreFocus && restoreFocus !== document.body && !focusInto(restoreFocus)) {
      const fallback = opts.fallbackFocus?.();
      if (fallback) focusInto(fallback);
    }
    if (!chosen) opts.onDismiss?.();
  }

  if (opts.accessory) {
    const container = input.parentElement!;
    container.classList.add("has-accessory");
    const accessory = opts.accessory({ query: () => input.value, setQuery: (q) => setQuery(q), focus: () => input.focus(), isOpen: () => !closed });
    container.append(accessory);
    container.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        // The keyboard stays in the prompt, as in a dialog: Tab and Shift+Tab go between the
        // input and the control, never to the app underneath (Escape then still closes it).
        e.preventDefault();
        e.stopPropagation();
        (e.target === input ? accessory : input).focus();
      } else if (e.key === "Escape" && e.target !== input) {
        // Escape from the control (the input handles its own keys below).
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    });
    // A press elsewhere in the prompt (its rows, its footer) leaves the keyboard where it was,
    // so it never drops to the page underneath. A row still chooses on click.
    container.parentElement!.addEventListener("mousedown", (e) => {
      if (e.target !== input && !accessory.contains(e.target as Node)) e.preventDefault();
    });
  }

  input.addEventListener("input", () => {
    opts.onEdit?.();
    update();
  });
  input.addEventListener("keydown", (e) => {
    if (opts.onKey?.(e, items[selected], input.value, close, setQuery)) {
      // handled by the caller
    } else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      step(1);
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      step(-1);
    } else if (e.key === "Enter" && !e.isComposing) {
      enter(e);
    } else if (e.key === "Escape") {
      close();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });

  openCount++;
  document.body.append(overlay);
  setQuery(opts.query ?? "");
  const loaded = () => {
    loading = false;
    if (closed) return;
    const key = entered, at = picked && !key ? items[selected] : undefined, same = opts.same;
    update(at !== undefined && same ? (item) => same(item, at) : undefined);
    if (key) choose(0, key);
  };
  void opts.loading?.then(loaded, loaded);
}

/**
 * The footer's ↑ ↓ ↵ glyphs (and the arrows in hotkey hints) are not in
 * most UI fonts, and the first layout that uses them makes the engine search
 * the system fonts for a fallback: about 10ms, which used to land on the
 * first Ctrl+O or Ctrl+P. Laying them out once, hidden, while the app is
 * idle after startup pays that ahead of time.
 */
export function warmUpPromptGlyphs() {
  const run = () => {
    const probe = h(
      "div",
      { class: "prompt", "aria-hidden": "true" },
      h(
        "div",
        { class: "prompt-instructions" },
        h("div", { class: "prompt-instruction" }, h("span", { class: "prompt-instruction-command" }, "↑↓ ↵ ← →"), h("span", null, "↑↓ ↵")),
      ),
      h("div", { class: "menu-item-hotkey" }, "← → ↑ ↓ ↵"),
    );
    probe.style.cssText = "position:fixed;left:-10000px;top:0;visibility:hidden;animation:none";
    document.body.append(probe);
    void probe.offsetHeight;
    probe.remove();
  };
  if ("requestIdleCallback" in window) requestIdleCallback(run, { timeout: 2000 });
  else setTimeout(run, 500);
}
