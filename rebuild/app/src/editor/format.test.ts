import { insertNewlineContinueMarkupCommand, markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import { deleteCharBackward, history, redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, type Extension, type StateCommand } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it, test } from "vitest";
import {
  closeCodeFence,
  backspaceList,
  insertBlock,
  indentList,
  insertEmbed,
  insertFootnote,
  insertMarkdownLink,
  insertTag,
  insertWikilink,
  markdownHome,
  setLineKind,
  stripFormatting,
  toggleCheckbox,
  toggleHighlight,
  toggleWrap,
  wrapParts,
  wrappedMarks,
} from "./format";
import { linkAt } from "./linkAt";
import { markdownSyntax, Tag, WikiLink } from "./syntax";

/** Run a command on text where « » mark the selection (or | a caret); return the result marked the same way. */
function run(cmd: StateCommand, marked: string, unit = "    ", lang: Extension = markdown({ base: markdownLanguage, extensions: [WikiLink, Tag] })): string {
  const anchor = marked.search(/[«|]/);
  const clean = marked.replace(/[«»|]/g, "");
  const head = marked.includes("»") ? marked.indexOf("»") - 1 : anchor;
  let state = EditorState.create({
    doc: clean,
    selection: EditorSelection.single(anchor, head),
    extensions: [lang, indentUnit.of(unit)],
  });
  cmd({ state, dispatch: (tr) => (state = tr.state) });
  const { from, to } = state.selection.main;
  const doc = state.doc.toString();
  return from === to ? doc.slice(0, from) + "|" + doc.slice(from) : doc.slice(0, from) + "«" + doc.slice(from, to) + "»" + doc.slice(to);
}

test("toggle bold wraps, unwraps from inside or outside, and inserts an empty pair", () => {
  expect(run(toggleWrap("**"), "a «word» b")).toBe("a **«word»** b");
  expect(run(toggleWrap("**"), "a **«word»** b")).toBe("a «word» b");
  expect(run(toggleWrap("**"), "a «**word**» b")).toBe("a «word» b");
  expect(run(toggleWrap("**"), "a | b")).toBe("a **|** b");
  expect(run(toggleWrap("**"), "a **|** b")).toBe("a | b");
});

test("Tab renumbers the parent and new sublist; Shift+Tab rejoins the parent numbering", () => {
  expect(run(indentList(), "1. first\n2. |second\n3. third")).toBe("1. first\n    1. |second\n2. third");
  expect(run(indentList(true), "1. first\n    1. |second\n2. third")).toBe("1. first\n2. |second\n3. third");
  expect(run(indentList(), "5. first\n6. |second\n7. third")).toBe("5. first\n    1. |second\n6. third");
  expect(run(indentList(), "1. first\n    5. nested\n2. |second\n3. third")).toBe("1. first\n    5. nested\n    6. |second\n2. third");
  expect(run(indentList(true), "1. first\n    5. |nested\n    6. child\n2. last")).toBe("1. first\n2. |nested\n    5. child\n3. last");
  expect(run(indentList(), "1. first\n2. |second\n3. third", "\t")).toBe("1. first\n\t1. |second\n2. third");
  expect(run(indentList(), "1. first\n2. |second\n3. third", "  ")).toBe("1. first\n    1. |second\n2. third");
  expect(run(indentList(true), "1. first\n    1. |second\n2. third", "  ")).toBe("1. first\n2. |second\n3. third");
});

test("list indentation keeps selections and ignores fenced code and unrelated lists", () => {
  expect(run(indentList(), "1. first\n2. «second\n3. third»\n4. last")).toBe("1. first\n    1. «second\n    2. third»\n2. last");
  expect(run(indentList(), "1. first\n2. |second\n\nParagraph.\n\n8. other\n11. unchanged")).toBe("1. first\n    1. |second\n\nParagraph.\n\n8. other\n11. unchanged");
  expect(run(indentList(), "```\n2. |code\n```\n\n1. other\n4. unchanged")).toBe("```\n    2. |code\n```\n\n1. other\n4. unchanged");
});

test("renumbering maps multi-digit markers and undoes with the indentation", () => {
  const doc = "9. first\n10. second\n11. third";
  let state = EditorState.create({ doc, selection: { anchor: 13 }, extensions: [markdown(), indentUnit.of("\t"), history()] });
  const dispatch = (tr: import("@codemirror/state").Transaction) => { state = tr.state; };
  indentList()({ state, dispatch });
  expect(state.doc.toString()).toBe("9. first\n\t1. second\n10. third");
  expect(state.doc.lineAt(state.selection.main.head).number).toBe(2);
  expect(undo({ state, dispatch })).toBe(true);
  expect(state.doc.toString()).toBe(doc);
  expect(indentList()({ state: EditorState.create({ doc, extensions: EditorState.readOnly.of(true) }), dispatch })).toBe(false);
});

const backspace: StateCommand = (target) => backspaceList(target) || deleteCharBackward(target as EditorView);

test("Backspace removes bullet, number or task markers while preserving indentation", () => {
  for (const marker of ["- ", "* ", "+ ", "12. ", "3) ", "- [ ] ", "1. [x] "]) {
    const text = "- first\n\n    " + marker + "|body";
    expect(run(backspace, text)).toBe("- first\n\n    |body");
  }
  expect(run(backspace, "1. first\n    1. |nested\n2. last")).toBe("1. first\n    |nested\n2. last");
  expect(run(backspace, "> - |quoted")).toBe("> |quoted");
});

test("the second Backspace outdents, then joins the preceding line", () => {
  expect(run(backspace, "first\n    |body")).toBe("first\n|body");
  expect(run(backspace, "first\n|body")).toBe("first|body");
  expect(run(backspace, "1. first\n    |nested\n2. last")).toBe("1. first\n|nested\n2. last");
});

test("list Backspace leaves fenced code, selections and interior text to normal deletion", () => {
  expect(run(backspace, "```\n- |code\n```")).toBe("```\n-|code\n```");
  expect(run(backspace, "first\n    - |code")).toBe("first\n    -|code");
  expect(run(backspace, "- bo|dy")).toBe("- b|dy");
  expect(run(backspace, "- «body»")).toBe("- |");
  expect(run(backspace, "first\n- |second")).toBe("first\n|second");
});

test("italic inside bold wraps rather than eating half of the bold markers", () => {
  expect(run(toggleWrap("*"), "**«word»**")).toBe("***«word»***");
  expect(run(toggleWrap("*"), "*«word»*")).toBe("«word»");
});

test("clear formatting strips inline markers but keeps snake_case words", () => {
  expect(stripFormatting("**b** *i* ~~s~~ ==h== `c` %%x%% snake_case_name")).toBe("b i s h c x snake_case_name");
});

test("line kinds: headings, lists, tasks and quotes replace each other and toggle off", () => {
  expect(run(setLineKind("h2"), "|Title")).toBe("## |Title");
  expect(run(setLineKind("h2"), "## |Title")).toBe("|Title");
  expect(run(setLineKind("bullet"), "# |Title")).toBe("- |Title");
  expect(run(setLineKind("task"), "- |item")).toBe("- [ ] |item");
  expect(run(setLineKind("numbered"), "«a\nb»")).toBe("1. «a\n2. b»");
  expect(run(setLineKind("quote"), "  - |x")).toBe("  > |x");
  expect(run(setLineKind("body"), "> |quoted")).toBe("|quoted");
  expect(run(setLineKind("bullet"), "|")).toBe("- |");
});

test("toggle checkbox status: plain → task → checked → unchecked", () => {
  expect(run(toggleCheckbox, "do |it")).toBe("- [ ] do |it");
  expect(run(toggleCheckbox, "- [ ] do |it")).toBe("- [x] do |it");
  expect(run(toggleCheckbox, "- [x] do |it")).toBe("- [ ] do |it");
  expect(run(toggleCheckbox, "- do |it")).toBe("- [ ] do |it");
});

test("blocks go on their own line", () => {
  expect(run(insertBlock("```\n\n```", 4), "text|")).toBe("text\n```\n|\n```");
  expect(run(insertBlock("---\n", 4), "|")).toBe("---\n|");
});

test("links: markdown link around the selection, wikilink with the caret inside", () => {
  expect(run(insertMarkdownLink, "see «this» now")).toBe("see [this](|) now");
  expect(run(insertMarkdownLink, "see «https://x.org» now")).toBe("see [|](https://x.org) now");
  expect(run(insertWikilink, "go |")).toBe("go [[|]]");
  expect(run(insertWikilink, "go «Note»")).toBe("go [[Note]]|");
  expect(run(insertEmbed, "go |")).toBe("go ![[|]]");
  expect(run(insertEmbed, "go «Note»")).toBe("go ![[Note]]|");
  expect(run(insertTag, "go |")).toBe("go #|");
  expect(run(insertTag, "go «topic»")).toBe("go #topic|");
  expect(run(insertTag, "go «#topic»")).toBe("go #topic|");
});

test("Enter on an empty list item ends the list without a blank line (Obsidian)", () => {
  const enter = insertNewlineContinueMarkupCommand({ nonTightLists: false });
  expect(run((t) => enter(t), "- [x] Done|")).toBe("- [x] Done\n- [ ] |");
  expect(run((t) => enter(t), "- [x] Done\n- [ ] |")).toBe("- [x] Done\n|");
  expect(run((t) => enter(t), "1. one\n2. |")).toBe("1. one\n|");
  expect(run((t) => enter(t), "- a\n    - |")).toBe("- a\n- |");
});

test("linkAt finds wikilinks, markdown links and bare URLs at a position", () => {
  const state = EditorState.create({
    doc: "see [[Note#Head|alias]] and [site](https://x.org) or https://y.org end",
    extensions: markdown({ base: markdownLanguage, extensions: [WikiLink, Tag] }),
  });
  const at = (s: string) => linkAt(state, state.doc.toString().indexOf(s) + 1);
  expect(at("Note")).toMatchObject({ kind: "internal", target: "Note#Head" }); // openLink follows the heading
  expect(at("site")).toEqual({ kind: "external", url: "https://x.org" });
  expect(at("y.org")).toEqual({ kind: "external", url: "https://y.org" });
  expect(at("end")).toBeNull();
});

describe("insertFootnote", () => {
  it("numbers after the highest footnote and adds its definition at the end", () => {
    const state = EditorState.create({ doc: "One[^1] two\n\n[^1]: first", selection: { anchor: 11 } });
    let next = state;
    insertFootnote({ state, dispatch: (tr) => (next = tr.state) });
    expect(next.doc.toString()).toBe("One[^1] two[^2]\n\n[^1]: first\n\n[^2]: ");
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it("works in an empty note", () => {
    const state = EditorState.create({ doc: "" });
    let next = state;
    insertFootnote({ state, dispatch: (tr) => (next = tr.state) });
    expect(next.doc.toString()).toBe("[^1]\n\n[^1]: ");
  });
});

test("coloured highlights, written as Obsidian writes them", () => {
  // What Obsidian 1.14.4 wrote for each command (observed).
  expect(run(toggleHighlight("red"), "plain «word» one")).toBe("plain ==🔴«word»== one");
  expect(run(toggleHighlight(null), "plain wo|rd two")).toBe("plain ==wo|rd== two");
  expect(run(toggleHighlight("purple"), "plain wo|rd two")).toBe("plain ==🟣wo|rd== two");
  // The same colour again removes it; another recolours it; plain highlight takes a colour.
  expect(run(toggleHighlight("red"), "plain ==🔴«word»== one")).toBe("plain «word» one");
  expect(run(toggleHighlight("orange"), "plain ==🔴wo|rd== one")).toBe("plain ==🟠wo|rd== one");
  expect(run(toggleHighlight("green"), "plain ==wo|rd== one")).toBe("plain ==🟢wo|rd== one");
  expect(run(toggleHighlight(null), "a ==🔵bl|ue== b")).toBe("a bl|ue b");
  // Only the highlight around the caret is touched.
  expect(run(toggleHighlight("blue"), "==x== and w|ord ==y==")).toBe("==x== and ==🔵w|ord== ==y==");
  expect(run(toggleHighlight("yellow"), "a | b")).toBe("a ==🟡|== b");
});


test("Home and Shift+Home toggle after list/task/quote markers, excluding code", () => {
  for (const prefix of ["- ", "  + ", "- [ ] ", "1. ", "12) ", "1. [x] ", "> ", "> > ", "> - [ ] "]) {
    expect(run(markdownHome(), `${prefix}text|`)).toBe(`${prefix}|text`);
    expect(run(markdownHome(), `${prefix}|text`)).toBe(`|${prefix}text`);
    expect(run(markdownHome(true), `${prefix}text|`)).toBe(`${prefix}«text»`);
    expect(run(markdownHome(true), `${prefix}|text`)).toBe(`«${prefix}»text`);
  }
  expect(run(markdownHome(), "plain|")).toBe("plain|");
  expect(run(markdownHome(), "```md\n- code|\n```")).toBe("```md\n- code|\n```");
});


test("Enter closes a new code fence and keeps its language, indent and caret", () => {
  expect(run(closeCodeFence, "```|")).toBe("```\n|\n```");
  expect(run(closeCodeFence, "```ts|")).toBe("```ts\n|\n```");
  expect(run(closeCodeFence, "  ~~~~js|")).toBe("  ~~~~js\n  |\n  ~~~~");
  expect(run(closeCodeFence, "```ts|\n```")).toBe("```ts|\n```");
  expect(run(closeCodeFence, "    ```|")).toBe("    ```|");
});


test("bold, italic and comment at an interior caret toggle the word and preserve its caret", () => {
  // In a note's own language, which parses %%comments%% (SX review r1: a span is read from the parse).
  const note = (cmd: StateCommand, marked: string) => run(cmd, marked, "    ", markdownSyntax);
  for (const marker of ["**", "*", "%%"]) {
    expect(note(toggleWrap(marker), "a wo|rd b")).toBe(`a ${marker}wo|rd${marker} b`);
    expect(note(toggleWrap(marker), `a ${marker}wo|rd${marker} b`)).toBe("a wo|rd b");
    expect(note(toggleWrap(marker), "a | b")).toBe(`a ${marker}|${marker} b`);
  }
});

// S1208 SW: Ctrl+B, a word, Ctrl+B typed "**word******" (the second press inserted another pair) where
// Obsidian steps out of the bold. At the end of a span the marker opened earlier on the line, the
// press only moves the caret past the closing marker.
test("the same format key at the end of a span it opened steps past its closing marker", () => {
  // In a note's own language (math and comments too), as the editor runs it.
  const note = (cmd: StateCommand, marked: string) => run(cmd, marked, "    ", markdownSyntax);
  for (const marker of ["**", "*", "~~", "`", "$", "%%"]) {
    expect(note(toggleWrap(marker), `a ${marker}word|${marker} b`)).toBe(`a ${marker}word${marker}| b`);
    expect(note(toggleWrap(marker), `x ${marker}a${marker} and ${marker}b|${marker}`)).toBe(`x ${marker}a${marker} and ${marker}b${marker}|`);
    // Before a span's opening marker, an empty pair goes in as before.
    expect(note(toggleWrap(marker), `x |${marker}b${marker}`)).toBe(`x ${marker}|${marker}${marker}b${marker}`);
  }
  // Ctrl+B, typing, Ctrl+B, typing: one bold word.
  const typed = (marker: string, start: string) => {
    let doc = note(toggleWrap(marker), start);
    doc = note(toggleWrap(marker), doc.replace("|", "soft|"));
    return doc.replace("|", " more|");
  };
  expect(typed("**", "a |")).toBe("a **soft** more|");
  // SW review r1: a list's "*" bullet is no opener, in either direction.
  expect(typed("*", "* task |")).toBe("* task *soft* more|");
  expect(note(toggleWrap("*"), "* task |*later*")).toBe("* task *|**later*");
  // A literal star (in code, escaped, or alone) is no opener, and one after the caret is no closer.
  expect(typed("*", "`a*b` x |")).toBe("`a*b` x *soft* more|");
  expect(typed("*", "\\*x |")).toBe("\\*x *soft* more|");
  expect(note(toggleWrap("*"), "`x*` and y |*z")).toBe("`x*` and y *|**z");
  expect(note(toggleWrap("*"), "2 * 3 |* 4")).toBe("2 * 3 *|** 4");
  // Nested emphasis: each key steps out of its own span, inner first.
  expect(note(toggleWrap("*"), "**bold *soft|***")).toBe("**bold *soft*|**");
  expect(note(toggleWrap("**"), "**bold *soft*|**")).toBe("**bold *soft***|");
  expect(note(toggleWrap("**"), "*soft **bold|***")).toBe("*soft **bold**|*");
  expect(note(toggleWrap("*"), "*soft **bold**|*")).toBe("*soft **bold***|");
  // Bold's marker is not read as two italic markers.
  expect(note(toggleWrap("*"), "**bold|** x")).toBe("**bold*|*** x");
});

// S1208 SX: a selection with a space at either end (" [[Sourdough]]", a mouse drag past a word) was wrapped
// as it was, "a** [[Sourdough]]** link", which is no bold at all; and a selection over two list items got one
// pair across both, which no Markdown reads as bold. Obsidian 1.15.1 wraps the text of each line, past its
// list, quote, task or heading markup, with the spaces outside, and takes the same markers inside off.
test("a format key wraps each selected line's text, spaces and block markup outside, the same markers inside taken off", () => {
  const note = (cmd: StateCommand, marked: string) => run(cmd, marked, "    ", markdownSyntax);
  expect(note(toggleWrap("**"), "a« [[Sourdough]]» link")).toBe("a **«[[Sourdough]]»** link");
  expect(note(toggleWrap("*"), "a «[[Sourdough]] »link")).toBe("a *«[[Sourdough]]»* link");
  expect(note(toggleWrap("**"), "say «  hi  » now")).toBe("say   **«hi»**   now");
  // The same key again takes it off, the spaces staying where they are.
  expect(note(toggleWrap("**"), "a **«[[Sourdough]]»** link")).toBe("a «[[Sourdough]]» link");
  // Two list items: each item's text, as Obsidian writes it; the bold inside the first comes off.
  const items = "«- first with **bold** and *soft*\n- second with a [[Link]] link»";
  expect(note(toggleWrap("**"), items)).toBe("- **«first with bold and *soft***\n- **second with a [[Link]] link»**");
  expect(note(toggleWrap("**"), "- **«first with bold and *soft***\n- **second with a [[Link]] link»**")).toBe(
    "- «first with bold and *soft*\n- second with a [[Link]] link»",
  );
  // Quotes, tasks, headings and blank lines between paragraphs.
  expect(note(toggleWrap("*"), "«> one\n> two»")).toBe("> *«one*\n> *two»*");
  expect(note(toggleWrap("**"), "«- [ ] task\n# Head»")).toBe("- [ ] **«task**\n# **Head»**");
  expect(note(toggleWrap("~~"), "«one\n\ntwo»")).toBe("~~«one~~\n\n~~two»~~");
  // Only the lines' text is selected: a selection starting inside a line keeps its start.
  expect(note(toggleWrap("**"), "- fi«rst\n- sec»ond")).toBe("- fi**«rst**\n- **sec»**ond");
  // A selection of only white space is wrapped as it is.
  expect(note(toggleWrap("**"), "a« »b")).toBe("a**« »**b");
  // Properties, code, tables and math blocks are left as they are; the lines around them are wrapped.
  // (S1208 SX: the first version wrapped "```" and a table's rows, which broke both.)
  // (Ctrl+A, then the key; written out here, as a table's pipes are this file's caret mark.)
  const all = (doc: string) => {
    let state = EditorState.create({ doc, selection: EditorSelection.single(0, doc.length), extensions: [markdownSyntax] });
    toggleWrap("**")({ state, dispatch: (tr) => (state = tr.state) });
    return state.doc.toString();
  };
  expect(all("Para one\n```js\nlet a = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n$$\nx = 1\n$$\n\n    code\n\nPara two")).toBe(
    "**Para one**\n```js\nlet a = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n$$\nx = 1\n$$\n\n    code\n\n**Para two**",
  );
  expect(note(toggleWrap("**"), "«---\ntags:\n  - a\n---\nBody line\n- item»")).toBe("---\ntags:\n  - a\n---\n**«Body line**\n- **item»**");
  // A selection wholly inside a block is wrapped as before.
  expect(note(toggleWrap("**"), "```\nlet «a» = 1;\n```")).toBe("```\nlet **«a»** = 1;\n```");
});

// SX review r1. (1) Only marks the parser matched as one span count as the format being on: Ctrl+I on a
// whole "- **bold**" item read its outer stars as an italic pair and took the bold off; Ctrl+B over
// "- **one** and **two**" took one mark of each span. (2) A selection of nothing but properties, code,
// a table or math was wrapped whole ("**---"); now it is left byte for byte. (3) A parse that stops short of
// the selection changes nothing.
test("review r1 (1): a format is on only where the parser matched both its marks as one span", () => {
  const note = (cmd: StateCommand, marked: string) => run(cmd, marked, "    ", markdownSyntax);
  const both = (marker: string, before: string, after: string, back = before) => {
    expect(note(toggleWrap(marker), before)).toBe(after);
    expect(note(toggleWrap(marker), after)).toBe(back);
  };
  // (The selection comes back on the item's text, past its bullet.)
  both("*", "«- **bold**»", "- *«**bold**»*", "- «**bold**»");
  both("*", "«- **bold**\n- plain»", "- *«**bold***\n- *plain»*", "- «**bold**\n- plain»");
  expect(note(toggleWrap("**"), "«- **one** and **two**»")).toBe("- **«one and two»**");
  expect(note(toggleWrap("**"), "- **«one and two»**")).toBe("- «one and two»");
  // In the app Shift+End stops before marks Live Preview hides ("- **bold" of "- **bold**"), and Shift+Home
  // after them: the span the selection stops in is still the one formatted, and the key again takes it off.
  both("*", "«- **bold»**", "- *«**bold**»*", "- «**bold**»");
  expect(note(toggleWrap("**"), "«- **one** and **two»**")).toBe("- **«one and two»**");
  both("*", "**«bold** tail»", "*«**bold** tail»*", "«**bold** tail»");
  // Nested emphasis around links.
  both("*", "«**[[Link]]**»", "*«**[[Link]]**»*");
  both("**", "a «[[Link]] and *soft*» b", "a **«[[Link]] and *soft*»** b");
  expect(note(toggleWrap("*"), "**«[[Link]]»**")).toBe("***«[[Link]]»***");
  expect(note(toggleWrap("*"), "*«[[Link]] **bold**»*")).toBe("«[[Link]] **bold**»");
});

test("review r1 (2): a selection of only properties, code, tables or math is left byte for byte", () => {
  // Ctrl+A in a note of only protected blocks, no paragraph, no final newline: nothing changes.
  const select = (doc: string, from = 0, to = doc.length, marker = "**") => {
    let state = EditorState.create({ doc, selection: EditorSelection.single(from, to), extensions: [markdownSyntax] });
    toggleWrap(marker)({ state, dispatch: (tr) => (state = tr.state) });
    return state.doc.toString();
  };
  for (const doc of ["---\ntags:\n  - a\n---\n\n```js\nlet a = 1;\n```", "| a | b |\n| - | - |\n| 1 | 2 |", "$$\nx = 1\n$$", "    code\n    more", "---\nstatus: x\n---"])
    for (const marker of ["**", "*", "`", "%%"]) expect(select(doc, 0, doc.length, marker)).toBe(doc);
  // A fence line, a table's pipes or a line's own markup selected alone: nothing changes either.
  expect(select("```js\nx\n```", 0, 5)).toBe("```js\nx\n```");
  expect(select("```js\nx\n```", 3, 5)).toBe("```js\nx\n```");
  expect(select("| a | b |\n| - | - |\n| 1 | 2 |", 2, 7)).toBe("| a | b |\n| - | - |\n| 1 | 2 |");
  expect(select("$$\nx\n$$", 0, 2)).toBe("$$\nx\n$$");
  expect(select("- item", 0, 2)).toBe("- item");
  expect(select("# Head", 0, 2)).toBe("# Head");
  expect(select("---\ntags: a\n---\nBody", 4, 11)).toBe("---\ntags: a\n---\nBody");
  // Inside one line's text, a block's content is still wrapped as it was.
  expect(select("| a | b |\n| - | - |\n| 1 | 2 |", 2, 3)).toBe("| **a** | b |\n| - | - |\n| 1 | 2 |");
  expect(select("$$\nx = 1\n$$", 7, 8)).toBe("$$\nx = **1**\n$$");
  expect(select("    code here", 4, 8)).toBe("    **code** here");
});

test("review r1 (3): a parse that stops short of the selection changes nothing", () => {
  // A parse that stops before the selection's end gives no parts: past it, "code" would read as a paragraph.
  const doc = "Para\n```\ncode\n```\nEnd";
  const state = EditorState.create({ doc, extensions: [markdownSyntax] });
  const partial = markdownSyntax.language.parser.parse(doc.slice(0, 5));
  expect(partial.length).toBeLessThan(doc.length);
  expect(wrapParts(state, 0, doc.length, partial)).toBeNull();
  expect(wrapParts(state, 0, doc.length, markdownSyntax.language.parser.parse(doc))).toEqual([{ from: 0, to: 4 }, { from: doc.indexOf("End"), to: doc.length }]);
});

// SX review r2. (1) An italic around a bold around a link: with only the link selected, Ctrl+I again took
// nothing off ("****[[Link]]****"); the italic is found through the bold the link is exactly the content of.
// (2) A word wrapped inside code or math, or a selection of white space, did not come off again: nothing
// there is parsed as emphasis, so those markers are found by their text, never where the parser took them as marks.
const r2note = (cmd: StateCommand, marked: string) => run(cmd, marked, "    ", markdownSyntax);
const r2both = (marker: string, before: string, after: string) => {
  expect(r2note(toggleWrap(marker), before)).toBe(after);
  expect(r2note(toggleWrap(marker), after)).toBe(before);
};

test("review r2 (1): the key again takes a format off through the spans nested inside it", () => {
  const note = r2note, both = r2both;
  both("*", "**«[[Link]]»**", "***«[[Link]]»***");
  both("**", "*«[[Link]]»*", "***«[[Link]]»***");
  both("*", "**wo|rd**", "***wo|rd***");
  both("*", "a ~~«[[Link]]»~~ b", "a ~~*«[[Link]]»*~~ b");
  expect(note(toggleWrap("*"), "a *~~«[[Link]]»~~* b")).toBe("a ~~«[[Link]]»~~ b");
});

test("review r2 (2): in code, math or white space the key again takes off the markers it put there", () => {
  const note = r2note, both = r2both;
  for (const marker of ["**", "*", "`", "%%"]) {
    both(marker, "```\nlet «a» = 1;\n```", `\`\`\`\nlet ${marker}«a»${marker} = 1;\n\`\`\``);
    both(marker, "    «code» here", `    ${marker}«code»${marker} here`);
    both(marker, "$$\nx = «1»\n$$", `$$\nx = ${marker}«1»${marker}\n$$`);
    both(marker, "a« »b", `a${marker}« »${marker}b`);
  }
  // Bold, then italic, in code: each key again takes off its own.
  const code = (marked: string) => `\`\`\`\nlet ${marked} = 1;\n\`\`\``;
  expect(note(toggleWrap("*"), code("**«a»**"))).toBe(code("***«a»***"));
  expect(note(toggleWrap("*"), code("***«a»***"))).toBe(code("**«a»**"));
  expect(note(toggleWrap("**"), code("***«a»***"))).toBe(code("*«a»*"));
  // Not a pair: the marks of two bold spans around a selected space, or stars in code that are not one run each side.
  expect(note(toggleWrap("**"), "**a**« »**b**")).toBe("**a****« »****b**");
  expect(note(toggleWrap("*"), code("**«a»*"))).toBe(code("***«a»**"));
});

// SX review r3. (1) A star of the note's own beside the word ("x*rate" in code) made the runs unequal, so the
// second Ctrl+B wrapped again: the markers the key wrote are remembered. (2) Inline code and inline math are
// literal text like a code block: their markers were not looked for by text.
/** Run commands one after another on one state, as in the editor; the marked text after each. */
function steps(marked: string, ...cmds: StateCommand[]): string[] {
  const clean = marked.replace(/[«»|]/g, ""), anchor = marked.search(/[«|]/);
  let state = EditorState.create({
    doc: clean,
    selection: EditorSelection.single(anchor, marked.includes("»") ? marked.indexOf("»") - 1 : anchor),
    extensions: [markdownSyntax, history(), wrappedMarks],
  });
  return cmds.map((cmd) => {
    cmd({ state, dispatch: (tr) => (state = tr.state) });
    const { from, to } = state.selection.main, doc = state.doc.toString();
    return from === to ? `${doc.slice(0, from)}|${doc.slice(from)}` : `${doc.slice(0, from)}«${doc.slice(from, to)}»${doc.slice(to)}`;
  });
}
const bold = toggleWrap("**"), italic = toggleWrap("*");

test("review r3 (1): beside the note's own stars in code and math, the key again takes off just what it wrote", () => {
  const code = (line: string) => `\`\`\`\n${line}\n\`\`\``;
  for (const wrap of [code, (line: string) => `    ${line}`, (line: string) => `$$\n${line}\n$$`]) {
    const start = wrap("let n = x*«rate»;"), on = wrap("let n = x***«rate»**;");
    expect(steps(start, bold, bold, bold, bold)).toEqual([on, start, on, start]);
    expect(steps(start, italic, italic)).toEqual([wrap("let n = x**«rate»*;"), start]);
    // Both keys, taken off in the order they went on; the note's star stays.
    expect(steps(start, bold, italic, bold, italic)).toEqual([on, wrap("let n = x****«rate»***;"), wrap("let n = x**«rate»*;"), start]);
    const caret = wrap("let n = x*ra|te;");
    expect(steps(caret, bold, bold)).toEqual([wrap("let n = x***ra|te**;"), caret]);
  }
  // The unequal runs of review r2 (2): on, off, and on again, never taking the note's own stars.
  const uneven = code("**«a»*"), on = code("***«a»**");
  expect(steps(uneven, italic, italic, italic)).toEqual([on, uneven, on]);
  // Undo and redo keep it known which markers were written.
  const start = code("x*«rate»;"), wrapped = code("x***«rate»**;");
  expect(steps(start, bold, undo, redo, bold)).toEqual([wrapped, start, wrapped, start]);
  expect(steps(start, bold, bold, undo, bold)).toEqual([wrapped, start, wrapped, start]);
  // Once the text between them is edited, they are the note's own, and stay.
  const type: StateCommand = ({ state, dispatch }) => {
    const { from, to } = state.selection.main;
    dispatch(state.update({ changes: { from, to, insert: "tax" }, selection: EditorSelection.single(from, from + 3), userEvent: "input.type" }));
    return true;
  };
  expect(steps(start, bold, type, bold)[2]).toBe(code("x*****«tax»****;"));
});

test("review r3 (2): in inline code and inline math the key again takes off its markers, the delimiters staying", () => {
  for (const [open, close] of [["`", "`"], ["``", "``"], ["$", "$"], ["\\(", "\\)"]])
    for (const inside of ["«rate»", "ra|te", "2 «rate» x", "x*«rate»"])
      for (const marker of ["**", "*", "%%"]) {
        const start = `Use ${open}${inside}${close} here.`;
        const [on, off] = steps(start, toggleWrap(marker), toggleWrap(marker));
        expect(on).toBe(`Use ${open}${inside.replace(/«rate»|ra\|te/, (w) => marker + w + marker)}${close} here.`);
        expect(off).toBe(start);
      }
  // Nothing remembered (a note opened again): read by their text.
  for (const marker of ["**", "*"]) {
    r2both(marker, "Use `«rate»` here.", `Use \`${marker}«rate»${marker}\` here.`);
    r2both(marker, "Use $ra|te$ here.", `Use $${marker}ra|te${marker}$ here.`);
  }
  // Prose keeps to parsed pairs: two bold spans are not one, and bold around the code itself is still found.
  expect(steps("«**one** and **two**»", bold)[0]).toBe("**«one and two»**");
  expect(steps("«`rate`» x", bold, bold)).toEqual(["**«`rate`»** x", "«`rate`» x"]);
});

// SX review r4. (1) Ctrl+I on the rate of "x*rate*y" in code or math took both multiplication signs. (2) A bold
// span over a soft line break was split into lines before it was looked for, so Ctrl+B added stars to it.
test("review r4 (1): signs between operands in code and math stay; the key takes off only what it wrote there", () => {
  const wraps: ((t: string) => string)[] = [
    (t) => `Use \`${t}\` here.`, (t) => `Use $${t}$ here.`,
    (t) => `\`\`\`\nn = ${t};\n\`\`\``, (t) => `    n = ${t};`, (t) => `$$\nn = ${t}\n$$`,
  ];
  for (const wrap of wraps)
    for (const word of ["«rate»", "ra|te"]) {
      const both = (marker: string, before: string, after: string) => {
        const [a, b] = [before, after].map((t) => wrap(t.replace("rate", word)));
        expect(steps(a, toggleWrap(marker), toggleWrap(marker), toggleWrap(marker))).toEqual([b, a, b]);
      };
      both("*", "x*rate*y", "x**rate**y");
      both("**", "x*rate*y", "x***rate***y");
      both("**", "x**rate**y", "x****rate****y");
      both("*", "(x)*rate*(y)", "(x)**rate**(y)");
      both("*", "2*rate* y", "2**rate** y");
      // Standing alone, a balanced pair is still read from its text.
      expect(steps(wrap(`x + *${word}* + y`), italic)).toEqual([wrap(`x + ${word} + y`)]);
      expect(steps(wrap(`f(**${word}**)`), bold)).toEqual([wrap(`f(${word})`)]);
    }
  expect(steps("Use `x«*rate*»y` here.", italic)).toEqual(["Use `x*«*rate*»*y` here."]);
  expect(steps("Use `\"**«rate»**\"` here.", bold)).toEqual(["Use `\"«rate»\"` here."]);
  expect(steps("Use `\"s\"*«n»*k` here.", italic)).toEqual(["Use `\"s\"**«n»**k` here."]);
});

test("review r4 (2): one span over a soft line break comes off whole; items and separate spans do not pair", () => {
  for (const [inner, outer, off] of [
    ["**«first\nsecond»**", "«**first\nsecond**»", "«first\nsecond»"],
    ["a **«first\nmid\nlast»** b", "a «**first\nmid\nlast**» b", "a «first\nmid\nlast» b"],
    ["> **«first\n> second»**", "> «**first\n> second**»", "> «first\n> second»"],
    ["- **«first\n  second»**", "- «**first\n  second**»", "- «first\n  second»"],
    ["***«first\nsecond»***", "«***first\nsecond***»", "*«first\nsecond»*"],
  ]) {
    expect(steps(inner, bold)).toEqual([off]);
    if (!outer.includes("***")) expect(steps(outer, bold)).toEqual([off]);
  }
  expect(steps("*«first\nsecond»*", italic)).toEqual(["«first\nsecond»"]);
  // Shift+End stops before hidden closing marks.
  expect(steps("«**first\nsecond»**", bold)).toEqual(["«first\nsecond»"]);
  // Selected with more around it, the span's own marks go and each line gets a pair.
  expect(steps("«x **first\nsecond** y»", bold, bold)).toEqual(["**«x first**\n**second y»**", "«x first\nsecond y»"]);
  // Two spans, or two items, are still each its own.
  expect(steps("«**one**\n**two**»", bold)).toEqual(["«one\ntwo»"]);
  expect(steps("«**one** a\nb **two**»", bold)).toEqual(["**«one a**\n**b two»**"]);
  expect(steps("- **«one\n- two»**", bold)).toEqual(["- ****«one**\n- **two»****"]);
});

// SX review r5. (1) With spaces around them the signs of "x * rate * y" were still taken for markers. (2) A
// larger selection that stopped at a hidden mark of a span over a soft line break left that span's stars in.
test("review r5 (1): signs with spaces around them, between operands in code and math, stay too", () => {
  const wraps: ((t: string) => string)[] = [
    (t) => `Use \`${t}\` here.`, (t) => `Use $${t}$ here.`,
    (t) => `\`\`\`js\n${t}\n\`\`\``, (t) => `> \`\`\`\n> ${t}\n> \`\`\``, (t) => `    ${t}`, (t) => `$$\n${t}\n$$`,
  ];
  for (const wrap of wraps)
    for (const [marker, sign] of [["*", "*"], ["**", "**"], ["*", "***"]]) {
      const key = toggleWrap(marker);
      // PICKED is what is selected (or the word with the caret in it), S the sign: on, off, on again.
      const stays = (line: string, picked: string) => {
        const start = wrap(line.replace("PICKED", picked).replaceAll("S", sign));
        const on = start.replace(/«[^»]*»|ra\|te/, (w) => marker + w + marker);
        expect(steps(start, key, key, key)).toEqual([on, start, on]);
      };
      for (const line of ["t = x PICKED y", "f(x) PICKED (y)", "x PICKED -y", "2 PICKED .5", "\"s\" PICKED \"k\"", "x PICKED \\pi", "i++ PICKED y"])
        for (const picked of ["«S rate S»", "«SrateS»", "S«rate»S", "Sra|teS"]) stays(line, picked);
      stays("a = x PICKED", "«S rate S»");
      // Alone, quoted, or with a value on one side only, a pair is still read from its text.
      for (const word of ["«rate»", "ra|te"])
        for (const line of ["W", "\"W\"", "f( W )", "let W = 1", "x + W + y", "t = W;", "[ W, 2 ]", "say( \"W\" )", "see W."])
          expect(steps(wrap(line.replace("W", marker + word + marker)), key)).toEqual([wrap(line.replace("W", word))]);
    }
  // The values may be on the lines before and after.
  for (const [open, close] of [["```\n", "\n```"], ["$$\n", "\n$$"]]) {
    expect(steps(`${open}t = x «* rate *»\n  y${close}`, italic)).toEqual([`${open}t = x *«* rate *»*\n  y${close}`]);
    expect(steps(`${open}t = x\n  *«rate»* y${close}`, italic)).toEqual([`${open}t = x\n  **«rate»** y${close}`]);
    expect(steps(`${open}t = x *«rate»*\n  y${close}`, italic)).toEqual([`${open}t = x **«rate»**\n  y${close}`]);
  }
});

test("review r5 (2): a larger selection that stops at a hidden mark of a span over a soft line break takes its marks off", () => {
  for (const [start, on, off] of [
    ["«x **first\nsecond»**", "**«x first**\n**second»**", "«x first\nsecond»"],
    ["**«first\nsecond** y»", "**«first**\n**second y»**", "«first\nsecond y»"],
    ["«x **first\nmid\nlast»**", "**«x first**\n**mid**\n**last»**", "«x first\nmid\nlast»"],
    ["> «x **first\n> second»**", "> **«x first**\n> **second»**", "> «x first\n> second»"],
    ["- **«first\n  second** y»", "- **«first**\n  **second y»**", "- «first\n  second y»"],
    ["«x ***first\nsecond»***", "**«x *first**\n**second*»**", "«x *first\nsecond*»"],
  ]) expect(steps(start, bold, bold)).toEqual([on, off]);
  expect(steps("«x *first\nsecond»*", italic, italic)).toEqual(["*«x first*\n*second»*", "«x first\nsecond»"]);
  // A span that goes on past the selection keeps its marks.
  expect(steps("**a «first\nsecond»** y", bold)[0]).toBe("**a **«first**\n**second»**** y");
});

// SX review r6. A comment between a sign and its operand ("x *rate* /* units */ y") read as no value, so both signs
// went. So did a comment's own stars, and signs after what only looked like punctuation ("x?", "f'", "x\,").
test("review r6: signs beside a comment, and a comment's own stars, stay in code and math", () => {
  const wraps: ((t: string) => string)[] = [
    (t) => `Use \`${t}\` here.`, (t) => `\`\`\`js\n${t}\n\`\`\``, (t) => `    ${t}`, (t) => `$$\n${t}\n$$`,
  ];
  for (const wrap of wraps)
    for (const marker of ["*", "**"]) {
      const key = toggleWrap(marker);
      const stays = (start: string) => {
        const on = start.replace(/«[^»]*»|ra\|te/, (w) => marker + w + marker);
        expect(steps(start, key, key, key)).toEqual([on, start, on]);
      };
      for (const line of [
        "t = x PICKED /* units */ y", "t = x /* units */ PICKED y", "x /* a, */ PICKED /* b */ y", "x/* a */ PICKED /* b */y",
        "t = x PICKED // units", "x PICKED % units", "x PICKED <!-- u --> y", "x <!-- u --> PICKED y",
        "x? PICKED y", "p^ PICKED y", "pi<double> PICKED y", "x PICKED <number>y", "x PICKED ::y", "f' PICKED y", "\"it's\" PICKED 'k'", "x\\, PICKED \\, y",
      ])
        for (const picked of ["S«rate»S", "Sra|teS", "«SrateS»", "«S rate S»"]) stays(wrap(line.replace("PICKED", () => picked.replaceAll("S", marker))));
      for (const line of ["/*«rate»*/ y", "/*ra|te*/ y", "/«* rate *»/ y", "x = /**«rate»**/ y"]) stays(wrap(line));
      // Alone, quoted, or with a value on one side only, a pair is still read from its text.
      for (const word of ["«rate»", "ra|te"])
        for (const line of ["W", "\"W\"", "'W'", "let W = 1", "// W", "f(\"it's\", W)", "a = \"x\" + \"W\"", "x ? W : y", "a > W;", "b / W"])
          expect(steps(wrap(line.replace("W", marker + word + marker)), key)).toEqual([wrap(line.replace("W", word))]);
    }
  // A comment that ends the line before, or starts the line after.
  for (const line of ["t = x // units:\n  *«rate»* y", "t = x # units,\n  *«rate»* y", "t = x *«rate»*\n  // units\n  y"])
    expect(steps(`\`\`\`\n${line}\n\`\`\``, italic, italic)).toEqual([line.replace("«rate»", "*«rate»*"), line].map((t) => `\`\`\`\n${t}\n\`\`\``));
});

// SX review r7. (1) A regex after the signs read as no value, so a comment (or a value) before them did not keep
// them. (2) A selected space skipped the check, so the space in "/* */" took the comment's own stars.
test("review r7: a comment keeps the signs beside it whatever follows, and white space keeps a comment's stars", () => {
  const wraps: ((t: string) => string)[] = [
    (t) => `Use \`${t}\` here.`, (t) => `\`\`\`js\n${t}\n\`\`\``, (t) => `    ${t}`, (t) => `$$\n${t}\n$$`,
  ];
  for (const wrap of wraps) {
    const stays = (marker: string, line: string) => {
      const key = toggleWrap(marker), start = wrap(line);
      const on = start.replace(/«[^»]*»|ra\|te/, (w) => marker + w + marker);
      expect(steps(start, key, key, key)).toEqual([on, start, on]);
    };
    for (const marker of ["*", "**"]) {
      for (const line of [
        "t = x /* units */ PICKED /foo/.test(s)", "t = x PICKED /foo/.test(s)", "t = x PICKED / foo/.test(s)", "t = /* units */ PICKED = y",
        "t = x PICKED < T>y", "t = pi< double > PICKED y", "t = x ? PICKED y", "t = x~ PICKED y",
      ])
        for (const picked of ["S«rate»S", "Sra|teS", "«SrateS»", "«S rate S»"]) stays(marker, line.replace("PICKED", () => picked.replaceAll("S", marker)));
      // White space between a comment's stars, or between two operators.
      for (const line of ["x /S« »S/ + y", "x /S«  »S/ + y", "/S« »S/", "x /«S S»/ + y", "xS« »Sy", "x S« »S y"]) stays(marker, line.replaceAll("S", marker));
      // Alone, white space between a pair still toggles, in prose with text around it too.
      expect(steps(wrap(`= ${marker}« »${marker};`), toggleWrap(marker))).toEqual([wrap("= « »;")]);
      expect(steps(`a${marker}« »${marker}b`, toggleWrap(marker))).toEqual(["a« »b"]);
    }
    // An empty comment, the caret in it: a pair goes in, and comes out again.
    expect(steps(wrap("x /**|**/ y"), bold, bold)).toEqual([wrap("x /****|****/ y"), wrap("x /**|**/ y")]);
    expect(steps(wrap("x | y"), bold, bold)).toEqual([wrap("x **|** y"), wrap("x | y")]);
  }
});

// SX review r8. (1) "!!enabled" after the signs read as no value, so both went. (2) An empty pair written beside a
// slash in code was taken for a comment's stars, so the second press added another instead of taking it out.
test("review r8 (1): signs before a negation, and a pointer's star, stay in code and math", () => {
  const wraps: ((t: string) => string)[] = [
    (t) => `Use \`${t}\` here.`, (t) => `\`\`\`js\n${t}\n\`\`\``, (t) => `    ${t}`, (t) => `$$\n${t}\n$$`,
  ];
  for (const wrap of wraps)
    for (const marker of ["*", "**"]) {
      const key = toggleWrap(marker);
      for (const line of ["t = x PICKED !!enabled", "t = x PICKED ! enabled", "t = x PICKED !enabled", "t = x PICKED ! ! (a)", "t = x PICKED .pi", "t = x PICKED &&y", "t = PICKED y", "f(PICKED 2)", "a + PICKED b"])
        for (const picked of ["S«rate»S", "Sra|teS", "«SrateS»", "«S rate S»"]) {
          const start = wrap(line.replace("PICKED", () => picked.replaceAll("S", marker)));
          const on = start.replace(/«[^»]*»|ra\|te/, (w) => marker + w + marker);
          expect(steps(start, key, key, key)).toEqual([on, start, on]);
        }
      // With a value on one side only a pair is still read from its text: "!=" is no negation.
      for (const word of ["«rate»", "ra|te"])
        for (const line of ["W", "x W != y", "let W = 1", "W text", "a = 1; W text", "t = W;", "\"W text\"", "x + W + y"])
          expect(steps(wrap(line.replace("W", marker + word + marker)), key)).toEqual([wrap(line.replace("W", word))]);
    }
});

test("review r8 (2): an empty pair the key wrote comes out again beside a slash; a comment's own stars stay", () => {
  const wraps: ((t: string) => string)[] = [(t) => `Use \`${t}\` here.`, (t) => `\`\`\`js\n${t}\n\`\`\``, (t) => t];
  for (const wrap of wraps) {
    for (const marker of ["**", "*", "%%", "~~"])
      for (const line of ["t = x /| y", "t = x |/ y", "x /|/ y", "t = x | y"]) {
        const key = toggleWrap(marker), start = wrap(line), on = start.replace("|", `${marker}|${marker}`);
        expect(steps(start, key, key, key)).toEqual([on, start, on]);
        // Redo leaves the caret after the pair; back between its markers, the key still knows them.
        const back: StateCommand = ({ state, dispatch }) => {
          dispatch(state.update({ selection: EditorSelection.cursor(on.indexOf("|")) }));
          return true;
        };
        expect(steps(start, key, undo, redo, back, key).slice(3)).toEqual([on, start]);
      }
    // Both keys, taken out in either order.
    const start = wrap("t = x /| y");
    expect(steps(start, bold, italic, italic, bold)).toEqual([wrap("t = x /**|** y"), wrap("t = x /***|*** y"), wrap("t = x /**|** y"), start]);
    expect(steps(start, bold, italic, bold, italic)).toEqual([wrap("t = x /**|** y"), wrap("t = x /***|*** y"), wrap("t = x /*|* y"), start]);
  }
  // Nothing remembered: a comment's stars stay, and markers that are no stars come out.
  const code = (t: string) => `\`\`\`js\n${t}\n\`\`\``;
  expect(steps(code("x /**|**/ y"), bold, bold)).toEqual([code("x /****|****/ y"), code("x /**|**/ y")]);
  expect(steps(code("x /~~|~~ y"), toggleWrap("~~"))).toEqual([code("x /| y")]);
});

// SX review r9. A pointer's star and a multiplication went before a signed factor ("t = *rate* -1"): only a name, a
// number or a bracket after them counted.
test("review r9: a pointer's star and the sign after it stay before any factor, a signed one too", () => {
  const wraps: ((t: string) => string)[] = [
    (t) => `Use \`${t}\` here.`, (t) => `\`\`\`c\n${t}\n\`\`\``, (t) => `    ${t}`, (t) => `$$\n${t}\n$$`,
  ];
  for (const wrap of wraps)
    for (const marker of ["*", "**"]) {
      const key = toggleWrap(marker);
      for (const factor of ["-1", "-scale", "- scale", "+1", "+scale", "--i", "++i", "-(a)", "-*q", ".5", "::scale", "~mask", "!on", "&y"])
        for (const line of [`t = PICKED ${factor};`, `f(a, PICKED ${factor})`, `a + PICKED ${factor};`])
          for (const picked of ["S«rate»S", "Sra|teS", "«SrateS»", "«S rate S»"]) {
            const start = wrap(line.replace("PICKED", () => picked.replaceAll("S", marker)));
            const on = start.replace(/«[^»]*»|ra\|te/, (w) => marker + w + marker);
            expect(steps(start, key, key, key)).toEqual([on, start, on]);
          }
      // With a value on one side only, or before a sign that stands between two, a pair is still read from its text.
      for (const word of ["«rate»", "ra|te"])
        for (const line of ["W", "W -1", "let W = 1", "t = W;", "t = W + y;", "t = W / 2;", "t = W && y;", "t = W < y;", "x W -= 1"])
          expect(steps(wrap(line.replace("W", marker + word + marker)), key)).toEqual([wrap(line.replace("W", word))]);
    }
});
