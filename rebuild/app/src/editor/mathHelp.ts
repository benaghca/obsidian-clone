// Typing help inside formulas, as Cinder had it:
//
//   `\fr`        a list of TeX commands with each one drawn beside it; Enter or Tab inserts it,
//                with a place for each argument and Tab to move between them
//   shortcuts    `//` makes a fraction, `@a` an α, `sr` a square, `x1` becomes x_1 …
//                (Settings → Editor → Math shortcuts; the list is in latexCommands.ts)
//   Tab          past a closing bracket or `$`; after `mk` outside a formula it starts one, `dm` a block
//   Ctrl+M       wraps the selection in `$…$`;  Ctrl+Shift+M puts it in a `$$` block
//
// The command list joins the `[[` suggestions in one CodeMirror list (wikilinkComplete.ts),
// because a note's editor can have only one. The live preview of the formula under the caret
// is Live Preview's own (livePreview.ts).

import { completionStatus, currentCompletions, hasNextSnippetField, selectedCompletionIndex, setSelectedCompletion, snippet, snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { EditorSelection, type EditorState, Facet, Prec, StateEffect, StateField, type StateCommand } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { h } from "../shell/dom";
import { LATEX_COMMANDS, SHORTCUTS, TAB_WORDS } from "./latexCommands";
import { BLOCKS, insertBlock } from "./format";
import { inLiteral, inMath } from "./mathContext";
import { drawMath } from "./math";

/** Settings → Editor → Math shortcuts: the shortcuts and the Tab keys are live. */
export const mathShortcutsOn = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });

// ----------------------------------------------------------------------------- remembered between keys

interface Expanded {
  /** Where the caret was left by the shortcut that just expanded. */
  end: number;
  /** The expansion ends in a space, so a space typed next is not doubled. */
  spaced: boolean;
}
const expanded = StateEffect.define<Expanded | null>();
const lastExpansion = StateField.define<Expanded | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(expanded)) return e.value;
    if (!value) return null;
    // Any other edit, or a caret that moved away, ends it.
    return tr.docChanged || (tr.selection && tr.state.selection.main.head !== value.end) ? null : value;
  },
});

// ----------------------------------------------------------------------------- the command list

const NAMES = LATEX_COMMANDS.map(([name]) => `\\${name}`);

function preview(example: string): () => HTMLElement {
  return () => {
    const el = h("div", { class: "cm-math-info" });
    drawMath(el, example, false);
    return el;
  };
}

let options: Completion[] | null = null;
function commandOptions(): Completion[] {
  options ??= LATEX_COMMANDS.map(([name, insert, example]) => {
    const info = example === null ? undefined : preview(`\\${example ?? name}`);
    const completion = { label: `\\${name}`, type: "function", info };
    return insert ? snippetCompletion(`\\${insert}`, completion) : completion;
  });
  return options;
}

/** A command typed out in full with nothing longer to choose: Enter is then Enter, not a no-op accept. */
function finished(text: string): boolean {
  const same = NAMES.filter((n) => n.startsWith(text));
  return same.length === 1 && same[0] === text && !LATEX_COMMANDS.find(([n]) => `\\${n}` === text)?.[1];
}

/** Whether the list could be open at the caret: in a formula, after a backslash and a letter. */
export function mathSuggestAt(state: EditorState): boolean {
  const head = state.selection.main.head;
  return /\\[a-zA-Z]*[{(\[|]?$/.test(state.sliceDoc(Math.max(0, head - 24), head)) && inMath(state, head);
}

/** The TeX commands, offered after `\` and a letter inside a formula. */
export function latexSource(context: CompletionContext): CompletionResult | null {
  const { state } = context;
  const found = context.matchBefore(/\\[a-zA-Z]*[{(\[|]?/);
  if (!found || (found.text.length < 2 && !context.explicit)) return null;
  if (!inMath(state, context.pos)) return null;
  if (state.field(lastExpansion, false)?.end === context.pos && !context.explicit) return null;
  if (finished(found.text) && !context.explicit) return null;
  // Typing on keeps this list while the text still fits (`validFor`); a command typed out in full ends it.
  return { from: found.from, options: commandOptions(), validFor: (text) => /^\\[a-zA-Z]*$/.test(text) && !finished(text) };
}

/** The list opens with its first command picked, so Enter takes it (the `[[` list opens with none). */
const pickFirst = ViewPlugin.fromClass(class {
  update(update: ViewUpdate) {
    const view = update.view;
    if (!update.docChanged && !update.selectionSet && update.transactions.every((t) => t.effects.length === 0)) return;
    if (completionStatus(update.state) !== "active" || selectedCompletionIndex(update.state) != null) return;
    if (!mathSuggestAt(update.state) || !currentCompletions(update.state).some((c) => c.type === "function")) return;
    queueMicrotask(() => {
      if (selectedCompletionIndex(view.state) == null && mathSuggestAt(view.state)) view.dispatch({ effects: setSelectedCompletion(0) });
    });
  }
});

// ----------------------------------------------------------------------------- shortcuts while typing

const LAST_KEYS = new Set([" ", ...SHORTCUTS.map((s) => s.trigger.slice(-1))]);

const shortcutInput = EditorView.inputHandler.of((view, from, to, text) => {
  const state = view.state;
  if (from !== to || text.length !== 1 || view.composing || state.readOnly) return false;
  if (!state.facet(mathShortcutsOn) || state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  if (!LAST_KEYS.has(text) && !/\d/.test(text)) return false;
  const last = state.field(lastExpansion, false);
  // `\le ` already ends in a space: a space typed straight after it is not doubled.
  if (text === " " && last?.spaced && last.end === from) {
    view.dispatch({ effects: expanded.of(null) });
    return true;
  }
  // Does this key complete a shortcut? Cheap text checks first; the formula test (which reads the
  // syntax tree and the paragraph) only for a key that does.
  const line = state.doc.lineAt(from);
  const typed = state.sliceDoc(Math.max(line.from, from - 10), from) + text;
  const hit = SHORTCUTS.find(({ trigger, word }) => {
    if (!typed.endsWith(trigger)) return false;
    const start = from + 1 - trigger.length;
    return start >= line.from && !(word && /[\\a-zA-Z]/.test(state.sliceDoc(start - 1, start)));
  });
  // x1 → x_1: a single-letter name followed by a digit.
  const subscript = !hit && /\d/.test(text) && /(^|[^\\a-zA-Z])[a-zA-Z]$/.test(state.sliceDoc(Math.max(line.from, from - 2), from));
  if (!hit && !subscript) return false;
  if (!inMath(state, from)) return false;
  if (hit) {
    snippet(hit.insert)(view, null, from + 1 - hit.trigger.length, from);
    view.dispatch({ effects: expanded.of({ end: view.state.selection.main.head, spaced: hit.insert.endsWith(" ") }) });
    return true;
  }
  view.dispatch({ changes: { from, insert: `_${text}` }, selection: EditorSelection.cursor(from + 2), userEvent: "input.type" });
  return true;
});

/**
 * Inside a formula `*` is multiplication, not emphasis: it is typed without the Markdown pair, so
 * `**` (to `\cdot`) leaves no stray `*` behind. Runs after the shortcuts, before Markdown pairing.
 */
const plainStar = EditorView.inputHandler.of((view, from, to, text) => {
  const state = view.state;
  if (text !== "*" || from !== to || view.composing || state.readOnly || !state.facet(mathShortcutsOn)) return false;
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty || state.selection.main.head !== from) return false;
  if (!inMath(state, from)) return false;
  view.dispatch({ changes: { from, insert: "*" }, selection: EditorSelection.cursor(from + 1), userEvent: "input.type", scrollIntoView: true });
  return true;
});

/**
 * Tab: outside a formula, `mk` or `dm` before the caret expands; inside one, a closing
 * bracket or `$` after the caret is stepped over. Leaves Tab alone while a list is open or
 * a snippet has another place to go (those have their own Tab).
 */
export const mathTab = (view: EditorView): boolean => {
  const state = view.state;
  const r = state.selection.main;
  if (!r.empty || !state.facet(mathShortcutsOn) || hasNextSnippetField(state) || completionStatus(state) === "active") return false;
  if (!inMath(state, r.head)) {
    if (inLiteral(state, r.head)) return false;
    const line = state.doc.lineAt(r.head);
    const before = line.text.slice(0, r.head - line.from);
    // "- dm" (or "> - dm" in a quote) and Tab indents the item; the word expands anywhere else.
    if (/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?\w+$/.test(before)) return false;
    for (const [word, insert] of TAB_WORDS) {
      if (!new RegExp(`(^|[\\s(\\[])${word}$`).test(before)) continue;
      let from = r.head - word.length;
      let text = insert;
      if (word === "dm") {
        // A block opens only on a line of its own: text before `dm` stays on its line, text after it
        // goes below the block.
        const lead = before.slice(0, -word.length).trimEnd();
        const after = line.text.slice(r.head - line.from);
        if (lead) from = line.from + lead.length;
        text = `${lead ? "\n" : ""}$$\n\${}\n$$${after.trim() ? "\n" : ""}\${}`;
      }
      snippet(text)(view, null, from, r.head);
      return true;
    }
    return false;
  }
  const step = /^(\$\$|[})\]$|])/.exec(state.sliceDoc(r.head, r.head + 2));
  if (!step) return false;
  view.dispatch({ selection: EditorSelection.cursor(r.head + step[1].length), userEvent: "select", scrollIntoView: true });
  return true;
};

// ----------------------------------------------------------------------------- Ctrl+Shift+M

/**
 * A `$$` block around the selection, with the caret inside it. With nothing selected it is the
 * block insert every other block has: on the caret's line if that is empty, else after it.
 */
export const insertMathBlock: StateCommand = (target) => {
  const { state, dispatch } = target;
  if (state.selection.ranges.every((r) => r.empty)) return insertBlock(BLOCKS.mathBlock.text, BLOCKS.mathBlock.caret)(target);
  dispatch(
    state.update(
      state.changeByRange((r) => {
        const text = state.sliceDoc(r.from, r.to);
        const lead = r.from === state.doc.lineAt(r.from).from ? "" : "\n";
        const at = r.from + lead.length + 3;
        return { changes: { from: r.from, to: r.to, insert: `${lead}$$\n${text}\n$$\n` }, range: EditorSelection.range(at, at + text.length) };
      }),
      { scrollIntoView: true, userEvent: "input" },
    ),
  );
  return true;
};

/** Everything but the command list itself, for a note's editor. */
export const mathHelpers = [
  lastExpansion,
  Prec.high(shortcutInput),
  Prec.high(plainStar),
  pickFirst,
  Prec.high(keymap.of([{ key: "Tab", run: mathTab }])),
];
