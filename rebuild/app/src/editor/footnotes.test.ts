import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, type ViewUpdate } from "@codemirror/view";
import { expect, test } from "vitest";
import { blocks } from "./blocks";
import { calloutBody } from "./callouts";
import { footnoteBackPos, footnoteDecorations, footnoteJump, footnotesField, withCalloutFootnotes, withFootnoteSlice } from "./footnoteView";
import { advanceFootnotes, footnoteScans, scanFootnotes, type FootnoteIndex } from "./footnotes";
import { LivePreview } from "./livePreview";
import { paintLines, readingMode, type Painted } from "./render";
import { markdownSyntax } from "./syntax";

function index(doc: string): FootnoteIndex {
  return EditorState.create({ doc, extensions: [markdownSyntax, footnotesField] }).field(footnotesField).index;
}

function editor(doc: string, caret: number, reading = false) {
  const view = {
    state: EditorState.create({
      doc,
      selection: { anchor: caret },
      extensions: [markdownSyntax, footnotesField, readingMode.of(reading)],
    }),
    hasFocus: true,
    get visibleRanges() {
      return [{ from: 0, to: this.state.doc.length }];
    },
    dispatch(spec: TransactionSpec) {
      const tr = this.state.update(spec);
      const startState = this.state;
      this.state = tr.state;
      const u = { view, state: tr.state, startState, transactions: [tr], changes: tr.changes, docChanged: tr.docChanged, selectionSet: !!tr.selection, focusChanged: false, viewportChanged: false };
      lp.update(u as unknown as ViewUpdate);
    },
  };
  const lp = new LivePreview(view as unknown as EditorView);
  return { view, lp };
}

function widgets(set: { between: (from: number, to: number, f: (from: number, to: number, d: { spec: { widget?: { n?: number; ordinal?: number; embedded?: boolean; constructor: { name: string } }; block?: boolean; class?: string } }) => void) => void }, len: number) {
  const out: { from: number; to: number; n?: number; ordinal?: number; embedded?: boolean; name: string; block: boolean; class?: string }[] = [];
  set.between(0, len + 1, (from, to, d) => {
    const w = d.spec.widget;
    out.push({ from, to, n: w?.n, ordinal: w?.ordinal, embedded: w?.embedded, name: w?.constructor.name ?? "", block: !!d.spec.block, class: d.spec.class });
  });
  return out;
}

const doc = "See [^a] and ^[inline] and [^a] again.\n\n[^a]: The source.\n";

test("numbered, named, and inline footnotes share one citation order", () => {
  const found = scanFootnotes(doc);
  expect(found.refs.map((r) => r.n)).toEqual([1, 2, 1]);
  expect(found.refs.map((r) => r.ordinal)).toEqual([0, 0, 1]);
  expect(found.notes.map((n) => [n.n, n.label, n.body])).toEqual([
    [1, "a", "The source."],
    [2, "", "inline"],
  ]);
  expect(found.notes[0].refs).toEqual([0, 2]);
});

test("a missing definition stays typed and a duplicate keeps the first body", () => {
  const missing = scanFootnotes("See [^nope] and ^[].\n");
  expect(missing.refs.map((r) => r.n)).toEqual([0]);
  expect(missing.notes).toEqual([]);
  const dup = scanFootnotes("[^a]\n\n[^a]: first\n[^a]: second\n");
  expect(dup.notes.map((n) => n.body)).toEqual(["first"]);
  expect(dup.defs.map((d) => d.duplicate)).toEqual([false, true]);
  expect(dup.defs[0].to).toBe(dup.defs[1].from);
});

test("continuations, lists, quotes, and escapes", () => {
  const cont = scanFootnotes("[^a]\n\n[^a]: one\n\n  two\n");
  expect(cont.notes[0].body).toBe("one\n\ntwo");
  const placed = scanFootnotes("- item [^a]\n> quote [^b]\n\n[^a]: A\n[^b]: B\n");
  expect(placed.refs.map((r) => [r.label, r.n])).toEqual([
    ["a", 1],
    ["b", 2],
  ]);
  const escaped = scanFootnotes("not \\[^a] but [^a].\n\n[^a]: yes\n");
  expect(escaped.refs).toHaveLength(1);
  expect(escaped.refs[0].n).toBe(1);
});

test("code, comments, and frontmatter are not footnotes", () => {
  const text = ["---", "[^a]: hidden", "---", "", "```", "[^a]", "```", "", "    [^a]", "", "Use `[^a]` and %%[^a]%% here.", "", "%%", "[^a]", "%%", "", "Real [^a].", "", "[^a]: yes", ""].join("\n");
  const found = scanFootnotes(text);
  expect(found.refs.map((r) => r.n)).toEqual([1]);
  expect(found.defs).toHaveLength(1);
  expect(text.slice(found.refs[0].from, found.refs[0].to)).toBe("[^a]");
});

test("a one-word definition is a footnote, and its body keeps inline markdown", () => {
  const state = EditorState.create({ doc: "[^1]: **Source**\n\nAfter", extensions: [markdownSyntax] });
  const tree = ensureSyntaxTree(state, state.doc.length)!;
  const names: string[] = [];
  let def: [number, number] | null = null;
  tree.iterate({
    enter(n) {
      names.push(n.name);
      if (n.name === "FootnoteDef") def = [n.from, n.to];
    },
  });
  expect(names).toContain("FootnoteDef");
  expect(names).toContain("StrongEmphasis");
  expect(names).not.toContain("LinkReference");
  expect(def).toEqual([0, scanFootnotes("[^1]: **Source**\n\nAfter").defs[0].contentTo]);
});

test("a definition after a paragraph is its own block, including one blank continuation", () => {
  const text = "Hello\n[^1]: one\n\n  two\n\nNext\n";
  const state = EditorState.create({ doc: text, extensions: [markdownSyntax] });
  const tree = ensureSyntaxTree(state, text.length)!;
  let range: [number, number] | null = null;
  tree.iterate({
    enter(n) {
      if (n.name === "FootnoteDef") range = [n.from, n.to];
    },
  });
  expect(range?.[0]).toBe(text.indexOf("[^1]"));
  expect(range?.[1]).toBe(scanFootnotes(text).defs[0].contentTo);
  expect(text.slice(range![1])).toMatch(/^\n\nNext/);
});

test("Live Preview shows numbers, and the raw marker when the caret is on it", () => {
  const away = editor(doc, 0, false);
  const shown = widgets(away.lp.decorations, doc.length).filter((w) => w.n);
  expect(shown.map((w) => [w.n, w.ordinal])).toEqual([
    [1, 0],
    [2, 0],
    [1, 1],
  ]);
  expect(shown.every((w) => w.name === "FootnoteRefWidget")).toBe(true);
  const labels = widgets(away.lp.decorations, doc.length).filter((w) => w.class === "cm-footnote-def");
  expect(labels).toHaveLength(1);
  expect(labels[0].from).toBe(doc.indexOf("[^a]:"));
  expect(labels[0].to).toBe(doc.indexOf("[^a]:") + "[^a]:".length);
  expect(widgets(away.view.state.field(footnotesField).blocks, doc.length)).toEqual([]);

  const onRef = editor(doc, doc.indexOf("[^a]"), false);
  const there = widgets(onRef.lp.decorations, doc.length);
  expect(there.some((w) => w.n === 1 && w.from === doc.indexOf("[^a]"))).toBe(false);
  expect(there.some((w) => w.class === "cm-formatting" && w.from === doc.indexOf("[^a]"))).toBe(true);
  const onLabel = editor(doc, doc.indexOf("[^a]:"), false);
  const revealed = widgets(onLabel.lp.decorations, doc.length).find((w) => w.class === "cm-formatting" && w.from === doc.indexOf("[^a]:"));
  expect(revealed?.to).toBe(doc.indexOf("[^a]:") + "[^a]:".length);
});

test("Reading view hides definitions and lists the cited notes", () => {
  const { view, lp } = editor(doc + "[^b]: unused\n", 0, true);
  const inline = widgets(lp.decorations, view.state.doc.length).filter((w) => w.n);
  expect(inline.map((w) => w.n)).toEqual([1, 2, 1]);
  const blocks = widgets(view.state.field(footnotesField).blocks, view.state.doc.length);
  const hides = blocks.filter((b) => b.block && !b.name);
  expect(hides).toHaveLength(2); // the cited definition and the unused one
  const section = blocks.find((b) => b.name === "FootnoteSectionWidget");
  expect(section?.from).toBe(view.state.doc.length);
  const missing = editor("Only [^nope] here.\n", 0, true);
  expect(widgets(missing.lp.decorations, missing.view.state.doc.length).filter((w) => w.n)).toEqual([]);
  expect(widgets(missing.view.state.field(footnotesField).blocks, missing.view.state.doc.length)).toEqual([]);
});

function numbersOf(ranges: readonly { from: number; to: number; value: { spec: { widget?: { n?: number; constructor: { name: string } } } } }[]) {
  return ranges.filter((r) => r.value.spec.widget?.n).map((r) => [r.from, r.value.spec.widget!.n]);
}

test("a table cell and a callout use the note's numbers; an embed numbers itself", () => {
  const table = "| cell [^a] |\n| --- |\n| more |";
  const note = `Before [^a].\n\n${table}\n\n[^a]: Src.\n`;
  const parent = EditorState.create({ doc: note, extensions: [markdownSyntax, footnotesField] });
  const origin = note.indexOf(table);
  const frag = EditorState.create({ doc: table, extensions: [markdownSyntax, footnotesField] });
  const view = { state: parent } as EditorView;
  const cell = withFootnoteSlice(origin, table.length, parent, () => footnoteDecorations(frag, view, [{ from: 0, to: table.length }], [], true));
  expect(numbersOf(cell)).toEqual([[table.indexOf("[^a]"), 1]]);
  expect(cell.some((d) => d.value.spec.widget?.constructor.name === "FootnoteSectionWidget")).toBe(false);

  const raw = "> [!note] Title\n> Also [^a] here.";
  const calloutDoc = `See [^a].\n\n${raw}\n\n[^a]: The source.\n`;
  const calloutParent = EditorState.create({ doc: calloutDoc, extensions: [markdownSyntax, footnotesField] });
  const body = calloutBody(raw);
  const bodyState = EditorState.create({ doc: body, extensions: [markdownSyntax, footnotesField] });
  const bodyView = { state: calloutParent } as EditorView;
  const bodyDecos = withCalloutFootnotes(raw, "body", calloutParent, () => footnoteDecorations(bodyState, bodyView, [{ from: 0, to: body.length }], [], true));
  expect(numbersOf(bodyDecos)).toEqual([[body.indexOf("[^a]"), 1]]);
  expect(bodyDecos.some((d) => d.value.spec.widget?.constructor.name === "FootnoteSectionWidget")).toBe(false);

  const embed = "[^b] and [^a].\n\n[^a]: inner.\n";
  const embedState = EditorState.create({ doc: embed, extensions: [markdownSyntax, footnotesField, readingMode.of(true)] });
  const embedDecos = footnoteDecorations(embedState, bodyView, [{ from: 0, to: embed.length }], [], true);
  expect(numbersOf(embedDecos)).toEqual([[embed.indexOf("[^a]"), 1]]);
  expect(embedDecos.some((d) => d.value.spec.widget?.constructor.name === "FootnoteSectionWidget")).toBe(true);
});

test("plain typing moves positions and does not scan again", () => {
  const text = `Intro [^a] please.\n\n[^a]: yes\n${"line\n".repeat(50)}`;
  const state = EditorState.create({ doc: text, extensions: [footnotesField, markdownSyntax] });
  const before = footnoteScans;
  // The next state, and this field, are built when the transaction's state is first read.
  const tr = state.update({ changes: { from: 0, to: 0, insert: "x" } });
  const shifted = tr.state.field(footnotesField).index;
  expect(footnoteScans).toBe(before);
  expect(shifted.refs[0].from).toBe(state.field(footnotesField).index.refs[0].from + 1);
  const again = tr.state.update({ changes: { from: 0, to: 0, insert: "[" } });
  const rescanned = again.state.field(footnotesField).index;
  expect(footnoteScans).toBe(before + 1);
  expect(rescanned.refs[0].n).toBe(1);
});

test("a long note is scanned once, and a following keystroke only shifts it", () => {
  const lines = ["Intro [^1] and ^[inline]."];
  for (let i = 0; i < 8000; i++) lines.push(`line ${i} with ordinary text`);
  lines.push("[^1]: source");
  const text = lines.join("\n");
  const start = performance.now();
  const found = scanFootnotes(text);
  expect(performance.now() - start).toBeLessThan(80);
  expect(found.notes.map((n) => n.n)).toEqual([1, 2]);
  const state = EditorState.create({ doc: text, extensions: [footnotesField] });
  const before = footnoteScans;
  const tr = state.update({ changes: { from: 2, to: 2, insert: "x" } });
  const shifted = tr.state.field(footnotesField).index;
  expect(footnoteScans).toBe(before);
  expect(shifted.refs[0].from).toBe(found.refs[0].from + 1);
});

test("advanceFootnotes agrees with a fresh scan after an edit beside a footnote", () => {
  const text = "See [^a].\n\n[^a]: yes\n";
  const state = EditorState.create({ doc: text, extensions: [footnotesField] });
  const old = state.field(footnotesField).index;
  const tr = state.update({ changes: { from: text.indexOf("See") + 3, to: text.indexOf("See") + 3, insert: " now" } });
  const next = tr.state.field(footnotesField).index;
  const fresh = scanFootnotes(tr.newDoc.toString());
  expect(next.refs.map((r) => [r.from, r.to, r.n])).toEqual(fresh.refs.map((r) => [r.from, r.to, r.n]));
  expect(next.defs.map((d) => [d.from, d.to, d.body])).toEqual(fresh.defs.map((d) => [d.from, d.to, d.body]));
  expect(advanceFootnotes(old, tr.newDoc, tr.changes, state.doc).refs[0].from).toBe(fresh.refs[0].from);
});

function sameIndex(next: FootnoteIndex, fresh: FootnoteIndex) {
  expect(next.refs.map((r) => [r.from, r.to, r.n, r.ordinal, r.label, r.body])).toEqual(fresh.refs.map((r) => [r.from, r.to, r.n, r.ordinal, r.label, r.body]));
  expect(next.defs.map((d) => [d.from, d.to, d.contentTo, d.labelFrom, d.labelTo, d.bodyFrom, d.body, d.duplicate])).toEqual(
    fresh.defs.map((d) => [d.from, d.to, d.contentTo, d.labelFrom, d.labelTo, d.bodyFrom, d.body, d.duplicate]),
  );
  expect(next.masked.map((m) => [m.from, m.to])).toEqual(fresh.masked.map((m) => [m.from, m.to]));
}

/** The field after `changes`, checked against a fresh parse of the result. */
function edited(text: string, changes: { from: number; to: number; insert: string } | { from: number; to: number; insert: string }[]) {
  const state = EditorState.create({ doc: text, extensions: [footnotesField] });
  const before = footnoteScans;
  const old = state.field(footnotesField).index;
  const tr = state.update({ changes });
  const next = tr.state.field(footnotesField).index;
  const fresh = scanFootnotes(tr.newDoc.toString());
  sameIndex(next, fresh);
  sameIndex(advanceFootnotes(old, tr.newDoc, tr.changes, state.doc), fresh);
  return { before, scans: footnoteScans, next, fresh, text: tr.newDoc.toString() };
}

test("code and math do not become footnotes, in either view", () => {
  const cases = [
    ["$$", "[^a]", "[^a]: hidden", "$$", "", "Real [^a].", "", "[^a]: yes"].join("\n"),
    "Cost $[^a]$ and $$[^b]$$ then [^a].\n\n[^a]: yes\n",
    "see `[^a]\nstill` [^a].\n\n[^a]: yes\n",
    ["```", "[^a]", " ```", "Real [^a].", "", "[^a]: yes"].join("\n"),
    ["> ```", "> [^a]", "> ```", "Real [^a].", "", "[^a]: yes"].join("\n"),
    ["- item", "", "  ```", "  [^a]", "  ```", "", "Real [^a].", "", "[^a]: yes"].join("\n"),
    ["````", "```", "[^a]", "```", "````", "", "Real [^a].", "", "[^a]: yes"].join("\n"),
  ];
  for (const text of cases) {
    const found = scanFootnotes(text);
    expect(found.refs.map((r) => r.n)).toEqual([1]);
    expect(text.slice(found.refs[0].from, found.refs[0].to)).toBe("[^a]");
    expect(found.defs).toHaveLength(1);
    expect(found.defs[0].body).toBe("yes");
    const live = editor(text, 0, false);
    const reading = editor(text, 0, true);
    expect(widgets(live.lp.decorations, text.length).filter((w) => w.n).map((w) => w.n)).toEqual([1]);
    expect(widgets(reading.lp.decorations, text.length).filter((w) => w.n).map((w) => w.n)).toEqual([1]);
  }
  const continued = scanFootnotes("[^a]\n\n[^a]: one\n\n    two [^b]\n\n[^b]: B\n");
  expect(continued.refs.map((r) => [r.label, r.n])).toEqual([
    ["a", 1],
    ["b", 2],
  ]);
  expect(continued.notes[0].body).toBe("one\n\ntwo [^b]");
  const fenced = scanFootnotes("[^a]: one\n```\n[^b]\n```\n[^b]\n\n[^a]: A\n[^b]: B\n");
  expect(fenced.refs.map((r) => r.label)).toEqual(["b"]);
  expect(fenced.defs.map((d) => [d.label, d.duplicate])).toEqual([
    ["a", false],
    ["a", true],
    ["b", false],
  ]);
  expect(fenced.notes.map((n) => n.label)).toEqual(["b"]);
});

test("an edit at a footnote boundary matches a fresh parse", () => {
  const defined = edited("[^a]\n\nSee [^a].\n", { from: 4, to: 4, insert: ":" });
  expect(defined.fresh.defs).toHaveLength(1);
  expect(defined.fresh.refs.map((r) => r.n)).toEqual([1]);
  expect(defined.scans).toBeGreaterThan(defined.before);

  const escaped = edited("See [^a].\n\n[^a]: yes\n", { from: "See [^a]".indexOf("["), to: "See [^a]".indexOf("["), insert: "\\" });
  expect(escaped.fresh.refs).toEqual([]);
  expect(escaped.fresh.defs).toHaveLength(1);
  expect(escaped.scans).toBeGreaterThan(escaped.before);

  const fenced = "```\n[^a]\n```\n\n[^a]: yes\n";
  const opened = edited(fenced, [
    { from: 0, to: 4, insert: "" },
    { from: fenced.indexOf("```", 4), to: fenced.indexOf("```", 4) + 4, insert: "" },
  ]);
  expect(opened.fresh.refs.map((r) => r.n)).toEqual([1]);
  expect(opened.text.startsWith("[^a]")).toBe(true);
  expect(opened.scans).toBeGreaterThan(opened.before);
});

test("inline footnotes keep code and escaped brackets", () => {
  const coded = scanFootnotes("See ^[see `]` here] end.\n");
  expect(coded.refs).toHaveLength(1);
  expect(coded.refs[0].body).toBe("see `]` here");
  expect(coded.notes[0].n).toBe(1);
  const escaped = scanFootnotes("See ^[foo \\] bar] end.\n");
  expect(escaped.refs[0].body).toBe("foo \\] bar");
  expect("See ^[foo \\] bar] end.\n".slice(escaped.refs[0].from, escaped.refs[0].to)).toBe("^[foo \\] bar]");
  const nested = scanFootnotes("See ^[code `a]` b] end.\n");
  expect(nested.refs[0].body).toBe("code `a]` b");
  expect(scanFootnotes("no ^[] here\n").refs).toEqual([]);
});

test("navigation targets are document positions, and an embed keeps its own scope", () => {
  const found = scanFootnotes(doc);
  expect(footnoteJump(found, 1)).toBe(found.notes[0].jump);
  expect(footnoteJump(found, 2)).toBe(found.refs[1].from + 2);
  expect(footnoteBackPos(found, 1, 0)).toBe(found.refs[0].from);
  expect(footnoteBackPos(found, 1, 1)).toBe(found.refs[2].from);
  expect(footnoteBackPos(found, 9, 0)).toBeNull();
  const reading = editor(doc, 0, true);
  const main = widgets(reading.lp.decorations, doc.length).filter((w) => w.n);
  expect(main.every((w) => w.embedded === false)).toBe(true);
  const embed = "[^b] and [^a].\n\n[^a]: inner.\n";
  const embedState = EditorState.create({ doc: embed, extensions: [markdownSyntax, footnotesField, readingMode.of(true)] });
  const host = { state: EditorState.create({ doc: "outer [^a]\n\n[^a]: host\n", extensions: [markdownSyntax, footnotesField] }) } as EditorView;
  const embedDecos = footnoteDecorations(embedState, host, [{ from: 0, to: embed.length }], [], true);
  const marks = embedDecos.filter((d) => d.value.spec.widget);
  const ref = marks.find((d) => d.value.spec.widget?.constructor.name === "FootnoteRefWidget");
  const section = marks.find((d) => d.value.spec.widget?.constructor.name === "FootnoteSectionWidget");
  expect(ref?.value.spec.widget).toMatchObject({ embedded: true, n: 1 });
  expect(section?.value.spec.widget).toMatchObject({ embedded: true });
});

test("a rendered embed keeps the line after a definition and the list at the end", () => {
  const previous = globalThis.document;
  const previousInput = globalThis.HTMLInputElement;
  const previousHTML = globalThis.HTMLElement;
  const previousElement = globalThis.Element;
  const previousNode = globalThis.Node;
  class El {
    children: (El | string)[] = [];
    className = "";
    dataset: Record<string, string> = {};
    style = { setProperty() {} };
    classList = {
      add: (...cs: string[]) => {
        const cur = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const c of cs) for (const part of String(c).split(/\s+/)) if (part) cur.add(part);
        this.className = [...cur].join(" ");
      },
      toggle() {},
    };
    constructor(readonly tag: string) {}
    setAttribute() {}
    addEventListener() {}
    append(...nodes: (El | string | null | undefined | false)[]) {
      for (const node of nodes) if (node) this.children.push(node);
    }
    get firstChild() {
      return this.children[0] ?? null;
    }
    get textContent(): string {
      return this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("");
    }
  }
  class DomNode {}
  class DomElement extends DomNode {}
  class DomHTMLElement extends DomElement {}
  class DomInput extends DomHTMLElement {}
  globalThis.Node = DomNode as unknown as typeof Node;
  globalThis.Element = DomElement as unknown as typeof Element;
  globalThis.HTMLElement = DomHTMLElement as unknown as typeof HTMLElement;
  globalThis.HTMLInputElement = DomInput as unknown as typeof HTMLInputElement;
  globalThis.document = { createElement: (tag: string) => new El(tag) } as unknown as Document;
  const paint = (text: string) => {
    const state = EditorState.create({ doc: text, extensions: [markdownSyntax, footnotesField, readingMode.of(true)] });
    const host = { state: EditorState.create({ doc: "host\n" }) } as EditorView;
    const decos = footnoteDecorations(state, host, [{ from: 0, to: text.length }], [], true);
    const parent = new El("div");
    const painted: Painted = { state, decos: Decoration.set(decos, true), view: host, widgets: [] };
    paintLines(painted, parent as unknown as HTMLElement);
    return parent;
  };
  try {
    const followed = paint("See [^a].\n\n[^a]: body\n\nAfter the note.\n");
    expect(followed.textContent).toContain("After the note.");
    expect(followed.textContent).toContain("body");
    const ended = paint("See [^a].\n\n[^a]: body\n");
    expect(ended.textContent).toContain("body");
    expect(ended.textContent).not.toContain("After");
  } finally {
    globalThis.document = previous;
    globalThis.HTMLInputElement = previousInput;
    globalThis.HTMLElement = previousHTML;
    globalThis.Element = previousElement;
    globalThis.Node = previousNode;
  }
});

test("identical callouts keep their own numbers, and an unchanged block refreshes when numbers change", () => {
  const raw = "> [!note] Title\n> Also [^a] here.";
  const doubled = `${raw}\n\n${raw}\n\n[^a]: The source.\n`;
  const parent = EditorState.create({ doc: doubled, extensions: [markdownSyntax, footnotesField] });
  const body = calloutBody(raw);
  const bodyState = EditorState.create({ doc: body, extensions: [markdownSyntax, footnotesField] });
  const view = { state: parent } as EditorView;
  const first = doubled.indexOf(raw);
  const second = doubled.indexOf(raw, first + raw.length);
  const marks = (origin: number) =>
    withCalloutFootnotes(raw, "body", parent, () => footnoteDecorations(bodyState, view, [{ from: 0, to: body.length }], [], true), origin)
      .filter((d) => d.value.spec.widget?.n)
      .map((d) => [d.value.spec.widget!.n, d.value.spec.widget!.ordinal]);
  expect(marks(first)).toEqual([[1, 0]]);
  expect(marks(second)).toEqual([[1, 1]]);

  const callout = "> [!note] Title\n> Keep [^a] here.";
  const table = "| cell [^a] |\n| --- |\n| more |";
  const blockWidgets = (state: EditorState) => {
    const found: { name: string; fnKey: string; origin: number }[] = [];
    for (const set of state.facet(EditorView.decorations)) {
      if (typeof set === "function") continue;
      set.between(0, state.doc.length + 1, (_from, _to, deco) => {
        const widget = deco.spec.widget as { fnKey?: string; origin?: number; constructor: { name: string } } | null | undefined;
        if (!widget || !("fnKey" in widget)) return;
        found.push({ name: widget.constructor.name, fnKey: widget.fnKey ?? "", origin: widget.origin ?? -1 });
      });
    }
    return found;
  };
  const open = (text: string) => {
    let state = EditorState.create({ doc: text, extensions: [markdownSyntax, footnotesField, blocks, readingMode.of(true)] });
    ensureSyntaxTree(state, state.doc.length);
    state = state.update({}).state;
    return { state, found: blockWidgets(state) };
  };
  const beforeCallout = open(`${callout}\n\n[^a]: Src.\n`);
  const callouts = beforeCallout.found.filter((w) => w.name === "CalloutWidget");
  expect(callouts).toHaveLength(1);
  expect(callouts[0].fnKey).toContain(":0:");
  const added = beforeCallout.state.update({ changes: { from: 0, to: 0, insert: "See [^a].\n\n" } });
  const afterCallout = blockWidgets(added.state).filter((w) => w.name === "CalloutWidget");
  expect(afterCallout).toHaveLength(1);
  expect(afterCallout[0].fnKey).not.toBe(callouts[0].fnKey);
  expect(afterCallout[0].fnKey).toContain(":1:");

  const beforeTable = open(`${table}\n\n[^a]: Src.\n`);
  const tables = beforeTable.found.filter((w) => w.name === "TableWidget");
  expect(tables).toHaveLength(1);
  const tableAdded = beforeTable.state.update({ changes: { from: 0, to: 0, insert: "See [^a].\n\n" } });
  const tableKey = blockWidgets(tableAdded.state).find((w) => w.name === "TableWidget")?.fnKey ?? "";
  expect(tableKey).not.toBe(tables[0].fnKey);
  expect(tableKey).toContain(":1:");

  const pair = open(doubled);
  const both = pair.found.filter((w) => w.name === "CalloutWidget");
  expect(both.map((w) => w.origin)).toEqual([first, second]);
  expect(both[0].fnKey).not.toBe(both[1].fnKey);
});

test("typing inside a definition does not rescan, and reading view with many footnotes stays cheap", () => {
  const lines = ["See [^a].", "", "[^a]: hello source"];
  for (let i = 0; i < 4000; i++) lines.push(`line ${i} ordinary`);
  const text = lines.join("\n");
  const state = EditorState.create({ doc: text, extensions: [footnotesField] });
  const before = footnoteScans;
  const at = text.indexOf("hello") + 1;
  const tr = state.update({ changes: { from: at, to: at, insert: "X" } });
  const next = tr.state.field(footnotesField).index;
  expect(footnoteScans).toBe(before);
  sameIndex(next, scanFootnotes(tr.newDoc.toString()));
  expect(next.defs[0].body).toBe("hXello source");

  const inline = "See ^[hello] there.\n";
  const inlineState = EditorState.create({ doc: inline, extensions: [footnotesField] });
  const inlineBefore = footnoteScans;
  const inlineAt = inline.indexOf("hello") + 1;
  const inlineTr = inlineState.update({ changes: { from: inlineAt, to: inlineAt, insert: "X" } });
  expect(footnoteScans).toBe(inlineBefore);
  sameIndex(inlineTr.state.field(footnotesField).index, scanFootnotes(inlineTr.newDoc.toString()));

  const many: string[] = [];
  for (let i = 0; i < 400; i++) many.push(`Cite [^n${i}].`, "", `[^n${i}]: body ${i}`, "");
  const big = many.join("\n");
  const started = performance.now();
  const reading = editor(big, 0, true);
  const shown = widgets(reading.lp.decorations, reading.view.state.doc.length).filter((w) => w.n);
  expect(shown).toHaveLength(400);
  expect(performance.now() - started).toBeLessThan(500);
  const listed = widgets(reading.view.state.field(footnotesField).blocks, reading.view.state.doc.length).find((w) => w.name === "FootnoteSectionWidget");
  expect(listed?.from).toBe(reading.view.state.doc.length);
});
