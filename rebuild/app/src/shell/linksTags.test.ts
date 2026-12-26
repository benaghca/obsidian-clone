import { expect, test } from "vitest";
import { frontmatterTags, tagsInLine, tagsInText, tagTree, outgoingTargets, wikilinkTargets } from "./linksTags";
import { spansIn } from "./noteSpans";

test("wikilink targets skip fenced code and keep repeats", () => {
  const text = "See [[A]] and [[B#Head|alias]], [[A]]\n```\n[[Nope]]\n```\n![[C]] [[ ]]";
  expect(wikilinkTargets(text)).toEqual(["A", "B", "A", "C"]);
});

test("wikilink targets handle escaped pipes, brackets in targets, and ^ without #", () => {
  expect(wikilinkTargets("| [[Note\\|alias]] | [[Outside\\|alias]] |")).toEqual(["Note", "Outside"]);
  expect(wikilinkTargets("[[C#^abc]] and [[C^abc]]")).toEqual(["C", "C^abc"]);
  expect(wikilinkTargets("[[a[b]] [[[Note]]] [[a\\[b]]")).toEqual(["a[b", "[Note", "a\\[b"]);
});

test("wikilink targets follow CommonMark fence rules and skip inline code", () => {
  const text = [
    "[[Start]] `[[InSingle]]` ``[[InDouble]] ` [[StillInDouble]]`` `unclosed [[AfterUnclosed]]",
    "~~~",
    "```",
    "[[InTildeFence]]",
    "~~~",
    "````",
    "```",
    "[[InFourBacktickFence]]",
    "````",
    "\t```",
    "[[TabIndentedIsNotAFence]]",
    "\t```",
    "    ```",
    "[[FourSpaceIndentedIsNotAFence]]",
    "    ```",
    "```info`backtick",
    "[[BacktickInInfoStringIsNotAFence]]",
    "```",
    "[[InsideFenceNotClosedBy4SpaceIndent]]",
    "    ```",
    "``` trailing",
    "[[StillInsideFence]]",
  ].join("\n");
  expect(wikilinkTargets(text)).toEqual([
    "Start",
    "AfterUnclosed",
    "TabIndentedIsNotAFence",
    "FourSpaceIndentedIsNotAFence",
    "BacktickInInfoStringIsNotAFence",
  ]);
});

test("wikilink targets skip CRLF fences the same way", () => {
  const text = ["[[A]]", "```", "[[no]]", "```", "[[B]]", "````", "```", "[[still]]", "````", "```a`b", "[[C]]"].join("\r\n");
  expect(wikilinkTargets(text)).toEqual(["A", "B", "C"]);
});

test("tags: words after # at a word start, not headings, numbers, code or URL fragments", () => {
  expect(tagsInLine("#idea and #project/grove, x#no http://a.b/#frag")).toEqual(["idea", "project/grove"]);
  expect(tagsInLine("# Heading #tag")).toEqual(["tag"]);
  expect(tagsInLine("#123 #1a `#code` ##double")).toEqual(["1a"]);
});

test("tag tree nests, counts parents with their children, and ignores case", () => {
  const tree = tagTree(["project/grove", "Project", "idea", "project/Grove", "project/cinder"]);
  expect(tree.map((n) => [n.tag, n.count])).toEqual([
    ["idea", 1],
    ["project", 4],
  ]);
  expect(tree[1].children.map((n) => [n.name, n.count])).toEqual([
    ["cinder", 1],
    ["grove", 2],
  ]);
});

test("tags in text skip fenced code, including ~~~ and longer fences", () => {
  const text = "#a\n```js\n#no\n```\n#b\n~~~~\n```\n#still-no\n~~~~\n#c\n```\n#open-to-end";
  expect(tagsInText(text)).toEqual(["a", "b", "c"]);
});

test("frontmatter tags: list, inline list and plain forms, with or without #", () => {
  expect(frontmatterTags("---\ntags:\n  - alpha\n  - \"#beta\"\n  - 'gamma/delta'\ntitle: x\n---\nBody #inline")).toEqual({
    tags: ["alpha", "beta", "gamma/delta"],
    end: 7,
  });
  expect(frontmatterTags('---\ntags: [one, "#two", three]\n---\n').tags).toEqual(["one", "two", "three"]);
  expect(frontmatterTags("---\naliases: [x]\ntag: solo, pair\n---").tags).toEqual(["solo", "pair"]);
  // As in YAML, " #" starts a comment.
  expect(frontmatterTags("---\ntags: a # not a tag\n---").tags).toEqual(["a"]);
  expect(frontmatterTags("---\nTags: a b\n---").tags).toEqual(["a", "b"]);
  // Not frontmatter: not at the very start, or never closed.
  expect(frontmatterTags("\n---\ntags: [a]\n---")).toEqual({ tags: [], end: 0 });
  expect(frontmatterTags("---\ntags: [a]")).toEqual({ tags: [], end: 0 });
  // Invalid values are dropped.
  expect(frontmatterTags("---\ntags: [\"two words\", 123, ok]\n---").tags).toEqual(["ok"]);
});

test("tagsInText adds frontmatter tags and doesn't read # inside it as tags", () => {
  const text = "---\ntags: [front]\nnote: \"see #notatag\"\n---\n#body\n```\n#code\n```";
  expect(tagsInText(text)).toEqual(["front", "body"]);
});

test("frontmatterTags and tagsInText skip a leading UTF-8 BOM", () => {
  // BOM + frontmatter tags
  expect(frontmatterTags("\uFEFF---\ntags: [a]\n---\n#b")).toEqual({ tags: ["a"], end: 3 });
  expect(tagsInText("\uFEFF---\ntags: [a]\nnote: #notatag\n---\n#b")).toEqual(["a", "b"]);
  // BOM + no frontmatter
  expect(frontmatterTags("\uFEFF#body\n")).toEqual({ tags: [], end: 0 });
  expect(tagsInText("\uFEFF#body\n")).toEqual(["body"]);
  // A BOM not at the start does not open frontmatter
  expect(frontmatterTags("x\uFEFF---\ntags: [a]\n---\n#b")).toEqual({ tags: [], end: 0 });
  expect(tagsInText("x\uFEFF---\ntags: [a]\n---\n#b")).toEqual(["b"]);
});

test("Markdown links to notes count as links when asked for; web links, code and other files' text don't (S1208 TD)", () => {
  const text = "[a](Notes/One.md) [[Two]] ![b](<My note.md#Part>)\n[web](https://example.com/x.md) `[no](Code.md)`\n```\n[no](Fence.md)\n```";
  expect(outgoingTargets(spansIn(text))).toEqual(["Notes/One.md", "Two", "My note.md"]);
  expect(wikilinkTargets(text)).toEqual(["Two"]);
});

test("a Markdown link's destination keeps its parentheses, in pairs or escaped (S1208 TD review r1)", () => {
  const of = (text: string) => outgoingTargets(spansIn(text));
  expect(of("[plan](Plan_(draft).md) and [b](B.md)")).toEqual(["Plan_(draft).md", "B.md"]);
  expect(of("[plan](Plan_((a)_(b)).md \"A title\")")).toEqual(["Plan_((a)_(b)).md"]);
  expect(of("[plan](Plan_\\(draft.md) [c](<C (1).md> 'T')")).toEqual(["Plan_\\(draft.md", "C (1).md"]);
  expect(of("([in brackets](In.md)) [never closed](Open_(a.md [d](D.md)")).toEqual(["In.md", "D.md"]);
  // Review r3: a label's brackets too, and an image as a link's label.
  expect(of("[plan [v2]](Plan_(draft).md) [a [b [c]] \\] d](Deep.md) and [x](X.md)")).toEqual(["Plan_(draft).md", "Deep.md", "X.md"]);
  expect(of("[![shown](a.md)](Note.md) [one [two](Two.md) three](Three.md) [open [a](A.md)")).toEqual(["a.md", "Note.md", "Two.md", "A.md"]);
  // Review r4: a title's own quotes escaped, and one in parentheses.
  expect(of(String.raw`[plan [v2]](Plan_(draft).md "A \"draft\"") [b](B.md 'it\'s') [c](C.md (a \) title)) [d](D.md "a \\") [e](E.md "open\")`)).toEqual(["Plan_(draft).md", "B.md", "C.md", "D.md"]);
  expect(of("[empty]() [none](<>) [cut](Cut")).toEqual([]);
});
