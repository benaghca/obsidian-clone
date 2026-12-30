import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { type DecorationSet, EditorView } from "@codemirror/view";
import { expect, test, vi } from "vitest";
import { blocks } from "./blocks";
import { CalloutWidget, calloutBody, calloutHeader, calloutKind } from "./callouts";
import { embedPart, embedSection, embedSize, embedStopped, resetSize, resizedSize, splitSubpath } from "./embeds";
import { filesChanged } from "./livePreview";
import { editAt, toggledTask } from "./render";
import { markdownSyntax } from "./syntax";
import { alignments, splitRow, TableWidget } from "./tables";

test("margin clicks use the pointer's line, while clicks below the document reach its end", () => {
  const view = {
    state: { doc: { length: 100 } },
    posAtCoords: vi.fn(({ y }: { y: number }) => y < 80 ? 12 : 100),
    dispatch: vi.fn(),
    focus: vi.fn(),
  };
  for (const [y, anchor] of [[40, 12], [120, 100]]) {
    editAt(view as unknown as EditorView, { x: 8, y });
    expect(view.posAtCoords).toHaveBeenLastCalledWith({ x: 8, y }, false);
    expect(view.dispatch).toHaveBeenLastCalledWith({ selection: { anchor }, scrollIntoView: true, userEvent: "select.pointer" });
  }
  expect(view.focus).toHaveBeenCalledTimes(2);
});

test("callout headers: type, title and fold marker", () => {
  expect(calloutHeader("> [!note]")).toEqual({ type: "note", title: "", fold: "" });
  expect(calloutHeader(">[!TIP] Custom *title* ")).toEqual({ type: "tip", title: "Custom *title*", fold: "" });
  expect(calloutHeader("> [!warning]- Folded")).toEqual({ type: "warning", title: "Folded", fold: "-" });
  expect(calloutHeader("> [!faq]+")).toEqual({ type: "faq", title: "", fold: "+" });
  expect(calloutHeader("> just a quote")).toBeNull();
  expect(calloutHeader("> [!] empty")).toBeNull();
});

test("callout aliases share their type's icon and colour; unknown types look like a note", () => {
  expect(calloutKind("tldr")).toEqual(calloutKind("abstract"));
  expect(calloutKind("hint")).toEqual({ icon: "flame", color: "cyan" });
  expect(calloutKind("done")).toEqual({ icon: "check", color: "green" });
  expect(calloutKind("attention")).toEqual({ icon: "triangle-alert", color: "orange" });
  expect(calloutKind("error")).toEqual({ icon: "zap", color: "red" });
  expect(calloutKind("cite")).toEqual({ icon: "quote", color: "gray" });
  expect(calloutKind("todo")).toEqual({ icon: "circle-check", color: "blue" });
  expect(calloutKind("whatever")).toEqual(calloutKind("note"));
});

test("a callout's body loses its quote markers", () => {
  expect(calloutBody("> [!note] T\n> line one\n>  indented\n>\nlazy")).toBe("line one\n indented\n\nlazy");
});

test("table rows split at unescaped pipes; outer pipes are optional", () => {
  const cells = (line: string) => splitRow(line).map(({ from, to }) => line.slice(from, to));
  expect(cells("| a | **b** | c |")).toEqual(["a", "**b**", "c"]);
  expect(cells("a | b")).toEqual(["a", "b"]);
  expect(cells("| x \\| y |  |")).toEqual(["x \\| y", ""]);
  expect(cells("|single|")).toEqual(["single"]);
});

test("column alignment from the delimiter row", () => {
  expect(alignments("| :--- | :----: | ----: | --- |")).toEqual(["left", "center", "right", ""]);
  expect(alignments(":-:|-")).toEqual(["center", ""]);
});

test("embed sizes after the last pipe", () => {
  expect(embedSize("200")).toEqual({ alt: "", width: 200, height: undefined });
  expect(embedSize("200x100")).toEqual({ alt: "", width: 200, height: 100 });
  expect(embedSize("A caption|320")).toEqual({ alt: "A caption", width: 320, height: undefined });
  expect(embedSize("just alt text")).toEqual({ alt: "just alt text" });
  expect(embedSize("")).toEqual({ alt: "" });
});

test("embed targets and their sections", () => {
  expect(splitSubpath("Note#Heading")).toEqual(["Note", "Heading"]);
  expect(splitSubpath("Note")).toEqual(["Note", ""]);
  const text = "# Title\nintro\n## Second\nbody ^abc\nmore\n\n### Deeper\nx\n## Third\nend";
  expect(embedSection(text, "Second")).toEqual({ text: "## Second\nbody ^abc\nmore\n\n### Deeper\nx", line: 2 });
  expect(embedSection(text, "third")).toEqual({ text: "## Third\nend", line: 8 });
  expect(embedSection(text, "Missing")).toBeNull();
  expect(embedSection(text, "^abc")).toEqual({ text: "body\nmore", line: 3 });
  expect(embedSection("```\n# not a heading\n```\n# Real\nyes", "not a heading")).toBeNull();
});

test("an embed shows the section a link jumps to", () => {
  const hash = "## C# notes\nsharp", plain = "## C notes\nplain", under = "C notes\n---\nunderlined";
  expect(embedSection(`${hash}\n${plain}`, "C notes")).toEqual({ text: plain, line: 2 });
  expect(embedSection(`${hash}\n${plain}`, "C# notes")).toEqual({ text: hash, line: 0 });
  expect(embedSection(`${plain}\n${hash}`, "C notes")).toEqual({ text: plain, line: 0 });
  expect(embedSection(`${plain}\n${hash}`, "C# notes")).toEqual({ text: hash, line: 2 });
  expect(embedSection(`${hash}\n\n${under}\n### Deeper\n# Next`, "C notes")).toEqual({ text: `${under}\n### Deeper`, line: 3 });
  expect(embedSection(hash, "C notes")).toEqual({ text: hash, line: 0 });
  const caret = "Intro.\n\n^start pattern\n---\nbody\n\nText ^abc\n\nMore ^my_id";
  expect(embedSection(caret, "^start pattern")).toEqual({ text: caret.slice(8), line: 2 });
  expect(embedSection(caret, "^abc")?.text).toBe("Text");
  expect(embedSection(caret, "^my_id")?.text).toBe("More");
  expect(embedSection(caret, "^nope at all")).toBeNull();
});

test("an embedded block is not looked for in a heading's text", () => {
  expect(embedSection("^abc\n---\n\nHERE\n\n## abc\n\nReal block. ^abc\n", "^abc")).toEqual({ text: "Real block.", line: 7 });
  expect(embedSection("## ^abc\n\nReal block.\n\n^abc\n", "^abc")).toEqual({ text: "Real block.", line: 2 });
  expect(embedSection("^abc\nmore\n---\n\nReal block. ^abc", "^abc")).toEqual({ text: "Real block.", line: 4 });
  expect(embedSection("## Title ^abc\n\nLater. ^abc", "^abc")?.text).toBe("## Title");
  expect(embedSection("Title\n^abc\n---\n", "^abc")?.text).toBe("Title");
  // In another case, its own spelling taken off with it.
  expect(embedSection("^abc\n---\n\nHERE\n\n## abc\n\nReal block. ^AbC\n", "^abc")).toEqual({ text: "Real block.", line: 7 });
  expect(embedSection("^abc\n---\n\nHERE\n\nReal block.\n\n^AbC\n", "^abc")).toEqual({ text: "Real block.", line: 5 });
  expect(["^ABC", "^abc", "^Abc", "^aBC"].map((id) => embedSection("One. ^ABC\n\nTwo. ^abc\n\nThree.\n\n^Abc\n", id)?.text)).toEqual(["One.", "Two.", "Three.", "One."]);
  // No block has it: the heading that reads so.
  expect(embedSection("^abc\n---\nbody\n", "^abc")).toEqual({ text: "^abc\n---\nbody", line: 0 });
});

test("a standalone block id on line 1 resolves, and blank lines attach to the block above", () => {
  expect(embedSection("^abc\n\npara\n", "^abc")).toEqual({ text: "", line: 0 });
  expect(embedPart("---\ntags: [a]\n---\n^abc\n", "^abc")).toEqual({ text: "", line: 3 });
  expect(embedSection("para\n\n\n^abc\n", "^abc")).toEqual({ text: "para", line: 0 });
  expect(embedSection("para\n\n^abc\n", "^abc")).toEqual({ text: "para", line: 0 });
  expect(embedSection("\n^abc\n", "^abc")).toBeNull();
  expect(embedSection("\n\n^abc\npara\n", "^abc")).toBeNull();
});

test("a block id inside a code fence is ignored", () => {
  expect(embedSection("```\ncode ^abc\n```\npara ^abc\n", "^abc")).toEqual({ text: "para", line: 3 });
  expect(embedSection("~~~\n^abc\n~~~\npara\n\n^abc\n", "^abc")).toEqual({ text: "para", line: 3 });
  expect(embedSection("```\nonly ^abc\n```\n", "^abc")).toBeNull();
  expect(embedSection("````\ncode ^abc\n```\nstill ^abc\n````\npara ^abc\n", "^abc")).toEqual({ text: "para", line: 5 });
  expect(embedSection("~~~\n^abc\n```\npara ^abc\n~~~\nout ^abc\n", "^abc")).toEqual({ text: "out", line: 5 });
  expect(embedSection("```\none\n```\n```\ntwo\n```\n\n^abc\n", "^abc")?.text).toBe("```\ntwo\n```");
  // A longer closer still belongs to the shorter opener, and a content line
  // that starts with the marker is not the opener.
  expect(embedSection("before\n```\ncode\n````\n\n^abc\n", "^abc")?.text).toBe("```\ncode\n````");
  expect(embedSection("before\n~~~\ncode\n~~~~\n\n^abc\n", "^abc")?.text).toBe("~~~\ncode\n~~~~");
  expect(embedSection("```\n    ```\ncode\n```\n\n^abc\n", "^abc")?.text).toBe("```\n    ```\ncode\n```");
  expect(embedSection("```\n```foo`bar\ncode\n```\n\n^abc\n", "^abc")?.text).toBe("```\n```foo`bar\ncode\n```");
  expect(embedSection("```\ncode\n```\npara\n^abc\n", "^abc")?.text).toBe("para");
});

test("an embed stops at a cycle or five deep", () => {
  expect(embedStopped("A.md", "A.md", [])).toBe(true); // a note embedding itself
  expect(embedStopped("A.md", "A.md", ["B.md"])).toBe(true); // A → B → A
  expect(embedStopped("B.md", "A.md", ["B.md", "C.md"])).toBe(true);
  expect(embedStopped("C.md", "A.md", ["B.md"])).toBe(false);
  // chain is notes already drawn, not this embed: four deep still renders, five is the chip.
  expect(embedStopped("E.md", "A.md", ["B.md", "C.md", "D.md"])).toBe(false);
  expect(embedStopped("F.md", "A.md", ["B.md", "C.md", "D.md", "E.md"])).toBe(true);
  expect(embedStopped("F.md", "A.md", ["B.md", "C.md", "D.md", "E.md", "G.md"])).toBe(true);
});

test("a resized image's size, written as Obsidian writes it", () => {
  // ![[pic.png]] → ![[pic.png|358]], |200 and |100x30 → |358, a caption kept.
  expect([null, "200", "100x30", "caption", "caption|200", ""].map((t) => resizedSize(t, 358))).toEqual(["|358", "358", "358", "caption|358", "caption|358", "358"]);
  // ![alt](a.png) → ![alt|348](a.png), ![](a.png) → ![348](a.png), ![|80](a.png) → ![|128](a.png).
  expect([resizedSize("alt", 348), resizedSize("", 348), resizedSize("|80", 128)]).toEqual(["alt|348", "348", "|128"]);
});

test("ticking a task in an embedded note writes that line of the note", () => {
  const note = "---\ntags: [a]\n---\n# Tasks\n\n- [ ] first\n- [x] done\n> - [ ] quoted\n## Later\n1. [ ] numbered";
  // An embed shows the note without its frontmatter: its line 2 is the note's line 5.
  const all = embedPart(note, "")!;
  expect(all.line).toBe(3);
  const tick = (line: number) => {
    const t = toggledTask(note, line);
    return t && note.slice(0, t.at) + t.insert + note.slice(t.at + 1);
  };
  expect(tick(all.line + 2)?.split("\n")[5]).toBe("- [x] first");
  expect(tick(6)?.split("\n")[6]).toBe("- [ ] done");
  expect(tick(7)?.split("\n")[7]).toBe("> - [x] quoted");
  const later = embedPart(note, "Later")!;
  expect(tick(later.line + 1)?.split("\n")[9]).toBe("1. [x] numbered");
  expect(toggledTask(note, 3)).toBeNull(); // a heading
  // A line on its own, as a Live Preview checkbox ticks it.
  expect(toggledTask("  * [X] nested\t+ [ ] not this one", 0)).toEqual({ at: 5, insert: " " });
});

test("a task in a callout's body: body line k is line k + 1 of the callout, through callouts inside it", () => {
  const callout = "> [!note] Tasks\n> - [ ] one\n> > [!tip]\n> > - [x] two";
  const body = calloutBody(callout).split("\n");
  expect(body[0]).toBe("- [ ] one");
  expect(toggledTask(callout, 0 + 1)).toEqual({ at: callout.indexOf("[ ]") + 1, insert: "x" });
  // The inner callout starts on the body's line 1: its body's line 0 is the body's line 2, the callout's line 3.
  expect(calloutBody(body.slice(1).join("\n"))).toBe("- [x] two");
  expect(toggledTask(callout, 0 + 1 + 1 + 1)).toEqual({ at: callout.indexOf("[x]") + 1, insert: " " });
});

test("Reset size drops an image's size as Obsidian does", () => {
  // The embed, where its alt text or alias starts, and what that says (as ImageWidget has them).
  const reset = (embed: string, sizeAt: number, sizeText: string | null) => {
    const r = resetSize(embed, sizeAt, sizeText);
    return r && embed.slice(0, r.from) + r.insert + embed.slice(r.to);
  };
  expect(reset("![[pic.png|200]]", 11, "200")).toBe("![[pic.png]]");
  expect(reset("![[pic.png|caption|200]]", 11, "caption|200")).toBe("![[pic.png|caption]]");
  expect(reset("![alt|150](pic.png)", 2, "alt|150")).toBe("![alt](pic.png)");
  expect(reset("![150](pic.png)", 2, "150")).toBe("![](pic.png)");
  expect(reset("![[pic.png|100x50]]", 11, "100x50")).toBe("![[pic.png]]");
  expect(reset("![[pic.png]]", 10, null)).toBeNull();
  expect(reset("![alt](pic.png)", 2, "alt")).toBeNull();
});

test("filesChanged bumps the file version on tables and callouts with wikilinks or markdown links", () => {
  const doc = [
    "| Plain | Text |",
    "| ----- | ---- |",
    "| a     | b    |",
    "",
    "| Wiki | Link |",
    "| ---- | ---- |",
    "| [[Missing]] | [Missing](Missing.md) |",
    "",
    "> [!note] Links",
    "> See [[Missing]] and [Missing](Missing.md).",
    "",
  ].join("\n");
  let state = EditorState.create({ doc, extensions: [markdownSyntax, blocks] });
  ensureSyntaxTree(state, doc.length, 1000);
  const widgets = (s: EditorState) => {
    const out: (TableWidget | CalloutWidget)[] = [];
    for (const source of s.facet(EditorView.decorations)) {
      if (typeof source === "function") continue;
      (source as DecorationSet).between(0, s.doc.length, (_from, _to, deco) => {
        const w = deco.spec.widget;
        if (w instanceof TableWidget || w instanceof CalloutWidget) out.push(w);
      });
    }
    return out;
  };
  const before = widgets(state);
  expect(before).toHaveLength(3);
  state = state.update({ effects: filesChanged.of(null) }).state;
  const after = widgets(state);
  expect(after).toHaveLength(3);
  // Plain table with no links/embeds stays at version 0 (unchanged widget).
  expect(after[0]).toBe(before[0]);
  expect(after[0].files).toBe(0);
  // Link-bearing table and callout bump their file version so cached link styling refreshes.
  expect(after[1].files).toBeGreaterThan(before[1].files);
  expect(after[2].files).toBeGreaterThan(before[2].files);
});
