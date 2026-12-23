import { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { expect, test } from "vitest";
import { mathAt, mathTex } from "./mathSyntax";
import { markdownSyntax } from "./syntax";

function math(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: [markdownSyntax] });
  const out: string[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name === "InlineMath" || n.name === "MathBlock") out.push(`${n.name}:${mathTex(state.doc, n.node)}`);
    },
  });
  return out;
}

test("inline $...$ and \\(...\\)", () => {
  expect(math("a $E=mc^2$ b")).toEqual(["InlineMath:E=mc^2"]);
  expect(math("a \\(x+1\\) b")).toEqual(["InlineMath:x+1"]);
  expect(math("$a$ and $b$")).toEqual(["InlineMath:a", "InlineMath:b"]);
  expect(math("$$x^2$$ after on the line, then $y$")).toEqual(["InlineMath:x^2", "InlineMath:y"]);
});

test("money and stray dollars stay text", () => {
  expect(math("it costs $5 and $10")).toEqual([]);
  expect(math("one $ alone")).toEqual([]);
  expect(math("$ x$ and $x $")).toEqual([]);
  expect(math("escaped \\$a\\$ here")).toEqual([]);
  expect(math("empty $$ here")).toEqual([]);
});

test("a formula does not cross a line break", () => {
  expect(math("open $a\nb$ close")).toEqual([]);
});

test("code and comments are not math", () => {
  expect(math("`$a$` and ``$b$``")).toEqual([]);
  expect(math("```\n$a$\n$$\nx\n$$\n```")).toEqual([]);
  expect(math("%% $a$ %%")).toEqual([]);
});

test("$$ blocks: several lines, one line, and \\[ ... \\]", () => {
  expect(math("$$\nx^2\n$$")).toEqual(["MathBlock:\nx^2\n"]);
  expect(math("$$x^2$$")).toEqual(["MathBlock:x^2"]);
  expect(math("  $$ a $$  ")).toEqual(["MathBlock: a "]);
  expect(math("\\[\na\n\\]")).toEqual(["MathBlock:\na\n"]);
  expect(math("before\n\n$$\na\n$$\n\nafter $b$")).toEqual(["MathBlock:\na\n", "InlineMath:b"]);
});

test("an unclosed $$ is plain text and never swallows the note", () => {
  expect(math("$$\nx\n\nmore text with $a$")).toEqual(["InlineMath:a"]);
  expect(math("$$a$$ and more\n\n$$\nb\n$$")).toEqual(["InlineMath:a", "MathBlock:\nb\n"]);
});

test("a $$ block starts right under a line of text, and an unclosed one never pairs with a later $$", () => {
  expect(math("where\n$$\nx\n$$")).toEqual(["MathBlock:\nx\n"]);
  expect(math("- item\n$$\nx\n$$")).toEqual(["MathBlock:\nx\n"]);
  expect(math("$$\nopen\n\n$$\nb\n$$")).toEqual(["MathBlock:\nb\n"]);
  expect(math("$$\nopen\n\n```\n$$\n```")).toEqual([]);
  expect(math("$$\nopen\n```\nx\n$$\n```")).toEqual([]);
});

test("an edit that adds the closer parses the same as a fresh parse", () => {
  const before = EditorState.create({ doc: "$$\na\n\nb", extensions: [markdownSyntax] });
  const after = before.update({ changes: { from: before.doc.length, insert: "\n$$" } }).state;
  const fresh = EditorState.create({ doc: after.doc.toString(), extensions: [markdownSyntax] });
  const names = (st: EditorState) => {
    const out: string[] = [];
    syntaxTree(st).iterate({ enter: (n) => void out.push(`${n.name}@${n.from}-${n.to}`) });
    return out;
  };
  expect(names(after)).toEqual(names(fresh));
});

function incremental(before: string, change: { from: number; to?: number; insert: string }, expectBlock: boolean) {
  const old = EditorState.create({ doc: before, extensions: [markdownSyntax] });
  const after = old.update({ changes: change }).state;
  const fresh = EditorState.create({ doc: after.doc.toString(), extensions: [markdownSyntax] });
  const names = (st: EditorState) => {
    const out: string[] = [];
    syntaxTree(st).iterate({ enter: (n) => void out.push(`${n.name}@${n.from}-${n.to}`) });
    return out;
  };
  expect(names(after)).toEqual(names(fresh));
  expect(names(fresh).some((n) => n.startsWith("MathBlock")), after.doc.toString()).toBe(expectBlock);
}

test("typing or deleting a closer parses like a fresh parse, even past list and heading lines", () => {
  const a = "$$\nf = a\n+ b x\n";
  incremental(a, { from: a.length, insert: "$$" }, true);
  incremental(a + "$$", { from: a.length, to: a.length + 2, insert: "" }, false);
  const b = "text\n$$\na\n# h\n";
  incremental(b, { from: b.length, insert: "$$" }, true);
  incremental(b + "$$", { from: b.length, to: b.length + 2, insert: "" }, false);
});

test("a TeX line break before the closer does not hide it, and a %% comment stops the search", () => {
  expect(math("$$\na \\\\$$")).toEqual(["MathBlock:\na \\\\"]);
  expect(math("$$\nopen\n%%\nnote\n%%\nx\n$$")).toEqual([]);
});

test("\\[ in prose is an escaped bracket, not a block", () => {
  const names = (doc: string) => {
    const out: string[] = [];
    syntaxTree(EditorState.create({ doc, extensions: [markdownSyntax] })).iterate({ enter: (n) => void out.push(n.name) });
    return out;
  };
  expect(names("\\[x] note\n- a\n- b")).toContain("BulletList");
  expect(names("\\[x] note\n- a\n- b")).not.toContain("MathBlock");
  expect(names("text\n\\[x] note").filter((n) => n === "Paragraph")).toHaveLength(1);
  expect(math("\\[\na\n\\]")).toEqual(["MathBlock:\na\n"]);
  expect(math("\\[ x \\]")).toEqual(["MathBlock: x "]);
});

test("math under a list item is a block, up to where the item ends; in a quote it is not (S1208 TG)", () => {
  expect(math("- item\n  $$\n  a\n  $$\n- next")).toEqual(["MathBlock:\n  a\n  "]);
  expect(math("- item\n\n  $$a$$\n\n  more")).toEqual(["MathBlock:a"]);
  expect(math("1. item\n   - inner\n     $$\n     a\n     $$")).toEqual(["MathBlock:\n     a\n     "]);
  expect(math("- item\n\t$$\n\ta\n\t$$")).toEqual(["MathBlock:\n\ta\n\t"]);
  // The closer has left the item, the opener is on the bullet's line, or a quote is around it.
  expect(math("- item\n  $$\n  a\n$$").filter((m) => m.includes("  a"))).toEqual([]);
  expect(math("- $$\n  a\n  $$")).toEqual([]);
  expect(math("> $$\n> a\n> $$")).toEqual([]);
  expect(math("> - item\n>   $$\n>   a\n>   $$")).toEqual([]);
});

test("a formula under a list item parses the same as it is typed as afresh", () => {
  const a = "- item\n  $$\n  f = a\n  + b x\n";
  incremental(a, { from: a.length, insert: "  $$" }, true);
  incremental(a + "  $$", { from: a.length, to: a.length + 4, insert: "" }, false);
  incremental(a + "  $$\n- next\n\ntext", { from: a.length + 2, to: a.length + 4, insert: "" }, false);
  const b = "- one\n- two\n  $$\n  a\n  $$\n- three";
  incremental(b, { from: b.indexOf("$$"), to: b.indexOf("$$") + 2, insert: "" }, false);
  incremental("- one\n- two\n  $$\n  a\n  \n- three", { from: 24, insert: "$$" }, false);
  incremental("- one\n  $$\n  a\n$$", { from: 15, insert: "  " }, true);
});

test("mathAt finds the formula touching a position", () => {
  const state = EditorState.create({ doc: "a $x+1$ b\n\n$$\ny\n$$", extensions: [markdownSyntax] });
  expect(mathAt(state, 4)).toMatchObject({ tex: "x+1", display: false });
  expect(mathAt(state, 2)).toMatchObject({ tex: "x+1" });
  expect(mathAt(state, 0)).toBeNull();
  expect(mathAt(state, 14)).toMatchObject({ tex: "\ny\n", display: true });
});
