import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, type ViewUpdate } from "@codemirror/view";
import { expect, test } from "vitest";
import { blocks } from "./blocks";
import { calloutBody } from "./callouts";
import { footnoteBackPos, scan, splitClusters, footnoteDecorations, footnoteInScope, footnoteJump, footnotePaintFor, footnotesField, readingBackOrdinals, withCalloutFootnotes, withFootnotePaint, withFootnoteSlice } from "./footnoteView";
import { advanceFootnotes, footnoteScans, scanFootnotes, type FootnoteIndex } from "./footnotes";
import { LivePreview } from "./livePreview";
import { embedChain, paintLines, readingMode, type Painted } from "./render";
import { markdownSyntax } from "./syntax";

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
  globalThis.document = {
    createElement: (tag: string) => new El(tag),
    createTextNode: (text: string) => {
      const node = new El("#text");
      node.append(text);
      return node;
    },
  } as unknown as Document;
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

test("a line of unclosed footnote openers stays linear", () => {
  const tail = "\n\n[^a]\n\n[^a]: yes\n";
  const plain = "^[".repeat(20000) + tail;
  const named = "[^".repeat(20000) + "\n";
  const fenced = "```\n" + "^[".repeat(20000) + "\n```" + tail;
  const started = performance.now();
  const found = scanFootnotes(plain);
  const namedAt = performance.now();
  scanFootnotes(named);
  const fencedAt = performance.now();
  const masked = scanFootnotes(fenced);
  const done = performance.now();
  expect(done - started).toBeLessThan(250);
  expect(namedAt - started).toBeLessThan(150);
  expect(fencedAt - namedAt).toBeLessThan(150);
  expect(done - fencedAt).toBeLessThan(150);
  expect(found.refs.map((r) => [r.label, r.n])).toEqual([["a", 1]]);
  expect(masked.refs.map((r) => r.label)).toEqual(["a"]);
  expect(scanFootnotes("See ^[foo [^x] bar] end.\n").refs.map((r) => r.body)).toEqual(["foo [^x] bar"]);
});

test("mixed code and math stays linear", () => {
  const line = "code: `x`, math: $y$\n";
  const note = (n: number) => line.repeat(n) + "[^a]\n\n[^a]: yes\n";
  const t1 = performance.now();
  const small = scanFootnotes(note(1500));
  const d1 = performance.now() - t1;
  const t2 = performance.now();
  const large = scanFootnotes(note(6000));
  const d2 = performance.now() - t2;
  expect(small.refs.map((r) => r.n)).toEqual([1]);
  expect(large.refs.map((r) => r.n)).toEqual([1]);
  expect(large.refs[0].from).toBeGreaterThan(small.refs[0].from);
  expect(d2).toBeLessThan(d1 * 8 + 80);
});

test("one long line with many code spans stays linear", () => {
  const tail = "\n\n[^a]\n\n[^a]: yes\n";
  const cases: [string, (n: number) => string][] = [
    ["closer after the spans", (n) => "`x` ".repeat(n) + "]" + tail],
    ["dollar after the spans", (n) => "`x` ".repeat(n) + "$" + tail],
    ["openers inside the spans", (n) => "`[^a`".repeat(n) + "]" + tail],
    ["unclosed labels before a span", (n) => "[^a".repeat(n) + "`x` ]" + tail],
    ["unclosed labels before a space", (n) => "[^a".repeat(n) + " ]" + tail],
    ["openers in separate spans", (n) => "`[^a`x".repeat(n) + "]" + tail],
  ];
  // The fastest of three runs, so one pause does not decide the result.
  const fastest = (text: string) => {
    let best = Infinity;
    let result = scanFootnotes(text);
    for (let k = 0; k < 3; k++) {
      const t = performance.now();
      result = scanFootnotes(text);
      best = Math.min(best, performance.now() - t);
    }
    return { best, result };
  };
  // 16 times the text: about 16 times the time when linear, 256 times when quadratic.
  for (const [name, make] of cases) {
    const a = fastest(make(2000));
    const b = fastest(make(32000));
    expect(a.result.refs.map((r) => r.label), name).toEqual(["a"]);
    expect(b.result.refs.map((r) => r.label), name).toEqual(["a"]);
    expect(b.best, name).toBeLessThan(a.best * 32 + 30);
  }
});

test("incremental index matches a fresh parse when a marker or a math block appears", () => {
  const opened = edited("\\^[body]\n", { from: 0, to: 1, insert: "" });
  expect(opened.fresh.refs.map((r) => r.body)).toEqual(["body"]);
  expect(opened.scans).toBeGreaterThan(opened.before);

  const joined = edited("^x[body]\n", { from: 1, to: 2, insert: "" });
  expect(joined.fresh.refs.map((r) => r.body)).toEqual(["body"]);

  const spaced = [" $$", "[^a]", "", "[^a]: yes", "$$"].join("\n");
  const released = edited(spaced, { from: 0, to: 0, insert: "a" });
  expect(released.fresh.refs.map((r) => r.n)).toEqual([1]);
  expect(released.fresh.defs[0].body).toBe("yes");
  expect(scanFootnotes(spaced).refs).toEqual([]);
});

test("a math delimiter inside a comment or frontmatter does not mask the rest of the note", () => {
  const comment = ["%%", "$$", "%%", "", "See [^a].", "", "[^a]: yes"].join("\n");
  const front = ["---", "$$", "---", "", "See [^a].", "", "[^a]: yes"].join("\n");
  for (const text of [comment, front]) {
    const found = scanFootnotes(text);
    expect(found.refs.map((r) => r.n)).toEqual([1]);
    expect(text.slice(found.refs[0].from, found.refs[0].to)).toBe("[^a]");
    expect(found.defs[0].body).toBe("yes");
  }
});

test("embedded callouts and tables keep that note's numbers, and back-links skip hidden citations", () => {
  const hostText = "Host [^a].\n\n[^a]: host body\n";
  const table = "| cell [^b] |\n| --- |\n| x |";
  const raw = "> [!note] T\n> Callout [^a].";
  const nestedRaw = ["> [!note] T", "> " + table.split("\n")[0], "> " + table.split("\n")[1], "> " + table.split("\n")[2]].join("\n");
  const embed = ["Embed [^a] and [^b].", "", raw, "", table, "", nestedRaw, "", "[^a]: embed A", "[^b]: embed B"].join("\n");
  const host = EditorState.create({ doc: hostText, extensions: [markdownSyntax, footnotesField] });
  const embedState = EditorState.create({ doc: embed, extensions: [markdownSyntax, footnotesField, embedChain.of(["Inner.md"])] });
  const view = { state: host } as EditorView;
  const body = calloutBody(raw);
  const bodyState = EditorState.create({ doc: body, extensions: [markdownSyntax, footnotesField, embedChain.of(["Inner.md"])] });
  const marks = withCalloutFootnotes(raw, "body", embedState, () => footnoteDecorations(bodyState, view, [{ from: 0, to: body.length }], [], true), embed.indexOf(raw));
  expect(marks.find((d) => d.value.spec.widget?.n)?.value.spec.widget).toMatchObject({ n: 1, embedded: true, preview: { body: "embed A" } });

  const tableState = EditorState.create({ doc: table, extensions: [markdownSyntax, footnotesField, embedChain.of(["Inner.md"])] });
  const cells = withFootnoteSlice(embed.indexOf(table), table.length, embedState, () => footnoteDecorations(tableState, view, [{ from: 0, to: table.length }], [], true));
  expect(cells.find((d) => d.value.spec.widget?.n)?.value.spec.widget).toMatchObject({ n: 2, embedded: true, preview: { body: "embed B" } });

  const nestedBody = calloutBody(nestedRaw);
  const nestedState = EditorState.create({ doc: nestedBody, extensions: [markdownSyntax, footnotesField, embedChain.of(["Inner.md"])] });
  const nested = withCalloutFootnotes(nestedRaw, "body", embedState, () => {
    const from = nestedBody.indexOf("|");
    const paint = footnotePaintFor(nestedState, from, from + table.length);
    expect(paint?.navEmbed).toBe(true);
    return paint ? withFootnotePaint(paint, () => footnoteDecorations(tableState, view, [{ from: 0, to: table.length }], [], true)) : [];
  }, embed.indexOf(nestedRaw));
  expect(nested.find((d) => d.value.spec.widget?.n)?.value.spec.widget).toMatchObject({ n: 2, embedded: true, preview: { body: "embed B" } });

  const hidden = ["See [^a].", "", "[^a]: cites [^b].", "[^b]: shown", "[^c]: hidden [^a]"].join("\n");
  const index = scanFootnotes(hidden);
  expect(readingBackOrdinals(index, 1)).toEqual([0]);
  expect(readingBackOrdinals(index, 2)).toEqual([0]);
  const dup = ["[^a]", "", "[^a]: cites [^b]", "[^a]: dup [^b]", "[^b]: bee"].join("\n");
  expect(readingBackOrdinals(scanFootnotes(dup), 2)).toEqual([0]);

  const hostEl = { closest: () => null };
  const outer = { closest: () => outer };
  const inner = { closest: () => inner };
  expect(footnoteInScope(hostEl as unknown as Element, null)).toBe(true);
  expect(footnoteInScope(outer as unknown as Element, null)).toBe(false);
  expect(footnoteInScope(inner as unknown as Element, outer as unknown as ParentNode)).toBe(false);
  expect(footnoteInScope(outer as unknown as Element, outer as unknown as ParentNode)).toBe(true);
});

test("typing at the end of a note full of callouts and tables stays cheap", () => {
  const parts: string[] = [];
  for (let i = 0; i < 200; i++) {
    parts.push(`[^n${i}]`, "", `> [!note] C${i}`, `> body [^n${i}]`, "", `| c [^n${i}] |`, `| --- |`, `| z |`, "", `[^n${i}]: body ${i}`, "");
  }
  parts.push("tail");
  const text = parts.join("\n");
  let state = EditorState.create({ doc: text, extensions: [markdownSyntax, footnotesField, blocks, readingMode.of(true)] });
  ensureSyntaxTree(state, state.doc.length);
  state = state.update({}).state;
  const before = footnoteScans;
  const started = performance.now();
  const tr = state.update({ changes: { from: state.doc.length, to: state.doc.length, insert: "x" } });
  tr.state.field(footnotesField);
  tr.state.facet(EditorView.decorations);
  expect(performance.now() - started).toBeLessThan(250);
  expect(footnoteScans).toBe(before);
  const view = { state: tr.state } as EditorView;
  const drew = performance.now();
  footnoteDecorations(tr.state, view, [{ from: tr.state.doc.length - 4, to: tr.state.doc.length }], [], true);
  expect(performance.now() - drew).toBeLessThan(40);
});

test("a marker is kept with its word: the word before it and the punctuation after it share one no-wrap mark", () => {
  const text = "Some words over months, not days.[^a], and more.[^a]\n\nLone [^a]\n\n[^a]: The source.\n";
  const kept = (caret: number) => widgets(editor(text, caret).lp.decorations, text.length).filter((w) => w.class === "cm-footnote-keep").map((w) => text.slice(w.from, w.to));
  expect(kept(text.length - 3)).toEqual(["days.[^a],", "more.[^a]"]);
  // The marker the caret is on shows its source, and is not drawn: no mark for it. A marker with no word beside it has none.
  expect(kept(text.indexOf("[^a]") + 2)).toEqual(["more.[^a]"]);
});

test("a marker keeps whole characters, and in a script that breaks between any two only the one beside it", () => {
  const text = "中文中文。[^a]中文 and 😀😀[^a]😀😀 end\n\n[^a]: The source.\n";
  const kept = widgets(editor(text, text.length - 3).lp.decorations, text.length).filter((w) => w.class === "cm-footnote-keep").map((w) => text.slice(w.from, w.to));
  expect(kept).toEqual(["。[^a]", "😀😀[^a]😀😀"]);
  expect(kept.every((k) => [...k].join("") === k && !/[\uDC00-\uDFFF]/.test(k[0]) && !/[\uD800-\uDBFF]/.test(k[k.length - 1]))).toBe(true);
  const han = "中文[^a]\n\n[^a]: x\n";
  expect(widgets(editor(han, han.length - 2).lp.decorations, han.length).filter((w) => w.class === "cm-footnote-keep").map((w) => han.slice(w.from, w.to))).toEqual(["文[^a]"]);
});

// The ranges the keep marks cover, for the text before a resolved marker, with Intl.Segmenter and with the fallback.
function keeps(text: string, withFallback = true) {
  const full = `${text}\n\n[^a]: x\n`;
  const run = (native: boolean) => {
    scan.native = native;
    try { return widgets(editor(full, full.length - 2).lp.decorations, full.length).filter((w) => w.class === "cm-footnote-keep").map((w) => ({ from: w.from, to: w.to, text: full.slice(w.from, w.to) })); } finally { scan.native = true; }
  };
  const native = run(true), fallback = withFallback ? run(false) : native;
  // The fallback only breaks where it can prove a break, so its marks cover at least what the native ones do, and start on a
  // boundary Intl.Segmenter agrees with.
  const boundaries = new Set<number>([full.length]);
  let at = 0;
  for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(full)) { boundaries.add(at); at += part.segment.length; }
  for (const range of native) expect(boundaries.has(range.from), `the native mark starts on a native boundary (${range.from}, ${JSON.stringify(range.text.slice(0, 12))})`).toBe(true);
  expect(fallback.length, "the fallback marks the same places").toBe(native.length);
  fallback.forEach((range, i) => {
    expect(range.text.endsWith(native[i].text), `the fallback's mark holds the native one (${JSON.stringify(range.text.slice(0, 12))})`).toBe(true);
    expect(boundaries.has(range.from), "and starts on a native boundary").toBe(true);
  });
  return native.map((range) => range.text);
}

test("a marker's range starts and ends on whole user-visible characters, also at the caps", () => {
  const keep = keeps;
  // A Thai base with its tone mark is one character: the range does not start between them.
  expect(keep("ก้[^a]")).toEqual(["ก้[^a]"]);
  // A combining mark stays with its letter, also at the 24-character cap.
  expect(keep("e\u0301[^a]")).toEqual(["e\u0301[^a]"]);
  expect(keep(`${"e\u0301".repeat(30)}[^a]`)).toEqual([`${"e\u0301".repeat(24)}[^a]`]);
  // Pairs and joined emoji: the range holds whole ones only.
  expect(keep(`${"😀".repeat(60)}[^a]`)).toEqual([`${"😀".repeat(24)}[^a]`]);
  const family = "👨\u200d👩\u200d👧";
  expect(keep(`${family.repeat(12)}[^a]${family}`)).toEqual([`${family.repeat(12)}[^a]${family}`]);
  expect(keep(`${family.repeat(30)}[^a]`)).toEqual([`${family.repeat(24)}[^a]`]);
  // A run of flags, odd in length, from the line's start or after a space: a flag is never cut between its halves.
  const flag = "🇺🇸";
  expect(keep(`${"x".repeat(150)}${flag.repeat(50)}🇺[^a]`)).toEqual([`${flag.repeat(23)}🇺[^a]`]);
  expect(keep(`ab ${flag.repeat(50)}🇺[^a]`)).toEqual([`${flag.repeat(23)}🇺[^a]`]);
  // A space and the mark after it are one character: the range does not start between them.
  expect(keep("a \u0301[^a]")).toEqual([]);
  // A skin tone stays with its emoji; a Devanagari conjunct is one character at the cap; a Latin letter after a virama is not
  // part of it; a stack of Prepend characters belongs to the letter after it; other marks may sit before a joiner.
  expect(keep("👍🏽[^a]")).toEqual(["👍🏽[^a]"]);
  expect(keep(`क्\u200dष${"x".repeat(23)}[^a]`)).toEqual([`क्\u200dष${"x".repeat(23)}[^a]`]);
  expect(keep(`क्a${"x".repeat(23)}[^a]`)).toEqual([`a${"x".repeat(23)}[^a]`]);
  expect(keep(`\u0600\u0600a${"x".repeat(23)}[^a]`)).toEqual([`\u0600\u0600a${"x".repeat(23)}[^a]`]);
  expect(keep(`👩\u0301\u200d👩${"x".repeat(23)}[^a]`)).toEqual([`👩\u0301\u200d👩${"x".repeat(23)}[^a]`]);
  expect(keep(`👩\u0903\u200d👩${"x".repeat(23)}[^a]`)).toEqual([`👩${"x".repeat(23)}[^a]`]);
  expect(keep(`क्\u200cष${"x".repeat(23)}[^a]`)).toEqual([`ष${"x".repeat(23)}[^a]`]);
  expect(keep(`क्अ${"x".repeat(23)}[^a]`)).toEqual([`अ${"x".repeat(23)}[^a]`]);
  expect(keep(`\u{110BD}a${"x".repeat(23)}[^a]`)).toEqual([`\u{110BD}a${"x".repeat(23)}[^a]`]);
  // A line longer than the 400 units looked at: the text is read from the first place in them that is proved to be a
  // boundary, so a long unspaced run keeps its last characters in any script...
  expect(keep(`${"中".repeat(401)}[^a]`)).toEqual(["中[^a]"]);
  expect(keep(`${"x".repeat(500)}[^a]`)).toEqual([`${"x".repeat(24)}[^a]`]);
  expect(keep(`${"я".repeat(401)}[^a]`)).toEqual([`${"я".repeat(24)}[^a]`]);
  expect(keep(`${"é".repeat(401)}[^a]`)).toEqual([`${"é".repeat(24)}[^a]`]);
  // Marked text too: a break before a letter that follows a mark is proved (no context joins them), so the window restarts
  // within its first characters and the suffix is kept, in Thai and in decomposed Latin.
  expect(keep(`${"ก้".repeat(225)}[^a]`)).toEqual(["ก้[^a]"]);
  expect(keep(`${"e\u0301".repeat(225)}[^a]`)).toEqual([`${"e\u0301".repeat(24)}[^a]`]);
  // Hangul LV and a Kirat Rai vowel are one character where the segmenter knows Unicode 16 (LV × V): the range holds both or,
  // on an older one, starts at the vowel; never inside the cluster.
  const kirat = splitClusters("가\u{16D63}").length === 1;
  expect(keep(`${"e\u0301".repeat(225)}가\u{16D63}${"x".repeat(23)}[^a]`)).toEqual([`${kirat ? "가" : ""}\u{16D63}${"x".repeat(23)}[^a]`]);
  // A window where every earlier place is joined (Prepend letters join what follows) and the first candidate is inside that
  // cluster: Hangul LV and the vowel, a conjunct whose mark comes before the consonant, a ZWJ before a pictograph. None of
  // them is a restart; the letters after the cluster are.
  // (The fallback cannot prove the break after the vowel, a supplementary letter, so it restarts one letter later: shorter
  // than the native mark, which `keeps` rejects; that case checks the native path alone.)
  const prepends = "\u0600".repeat(400);
  expect(keeps(`${prepends}가\u{16D63}${"x".repeat(23)}[^a]`, false)).toEqual([`${"x".repeat(23)}[^a]`]);
  expect(keep(`${prepends}क्\u0301क${"x".repeat(23)}[^a]`)).toEqual([`${"x".repeat(23)}[^a]`]);
  expect(keep(`${prepends}👩\u200d👩${"x".repeat(23)}[^a]`)).toEqual([`${"x".repeat(23)}[^a]`]);
  // Devanagari syllables, a consonant and a vowel sign: every pair across a syllable is a mark before a consonant, which a
  // virama out of sight could join. The consonant before the mark is in the window, so the segmenter is asked with it, and the
  // text keeps its suffix. (The fallback cannot tell a vowel sign from a virama without the conjunct data, so it keeps nothing
  // here; `keeps` checks the native path alone. The conjunct case above, `क्\u0301क` after Prepend letters, is the same lookup
  // with a virama in the run: still joined.)
  expect(keeps(`${"कु".repeat(225)}[^a]`, false)).toEqual([`${"कु".repeat(24)}[^a]`]);
  expect(keep(`${"x".repeat(600)}${flag.repeat(3)}🇺[^a]`)).toEqual([`${"x".repeat(20)}${flag.repeat(3)}🇺[^a]`]);
  // ...and a window with no such place (flags, joined emoji or marks alone) gives no mark, rather than a guess that could cut a
  // flag, a joined emoji or a base with its marks. A letter after it is a place.
  expect(keep(`${flag.repeat(150)}🇺[^a]`)).toEqual([]);
  expect(keep(`${flag.repeat(150)}x[^a]`)).toEqual(["x[^a]"]);
  expect(keep(`${flag.repeat(150)}\u0301[^a]`)).toEqual([]);
  expect(keep(`${flag.repeat(150)}\uff9e[^a]`)).toEqual([]);
  expect(keep(`${flag.repeat(150)}\u0301abc[^a]`)).toEqual(["abc[^a]"]);
  expect(keep(`${flag.repeat(150)}\uff9eabc[^a]`)).toEqual(["abc[^a]"]);
  expect(keep(`${"👩\u200d".repeat(250)}👩[^a]`)).toEqual([]);
  expect(keep(`${"👩\u200d".repeat(150)}👩[^a]`)).toEqual([]);
  // A letter after a joiner cannot continue an emoji sequence or a conjunct: it is a restart, and kept with the marker.
  expect(keep(`${"👩\u200d".repeat(150)}x[^a]`)).toEqual(["x[^a]"]);
  expect(keep(`${"y".repeat(100)}\u0600a${"\u0301".repeat(399)}[^a]`)).toEqual([]);
  // A long run of marks, with supplementary variation selectors or not, then letters: the letters are kept.
  expect(keep(`👩${"\u0301".repeat(500)}\u200d👩${"x".repeat(23)}[^a]`)).toEqual([`${"x".repeat(23)}[^a]`]);
  expect(keep(`👩${"\u{E0100}".repeat(300)}\u0301\u200d👩${"x".repeat(23)}[^a]`)).toEqual([`${"x".repeat(23)}[^a]`]);
  expect(keep(`👩${"\u0301".repeat(2500)}abc${"x".repeat(20)}[^a]`)).toEqual([`abc${"x".repeat(20)}[^a]`]);
});

test("without Intl.Segmenter a break is made only where one is proved: clusters may be longer, never split", () => {
  const tagged = "🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
  const corpus = [
    "🇺🇸🇺🇸🇺", "👍🏽e\u0301❤\ufe0f", `${tagged}x`, "👨\u200d👩\u200d👧!", "a\u200d👩", "क्\u200dषx", "क्\u200cष", "क्अ", "क्a",
    "\u1112\u1161\u11abx", "\u1100\u1161\u1100\u1161", "\u1100가", "\u0600a", "\u0600\u0600a", "\u{110BD}a", "👩\u0903\u200d👩", "👩\u0301\u200d👩",
    "ก\u0e33x", "a\uff9eb", "ab cd", "e\u0301\u0301x", "x \u0301y", "日本語、テスト", "!?,.:;", "1,234.5",
    // CR LF is one character; a Hangul syllable can join a vowel after it (Kirat Rai, Unicode 16); a mark or joiner breaks
    // only before a letter no context joins to it (not a conjunct's consonant, not a pictograph).
    "\r\n", "a\r\nb", "가\u{16D63}", "\u0600\u0600가\u{16D63}x", "ก้ก้", "e\u0301e\u0301", "👩\u200dx", "a\u0301क", "क्\u0301क", "क्\u200dक",
    "👩\u0301\u200d👩", "a\u{E0100}b", "👍🏽x",
  ];
  for (const text of corpus) {
    const native = splitClusters(text, true), fallback = splitClusters(text, false);
    expect(fallback.join(""), text).toBe(text);
    const nativeBreaks = new Set<number>(), fallbackBreaks = new Set<number>();
    let at = 0;
    for (const c of native) { nativeBreaks.add(at); at += c.length; }
    at = 0;
    for (const c of fallback) { fallbackBreaks.add(at); at += c.length; }
    for (const b of fallbackBreaks) expect(nativeBreaks.has(b), `${JSON.stringify(text)}: the fallback broke at ${b}, native did not`).toBe(true);
  }
  // Where nothing is in doubt the two agree.
  for (const text of ["ab cd", "日本語", "😀😀x", "1,234.5", "ก้ก้", "e\u0301e\u0301x", "👩\u200dx"]) expect(splitClusters(text, false), text).toEqual(splitClusters(text, true));
});
