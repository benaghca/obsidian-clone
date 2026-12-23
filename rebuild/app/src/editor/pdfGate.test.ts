import { EditorState, type TransactionSpec } from "@codemirror/state";
import { expect, it, vi } from "vitest";
import { gateEffects, notePdfs, pdfGate, releasePdfAt, waitingOf } from "./embeds";
import { markdownSyntax } from "./syntax";

const start = (doc: string) => EditorState.create({ doc, extensions: [pdfGate] });
const edit = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;
const texts = (s: EditorState) => waitingOf(s).map((w) => s.sliceDoc(w.from, w.to));
const at = (s: EditorState, text: string, k = 0) => s.doc.toString().indexOf(text) + k;

it("holds each PDF embed the user writes, one entry per embed, and nothing else", () => {
  let s = start("intro\n\nend");
  s = edit(s, { changes: { from: 6, insert: "![[Doc.pdf]]![[Broken.pdf|300]] and [[Note]] ![](a b.pdf) ![x](<c d.pdf>) ![[pic.png]] ![scan](Scan.pdf 'Scan')" }, userEvent: "input.paste" });
  // `![x](<c d.pdf>)` is drawn as a PDF too (S1208 TC), so it is held; `![](a b.pdf)` is not a link.
  expect(texts(s)).toEqual(["![[Doc.pdf]]", "![[Broken.pdf|300]]", "![x](<c d.pdf>)", "![scan](Scan.pdf 'Scan')"]);
  // Ordinary typing elsewhere adds nothing and moves the entries along.
  s = edit(s, { changes: { from: 0, insert: "More " }, userEvent: "input.type" });
  expect(texts(s)).toEqual(["![[Doc.pdf]]", "![[Broken.pdf|300]]", "![x](<c d.pdf>)", "![scan](Scan.pdf 'Scan')"]);
});

it("an edit that makes an embed without touching its source holds it, near or far", () => {
  // The ` that opens code around it, deleted.
  let s = start("intro\n`![[A.pdf]]`\n");
  s = edit(s, { changes: { from: 6, to: 7 }, userEvent: "delete.forward" });
  expect(texts(s)).toEqual(["![[A.pdf]]"]);
  // A code fence deleted lines above a table.
  s = start("```\n\nintro\n\n| a |\n| --- |\n| ![scan](B.pdf 'B') |\n");
  s = edit(s, { changes: { from: 0, to: 4 }, userEvent: "delete.backward" });
  expect(texts(s)).toEqual(["![scan](B.pdf 'B')"]);
  // A list marker typed above a blank line: the indented line after it is no longer code.
  s = start("item\n\n    ![[C.pdf]]\n");
  s = edit(s, { changes: { from: 0, insert: "- " }, userEvent: "input.type" });
  expect(texts(s)).toEqual(["![[C.pdf]]"]);
});

it("reads a callout as its painter does: an edit that makes it paint a PDF holds that PDF, in either direction", () => {
  // ">     ![[A.pdf]]" under the header: the note's parse sees a paragraph with a PDF in it; the
  // body painter, without "> ", sees four spaces of indented code. Deleting the four spaces (right up
  // to the embed) makes the painter paint it, while the note's parse is unchanged there.
  let s = start("> [!note]\n>     ![[A.pdf]]\n\nend");
  const span = (st: EditorState) => [{ from: at(st, "![["), to: at(st, "]]", 2) }];
  expect(notePdfs(s.doc)).toEqual({ top: span(s), paint: [] });
  s = edit(s, { changes: { from: at(s, "![[") - 4, to: at(s, "![[") }, userEvent: "delete.backward" });
  expect(notePdfs(s.doc)).toEqual({ top: span(s), paint: span(s) });
  expect(texts(s)).toEqual(["![[A.pdf]]"]);
  // A ` in the title closed on the next line: one code span to the note, a PDF to the body painter.
  // Saved, it is in both readings' place as drawn and is not held by an edit elsewhere.
  s = start("> [!note] `label\n> ![[B.pdf]]`\n\nend");
  expect(notePdfs(s.doc)).toEqual({ top: [], paint: [{ from: at(s, "![["), to: at(s, "]]", 2) }] });
  s = edit(s, { changes: { from: s.doc.length, insert: " more" }, userEvent: "input.type" });
  expect(waitingOf(s)).toEqual([]);
  // Pasted, it is held.
  s = start("intro\n\n");
  s = edit(s, { changes: { from: 7, insert: "> [!note] `label\n> ![[B.pdf]]`\n\nend" }, userEvent: "input.paste" });
  expect(texts(s)).toEqual(["![[B.pdf]]"]);
  // A table in a callout's body is painted from its own text, mapped back through the "> ".
  s = start("> [!note] T\n> | a |\n> | --- |\n> | ![[C.pdf]] |\n");
  expect(notePdfs(s.doc).paint).toEqual([{ from: at(s, "![["), to: at(s, "]]", 2) }]);
});

it("stops parsing once the last .pdf is gone from the note", () => {
  const parse = vi.spyOn(markdownSyntax.language.parser, "parse");
  try {
    let s = start("intro\n\n![[A.pdf]] and ![[B.pdf]]\n\nend");
    s = edit(s, { changes: { from: 0, insert: "x" }, userEvent: "input.type" });
    expect(parse).toHaveBeenCalled();
    // The first PDF deleted: the other is still there, so the gate still reads the note.
    s = edit(s, { changes: { from: at(s, "![[A"), to: at(s, "![[B") }, userEvent: "delete.backward" });
    parse.mockClear();
    s = edit(s, { changes: { from: 0, insert: "y" }, userEvent: "input.type" });
    expect(parse).toHaveBeenCalled();
    // The last one's ".pdf" deleted a letter at a time: from then on, typing parses nothing.
    for (const ch of ["f", "d", "p"]) s = edit(s, { changes: { from: at(s, ch + "]]"), to: at(s, ch + "]]", 1) }, userEvent: "delete.backward" });
    expect(s.sliceDoc(at(s, "![["), at(s, "]]", 2))).toBe("![[B.]]");
    parse.mockClear();
    for (let i = 0; i < 20; i++) s = edit(s, { changes: { from: s.doc.length, insert: "z" }, userEvent: "input.type" });
    expect(parse).not.toHaveBeenCalled();
    // Typed back, it is read (and held) again.
    s = edit(s, { changes: { from: at(s, ".]]", 1), insert: "pdf" }, userEvent: "input.type" });
    expect(texts(s)).toEqual(["![[B.pdf]]"]);
  } finally {
    parse.mockRestore();
  }
});

it("an edit beside an embed already in the note holds nothing", () => {
  let s = start("intro\n![[Doc.pdf]]x\n\n| a | b |\n| --- | --- |\n| ![[R.pdf]] | x |\n");
  s = edit(s, { changes: { from: at(s, "]]x", 2), to: at(s, "]]x", 3) }, userEvent: "delete.backward" });
  s = edit(s, { changes: { from: at(s, "]]\n", 2), insert: "\nafter" }, userEvent: "input.type" });
  s = edit(s, { changes: { from: at(s, "| x |", 3), insert: " more" }, userEvent: "input.type" });
  s = edit(s, { changes: { from: 0, insert: "- " }, userEvent: "input.type" });
  expect(waitingOf(s)).toEqual([]);
});

it("keeps an entry only while it is a PDF embed: none for code, none left by an edit that undoes one", () => {
  let s = start("```\n\nx\n\n```\n");
  s = edit(s, { changes: { from: at(s, "x"), insert: "![[Doc.pdf]] " }, userEvent: "input.paste" });
  expect(waitingOf(s)).toEqual([]);
  s = start("a\n");
  s = edit(s, { changes: { from: 2, insert: "![[Doc.pdf]] ![s](B.pdf 'B')" }, userEvent: "input.paste" });
  expect(texts(s)).toEqual(["![[Doc.pdf]]", "![s](B.pdf 'B')"]);
  s = edit(s, { changes: { from: 2, to: 3 }, userEvent: "delete.forward" });
  s = edit(s, { changes: { from: at(s, ".pdf '"), to: at(s, ".pdf '", 4), insert: ".txt" }, userEvent: "input.type" });
  expect(waitingOf(s)).toEqual([]);
  // A fence typed above it makes it code: it goes.
  s = edit(s, { changes: { from: 0, insert: "```\n" }, userEvent: "input.paste" });
  s = edit(s, { changes: { from: s.doc.length, insert: "![[New.pdf]]" }, userEvent: "input.paste" });
  expect(waitingOf(s)).toEqual([]);
});

it("showing one embed lets go of that one only", () => {
  let s = start("x\n");
  s = edit(s, { changes: { from: 2, insert: "![[Doc.pdf]]![[Broken.pdf]]" }, userEvent: "input.paste" });
  const tr = s.update({ effects: releasePdfAt(waitingOf(s)[0]) });
  expect(gateEffects(tr)).toHaveLength(1);
  expect(texts(tr.state)).toEqual(["![[Broken.pdf]]"]);
});

it("a change from disk adds nothing, and drops only the embed it rewrites", () => {
  let s = start("x\n");
  s = edit(s, { changes: { from: 2, insert: "![[Doc.pdf]] ![[Broken.pdf]]" }, userEvent: "input.paste" });
  s = edit(s, { changes: { from: 5, to: 8, insert: "Two" }, userEvent: "external" });
  expect(texts(s)).toEqual(["![[Broken.pdf]]"]);
  s = edit(s, { changes: { from: 0, insert: "![[New.pdf]] " }, userEvent: "external" });
  expect(texts(s)).toEqual(["![[Broken.pdf]]"]);
});

it("stays small and quick over a long, fragmented session, with PDFs in the note or not", () => {
  // 2000 lines in paragraphs of four, the PDF embeds (if any) one per 100 lines.
  const note = (pdfs: boolean) => Array.from({ length: 2000 }, (_, i) => (i % 5 === 4 ? "" : pdfs && i % 100 === 51 ? `![[File ${i}.pdf]]` : `line ${i} with some words`)).join("\n");
  for (const pdfs of [false, true]) {
    let s = start(note(pdfs));
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) {
      const at = s.doc.line(1 + ((i * 7919) % 2000)).from;
      s = edit(s, i % 2 ? { changes: { from: at, insert: "x " }, userEvent: "input.type" } : { changes: { from: at, to: Math.min(at + 1, s.doc.line(1 + ((i * 7919) % 2000)).to) }, userEvent: "delete.backward" });
    }
    // One written, and kept through the rest.
    s = edit(s, { changes: { from: s.doc.line(1001).from, insert: "![[Late.pdf]] " }, userEvent: "input.paste" });
    for (let i = 0; i < 200; i++) s = edit(s, { changes: { from: s.doc.line(1 + ((i * 31) % 1999)).to, insert: "y" }, userEvent: "input.type" });
    const took = performance.now() - t0;
    expect(texts(s)).toEqual(["![[Late.pdf]]"]);
    console.log(`pdfGate: 1201 edits of a 2000-line note${pdfs ? " with 20 PDF embeds" : ""} in ${Math.round(took)} ms`);
    expect(took).toBeLessThan(3000);
  }
  // The worst case: one paragraph of 2000 lines, parsed again whole by every edit (as the editor's own parser does).
  let s = start(Array.from({ length: 2000 }, (_, i) => (i % 100 === 51 ? `![[File ${i}.pdf]]` : `line ${i} with some words`)).join("\n"));
  s = edit(s, { changes: { from: 0, insert: "x" }, userEvent: "input.type" });
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) s = edit(s, { changes: { from: s.doc.line(1 + ((i * 7919) % 2000)).from, insert: "x" }, userEvent: "input.type" });
  console.log(`pdfGate: one 2000-line paragraph with 20 PDF embeds, ${((performance.now() - t0) / 100).toFixed(2)} ms an edit`);
  expect(waitingOf(s)).toEqual([]);
});
