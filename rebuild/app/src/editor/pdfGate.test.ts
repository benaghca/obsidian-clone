import { EditorState, type TransactionSpec } from "@codemirror/state";
import { expect, it } from "vitest";
import { gateEffects, pdfGate, releasePdfAt, waitingOf } from "./embeds";

const start = (doc: string) => EditorState.create({ doc, extensions: [pdfGate] });
const edit = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;
const texts = (s: EditorState) => waitingOf(s).map((w) => s.sliceDoc(w.from, w.to));

it("holds each PDF embed the user writes, one entry per embed, and nothing else", () => {
  let s = start("intro\n\nend");
  s = edit(s, { changes: { from: 6, insert: "![[Doc.pdf]]![[Broken.pdf|300]] and [[Note]] ![](a b.pdf) ![x](<c d.pdf>) ![[pic.png]]" }, userEvent: "input.paste" });
  expect(texts(s)).toEqual(["![[Doc.pdf]]", "![[Broken.pdf|300]]", "![x](<c d.pdf>)"]);
  // Ordinary typing elsewhere adds nothing and moves the entries along.
  s = edit(s, { changes: { from: 0, insert: "More " }, userEvent: "input.type" });
  expect(texts(s)).toEqual(["![[Doc.pdf]]", "![[Broken.pdf|300]]", "![x](<c d.pdf>)"]);
});

it("a change that touches an embed's source holds it: an edge deletion, an edit inside, a table's \\|", () => {
  let s = start("intro\n`![[A.pdf]]`\n| ![[B.pdf\\|200]] |\n");
  expect(waitingOf(s)).toEqual([]);
  s = edit(s, { changes: { from: 6, to: 7 }, userEvent: "delete.forward" });
  expect(texts(s)).toEqual(["![[A.pdf]]"]);
  s = edit(s, { changes: { from: s.doc.toString().indexOf("200"), insert: "1" }, userEvent: "input.type" });
  expect(texts(s)).toEqual(["![[A.pdf]]", "![[B.pdf\\|1200]]"]);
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

it("stays small and quick over a long, fragmented session", () => {
  let s = start(Array.from({ length: 2000 }, (_, i) => `line ${i} with some words`).join("\n"));
  const t0 = performance.now();
  for (let i = 0; i < 2000; i++) {
    const at = s.doc.line(1 + ((i * 7919) % 2000)).from;
    s = edit(s, i % 2 ? { changes: { from: at, insert: "x" }, userEvent: "input.type" } : { changes: { from: at, to: at + 1 }, userEvent: "delete.backward" });
  }
  expect(waitingOf(s)).toEqual([]);
  expect(performance.now() - t0).toBeLessThan(2000);
});
