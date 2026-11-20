import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { expect, test } from "vitest";
import { calloutBody } from "./callouts";
import { footnoteDecorations, footnotesField, withCalloutFootnotes, withFootnoteSlice } from "./footnoteView";
import { advanceFootnotes, footnoteScans, scanFootnotes, type FootnoteIndex } from "./footnotes";
import { LivePreview } from "./livePreview";
import { readingMode } from "./render";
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

function widgets(set: { between: (from: number, to: number, f: (from: number, to: number, d: { spec: { widget?: { n?: number; ordinal?: number; constructor: { name: string } }; block?: boolean; class?: string } }) => void) => void }, len: number) {
  const out: { from: number; to: number; n?: number; ordinal?: number; name: string; block: boolean; class?: string }[] = [];
  set.between(0, len + 1, (from, to, d) => {
    const w = d.spec.widget;
    out.push({ from, to, n: w?.n, ordinal: w?.ordinal, name: w?.constructor.name ?? "", block: !!d.spec.block, class: d.spec.class });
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
  expect(widgets(away.view.state.field(footnotesField).blocks, doc.length)).toEqual([]);

  const onRef = editor(doc, doc.indexOf("[^a]"), false);
  const there = widgets(onRef.lp.decorations, doc.length);
  expect(there.some((w) => w.n === 1 && w.from === doc.indexOf("[^a]"))).toBe(false);
  expect(there.some((w) => w.class === "cm-formatting" && w.from === doc.indexOf("[^a]"))).toBe(true);
  const onLabel = editor(doc, doc.indexOf("[^a]:"), false);
  expect(widgets(onLabel.lp.decorations, doc.length).some((w) => w.class === "cm-formatting" && w.from === doc.indexOf("[^a]:"))).toBe(true);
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
