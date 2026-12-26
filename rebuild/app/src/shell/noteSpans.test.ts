import { EditorState, Text } from "@codemirror/state";
import { expect, test } from "vitest";
import { headingPos } from "../editor/headings";
import { blockIdStart } from "../editor/livePreview";
import { outgoingTargets } from "./linksTags";
import { spansIn, type NoteSpans } from "./noteSpans";

/** Which of a text's words "x1", "x2"… are code, or taken. */
const which = (is: (spans: NoteSpans, from: number) => boolean) => (text: string) => {
  const spans = spansIn(text);
  expect(spans.prose.length).toBe(text.length);
  return [...text.matchAll(/x\d/g)].filter((m) => is(spans, m.index)).map((m) => m[0]).join(" ");
};
const code = which(({ prose }, from) => prose.slice(from, from + 2) === "  "), taken = which((spans, from) => spans.taken(from, from + 2));

test("code is found as the notes' parser reads the whole note", () => {
  expect(code("x1\n```js\nx2\n```\nx3 `x4` x5 ``x6 ` x7`` x8\n")).toBe("x2 x4 x6 x7");
  expect(code("~~~\nx1\n```\nx2\n~~~\nx3\n")).toBe("x1 x2");
  expect(code("- item\n\n  ```\n  x1\n  ```\n  x2\n\n> ```\n> x3\n> ```\n> x4\n")).toBe("x1 x3");
  expect(code("x1\n\n    x2\n\n\tx3\n\nx4 `one\nx5` x6\n")).toBe("x2 x3 x5");
  expect(code("x1 ` x2\n\nx3 ` x4\n")).toBe("");
  expect(code("```\nx1")).toBe("x1");
});

test("Windows line ends and properties do not move or make code", () => {
  expect(code("x1\r\n```\r\nx2\r\n```\r\nx3 `x4`\r\n")).toBe("x2 x4");
  expect(code("---\na: |\n  ```\n  x1\n---\nx2\n```\nx3\n```\nx4\n")).toBe("x3");
});

// S1208 TD review r6.
test("a link or image is taken whole, over lines too; words in brackets alone are text", () => {
  expect(taken("[see\nx1](Plan-x2.md)\n\nx3\n")).toBe("x1 x2");
  expect(taken("> ![see\n> x1](<Plan x2.md>\n> \"x3\") x4\n")).toBe("x1 x2 x3");
  expect(taken("[![x1](x2.png)\nx3](x4.md) x5 [x6] [x7][ref]\n\n[ref]: x8.md\n")).toBe("x1 x2 x3 x4 x7 x8");
  expect(taken("[see\r\nx1](Plan-x2.md)\r\n\r\nx3\r\n")).toBe("x1 x2");
  // Brackets in the label, over lines and beside a list's next item.
  expect(taken("[see [v2]\nx1](Plan_(a)-x2.md 'its\nx3') x4\n")).toBe("x1 x2 x3");
  expect(taken("- [see x1\n- x2](Plan-x3.md)\n")).toBe("");
  expect(taken("[no\n\nx1](Plan-x2.md)\n")).toBe("");
});

// S1208 TD review r7.
test("a reference link or image is taken, by its label alone where the note defines it", () => {
  expect(taken("![see x1\nphoto][Plan-x2] x3\n\n[Plan-x2]: photo.png\n")).toBe("x1 x2 x2");
  expect(taken("[Plan-x1] ![Plan-x1] [plan-X1][] [Plan-x2] ![x3]\n\n[plan-X1]: a.md\n")).toBe("x1 x1");
  // The definition may come first, in a quote or a list; a label may go over lines, but one in code defines nothing.
  expect(taken("> [The  Plan-x1]: a.md\n\n[the\nplan-x1] and\n> see [the\n> plan-x1]\n")).toBe("x1 x1 x1");
  expect(taken("```\n[Plan-x1]: a.md\n```\n[Plan-x1] \\[x2]\n")).toBe("x1");
  // Brackets in its words, which the parser does not take for a link's.
  expect(taken("x1 [x2 [v2] x3 \\] ][Plan] x4 x5][Plan]\n\n[Plan]: a.md\n")).toBe("x2 x3");
  expect(taken("x1 [x2 [v2] x3][Plan]\n")).toBe("");
});

test("a footnote's mark is taken where the note defines it, its text is not", () => {
  expect(taken("see[^x1] [^x2] ^[x3]\n\n[^x1]: The x4 note\n")).toBe("x1 x1");
});

// S1208 TD review r12: a link there would leave no task, list, callout or block id.
test("a task's box, a list's number, a callout's type and a block's id are taken, their text is not", () => {
  // The marks are one letter or digit: every one taken, in its place.
  const marks = (text: string) => { const { taken } = spansIn(text); return [...text].map((c, i) => (/[a-z\d]/i.test(c) && taken(i, i + 1) ? c : "")).join(""); };
  for (const eol of ["\n", "\r\n"]) for (const [text, want] of [
    ["- [A] Review A\n", "A"], ["- [x] y x\n  - [z] z\n", "xz"], ["1. [A] A\n2) b\n", "1A2"], ["> - [A] A\n", "A"], ["---\na: 1\n---\n* [A] A\n", "A"],
    ["[A] A\n", ""], ["- [ ] A\n- A\n", ""], ["- [AB] A\n", ""], ["In 5. a\n", ""],
    ["> [!a] a\n> a\n", "a"], [">[!a]- a\n", "a"], ["[!a] a\n", ""], ["a ^a\n", "a"], ["a\n\n^a-b\n", "ab"], ["a^b ^a b\n", ""],
    // S1208 TD review r13: read as the editor and the parser read them.
    ["1. a\n2.", "12"], ["10)", "10"], ["1.\u00a0a\n", ""], ["- [A]\u00a0A\n", ""], ["- [A]\n", ""], ["- [A]\tA\n", "A"],
    [">\u00a0[!a] a\n", "a"], ["- > [!a] a\n", "a"], ["> > [!a] a\n", "a"], ["> a\n> [!a] a\n", ""], ["\u00a0> [!a] a\n", ""],
    // S1208 TD review r14: a plain quote, as Grove draws it.
    [">  [!a] a\n", ""], ["> [!b a] a\n", ""], ["> [!] a\n", ""], [">\t[!a]+ a\n", "a"],
  ]) expect(marks(text.replaceAll("\n", eol)), text).toBe(want);
});

// S1208 TD review r13.
test("a block's id is taken wherever a link to it or Reading view finds one", () => {
  const spaces = ["", " ", "\t", "\u00a0", " \u00a0 ", "\u1680", "\u2003", "\u2028", "\u202f", "\u3000", "\ufeff"];
  for (const eol of ["\n", "\r\n", "\r"]) for (const id of ["A", "a-1", "my_id", "\u0416"]) for (const before of ["Review ", "Review\u00a0", "", "> Review ", "- Review "]) for (const after of spaces) for (const end of [eol, eol + "More A", ""]) {
    const line = `${before}^${id}${after}`, text = `A${eol}${eol}${line}${end}`, at = text.indexOf("^") + 1, { taken } = spansIn(text), what = JSON.stringify(text);
    // After a nonbreaking space only Reading view finds an id, and only one of plain letters, digits and "-".
    if (before.endsWith("\u00a0") && !/^[a-zA-Z0-9-]+$/.test(id)) continue;
    expect(headingPos(EditorState.create({ doc: Text.of(text.split(/\r\n?|\n/)) }), `^${id}`) !== null || blockIdStart(line) >= 0, what).toBe(true);
    for (let i = 0; i < id.length; i++) expect(taken(at + i, at + i + 1), what).toBe(true);
    expect(taken(0, 1), what).toBe(false);
    if (end.endsWith("A")) expect(taken(text.length - 1, text.length), what).toBe(false);
  }
  // No id: more text after it, or an inline footnote.
  for (const text of ["Review ^A b\n", "Review ^A\u00a0b\n", "Review ^A\u2028b\n", "Review^A\n", "Review ^[A]\n"]) expect(spansIn(text).taken(text.indexOf("A"), text.indexOf("A") + 1), text).toBe(false);
});

test("addresses, HTML tags and math are taken, code too", () => {
  expect(taken('x1 https://a.b/x2 <a href="x3.md">x4</a> $x5$ `x6` x7\n')).toBe("x2 x3 x5 x6");
  expect(code('x1 https://a.b/x2 <a href="x3.md">x4</a> $x5$ `x6` x7\n')).toBe("x6");
});

test("outgoing targets are those outside code, as the whole note has it", () => {
  const of = (text: string) => outgoingTargets(spansIn(text));
  const pair = "[demo](Ghost.md) [[Two]]";
  expect(of(`${pair}\n`)).toEqual(["Ghost.md", "Two"]);
  expect(of(`> \`\`\`\n> ${pair}\n> \`\`\`\n\nsee \`code\n${pair}\` end\n\n${pair}\n`)).toEqual(["Ghost.md", "Two"]);
  expect(of(`- a\n\n  ~~~\n  ${pair}\n  ~~~\n\n    ${pair}\n`)).toEqual(["Ghost.md", "Two"]);
  expect(of("[`code`](A.md) [see\nmore](B.md) `[[no` [[C]]\n")).toEqual(["A.md", "B.md", "C"]);
  expect(of('---\nup: "[[Up]]"\n---\n[[A#h|b]] [[#here]] [web](https://a.b/c.md)\n')).toEqual(["Up", "A"]);
});
