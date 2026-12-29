import { markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type Extension, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import type { MarkdownParser } from "@lezer/markdown";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { editingEmbed, MediaWidget, NoteEmbedWidget, PdfWidget, pdfGate, waitingOf } from "./embeds";
import { blockIdStart, checkedTaskText, definedLabels, LivePreview, wordClick } from "./livePreview";
import { readingMode } from "./render";
import { markdownSyntax, Tag, WikiLink } from "./syntax";

const parser = (markdownLanguage.parser as MarkdownParser).configure([WikiLink, Tag]);

function struck(text: string): string[] {
  const doc = EditorState.create({ doc: text }).doc;
  const out: string[] = [];
  parser.parse(text).iterate({
    enter: (n) => {
      if (n.name !== "Task") return;
      const marker = n.node.getChild("TaskMarker")!;
      const { from, to } = checkedTaskText(doc, n.node, marker);
      out.push(text.slice(from, to));
    },
  });
  return out;
}

test("a line typed under a checked task is not struck through", () => {
  // Both lines are one Task node (lazy continuation); only the first is done text.
  expect(struck("- [x] Done task\nnew line")).toEqual(["Done task"]);
  expect(struck("- [x] Done task\n  indented")).toEqual(["Done task"]);
});

test("each task strikes its own line", () => {
  expect(struck("- [x] Done\n- [x] Also done")).toEqual(["Done", "Also done"]);
  expect(struck("1. [x] Numbered")).toEqual(["Numbered"]);
});

test("a block id ends its line, after a space or alone", () => {
  expect(blockIdStart("text ^id-1")).toBe(4);
  expect(blockIdStart("text  \t^id-1  ")).toBe(4);
  expect(blockIdStart("^id-1")).toBe(0);
  expect(blockIdStart("  ^id-1")).toBe(0);
  for (const line of ["", "text", "text^id", "a ^id more", "a ^id^two", "a ^"]) expect(blockIdStart(line)).toBe(-1);
});

test("a long run of spaces is read once when looking for a block id", () => {
  // Read again from each space, this line took many seconds (S1208 SZ r2).
  const line = `a${" ".repeat(200_000)}b`;
  const start = performance.now();
  expect(blockIdStart(line)).toBe(-1);
  expect(performance.now() - start).toBeLessThan(1000);
});

// A stand-in for the editor view: just what Live Preview reads, with
// dispatch running the plugin's update as CodeMirror would.
function editor(doc: string, caret: number, reading = false, more: Extension = []) {
  const view = {
    state: EditorState.create({ doc, selection: { anchor: caret }, extensions: [markdownSyntax, editingEmbed, readingMode.of(reading), more] }),
    hasFocus: true,
    get visibleRanges() {
      return [{ from: 0, to: this.state.doc.length }];
    },
    plugin: () => lp,
    dispatch(spec: TransactionSpec) {
      const tr = this.state.update(spec);
      const startState = this.state;
      this.state = tr.state;
      const u = { view, state: tr.state, startState, transactions: [tr], changes: tr.changes, docChanged: tr.docChanged, selectionSet: !!tr.selection, focusChanged: false, viewportChanged: false };
      lp.update(u as unknown as ViewUpdate);
    },
  };
  const lp = new LivePreview(view as unknown as EditorView);
  /** The markup Live Preview shows (rather than hides). */
  const shown = () => {
    const out: string[] = [];
    lp.decorations.between(0, view.state.doc.length, (from, to, d) => void (d.spec.class?.includes("cm-formatting") && out.push(view.state.sliceDoc(from, to))));
    return out;
  };
  const press = (detail: number) => lp.press({ button: 0, detail } as MouseEvent);
  return { view, lp, shown, press };
}
const release = () => window.dispatchEvent(new Event("mouseup"));
beforeEach(() => vi.stubGlobal("window", new EventTarget()));
afterEach(() => vi.unstubAllGlobals());

test("plain paragraph text gets an inline cursor target without covering the line's blank space, in both views", () => {
  // Styled only in Reading view; Live Preview has the same span so Ctrl+E rebuilds no line.
  const text = "Plain paragraph with **bold** text.";
  for (const reading of [true, false]) {
    const { lp } = editor(text, 0, reading);
    const spans: [number, number][] = [];
    lp.decorations.between(0, text.length, (from, to, d) => {
      if (d.spec.class === "cm-reading-text") spans.push([from, to]);
    });
    expect(spans).toEqual([[0, text.length]]);
  }
});

// S1208 TC review r1: the span ended where the table under it starts, so CodeMirror built the table again when its
// viewport moved: twice for each step of Find.
test("the text span stops short of the line break before a block", () => {
  const text = "Top\n\n| a |\n| - |\n";
  const table = text.indexOf("|");
  const { view, lp } = editor(text, 0);
  Object.defineProperty(view, "visibleRanges", { value: [{ from: 0, to: table }] });
  const ends: number[] = [];
  lp.build().between(0, text.length, (_from, to, d) => {
    if (d.spec.class === "cm-reading-text") ends.push(to);
  });
  expect(ends).toEqual([table - 1]);
});

test("an audio or video embed is a player, a PDF is the document, and a script stays a link", () => {
  const text = "![[clip.mp3]]\n\n![[movie.mp4]]\n\n![alt](clip.mp3)\n\n![[Note]]\n\n![[run.sh]]\n\n![[a.pdf]]\n\n![x](a.pdf)\n";
  const { lp, view } = editor(text, 0);
  const widgets: { name: string; kind?: string; src?: string }[] = [];
  lp.decorations.between(0, view.state.doc.length, (_from, _to, d) => {
    const widget = d.spec.widget as { constructor: { name: string }; kind?: string; src?: string } | undefined;
    if (widget) widgets.push({ name: widget.constructor.name, kind: widget.kind, src: widget.src });
  });
  const media = widgets.filter((widget) => widget.name === MediaWidget.name);
  expect(media.map((widget) => widget.kind)).toEqual(["audio", "video", "audio"]);
  const pdfs = widgets.filter((widget) => widget.name === PdfWidget.name);
  expect(pdfs.map((widget) => widget.src)).toEqual(["a.pdf", "a.pdf"]);
  expect(widgets.some((widget) => widget.name === NoteEmbedWidget.name)).toBe(true);
  expect(widgets.some((widget) => widget.src === "run.sh")).toBe(false);
});

// The editor refuses to draw a plugin's replacement over a line's end: such a note did not open (S1208 TD review r6).
test("an image or a link over two lines hides nothing across the line's end", () => {
  const text = "first\n\n![a\npicture](b.png) ![c](\nd.png) ![e\nf](https://g.h/i.png) ![j\nk](l.pdf) [see\nmore](\nNote.md)\n";
  for (const reading of [true, false]) {
    const { lp } = editor(text, 0, reading), hidden: string[] = [];
    lp.decorations.between(0, text.length, (from, to, d) => void (!d.spec.class && to > from && hidden.push(text.slice(from, to))));
    expect(hidden).toEqual(["[", "](", "Note.md)"]);
  }
});

// S1208 SW (SR item 8): with the caret at the start of an embed's line, the line read "!" and a
// drawn link. Obsidian shows the whole source there, as Grove does from inside the brackets.
test("a caret on an embed's ! shows the embed's whole source, as one inside its brackets does", () => {
  const text = "first line\n![[Sourdough]]\nafter line";
  const embed = text.indexOf("!");
  for (const caret of [embed, embed + 1, embed + 5, text.indexOf("]]") + 2]) expect(editor(text, caret).shown()).toEqual(["[[", "]]"]);
  // Off the line, the embed is drawn in place of its source; a link elsewhere is still drawn.
  expect(editor(text, 0).shown()).toEqual([]);
  expect(editor("a [[Sourdough]] b", 0).shown()).toEqual([]);
});

// S1208 SW: "[draft] text", "[x]" and a callout's "[!note]" being edited were drawn as links (teal);
// Obsidian shows a bracketed word with no definition in the note as text.
test("a bracketed word with no definition is text; a defined or full reference link, and an inline link, stay links", () => {
  // The links drawn on the first line (a definition's own URL, further down, is styled too).
  const linked = (text: string, caret = text.length) => {
    const { lp, view } = editor(text, caret);
    const out: string[] = [];
    lp.decorations.between(0, view.state.doc.line(1).to, (from, to, d) => void (/\bcm-link\b/.test(d.spec.class ?? "") && out.push(view.state.sliceDoc(from, to))));
    return out;
  };
  expect(linked("[draft] text and [x] here\n")).toEqual([]);
  expect(linked("> [!note] Key idea\n> Body.\n", 15)).toEqual([]);
  expect(linked("See [Ref] here.\n\n[ref]: https://example.com\n")).toEqual(["Ref"]);
  expect(linked("See [text][label] here.\n")).toEqual(["text"]);
  expect(linked("See [site](https://example.com) here.\n")).toEqual(["site"]);
  // SW review r1: the definitions are the parser's. One in a quote or a list defines the label; one in a
  // code block is a sample and does not. Labels match whatever their case and spacing.
  expect(linked("See [ref] here.\n\n> [ref]: https://example.com\n")).toEqual(["ref"]);
  expect(linked("See [ref] here.\n\n- item\n\n  [ref]: https://example.com\n")).toEqual(["ref"]);
  expect(linked("See [ref] here.\n\n```\n[ref]: https://example.com\n```\n")).toEqual([]);
  expect(linked("See [ref] here.\n\n    [ref]: https://example.com\n")).toEqual([]);
  expect(linked("See [My  Ref] here.\n\n[my ref]: https://example.com\n")).toEqual(["My  Ref"]);
  // TD review r7: a quote's mark is no part of a label that goes on to its next line.
  expect(linked("See [my ref].\n\n> [My\n> Ref]: https://example.com\n")).toEqual(["my ref"]);
  // Read once per parse: a caret move keeps the labels found, an edit reads them again.
  const state = EditorState.create({ doc: "See [ref].\n\n[ref]: https://example.com\n", extensions: [markdownSyntax] });
  const moved = state.update({ selection: { anchor: 3 } }).state;
  expect(definedLabels(moved)).toBe(definedLabels(state));
  expect([...definedLabels(state)]).toEqual(["ref"]);
  const edited = state.update({ changes: { from: 0, insert: "x" } }).state;
  expect(definedLabels(edited)).not.toBe(definedLabels(state));
});

test("the PDF embeds a paste writes are the ones Live Preview draws as PDFs, by its own parse", () => {
  const forms = [
    "![[Doc.pdf]]", "![[Broken.pdf|300]]", "![[Doc.pdf#page=2]]", "![scan](Broken.pdf 'Scan')", '![t](T.pdf "T")', "![p](T.pdf (Paren))",
    "![x](<c d.pdf>)", "![](a b.pdf)", "[[Note.pdf]]", "`![[Code.pdf]]`", "![r](https://x.org/r.pdf)", "![[pic.png]]", "%% ![[Hid.pdf]] %%",
  ];
  const { view, lp } = editor("start\n\nend", 0, false, pdfGate);
  view.dispatch({ changes: { from: 6, insert: forms.join(" ") }, userEvent: "input.paste" });
  const drawn: string[] = [];
  lp.decorations.between(0, view.state.doc.length, (from, to, d) => {
    if (d.spec.widget instanceof PdfWidget) drawn.push(view.state.sliceDoc(from, to));
  });
  const held = waitingOf(view.state).map((w) => view.state.sliceDoc(w.from, w.to));
  expect(held).toEqual(["![[Doc.pdf]]", "![[Broken.pdf|300]]", "![[Doc.pdf#page=2]]", "![scan](Broken.pdf 'Scan')", '![t](T.pdf "T")', "![p](T.pdf (Paren))", "![x](<c d.pdf>)"]);
  expect(drawn).toEqual(held);
});

test("markup stays as it was while the mouse button is down, and catches up when it comes up", () => {
  const { view, shown, press } = editor("Some **bold** text\n\nfar away", 25);
  expect(shown()).toEqual([]);
  press(1);
  view.dispatch({ selection: { anchor: 8 } }); // the press puts the caret in the bold word
  view.dispatch({ selection: { anchor: 0, head: 14 } }); // and drags across it
  expect(shown()).toEqual([]);
  release();
  expect(shown()).toEqual(["**", "**"]);
});

test("a double-click selects the word its first click landed in, though the click revealed markup", () => {
  const { view, lp, press } = editor("Some **bold** text", 18);
  press(1);
  view.dispatch({ selection: { anchor: 9 } });
  release();
  expect(lp.clicked).toBe(9);
  const second = { button: 0, detail: 2 } as MouseEvent;
  const sel = wordClick(view as unknown as EditorView, second)!.get(second, false, false);
  expect(view.state.sliceDoc(sel.main.from, sel.main.to)).toBe("bold");
  // A press that put no caret down (a link, a checkbox) leaves double-clicks to CodeMirror.
  press(1);
  release();
  expect(lp.clicked).toBe(null);
  expect(wordClick(view as unknown as EditorView, second)).toBe(null);
});


test("a press at bold's hidden left marks moves inside, while raw marks and drags remain reachable", () => {
  const { view, shown, press } = editor("Some **bold** text", 18);
  press(1);
  view.dispatch({ selection: { anchor: 5 } });
  release();
  expect(view.state.selection.main.head).toBe(7);
  expect(shown()).toEqual(["**", "**"]);
  press(1);
  view.dispatch({ selection: { anchor: 5 } }); // already shown: editing a raw marker is intentional
  release();
  expect(view.state.selection.main.head).toBe(5);
  view.dispatch({ selection: { anchor: 18 } });
  press(1);
  view.dispatch({ selection: { anchor: 5, head: 9 } });
  release();
  expect(view.state.selection.main.from).toBe(5);
  expect(view.state.selection.main.to).toBe(9);
  view.hasFocus = false;
  view.dispatch({ selection: { anchor: 5 } });
  press(1);
  view.hasFocus = true;
  release();
  expect(view.state.selection.main.head).toBe(7); // same position, but previously unfocused and hidden
});

// S1208 TS (from TM): closing fences inside blockquotes (single, tilde, nested, trailing spaces,
// list-in-quote, quote-in-list) hide in both Live Preview and Reading view, unclosed fences keep
// their code line visible, and a fence on a list item's first line preserves the bullet.
test("fenced code blocks inside blockquotes hide their closing fence and preserve list bullets", () => {
  /** Visible text on each line after removing Decoration.replace({}) ranges. */
  const visibleLines = (text: string, caret: number, reading = false) => {
    const { lp, view } = editor(text, caret, reading);
    const hidden: [number, number][] = [];
    lp.decorations.between(0, text.length, (from, to, d) => {
      if (to > from && d.spec.class === undefined && !d.spec.widget) hidden.push([from, to]);
    });
    const out: string[] = [];
    for (let n = 1; n <= view.state.doc.lines; n++) {
      const line = view.state.doc.line(n);
      let s = "";
      for (let i = line.from; i < line.to; i++) {
        if (!hidden.some(([f, t]) => i >= f && i < t)) s += text[i];
      }
      out.push(s);
    }
    return out;
  };

  for (const reading of [false, true]) {
    expect(visibleLines("Top\n\n> ```js\n> const a = 1;\n> ```", 0, reading)).toEqual(["Top", "", "", "const a = 1;", ""]);
    expect(visibleLines("Top\n\n> ~~~ts\n> const b = 2;\n> ~~~", 0, reading)).toEqual(["Top", "", "", "const b = 2;", ""]);
    expect(visibleLines("Top\n\n> > ```\n> > deep();\n> > ```", 0, reading)).toEqual(["Top", "", "", "deep();", ""]);
    expect(visibleLines("Top\n\n> ```\n> x\n> ```   ", 0, reading)).toEqual(["Top", "", "", "x", ""]);
    expect(visibleLines("Top\n\n> - item\n>   ```\n>   hi\n>   ```", 0, reading)).toEqual(["Top", "", "- item", "", "  hi", ""]);
    expect(visibleLines("Top\n\n- > ```\n  > hi\n  > ```", 0, reading)).toEqual(["Top", "", "- ", "  hi", "  "]);
    // Unclosed fence in a quote keeps its code line visible.
    expect(visibleLines("Top\n\n> ```js\n> still here", 0, reading)).toEqual(["Top", "", "", "still here"]);
  }

  // With the caret inside the quoted code block in Live Preview, both fences reveal for editing.
  const quoted = "Top\n\n> ```js\n> const a = 1;\n> ```";
  const inBlock = editor(quoted, quoted.indexOf("const"));
  expect(inBlock.shown()).toContain("```");
  expect(visibleLines(quoted, quoted.indexOf("const"), false)).toEqual(["Top", "", "```js", "> const a = 1;", "```"]);

  // A fence starting on the same line as a list marker keeps the bullet decoration instead of hiding it.
  const sameLine = "Top\n\n- ```py\n  x = 1\n  ```";
  const { lp } = editor(sameLine, 0, false);
  let hasBullet = false;
  lp.decorations.between(sameLine.indexOf("-"), sameLine.indexOf("-") + 1, (_f, _t, d) => {
    if ((d.spec.widget as { cls?: string } | undefined)?.cls === "cm-list-bullet") hasBullet = true;
  });
  expect(hasBullet).toBe(true);
});
