import { indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { expect, test } from "vitest";
import { newlineAsIndented } from "./editor";
import { markdownSyntax } from "./syntax";

/** Enter at each "|" of `text`, with tabs as the unit (Grove's default). */
function enter(text: string): string {
  const parts = text.split("|"), carets: number[] = [];
  let at = 0;
  for (const part of parts.slice(0, -1)) carets.push((at += part.length));
  let state = EditorState.create({ doc: parts.join(""), selection: EditorSelection.create(carets.map((c) => EditorSelection.cursor(c))), extensions: [markdownSyntax, indentUnit.of("\t"), EditorState.tabSize.of(4), EditorState.allowMultipleSelections.of(true)] });
  newlineAsIndented({ state, dispatch: (tr) => { state = tr.state; } });
  let out = state.doc.toString();
  for (const r of [...state.selection.ranges].reverse()) out = `${out.slice(0, r.head)}|${out.slice(r.head)}`;
  return out;
}

test("Enter under code indented with spaces indents with spaces, not a tab (S1208 TG)", () => {
  expect(enter("```python\ndef f(x):\n    return x|\n```")).toBe("```python\ndef f(x):\n    return x\n    |\n```");
  expect(enter("```\n        a|b\n```")).toBe("```\n        a\n        |b\n```");
  expect(enter("```\n    if (x) {|}\n```")).toBe("```\n    if (x) {\n    |\n    }\n```");
  expect(enter("```\n    a|\n    b|\n```")).toBe("```\n    a\n    |\n    b\n    |\n```");
});

test("a line indented with tabs, or not at all, is as before", () => {
  expect(enter("```\n\ta|\n```")).toBe("```\n\ta\n\t|\n```");
  expect(enter("text|")).toBe("text\n|");
  expect(enter("one| two")).toBe("one\n|two");
});
