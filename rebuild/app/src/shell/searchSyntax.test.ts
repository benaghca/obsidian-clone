import { describe, expect, it } from "vitest";
import { needsIndex, parseQuery, regexNotice, resultCount, resultSpans, spansOf, highlightsOf, matchCount } from "./searchQuery";
import { lineHighlights } from "./searchView";
import { blockRegions, sectionRegions, taskRegions } from "./searchRegions";
import { searchVault } from "./searchVault";
import type { Line } from "./searchQuery";

const lines = (text: string): Line[] => text.split("\n").map((text, i) => ({ line: i + 1, text }));

describe("search syntax", () => {
  it("keeps the path slash rule and treats only a closed slash pair as a regex", () => {
    expect(parseQuery("path:/Projects/")).toEqual({ op: "term", text: "projects", field: "path" });
    expect(parseQuery("path:/")).toEqual({ op: "term", text: "", field: "path" });
    expect(parseQuery("https://example.com")).toEqual({ op: "term", text: "https://example.com", field: "any" });
    expect(parseQuery("/Projects/")).toEqual({ op: "regex", source: "Projects", flags: "i", field: "any" });
    expect(parseQuery("path:/^a/")).toEqual({ op: "regex", source: "^a", flags: "i", field: "path" });
    expect(parseQuery("file:/Projects/")).toEqual({ op: "regex", source: "Projects", flags: "i", field: "file" });
    expect(parseQuery("/foo")).toEqual({ op: "term", text: "/foo", field: "any" });
    expect(parseQuery(".*")).toEqual({ op: "term", text: ".*", field: "any" });
    expect(parseQuery("(usd)")).toEqual({ op: "term", text: "usd", field: "any" });
  });

  it("parses section, block, task, nesting, negation and quotes", () => {
    expect(parseQuery("section:(a b)")).toEqual({
      op: "section",
      part: { op: "and", parts: [
        { op: "term", text: "a", field: "any" },
        { op: "term", text: "b", field: "any" },
      ] },
    });
    expect(parseQuery('block:("star wars" -done)')).toEqual({
      op: "block",
      part: { op: "and", parts: [
        { op: "term", text: "star wars", field: "any" },
        { op: "not", part: { op: "term", text: "done", field: "any" } },
      ] },
    });
    expect(parseQuery("task:")).toEqual({ op: "task", kind: "any", part: null });
    expect(parseQuery("task-todo:")).toEqual({ op: "task", kind: "todo", part: null });
    expect(parseQuery("task-done:(shipped)")).toEqual({
      op: "task",
      kind: "done",
      part: { op: "term", text: "shipped", field: "any" },
    });
    expect(parseQuery("section:")).toBeNull();
    expect(parseQuery("line:")).toBeNull();
    expect(parseQuery("task:(task:(a))")).toMatchObject({ op: "task", part: { op: "task" } });
  });

  it("stores match-case only when it differs, and bakes regex case into flags", () => {
    expect(parseQuery("match-case:Foo")).toEqual({ op: "term", text: "Foo", field: "any", sensitive: true });
    expect(parseQuery("Foo", true)).toEqual({ op: "term", text: "Foo", field: "any" });
    expect(parseQuery("ignore-case:Foo", true)).toEqual({ op: "term", text: "foo", field: "any", sensitive: false });
    expect(parseQuery("match-case:/Foo/")).toEqual({ op: "regex", source: "Foo", flags: "", field: "any" });
    expect(parseQuery("/Foo/i")).toEqual({ op: "regex", source: "Foo", flags: "i", field: "any" });
    expect(parseQuery("/a\\/b/")).toEqual({ op: "regex", source: "a/b", flags: "i", field: "any" });
    expect(parseQuery("tag:#Idea")).toEqual({ op: "term", text: "idea", field: "tag" });
    expect(parseQuery("match-case:(Foo Bar)")).toEqual({
      op: "and",
      parts: [
        { op: "term", text: "Foo", field: "any", sensitive: true },
        { op: "term", text: "Bar", field: "any", sensitive: true },
      ],
    });
  });

  it("rejects a bad regular expression without throwing", () => {
    const files = { "A.md": "alpha [draft]" };
    expect(parseQuery("/foo/q")).toEqual({ op: "term", text: "/foo/q", field: "any" });
    for (const query of ["/[/", "/(/", "//", "/foo/v", "/foo/ii", "/foo/q"]) {
      expect(() => searchVault(files, query)).not.toThrow();
      expect(searchVault(files, query)).toEqual({});
    }
  });

  it("matches sections, blocks, tasks and case flags", () => {
    const note = [
      "---",
      "status: open",
      "---",
      "Intro alpha",
      "",
      "# Title",
      "",
      "Body beta",
      "",
      "## Nested",
      "",
      "- [ ] buy milk",
      "  extra alpha",
      "- [x] shipped",
      "",
      "```",
      "code alpha",
      "```",
      "",
      "| col | alpha |",
      "| --- | --- |",
    ].join("\n");
    const files = { "Notes/Page.md": note, "alpha.png": "pixels" };
    const hit = (query: string) => searchVault(files, query)?.["Notes/Page.md"];
    expect(hit("section:(Intro alpha)")?.lines).toEqual([4]);
    expect(hit("section:(Body beta)")?.lines).toEqual([8]);
    expect(hit("section:(buy milk)")?.lines).toEqual([12]);
    expect(hit("task-todo:milk")?.lines).toEqual([12]);
    expect(hit("task-done:shipped")?.lines).toEqual([14]);
    expect(hit("task-todo:")?.lines).toEqual([12]);
    expect(hit("task:")?.lines.length).toBeGreaterThan(0);
    expect(hit("block:(extra alpha)")?.lines).toEqual([13]);
    expect(hit("/milk/")?.lines).toEqual([12]);
    expect(hit("line:(extra alpha)")?.lines).toEqual([13]);
    expect(hit("match-case:Alpha")).toBeUndefined();
    expect(hit("match-case:alpha")?.lines).toContain(4);
    expect(hit("file:/^Page/")?.lines).toEqual([]);
    expect(searchVault(files, "file:/^Page/")).toHaveProperty("Notes/Page.md");
    expect(searchVault(files, "path:/Notes/")?.["Notes/Page.md"]).toBeTruthy();
    expect(hit("section:(task-todo:shipped)")).toBeUndefined();
    expect(searchVault(files, "/alpha/")?.["alpha.png"]).toEqual({});
  });

  it("splits headings, list items and checkboxes the way the matcher describes", () => {
    const body = lines("# A\n\n## B\ntext\n\n- [ ] one\n  cont\n- [x] two\n\npara");
    const sections = sectionRegions(body).map((region) => region.map((l) => l.text).join("\n"));
    expect(sections[0].startsWith("# A")).toBe(true);
    expect(sections[0]).toContain("## B");
    expect(sections[1].startsWith("## B\ntext")).toBe(true);
    expect(sections[1]).toContain("- [ ] one");
    const tasks = taskRegions(body, "todo").map((region) => region.map((l) => l.text));
    expect(tasks).toEqual([["- [ ] one", "  cont"]]);
    expect(taskRegions(body, "done").map((region) => region[0].text)).toEqual(["- [x] two"]);
    expect(blockRegions(body).some((region) => region.length === 1 && region[0].text === "para")).toBe(true);
  });

  it("counts plain words the way matchCount does, and sends line and task queries to the index", () => {
    const shown = [{ line: 1, text: "star wars and stars" }];
    const q = parseQuery('"star wars" star')!;
    expect(resultCount(shown, q)).toBe(matchCount(shown, highlightsOf(q)));
    expect(resultSpans("star wars", q).map((s) => s.from)).toEqual(spansOf("star wars", highlightsOf(q)).map((s) => s.from));
    expect(needsIndex(parseQuery("file:a"))).toBe(false);
    expect(needsIndex(parseQuery("line:(file:a)"))).toBe(true);
    expect(needsIndex(parseQuery("task-todo:"))).toBe(true);
    expect(needsIndex(parseQuery("/a/"))).toBe(true);
    expect(needsIndex(parseQuery("file:/a/"))).toBe(true);
    expect(needsIndex(parseQuery("path:/^a/"))).toBe(true);
  });

  it("keeps a nested task's kind on a one-task note", () => {
    const todo = { "T.md": "- [ ] milk" };
    const done = { "T.md": "- [x] milk" };
    expect(searchVault(todo, "task-todo:(task-done:milk)")).toEqual({});
    expect(searchVault(todo, "task-done:(task-todo:milk)")).toEqual({});
    expect(searchVault(todo, "task-todo:(task-todo:milk)")?.["T.md"]).toBeTruthy();
    expect(searchVault(todo, "task-todo:(task-done:)")).toEqual({});
    expect(searchVault(done, "task-done:(task-todo:milk)")).toEqual({});
    expect(searchVault(done, "task-todo:(task-done:milk)")).toEqual({});
    expect(searchVault(done, "task-done:(task-done:milk)")?.["T.md"]).toBeTruthy();
  });

  it("keeps file, tag and negation meaning inside line:", () => {
    const files = { "Project.md": "alpha", "Other.md": "Project alpha" };
    expect(searchVault(files, "line:(file:Project alpha)")?.["Project.md"]?.lines).toEqual([1]);
    expect(searchVault(files, "line:(file:Project alpha)")?.["Other.md"]).toBeUndefined();
    expect(searchVault({ "N.md": "present\nnope" }, "line:(-absent)")?.["N.md"]?.lines).toEqual([1, 2]);
    const tagged = { "Line.md": "a\nb\n#x\nx\na b" };
    expect(searchVault(tagged, "line:(tag:x)")?.["Line.md"]?.lines).toEqual([1, 2, 3, 4, 5]);
    expect(searchVault(tagged, "line:(tag:x)")?.["Line.md"]?.count).toBe(1);
  });

  it("matches a content regular expression across lines and keeps line: on one line", () => {
    const cross = { "N.md": "start\nend" };
    expect(searchVault(cross, "content:/start\\s+end/")?.["N.md"]?.lines).toEqual([1, 2]);
    expect(searchVault(cross, "content:/start.*end/s")?.["N.md"]?.lines).toEqual([1, 2]);
    expect(searchVault(cross, "content:/start.*end/")).toEqual({});
    expect(searchVault(cross, "/^end/")).toEqual({});
    expect(searchVault(cross, "/^end/m")?.["N.md"]?.lines).toEqual([2]);
    expect(searchVault(cross, "line:/start\\s+end/")).toEqual({});
    expect(searchVault(cross, "/^END/ims")?.["N.md"]?.lines).toEqual([2]);
    expect(searchVault(cross, "/^END/i")).toEqual({});
    expect(searchVault({ "N.md": "fooXYZ bar" }, "/foo.*bar/")?.["N.md"]?.lines).toEqual([1]);
    expect(searchVault({ "y.md": "y" }, "/[^x]/")?.["y.md"]).toBeTruthy();
    expect(searchVault({ "x.md": "x" }, "/[^x]/")).toEqual({});
    expect(searchVault({ "N.md": "a-b" }, "/\\W/")?.["N.md"]).toBeTruthy();
    expect(searchVault({ "abc.md": "abc" }, "/\\W/")).toEqual({});
    expect(searchVault({ "é.md": "é" }, "/\\w/")).toEqual({});
    expect(searchVault({ "N.md": "a" }, "/(?=a)/")).toEqual({});
    expect(regexNotice(parseQuery("/(?=a)/"))).toBe("This regular expression uses syntax Grove cannot run.");
    expect(regexNotice(parseQuery("/foo/"))).toBeNull();
    expect(regexNotice(parseQuery("path:Notes /[/"))).toBe("This regular expression is not valid.");
    expect(regexNotice(parseQuery("/(?:a)/"))).toBeNull();
  });

  // S1208 TC review r2: JavaScript refuses some patterns the matcher runs, and the notice stood over their results.
  // search.rs `the_patterns_searchsyntax_test_calls_broken_are` compiles the same two lists.
  it("calls a regular expression broken only when the matcher cannot compile it", () => {
    for (const source of ["(?i)alpha", "(?i:alpha)", "(?P<name>a)", "a**", "a{2}{3}", "^*a", "\\b+a", "()*", "a|", "[](]", "[^](]", "[[(]", "[(*]", "\\[\\(\\)", "(?x) a # ("]) {
      expect(regexNotice(parseQuery(`/${source}/`)), source).toBeNull();
    }
    for (const source of ["[", "[a", "[^]", "[]", "(", "(a", "a)", "((a)", "*a", "a|*", "(+a)", "(?:?a)", "(a[)]"]) {
      expect(regexNotice(parseQuery(`/${source}/`)), source).toBe("This regular expression is not valid.");
    }
    // With `u` a class can hold another.
    expect(regexNotice(parseQuery("/[a[(]b)]/u"))).toBeNull();
    expect(regexNotice(parseQuery("/[a[b]/u"))).toBe("This regular expression is not valid.");
  });

  it("keeps class escapes ASCII inside a class and outside one", () => {
    expect(searchVault({ "é.md": "é" }, "/[\\w]/")).toEqual({});
    expect(searchVault({ "é.md": "é" }, "/.*[\\w]/")).toEqual({});
    expect(searchVault({ "é.md": "é" }, "/[\\W]/")?.["é.md"]).toBeTruthy();
    expect(searchVault({ "D.md": "-" }, "/[\\W]/")?.["D.md"]).toBeTruthy();
    expect(searchVault({ "A.md": "a" }, "/[\\w]/")?.["A.md"]).toBeTruthy();
    expect(searchVault({ "A.md": "a" }, "/.*[\\w]/")?.["A.md"]).toBeTruthy();
  });

  it("shows the branch that matched a section, not a per-line anchor", () => {
    const files = { "N.md": "start\nend" };
    const hit = searchVault(files, "section:(/^end/ OR start)")?.["N.md"];
    expect(hit?.lines).toEqual([1]);
    expect(hit?.count).toBe(1);
    // The paragraph `end\\nstart` is one block, so `/^end/` matches that window and
    // only the line the match overlaps. The heading line stays out.
    const nested = { "N.md": "# H\nend\nstart" };
    expect(searchVault(nested, "section:(block:(/^end/))")?.["N.md"]?.lines).toEqual([2]);
    // A wider section also contains `start\\nxx\\nend`. Only the block whose joined
    // text is `start\\nend` is the match window.
    const wider = { "N.md": "# H\nstart\nxx\nend\n\nstart\nend" };
    expect(searchVault(wider, "section:(block:(/^start\\nend/))")?.["N.md"]?.lines).toEqual([6, 7]);
  });

  it("highlights every plain-query occurrence when the command sent no spans", () => {
    const text = Array.from({ length: 129 }, () => "a").join(" ");
    expect(lineHighlights(text, [], ["a"], false)).toHaveLength(129);
    expect(lineHighlights(text, undefined, ["a"], false)).toHaveLength(129);
    expect(lineHighlights(text, [{ from: 0, to: 1 }], ["a"], false)).toEqual([{ from: 0, to: 1 }]);
  });

  it("matches a nested quantifier without the backtracking engine", () => {
    const text = `${"a".repeat(40)}c`;
    const started = Date.now();
    const hit = searchVault({ "N.md": text }, "/(a+)+b|c/");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(hit?.["N.md"]?.lines).toEqual([1]);
  });
});
