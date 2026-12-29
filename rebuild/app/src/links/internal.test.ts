import { markdownLanguage } from "@codemirror/lang-markdown";
import { expect, test } from "vitest";
import { formatLink, linkResolver, linkTargets, markdownDest, newNoteTarget, relativePath, resolveLink, rewriteLinks } from "./internal";

const notes = [
  { name: "Ideas", path: "Ideas.md" },
  { name: "Plan", path: "Projects/Plan.md" },
  { name: "Plan", path: "Archive/Plan.md" },
  { name: "Deep note", path: "Projects/Sub/Deep note.md" },
];

test("new links follow the link format and the wikilink setting", () => {
  const wiki = (format: "shortest" | "relative" | "absolute") => ({ format, wikilinks: true });
  expect(formatLink("Ideas.md", "Projects/Plan.md", notes, wiki("shortest"))).toBe("[[Ideas]]");
  expect(formatLink("Projects/Plan.md", "Ideas.md", notes, wiki("shortest"))).toBe("[[Projects/Plan]]"); // name is shared
  expect(formatLink("Projects/Sub/Deep note.md", "Projects/Plan.md", notes, wiki("relative"))).toBe("[[Sub/Deep note]]");
  expect(formatLink("Ideas.md", "Projects/Sub/Deep note.md", notes, wiki("relative"))).toBe("[[../../Ideas]]");
  expect(formatLink("Projects/Sub/Deep note.md", "Ideas.md", notes, wiki("absolute"), "deep")).toBe("[[Projects/Sub/Deep note|deep]]");
  expect(formatLink("Projects/Sub/Deep note.md", "Ideas.md", notes, { format: "shortest", wikilinks: false })).toBe("[Deep note](Deep%20note.md)");
  expect(formatLink("Ideas.md", "Projects/Plan.md", notes, { format: "relative", wikilinks: false }, undefined, "#Top")).toBe("[Ideas](../Ideas.md#Top)");
  expect(relativePath("", "a/b.md")).toBe("a/b.md");
  expect(relativePath("a/b", "a/c.md")).toBe("../c.md");
});

test("links resolve by vault path, by path from the note, or by name", () => {
  expect(resolveLink("Ideas", null, notes)).toBe("Ideas.md");
  expect(resolveLink("ideas#Heading", null, notes)).toBe("Ideas.md");
  expect(resolveLink("Projects/Plan", null, notes)).toBe("Projects/Plan.md");
  expect(resolveLink("Plan", "Projects/Sub/Deep note.md", notes)).toBe("Projects/Plan.md"); // shallowest when not beside
  expect(resolveLink("Plan", "Archive/Other.md", notes)).toBe("Archive/Plan.md"); // the one beside the linking note
  expect(resolveLink("../Plan", "Projects/Sub/Deep note.md", notes)).toBe("Projects/Plan.md");
  expect(resolveLink("Sub/Deep%20note.md", "Projects/Plan.md", notes)).toBe("Projects/Sub/Deep note.md");
  expect(resolveLink("../../../x", "a/b.md", notes)).toBeNull();
  expect(resolveLink("Missing", null, notes)).toBeNull();
});

test("the same snapshot resolves case, clashes, partial paths and a later edit", () => {
  const cased = [{ name: "A", path: "A.md" }, { name: "A", path: "a.md" }];
  expect(resolveLink("A", null, cased)).toBe("a.md"); // the later path wins when only case differs
  const partial = [{ name: "Note", path: "Z/Sub/Note.md" }, { name: "Note", path: "A/Sub/Note.md" }];
  expect(resolveLink("Sub/Note", null, partial)).toBe("Z/Sub/Note.md");
  const tied = [{ name: "Plan", path: "B/Plan.md" }, { name: "Plan", path: "A/Plan.md" }];
  expect(resolveLink("Plan", "Other/X.md", tied)).toBe("B/Plan.md"); // same depth: the earlier note
  expect(resolveLink("Plan", "A/X.md", tied)).toBe("A/Plan.md"); // the one beside the linking note
  const beside = [{ name: "Plan", path: "Shallow/Plan.md" }, { name: "Plan", path: "Deep/B/Plan.md" }];
  expect(resolveLink("Plan", "Deep/B/X.md", beside)).toBe("Deep/B/Plan.md"); // beside, though it is deeper
  expect(resolveLink("Upper", null, [{ name: "Upper", path: "Upper.MD" }])).toBe("Upper.MD");
  expect(resolveLink("pic.png", null, [{ name: "pic.png", path: "Assets/pic.png" }])).toBe("Assets/pic.png");
  const growing = [{ name: "A", path: "A.md" }];
  expect(resolveLink("Nested", null, growing)).toBeNull();
  growing.push({ name: "Nested", path: "Folder/Nested.md" });
  expect(resolveLink("Nested", null, growing)).toBe("Folder/Nested.md");
  const resolve = linkResolver(notes);
  expect(resolve("Plan", "Archive/Other.md")).toBe(resolveLink("Plan", "Archive/Other.md", notes));
  expect(resolve("../Plan", "Projects/Sub/Deep note.md")).toBe("Projects/Plan.md");
});

test("partial paths keep today's winner and do not walk the file list", () => {
  const rawFirst = [
    { name: "note", path: "other/folder/note" },
    { name: "Note", path: "x/folder/note.md" },
  ];
  expect(resolveLink("folder/note", null, rawFirst)).toBe("other/folder/note");
  expect(resolveLink("folder/note", null, [rawFirst[1], rawFirst[0]])).toBe("x/folder/note.md");
  expect(resolveLink("Folder/Note", null, [{ name: "Note", path: "Dir/Folder/Note.md" }])).toBe("Dir/Folder/Note.md");
  expect(resolveLink("dir/pic.png", null, [{ name: "pic.png", path: "assets/dir/pic.png" }])).toBe("assets/dir/pic.png");
  expect(resolveLink("no/such", null, rawFirst)).toBeNull();
  expect(resolveLink("/Sub/Note", null, [{ name: "Note", path: "X/Sub/Note.md" }])).toBeNull();
  expect(resolveLink("/Sub/Note", null, [{ name: "Note", path: "Sub/Note.md" }])).toBe("Sub/Note.md");
  const exact = [{ name: "Note", path: "Long/Sub/Note.md" }, { name: "Note", path: "Sub/Note.md" }];
  expect(resolveLink("Sub/Note", null, exact)).toBe("Sub/Note.md");
  expect(resolveLink("dir/.md", null, [{ name: ".md", path: "dir/.md" }])).toBeNull();
  expect(resolveLink(".MD", null, [{ name: ".MD", path: ".MD" }])).toBeNull();
  const growing = [{ name: "A", path: "A.md" }];
  expect(resolveLink("Sub/Note", null, growing)).toBeNull();
  growing.push({ name: "Note", path: "Z/Sub/Note.md" });
  expect(resolveLink("Sub/Note", null, growing)).toBe("Z/Sub/Note.md");

  const notes = Array.from({ length: 400 }, (_, i) => ({ name: `N${i}`, path: `d${i % 20}/N${i}.md` }));
  notes.push({ name: "Note", path: "Z/Sub/Note.md" }, { name: "pic.png", path: "assets/dir/pic.png" });
  // Reads of `path` and `name` on this snapshot. The suffix map keeps the strings it
  // needs, so a later partial-path lookup does not touch the notes. `notes.find` would.
  let reads = 0;
  const watched = notes.map((note) => new Proxy(note, {
    get(target, prop, receiver) {
      if (prop === "path" || prop === "name") reads += 1;
      return Reflect.get(target, prop, receiver);
    },
  }));
  const resolve = linkResolver(watched);
  expect(resolve("Sub/Note", null)).toBe("Z/Sub/Note.md");
  reads = 0;
  expect(resolve("Sub/Note", null)).toBe("Z/Sub/Note.md");
  expect(resolve("dir/pic.png", "d0/N0.md")).toBe("assets/dir/pic.png");
  expect(resolve("no/such", null)).toBeNull();
  expect(resolve("Missing/Path", "d0/N0.md")).toBeNull();
  for (let i = 0; i < 8; i++) expect(resolve("gone/missing", null)).toBeNull();
  expect(reads).toBe(0);
});

test("renaming a note rewrites the links to it, keeping headings and display text, not code", () => {
  const before = [...notes, { name: "Old", path: "Old.md" }];
  const after = [...notes, { name: "New name", path: "Folder/New name.md" }];
  const text = [
    "See [[Old]] and [[Old#Part|the part]] and ![[old]].",
    "Also [old](Old.md#Part) and [[Ideas]] and [web](https://old.md).",
    "`[[Old]]` stays in code",
    "```",
    "[[Old]]",
    "```",
  ].join("\n");
  const r = rewriteLinks(text, "Ideas.md", "Old.md", "Folder/New name.md", before, after, { format: "shortest", wikilinks: true });
  expect(r.count).toBe(4);
  expect(r.text.split("\n")).toEqual([
    "See [[New name]] and [[New name#Part|the part]] and ![[New name]].",
    "Also [old](New%20name.md#Part) and [[Ideas]] and [web](https://old.md).",
    "`[[Old]]` stays in code",
    "```",
    "[[Old]]",
    "```",
  ]);
  const abs = rewriteLinks("[[Old]]", "Projects/Plan.md", "Old.md", "Folder/New name.md", before, after, { format: "absolute", wikilinks: true });
  expect(abs.text).toBe("[[Folder/New name]]");
});

test("a link's target is known to exist or not without a scan (links to missing notes are drawn faded)", () => {
  const files = [...notes.map((n) => ({ path: n.path, is_dir: false })), { path: "pic.png", is_dir: false }, { path: "Projects", is_dir: true }];
  const exists = linkTargets(files, notes);
  const found = ["Ideas", "ideas", "Ideas.md", "Plan#Goals", "#Heading in this note", "Projects/Plan", "projects/plan.md", "Sub/Deep note", "../Archive/Plan", "pic.png", "Deep%20note.md"];
  expect(found.filter((t) => !exists(t, "Projects/Other.md"))).toEqual([]);
  expect(["Missing", "Projects", "Nowhere/Plan", "pic"].filter((t) => exists(t, "Projects/Other.md"))).toEqual([]);
});

test("escaped Markdown destinations resolve and retain their escaping on rename", () => {
  const old = { name: "a(b)", path: "Projects/a(b).md" };
  const next = { name: "c(d) 100%", path: "Projects/c(d) 100%.md" };
  expect(resolveLink("Projects/a\\(b\\).md#Top", "Linker.md", [old])).toBe(old.path);
  const exists = linkTargets([{ path: old.path, is_dir: false }], [old]);
  expect(exists("Projects/a\\(b\\).md", "Linker.md")).toBe(true);
  const r = rewriteLinks(
    "[x](Projects/a\\(b\\).md#Top) ![alt](Projects/a\\(b\\).md) [pct](Projects/a%28b%29.md) `[](Projects/a\\(b\\).md)`",
    "Linker.md", old.path, next.path, [old], [next], { format: "shortest", wikilinks: false },
  );
  expect(r.count).toBe(3);
  expect(r.text).toBe("[x](c\\(d\\)%20100%25.md#Top) ![alt](c\\(d\\)%20100%25.md) [pct](c%28d%29%20100%25.md) `[](Projects/a\\(b\\).md)`");
});

test("renaming leaves double-backtick spans and short or deeply indented fences byte for byte", () => {
  const before = [...notes, { name: "Old", path: "Old.md" }];
  const after = [...notes, { name: "New name", path: "Folder/New name.md" }];
  const style = { format: "shortest" as const, wikilinks: true };
  const rewrite = (text: string) => rewriteLinks(text, "Ideas.md", "Old.md", "Folder/New name.md", before, after, style);

  const spans = [
    "[[Old]] `` a`[[Old]]b `` ``[[Old]]`` ``x`` `` a`b `` [[Old]]",
    "``[[Old]] ` [[Old]]``",
    "`` [old](Old.md) ` still `` [old](Old.md)",
    "`unclosed [[Old]]",
    "```[[Old]]```",
  ].join("\n");
  const spanned = rewrite(spans);
  expect(spanned.count).toBe(4);
  expect(spanned.text).toBe([
    "[[New name]] `` a`[[Old]]b `` ``[[Old]]`` ``x`` `` a`b `` [[New name]]",
    "``[[Old]] ` [[Old]]``",
    "`` [old](Old.md) ` still `` [old](New%20name.md)",
    "`unclosed [[New name]]",
    "```[[Old]]```",
  ].join("\n"));
  expect(rewrite(spanned.text)).toEqual({ text: spanned.text, count: 0 });

  const crlf = "`` a`b ``\r\n``x``\r\n``[[Old]]``\r\n[[Old]]\r\n";
  const cr = rewrite(crlf);
  expect(cr).toEqual({ text: "`` a`b ``\r\n``x``\r\n``[[Old]]``\r\n[[New name]]\r\n", count: 1 });

  // A shorter line does not close a longer fence. Four spaces, a tab, or trailing
  // text does not close one either. A backtick in the info string is not a fence.
  const fences = [
    "[[Old]]",
    "````",
    "```",
    "[[Old]]",
    "````",
    "```",
    "[[Old]]",
    "    ```",
    "``` trailing",
    "[[Old]]",
    "```",
    "    ```",
    "[[Old]]",
    "\t```",
    "[[Old]]",
    "```info`backtick",
    "[[Old]]",
    "~~~",
    "```",
    "[[Old]]",
    "~~~",
    "[[Old]]",
  ].join("\n");
  const fenced = rewrite(fences);
  expect(fenced.count).toBe(5);
  expect(fenced.text).toBe([
    "[[New name]]",
    "````",
    "```",
    "[[Old]]",
    "````",
    "```",
    "[[Old]]",
    "    ```",
    "``` trailing",
    "[[Old]]",
    "```",
    "    ```",
    "[[New name]]",
    "\t```",
    "[[New name]]",
    "```info`backtick",
    "[[New name]]",
    "~~~",
    "```",
    "[[Old]]",
    "~~~",
    "[[New name]]",
  ].join("\n"));
  expect(rewrite(fenced.text)).toEqual({ text: fenced.text, count: 0 });

  // The indented fence line stays, and it does not open a fence; it is indented code.
  // Links in indented code stay, while a link after it at column 0 follows.
  expect(rewrite("```\n    [[Old]]\n    ```\n[[Old]]\n```\n")).toEqual({
    text: "```\n    [[Old]]\n    ```\n[[Old]]\n```\n",
    count: 0,
  });
  expect(rewrite("    [[Old]]\n    ```\n[[Old]]")).toEqual({
    text: "    [[Old]]\n    ```\n[[New name]]",
    count: 1,
  });
  expect(rewrite("`` a`b ``\n``x``\n````\n```\n[[Keep]]\n````\n    ```\n").count).toBe(0);
  expect(rewrite("`` a`b ``\n``x``\n````\n```\n[[Keep]]\n````\n    ```\n").text).toBe("`` a`b ``\n``x``\n````\n```\n[[Keep]]\n````\n    ```\n");

  // Three spaces still open and close. Trailing spaces on a closer still close.
  expect(rewrite("   ```\n[[Old]]\n   ```\n[[Old]]\n```   \n[[Old]]\n```\n")).toEqual({
    text: "   ```\n[[Old]]\n   ```\n[[New name]]\n```   \n[[Old]]\n```\n",
    count: 1,
  });
});

test("renaming keeps a CRLF fence closed and preserves the carriage return", () => {
  const before = [...notes, { name: "Old", path: "Old.md" }];
  const after = [...notes, { name: "New name", path: "Folder/New name.md" }];
  const rewrite = (text: string) => rewriteLinks(text, "Ideas.md", "Old.md", "Folder/New name.md", before, after, { format: "shortest", wikilinks: true });
  const text = [
    "```js",
    "[[Old]]",
    "```",
    "[[Old]]",
    "````",
    "```",
    "[[Old]]",
    "````",
    "    ```",
    "[[Old]]",
    "\t```",
    "[[Old]]",
    "```a`b",
    "[[Old]]",
    "~~~",
    "[[Old]]",
    "```",
    "~~~",
    "[[Old]]",
  ].join("\r\n") + "\r\n";
  const once = rewrite(text);
  expect(once.count).toBe(5);
  expect(once.text).toBe([
    "```js",
    "[[Old]]",
    "```",
    "[[New name]]",
    "````",
    "```",
    "[[Old]]",
    "````",
    "    ```",
    "[[New name]]",
    "\t```",
    "[[New name]]",
    "```a`b",
    "[[New name]]",
    "~~~",
    "[[Old]]",
    "```",
    "~~~",
    "[[New name]]",
  ].join("\r\n") + "\r\n");
  expect(rewrite(once.text)).toEqual({ text: once.text, count: 0 });
  expect(rewrite("```\r\n[[Old]]")).toEqual({ text: "```\r\n[[Old]]", count: 0 });
});

test("a missing link's new note is the path lookup then finds", () => {
  const from = "Jobs/Alpha.md";
  // Create where newNoteTarget says, then the same target must resolve to it.
  const made = (target: string) => {
    const t = newNoteTarget(target, from);
    if (!t) return null;
    const path = `${t.path}.md`;
    expect(resolveLink(target, from, [{ name: path.split("/").pop()!.slice(0, -3), path }])).toBe(path);
    return t;
  };
  expect(made("./Caf%C3%A9.md")).toEqual({ path: "Jobs/Café", bare: false });
  expect(made("./Caf%C3%A9")).toEqual({ path: "Jobs/Café", bare: false });
  expect(made("../Crew/New%20one.md")).toEqual({ path: "Crew/New one", bare: false });
  expect(made("./Owner")).toEqual({ path: "Jobs/Owner", bare: false });
  expect(made("../Top")).toEqual({ path: "Top", bare: false });
  expect(made("Plain name")).toEqual({ path: "Plain name", bare: true });
  expect(made("Crew/Sub/Deep")).toEqual({ path: "Crew/Sub/Deep", bare: false });
  expect(newNoteTarget("./Owner", "Root.md")).toEqual({ path: "Owner", bare: false });
  // A file name that is dots plus ".md" stays a file name: "./..md" is Jobs/..md, not the folder Jobs.
  expect(made("./..md")).toEqual({ path: "Jobs/.", bare: false });
  expect(made("./...md")).toEqual({ path: "Jobs/..", bare: false });
  expect(resolveLink("./..md", from, [{ name: "Jobs", path: "Jobs.md" }])).toBeNull();
  // Above the vault folder, encoded or not: nothing.
  expect(newNoteTarget("../../Out", from)).toBeNull();
  expect(newNoteTarget("%2E%2E/%2E%2E/Out", from)).toBeNull();
  expect(newNoteTarget("..%2F..%2FOut", from)).toBeNull();
  expect(newNoteTarget("Crew/../../Out", from)).toBeNull();
  // No note name: a folder, the note's own folder, ".md".
  for (const t of ["./", ".", "..", "../", "%2E%2F", "Crew/", "./.md", ".md", ""]) expect(newNoteTarget(t, from), t).toBeNull();
});

test("a rename follows Markdown links in angle brackets, with parentheses in the name, and with a title (S1208 TC)", () => {
  const list = (...paths: string[]) => paths.map((path) => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/, "") }));
  const after = list("Home.md", "Work/Big plan (v2).md");
  const text = [
    "[a](<Work/Plan (v1).md>) [b](<Plan (v1).md#Part one>) [c](Work/Plan%20(v1).md) [d](Plan%20%28v1%29.md 'A (title)')",
    '![e](<Work/Plan (v1).md> "T") [web](<https://x.y/Plan (v1).md>) [f](<Other.md>) (see [c](Plan%20(v1).md))',
  ].join("\n");
  const r = rewriteLinks(text, "Home.md", "Work/Plan (v1).md", "Work/Big plan (v2).md", list("Home.md", "Work/Plan (v1).md"), after, { format: "shortest", wikilinks: true });
  expect(r.text).toBe([
    "[a](<Big plan (v2).md>) [b](<Big plan (v2).md#Part one>) [c](Big%20plan%20%28v2%29.md) [d](Big%20plan%20%28v2%29.md 'A (title)')",
    '![e](<Big plan (v2).md> "T") [web](<https://x.y/Plan (v1).md>) [f](<Other.md>) (see [c](Big%20plan%20%28v2%29.md))',
  ].join("\n"));
  expect(r.count).toBe(6);
  for (const target of ["Big plan (v2).md", "Big%20plan%20%28v2%29.md"]) expect(resolveLink(target, "Home.md", after)).toBe("Work/Big plan (v2).md");
  expect([markdownDest("<My note.md#A b>"), markdownDest("Plan\\(1\\).md")]).toEqual(["My note.md#A b", "Plan(1).md"]);
});

const vaultOf = (...paths: string[]) => paths.map((path) => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/, "") }));

test("a rename follows links around pictures or brackets (S1208 TI)", () => {
  const rewrite = (text: string) => rewriteLinks(text, "Home.md", "Plan.md", "Road map.md", vaultOf("Home.md", "Plan.md"), vaultOf("Home.md", "Road map.md"), { format: "shortest", wikilinks: true });
  expect(rewrite("[![pic](a.png)](Plan.md) [see [1] here](Plan.md#A) [![[Plan]]](Plan.md)").text).toBe("[![pic](a.png)](Road%20map.md) [see [1] here](Road%20map.md#A) [![[Road map]]](Road%20map.md)");
  // Not links: no opening bracket, and a wikilink followed by brackets.
  expect(rewrite("a](Plan.md) [[x]](Plan.md)").count).toBe(0);
});

test("a rename leaves fenced code in lists alone, and ends the fence with them (S1208 TI)", () => {
  const rewrite = (lines: string[]) => rewriteLinks(lines.join("\n"), "Home.md", "Old.md", "New.md", vaultOf("Home.md", "Old.md"), vaultOf("Home.md", "New.md"), { format: "shortest", wikilinks: true }).text.split("\n");
  const code = [
    ["- item", "    ```", "    [[Old]]", "    ```"],
    ["- ```", "  [[Old]]", "  ```"],
    ["1. one", "   - two", "     ~~~js", "     [[Old]]", "", "     [[Old]]", "     ~~~"],
    ["- [ ] task", "\t```", "\t[[Old]]", "\t```"],
    ["```", "> [[Old]]", "- [[Old]]", "```"],
  ];
  for (const lines of code) expect(rewrite([...lines, "[[Old]]"]), lines.join("\n")).toEqual([...lines, "[[New]]"]);
  // A fence nobody closed ends where its list item does.
  expect(rewrite(["- ```", "  [[Old]]", "- [[Old]]"])).toEqual(["- ```", "  [[Old]]", "- [[New]]"]);
  // A fence inside a quote is code too (S1208 TI, left for TH, still open on merged main).
  for (const lines of [
    ["> ```", "> [[Old]]", "> ```"],
    ["> - x", ">   ```", ">   [[Old]]", ">   ```"],
  ]) expect(rewrite([...lines, "[[Old]]"]), lines.join("\n")).toEqual([...lines, "[[New]]"]);
  // An unclosed quote fence ends where the quote does. The link after it follows.
  expect(rewrite(["> ```", "> [[Old]]", "[[Old]]"])).toEqual(["> ```", "> [[Old]]", "[[New]]"]);
  // Links in ordinary list items and quotes still follow.
  expect(rewrite(["- [[Old]]", "    - [[Old]]", "> [[Old]]", "> - [[Old]]"])).toEqual(["- [[New]]", "    - [[New]]", "> [[New]]", "> - [[New]]"]);
});

test("a rename keeps a fence in a list item after a nested quote (S1208 TK r2)", () => {
  const rewrite = (lines: string[]) => rewriteLinks(lines.join("\n"), "Home.md", "Old.md", "New.md", vaultOf("Home.md", "Old.md"), vaultOf("Home.md", "New.md"), { format: "shortest", wikilinks: true }).text.split("\n");
  const keep = (lines: string[]) => expect(rewrite([...lines, "[[Old]]"]), lines.join("\n")).toEqual([...lines, "[[New]]"]);
  // The quotation is inside the item. The fence after it is still in the item, so [[Old]] stays.
  keep(["- item", "  > quotation", "", "    ```", "    [[Old]]", "    ```"]);
  keep(["- item", "  > quotation", "    ```", "    [[Old]]", "    ```"]);
  keep(["- item", "  > quotation", "  ```", "  [[Old]]", "  ```"]);
  keep(["- item", "  > quotation", "", "    ~~~", "    [[Old]]", "    ~~~"]);
  keep(["1. item", "   > quotation", "", "     ```", "     [[Old]]", "     ```"]);
  keep(["1) item", "   > quotation", "", "     ```", "     [[Old]]", "     ```"]);
  // The same, one quote further out: list inside a quote, quotation inside the item, then the fence.
  keep(["> - item", ">   > quotation", ">", ">     ```", ">     [[Old]]", ">     ```"]);
  keep(["> - item", ">   > ```", ">   > [[Old]]", ">   > ```"]);
  // A fence inside the nested quotation stays code. The link once the quotation has ended follows.
  expect(rewrite(["- item", "  > ```", "  > [[Old]]", "  > ```", "[[Old]]"])).toEqual(["- item", "  > ```", "  > [[Old]]", "  > ```", "[[New]]"]);
  expect(rewrite(["- outer", "  > - inner", "  >   ```", "  >   [[Old]]", "  >   ```", "  [[Old]]"])).toEqual(["- outer", "  > - inner", "  >   ```", "  >   [[Old]]", "  >   ```", "  [[New]]"]);
  // An unclosed fence still ends where its item ends.
  expect(rewrite(["- item", "  > quotation", "    ```", "    [[Old]]", "- [[Old]]"])).toEqual(["- item", "  > quotation", "    ```", "    [[Old]]", "- [[New]]"]);
  // A quote at the margin is not in the item, so the item ends. Four spaces is then indented code, not a fence.
  expect(rewrite(["- item", "> quotation", "```", "[[Old]]", "```", "[[Old]]"])).toEqual(["- item", "> quotation", "```", "[[Old]]", "```", "[[New]]"]);
  expect(rewrite(["- item", "> quotation", "    ```", "    [[Old]]", "    ```"])).toEqual(["- item", "> quotation", "    ```", "    [[New]]", "    ```"]);
});

test("a quoted fence ends when its marker leaves the enclosing list (S1208 TK r3)", () => {
  const rewrite = (lines: string[]) => rewriteLinks(lines.join("\n"), "Home.md", "Old.md", "New.md", vaultOf("Home.md", "Old.md"), vaultOf("Home.md", "New.md"), { format: "shortest", wikilinks: true }).text.split("\n");
  // The last quote is not indented into the item, so the item and its fence end. The link follows.
  expect(rewrite(["- item", "  > ```", "  > [[Old]]", "> [[Old]]"])).toEqual(["- item", "  > ```", "  > [[Old]]", "> [[New]]"]);
  // The same unindented quote is not a closer of that fence. It opens a fence of its own, and the link under it stays.
  expect(rewrite(["- item", "  > ```", "  > [[Old]]", "> ```", "> [[Old]]", "[[Old]]"])).toEqual(["- item", "  > ```", "  > [[Old]]", "> ```", "> [[Old]]", "[[New]]"]);
  expect(rewrite(["- item", "  > ~~~", "  > [[Old]]", "> ~~~", "> [[Old]]", "[[Old]]"])).toEqual(["- item", "  > ~~~", "  > [[Old]]", "> ~~~", "> [[Old]]", "[[New]]"]);
});

test("fenced links follow list and quote nesting (S1208 TK r3)", () => {
  const rewrite = (lines: string[]) => rewriteLinks(lines.join("\n"), "Home.md", "Old.md", "New.md", vaultOf("Home.md", "Old.md"), vaultOf("Home.md", "New.md"), { format: "shortest", wikilinks: true }).text.split("\n");
  // Each row is what the editor's Markdown parser renders as a fence: a link on a fenced line stays,
  // and a link once the fence's list or quote has ended follows. Checked against that parser.
  const cases: { name: string; lines: string[]; want: string[] }[] = [
    { name: "one column short of the item", lines: ["- item", "  > ```", " > [[Old]]", "  > ```", "[[Old]]"], want: ["- item", "  > ```", " > [[New]]", "  > ```", "[[New]]"] },
    { name: "ordered list", lines: ["1. item", "   > ```", "   > [[Old]]", "> [[Old]]", "   [[Old]]"], want: ["1. item", "   > ```", "   > [[Old]]", "> [[New]]", "   [[New]]"] },
    { name: "ordered paren", lines: ["1) item", "   > ```", "   > [[Old]]", "> [[Old]]"], want: ["1) item", "   > ```", "   > [[Old]]", "> [[New]]"] },
    { name: "wider ordered marker", lines: ["10. item", "    > ```", "    > [[Old]]", "   > [[Old]]", "    [[Old]]"], want: ["10. item", "    > ```", "    > [[Old]]", "   > [[New]]", "    [[New]]"] },
    { name: "nested list, quote past column 3", lines: ["- outer", "  - inner", "    > ```", "    > [[Old]]", "    > ```", "[[Old]]"], want: ["- outer", "  - inner", "    > ```", "    > [[Old]]", "    > ```", "[[New]]"] },
    { name: "inner list ends, outer quote follows", lines: ["- outer", "  - inner", "    > ```", "    > [[Old]]", "  > [[Old]]"], want: ["- outer", "  - inner", "    > ```", "    > [[Old]]", "  > [[New]]"] },
    { name: "marker short of the inner item is the outer item's fence", lines: ["- a", "  - b", "   > ```", "   > [[Old]]", "[[Old]]"], want: ["- a", "  - b", "   > ```", "   > [[Old]]", "[[New]]"] },
    { name: "three lists deep", lines: ["- a", "  - b", "    - c", "      > ```", "      > [[Old]]", "    > [[Old]]", "[[Old]]"], want: ["- a", "  - b", "    - c", "      > ```", "      > [[Old]]", "    > [[New]]", "[[New]]"] },
    { name: "quote then list", lines: ["> - item", ">   ```", ">   [[Old]]", "> [[Old]]", "[[Old]]"], want: ["> - item", ">   ```", ">   [[Old]]", "> [[New]]", "[[New]]"] },
    { name: "quote, list, quote", lines: ["> - item", ">   > ```", ">   > [[Old]]", ">   [[Old]]", "> [[Old]]"], want: ["> - item", ">   > ```", ">   > [[Old]]", ">   [[New]]", "> [[New]]"] },
    { name: "list, quote, list", lines: ["- item", "  > - inner", "  >   ```", "  >   [[Old]]", "  > [[Old]]"], want: ["- item", "  > - inner", "  >   ```", "  >   [[Old]]", "  > [[New]]"] },
    { name: "lazy line, indented, no marker", lines: ["- item", "  > ```", "  [[Old]]", "  > ```"], want: ["- item", "  > ```", "  [[New]]", "  > ```"] },
    { name: "lazy line at the margin", lines: ["- item", "  > ```", "[[Old]]"], want: ["- item", "  > ```", "[[New]]"] },
    { name: "blank line ends a quoted fence", lines: ["- item", "  > ```", "", "  > [[Old]]", "[[Old]]"], want: ["- item", "  > ```", "", "  > [[New]]", "[[New]]"] },
    { name: "blank line stays inside a list fence", lines: ["- ```", "", "  [[Old]]", "  ```", "[[Old]]"], want: ["- ```", "", "  [[Old]]", "  ```", "[[New]]"] },
    { name: "no space after the marker", lines: ["- item", "  >```", "  >[[Old]]", ">[[Old]]"], want: ["- item", "  >```", "  >[[Old]]", ">[[New]]"] },
    { name: "four spaces does not open a quote", lines: ["    > ```", "    [[Old]]", "[[Old]]"], want: ["    > ```", "    [[Old]]", "[[New]]"] },
    { name: "an open quote continues past three columns", lines: ["> ```", "    > [[Old]]", "    > ```", "[[Old]]"], want: ["> ```", "    > [[Old]]", "    > ```", "[[New]]"] },
    { name: "an open quote in an item continues past three columns", lines: ["- item", "  > ```", "      > [[Old]]", "      > ```", "[[Old]]"], want: ["- item", "  > ```", "      > [[Old]]", "      > ```", "[[New]]"] },
    { name: "tab keeps the quote inside the item", lines: ["- item", "\t> ```", "\t> [[Old]]", "> [[Old]]"], want: ["- item", "\t> ```", "\t> [[Old]]", "> [[New]]"] },
    { name: "task, plus and star", lines: ["- [ ] item", "  > ```", "  > [[Old]]", "> [[Old]]", "+ item", "  > [[Old]]", "* item", "  > ```", "  > [[Old]]"], want: ["- [ ] item", "  > ```", "  > [[Old]]", "> [[New]]", "+ item", "  > [[New]]", "* item", "  > ```", "  > [[Old]]"] },
    { name: "a backtick in the info string is not a fence", lines: ["- item", "  > ```js`x", "  > [[Old]]"], want: ["- item", "  > ```js`x", "  > [[New]]"] },
    { name: "a shorter run does not close, and the other marker does not", lines: ["- item", "  > ````", "  > ```", "  > [[Old]]", "  > ~~~", "  > [[Old]]", "  > ````", "> [[Old]]"], want: ["- item", "  > ````", "  > ```", "  > [[Old]]", "  > ~~~", "  > [[Old]]", "  > ````", "> [[New]]"] },
    { name: "dropping one quote opens the next fence", lines: ["- item", "  > > ```", "  > > [[Old]]", "  > ```", "  > [[Old]]", "  [[Old]]"], want: ["- item", "  > > ```", "  > > [[Old]]", "  > ```", "  > [[Old]]", "  [[New]]"] },
    { name: "empty item", lines: ["-", "  > ```", "  > [[Old]]", "> [[Old]]"], want: ["-", "  > ```", "  > [[Old]]", "> [[New]]"] },
    { name: "content column follows a wide first line", lines: ["-    item", "     > ```", "     > [[Old]]", "> [[Old]]"], want: ["-    item", "     > ```", "     > [[Old]]", "> [[New]]"] },
    { name: "five spaces of padding is not a fence", lines: ["-     ```", "      [[Old]]"], want: ["-     ```", "      [[Old]]"] },
    { name: "the quote ends and the link left in the item follows", lines: ["- item", "  > ```", "  > [[Old]]", "  [[Old]]", "  > [[Old]]"], want: ["- item", "  > ```", "  > [[Old]]", "  [[New]]", "  > [[New]]"] },
    { name: "a list marker three columns in", lines: ["   - ```", "     [[Old]]", "     ```", "[[Old]]"], want: ["   - ```", "     [[Old]]", "     ```", "[[New]]"] },
    // One tab reaches column 4, which is both items' content column. The link stays code (S1208 TK r4).
    { name: "a tab reaches column four for both list items", lines: ["- outer", "  - ```", "\t[[Old]]", "\t```", "[[Old]]"], want: ["- outer", "  - ```", "\t[[Old]]", "\t```", "[[New]]"] },
    { name: "a space and a tab reach column four for both list items", lines: ["- outer", "  - ```", " \t[[Old]]", " \t```", "[[Old]]"], want: ["- outer", "  - ```", " \t[[Old]]", " \t```", "[[New]]"] },
    { name: "two spaces and a tab reach column four for both list items", lines: ["- outer", "  - ```", "  \t[[Old]]", "  \t```", "[[Old]]"], want: ["- outer", "  - ```", "  \t[[Old]]", "  \t```", "[[New]]"] },
    { name: "a tab leaves the fence more than three columns in", lines: ["- item", "\t  ```", "\t  [[Old]]", "\t  ```", "[[Old]]"], want: ["- item", "\t  ```", "\t  [[New]]", "\t  ```", "[[New]]"] },
    // A lazy line keeps the item, so a fence at its content column stays code (S1208 TL).
    { name: "lazy line keeps the item's fence", lines: ["- item", "lazy", "    ```", "    [[Old]]", "    ```", "[[Old]]"], want: ["- item", "lazy", "    ```", "    [[Old]]", "    ```", "[[New]]"] },
    { name: "lazy line, five spaces is still the item's fence", lines: ["- item", "lazy", "     ```", "     [[Old]]", "     ```", "[[Old]]"], want: ["- item", "lazy", "     ```", "     [[Old]]", "     ```", "[[New]]"] },
    { name: "lazy line, six spaces is inline code", lines: ["- item", "lazy", "      ```", "      [[Old]]", "      ```", "[[Old]]"], want: ["- item", "lazy", "      ```", "      [[New]]", "      ```", "[[New]]"] },
    { name: "two lazy lines keep the item's fence", lines: ["- item", "lazy", "still", "    ```", "    [[Old]]", "    ```", "[[Old]]"], want: ["- item", "lazy", "still", "    ```", "    [[Old]]", "    ```", "[[New]]"] },
    { name: "lazy line keeps a nested item's fence", lines: ["- a", "  - b", "lazy", "      ```", "      [[Old]]", "      ```", "[[Old]]"], want: ["- a", "  - b", "lazy", "      ```", "      [[Old]]", "      ```", "[[New]]"] },
    { name: "a setext line ends the paragraph and the fence stays in the item", lines: ["- item", "lazy", "  ---", "    ```", "    [[Old]]", "    ```", "[[Old]]"], want: ["- item", "lazy", "  ---", "    ```", "    [[Old]]", "    ```", "[[New]]"] },
    { name: "a heading closes only the inner item", lines: ["- outer", "  - inner", "  # h", "    ```", "    [[Old]]", "    ```", "[[Old]]"], want: ["- outer", "  - inner", "  # h", "    ```", "    [[Old]]", "    ```", "[[New]]"] },
    { name: "a heading in the item ends it before a lazy line", lines: ["- item", "  # head", "lazy", "    ```", "    [[Old]]", "    ```"], want: ["- item", "  # head", "lazy", "    ```", "    [[New]]", "    ```"] },
    { name: "three spaces after a lazy quote is a fence", lines: ["> q", "lazy", "   ```", "   [[Old]]", "   ```", "[[Old]]"], want: ["> q", "lazy", "   ```", "   [[Old]]", "   ```", "[[New]]"] },
    { name: "four spaces after a lazy quote stays in the quote", lines: ["> q", "lazy", "    ```", "    [[Old]]", "    ```"], want: ["> q", "lazy", "    ```", "    [[New]]", "    ```"] },
    { name: "a blank line ends the item before the lazy line", lines: ["- item", "", "lazy", "    ```", "    [[Old]]", "    ```"], want: ["- item", "", "lazy", "    ```", "    [[New]]", "    ```"] },
    { name: "a closed fence ends the item before the lazy line", lines: ["- item", "    ```", "    code", "    ```", "lazy", "    ```", "    [[Old]]", "    ```"], want: ["- item", "    ```", "    code", "    ```", "lazy", "    ```", "    [[New]]", "    ```"] },
    { name: "an empty item does not keep a lazy line", lines: ["-", "lazy", "    ```", "    [[Old]]", "    ```"], want: ["-", "lazy", "    ```", "    [[New]]", "    ```"] },
    { name: "a wide line in the paragraph does not hide the next fence", lines: ["- item", "      code", "lazy", "    ```", "    [[Old]]", "    ```"], want: ["- item", "      code", "lazy", "    ```", "    [[Old]]", "    ```"] },
    // Indented code blocks, at top level, in lists and in quotes (S1208 TM).
    { name: "top-level indented code block", lines: ["    [[Old]]", "    still [[Old]]", "", "    [[Old]]", "[[Old]]"], want: ["    [[Old]]", "    still [[Old]]", "", "    [[Old]]", "[[New]]"] },
    { name: "indented code cannot interrupt a paragraph", lines: ["para", "    [[Old]]", "", "    [[Old]]"], want: ["para", "    [[New]]", "", "    [[Old]]"] },
    { name: "indented code after heading and thematic break", lines: ["# Heading", "    [[Old]]", "---", "    [[Old]]", "[[Old]]"], want: ["# Heading", "    [[Old]]", "---", "    [[Old]]", "[[New]]"] },
    { name: "indented code inside a list item after blank line", lines: ["- item", "", "      [[Old]]", "     [[Old]]", "[[Old]]"], want: ["- item", "", "      [[Old]]", "     [[New]]", "[[New]]"] },
    { name: "indented code on first line of a list item", lines: ["-     [[Old]]", "      [[Old]]", "    [[Old]]", "[[Old]]"], want: ["-     [[Old]]", "      [[Old]]", "    [[New]]", "[[New]]"] },
    { name: "indented code in an ordered list item", lines: ["10. item", "", "        [[Old]]", "       [[Old]]"], want: ["10. item", "", "        [[Old]]", "       [[New]]"] },
    { name: "indented code in a nested list", lines: ["- outer", "  - inner", "", "        [[Old]]", "       [[Old]]", "[[Old]]"], want: ["- outer", "  - inner", "", "        [[Old]]", "       [[New]]", "[[New]]"] },
    { name: "empty list item followed by indented code", lines: ["-", "      [[Old]]", "     [[Old]]"], want: ["-", "      [[Old]]", "     [[New]]"] },
    { name: "empty list item closed by blank line before indented code", lines: ["-", "", "    [[Old]]", "[[Old]]"], want: ["-", "", "    [[Old]]", "[[New]]"] },
    { name: "nested empty list item closed by blank leaves outer item open", lines: ["- -", "", "    [[Old]]"], want: ["- -", "", "    [[New]]"] },
    { name: "indented code inside a blockquote", lines: ["> intro", ">", ">     [[Old]]", ">    [[Old]]", "[[Old]]"], want: ["> intro", ">", ">     [[Old]]", ">    [[New]]", "[[New]]"] },
    { name: "indented code after link reference definition", lines: ["[ref]: /url", "    [[Old]]", "[[Old]]"], want: ["[ref]: /url", "    [[Old]]", "[[New]]"] },
    // HTML blocks (CommonMark types 1-7), at top level, in lists and in quotes (S1208 TM).
    { name: "HTML type 1 pre block across blank lines", lines: ["<pre>", "[[Old]]", "", "[[Old]]", "</pre>", "[[Old]]"], want: ["<pre>", "[[Old]]", "", "[[Old]]", "</pre>", "[[New]]"] },
    { name: "HTML type 1 script and style single-line and case-insensitive", lines: ["<SCRIPT>[[Old]]</SCRIPT>", "[[Old]]", "<Style>", "[[Old]]", "</style>", "[[Old]]"], want: ["<SCRIPT>[[Old]]</SCRIPT>", "[[New]]", "<Style>", "[[Old]]", "</style>", "[[New]]"] },
    { name: "HTML type 1 textarea interrupts paragraph", lines: ["para", "<textarea>", "[[Old]]", "</textarea>", "[[Old]]"], want: ["para", "<textarea>", "[[Old]]", "</textarea>", "[[New]]"] },
    { name: "HTML type 2 comment single-line and multi-line", lines: ["<!-- [[Old]] -->", "[[Old]]", "<!--", "", "[[Old]]", "-->", "[[Old]]"], want: ["<!-- [[Old]] -->", "[[New]]", "<!--", "", "[[Old]]", "-->", "[[New]]"] },
    { name: "HTML type 2 comment in quote ended by blank line outside quote", lines: ["> <!--", ">", "> [[Old]]", "", "[[Old]]"], want: ["> <!--", ">", "> [[Old]]", "", "[[New]]"] },
    { name: "HTML type 3 processing instruction", lines: ["<?xml", "[[Old]]", "?>", "[[Old]]"], want: ["<?xml", "[[Old]]", "?>", "[[New]]"] },
    { name: "HTML type 4 declaration", lines: ["<!DOCTYPE html", "[[Old]]", ">", "[[Old]]"], want: ["<!DOCTYPE html", "[[Old]]", ">", "[[New]]"] },
    { name: "HTML type 5 CDATA", lines: ["<![CDATA[", "[[Old]]", "]]>", "[[Old]]"], want: ["<![CDATA[", "[[Old]]", "]]>", "[[New]]"] },
    { name: "HTML type 6 div interrupts paragraph and ends on blank line", lines: ["para", "<div>", "[[Old]]", "</div>", "[[Old]]", "", "[[Old]]"], want: ["para", "<div>", "[[Old]]", "</div>", "[[Old]]", "", "[[New]]"] },
    { name: "HTML type 6 with blank lines around inner markdown link", lines: ["<div>", "", "[[Old]]", "", "</div>"], want: ["<div>", "", "[[New]]", "", "</div>"] },
    { name: "HTML type 6 inside list item ends on blank or list exit", lines: ["- <div>", "  [[Old]]", "", "  [[Old]]", "- <details>", "  [[Old]]", "[[Old]]"], want: ["- <div>", "  [[Old]]", "", "  [[New]]", "- <details>", "  [[Old]]", "[[New]]"] },
    { name: "HTML type 6 inside blockquote ends on quote exit", lines: ["> <div>", "> [[Old]]", "[[Old]]"], want: ["> <div>", "> [[Old]]", "[[New]]"] },
    { name: "HTML type 6 interrupts lazy continuation", lines: ["- item", "lazy", "  <div>", "  [[Old]]", "", "  [[Old]]"], want: ["- item", "lazy", "  <div>", "  [[Old]]", "", "  [[New]]"] },
    { name: "HTML type 7 standalone tag ends on blank line", lines: ["<span class=\"x\">", "[[Old]]", "</span>", "", "[[Old]]"], want: ["<span class=\"x\">", "[[Old]]", "</span>", "", "[[New]]"] },
    { name: "HTML type 7 cannot interrupt a paragraph or lazy line", lines: ["para", "<span>", "[[Old]]", "</span>", "", "- item", "lazy", "  <span>", "  [[Old]]"], want: ["para", "<span>", "[[New]]", "</span>", "", "- item", "lazy", "  <span>", "  [[New]]"] },
    { name: "inline HTML tags keep real links updating", lines: ["<span>[[Old]]</span>", "hello <div>[[Old]]</div>", "para", "    <div>", "    [[Old]]"], want: ["<span>[[New]]</span>", "hello <div>[[New]]</div>", "para", "    <div>", "    [[New]]"] },
  ];
  // The rows above are what the editor's Markdown parser treats as a fence. A tab is columns: it
  // advances to the next multiple of four, and `mixed` spends a space before a tab so the tab
  // starts off a stop. Where a row has no room for that, its indent is rounded up to a tab stop.
  const editor = markdownLanguage.parser;
  const SKIP_NODES = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock", "ProcessingInstructionBlock"]);
  const keptByEditor = (lines: string[]) => {
    const tree = editor.parse(lines.join("\n"));
    let off = 0;
    return lines.map((line) => {
      const at = line.indexOf("[[Old]]");
      let skipped = false;
      if (at >= 0) {
        const pos = off + at;
        tree.iterate({ enter: (n) => void (SKIP_NODES.has(n.name) && n.from <= pos && pos < n.to && (skipped = true)) });
      }
      off += line.length + 1;
      return at >= 0 && !skipped ? line.replace("[[Old]]", "[[New]]") : line;
    });
  };
  const encode = (start: number, n: number, mixed: boolean) => {
    let col = start, left = n, out = "";
    const tab = () => { const w = 4 - (col % 4); out += "\t"; col += w; left -= w; };
    if (mixed && left >= 2) {
      const w = 4 - ((col + 1) % 4);
      if (1 + w <= left) { out += " "; col++; left--; tab(); }
    }
    while (left > 0) {
      const w = 4 - (col % 4);
      if (w <= left) tab();
      else { out += " "; col++; left--; }
    }
    return out;
  };
  const retab = (line: string, mixed: boolean) => {
    let i = 0, col = 0, out = "";
    while (i < line.length) {
      if (line[i] === "\t") { col += 4 - (col % 4); out += "\t"; i++; continue; }
      if (line[i] !== " ") { out += line[i]; col++; i++; continue; }
      const at = col;
      while (i < line.length && line[i] === " ") { i++; col++; }
      out += encode(at, col - at, mixed);
    }
    return out;
  };
  // Replace the first tab wider than one column with a space and a tab that cover the same columns.
  const splitTab = (line: string) => {
    let col = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] !== "\t") { col++; continue; }
      if (4 - (col % 4) < 2) return line;
      return line.slice(0, i) + " \t" + line.slice(i + 1);
    }
    return line;
  };
  const bump = (line: string, mixed: boolean) => {
    const n = line.match(/^ */)?.[0].length ?? 0;
    if (!n) return line;
    const goal = Math.ceil(n / 4) * 4;
    const indent = encode(0, goal === n ? n : goal, mixed);
    return indent === line.slice(0, n) ? line : indent + line.slice(n);
  };
  const vary = (lines: string[], mixed: boolean) => {
    let out = lines.map((line) => retab(line, mixed));
    let bumped = false;
    if (!out.some((line) => line.includes("\t"))) {
      out = lines.map((line) => bump(line, mixed));
      bumped = true;
    }
    if (mixed) {
      const split = out.map(splitTab);
      if (split.some((line, i) => line !== out[i])) out = split;
      else {
        out = out.map((line) => bump(line, true));
        bumped = true;
      }
    }
    return { lines: out, bumped };
  };
  // @lezer/markdown mishandles tabs immediately after `>` (its `isBlockquote` skips spaces only and
  // its `DefaultSkipMarkup` consumes the full tab), so variants with `>\t` before a list marker or
  // column-preserving retabs containing `>\t` check CommonMark column-equivalence instead of Lezer.
  const lezerQuoteTab = (v: { lines: string[]; bumped: boolean }) =>
    v.lines.some((line) => />\t[ \t]*([-+*]|\d+[.)])(?=[ \t]|$)/.test(line)) ||
    (!v.bumped && v.lines.some((line) => />\t/.test(line)));
  for (const c of cases) {
    expect(rewrite(c.lines), c.name).toEqual(c.want);
    expect(keptByEditor(c.lines), `${c.name} (editor)`).toEqual(c.want);
    const tab = vary(c.lines, false), mixed = vary(c.lines, true);
    if (!tab.lines.some((line) => line.includes("\t"))) continue;
    expect(mixed.lines.some((line) => line.includes("\t")), `${c.name} (mixed)`).toBe(true);
    expect(mixed.lines.join("\n"), `${c.name} (mixed differs)`).not.toBe(tab.lines.join("\n"));
    expect(rewrite(tab.lines), `${c.name} (tabs)`).toEqual(lezerQuoteTab(tab) ? vary(c.want, false).lines : keptByEditor(tab.lines));
    expect(rewrite(mixed.lines), `${c.name} (mixed)`).toEqual(lezerQuoteTab(mixed) ? vary(c.want, true).lines : keptByEditor(mixed.lines));
  }
});

test("links to files that did not move keep opening them (S1208 TI)", () => {
  const style = { format: "shortest" as const, wikilinks: true };
  const run = (text: string, from: string, before: string[], old: string, now: string, format: "shortest" | "relative" = "shortest") => {
    const files = { before: vaultOf(...before), after: vaultOf(...before.map((p) => (p === old ? now : p)).sort()), at: new Map(before.map((p) => [p, p === old ? now : p])) };
    const moves = [{ moved: new Map([[old, { to: now, order: 0 }]]), before: files.before, after: files.after }];
    const fromAfter = from === old ? now : from;
    const r = rewriteLinks(text, from, moves, { ...style, format }, fromAfter, undefined, files);
    return r;
  };
  // "Inbox/Draft" takes the name "Deep work": the links to Notes/Deep work say which one they mean.
  const clash = run("[[Deep work]] [[Deep work|x]] [d](Deep%20work.md#A) [[Notes/Deep work]] [[Other]] [[Nowhere]] `[[Deep work]]`", "Daily.md",
    ["Daily.md", "Inbox/Draft.md", "Notes/Deep work.md", "Other.md"], "Inbox/Draft.md", "Inbox/Deep work.md");
  expect(clash).toEqual({ text: "[[Notes/Deep work]] [[Notes/Deep work|x]] [d](Notes/Deep%20work.md#A) [[Notes/Deep work]] [[Other]] [[Nowhere]] `[[Deep work]]`", count: 3 });
  // A note that changes folder: its own relative links, notes and pictures.
  const vault = ["Work/Plan.md", "Notes/Compost.md", "Attachments/pic.png", "Work/Q4/Budget.md"];
  const own = "[r](../Notes/Compost.md) ![p](../Attachments/pic.png) [[Compost]] [[Q4/Budget]] [w](https://a.b/../c)";
  expect(run(own, "Work/Plan.md", vault, "Work/Plan.md", "Work/Q4/Plan.md").text).toBe("[r](Compost.md) ![p](pic.png) [[Compost]] [[Q4/Budget]] [w](https://a.b/../c)");
  expect(run(own, "Work/Plan.md", vault, "Work/Plan.md", "Work/Q4/Plan.md", "relative").text).toBe("[r](../../Notes/Compost.md) ![p](../../Attachments/pic.png) [[Compost]] [[Q4/Budget]] [w](https://a.b/../c)");
  // Same depth: "../" still opens the same files, so nothing is written.
  expect(run(own, "Work/Plan.md", vault, "Work/Plan.md", "Archive/Plan.md").count).toBe(0);
  // Of two notes with a name at one depth, the first in the vault's order opens (review r1): "Z/Plan" moves ahead of "M/Plan".
  expect(run("[[Plan]] [p](Plan.md#A) [[Plan#A|x]]", "Home.md", ["Home.md", "M/Plan.md", "Z/Plan.md"], "Z/Plan.md", "A/Plan.md").text).toBe("[[M/Plan]] [p](M/Plan.md#A) [[M/Plan#A|x]]");
  // And with part of a path, which only the first file that ends in it answers.
  expect(run("[[Sub/Plan]]", "Home.md", ["Home.md", "M/Sub/Plan.md", "Z/Sub/Plan.md"], "Z/Sub/Plan.md", "A/Sub/Plan.md").text).toBe("[[M/Sub/Plan]]");
  // A link is written another way when the usual one opens another note (review r1): "Topic" would open the one in the vault folder.
  const topics = ["Sub/Deep/Plan.md", "Sub/Topic.md", "Topic.md"];
  const up = (format: "shortest" | "relative") => run("[[../Topic]] [[../Topic#A|t]] [t](../Topic.md) [t](../Topic.md#A%20b) [t](<../Topic.md#A>)", "Sub/Deep/Plan.md", topics, "Sub/Deep/Plan.md", "Sub/Plan.md", format).text;
  expect(up("relative")).toBe("[[./Topic]] [[./Topic#A|t]] [t](./Topic.md) [t](./Topic.md#A%20b) [t](<./Topic.md#A>)");
  expect(up("shortest")).toBe("[[Sub/Topic]] [[Sub/Topic#A|t]] [t](Sub/Topic.md) [t](Sub/Topic.md#A%20b) [t](<Sub/Topic.md#A>)");
  // The same for a link to the file that moved.
  expect(run("[[Old]]", "Sub/Plan.md", ["Sub/Old.md", "Sub/Plan.md", "Topic.md"], "Sub/Old.md", "Sub/Topic.md", "relative").text).toBe("[[./Topic]]");
});

test("a rename follows links and embeds in a table, whose pipe is written \\| (S1208 TH)", () => {
  const files = (...paths: string[]) => paths.map((path) => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/, "") }));
  const text = "| a | b |\n| --- | --- |\n| [[Old\\|the old]] | [[Old#Part\\|part]] ![[Old\\|x]] |\n| ![[pic.png\\|40]] | [[Older\\|no]] [[Old]] |";
  const style = { format: "shortest", wikilinks: true } as const;
  expect(rewriteLinks(text, "Home.md", "Old.md", "Sub/New.md", files("Home.md", "Old.md", "Older.md", "pic.png"), files("Home.md", "Sub/New.md", "Older.md", "pic.png"), style)).toEqual({
    text: "| a | b |\n| --- | --- |\n| [[New\\|the old]] | [[New#Part\\|part]] ![[New\\|x]] |\n| ![[pic.png\\|40]] | [[Older\\|no]] [[New]] |",
    count: 4,
  });
  expect(rewriteLinks(text, "Home.md", "pic.png", "art/photo.png", files("Home.md", "Old.md", "Older.md", "pic.png"), files("Home.md", "Old.md", "Older.md", "art/photo.png"), style).text).toContain("| ![[photo.png\\|40]] |");
});

test("indented code, CommonMark HTML blocks and frontmatter interact cleanly on rename (S1208 TM)", () => {
  const before = vaultOf("Home.md", "Dir/Old.md", "pic.png");
  const after = vaultOf("Home.md", "Dir/New.md", "pic.png");
  const style = { format: "shortest", wikilinks: true } as const;
  const rewrite = (text: string) => rewriteLinks(text, "Home.md", "Dir/Old.md", "Dir/New.md", before, after, style);

  // Indented code keeps wikilinks, embeds and Markdown links, while links outside keep aliases, headings, blocks and shortest paths.
  const indented = [
    "---",
    "related:",
    '    - "[[Old]]"',
    'html: "<div>"',
    'code: "```"',
    "---",
    "    [[Old]] ![[Old#Part|shown]] [old](Dir/Old.md)",
    "\t[[Old#^blk]]",
    "[[Old#Part|shown]] ![[Old#^blk]] [old](Dir/Old.md#Part)",
  ].join("\n");
  expect(rewrite(indented)).toEqual({
    text: [
      "---",
      "related:",
      '    - "[[New]]"',
      'html: "<div>"',
      'code: "```"',
      "---",
      "    [[Old]] ![[Old#Part|shown]] [old](Dir/Old.md)",
      "\t[[Old#^blk]]",
      "[[New#Part|shown]] ![[New#^blk]] [old](New.md#Part)",
    ].join("\n"),
    count: 4,
  });

  // CommonMark 0.31.2 HTML block rules beyond Lezer's parser: self-closing type 7, lowercase declaration,
  // declaration inside a blockquote (where ">" is the quote marker, not the closing ">"), and <pre/> not type 1 or 7.
  const htmlCases: [string, string[], string[]][] = [
    ["type 7 self-closing tag", ["<custom-tag />", "[[Old]]", "![[Old]]", "", "[[Old]]"], ["<custom-tag />", "[[Old]]", "![[Old]]", "", "[[New]]"]],
    ["type 7 prefix tag is allowed, pre self-closing is not", ["<prefix>", "[[Old]]", "", "<pre/>", "[[Old]]"], ["<prefix>", "[[Old]]", "", "<pre/>", "[[New]]"]],
    ["type 4 lowercase declaration", ["<!doctype html", "[[Old]]", ">", "[[Old]]"], ["<!doctype html", "[[Old]]", ">", "[[New]]"]],
    ["type 4 inside blockquote ignores quote marker", ["> <!DOCTYPE html", "> [[Old]]", "> >", "> [[Old]]"], ["> <!DOCTYPE html", "> [[Old]]", "> >", "> [[New]]"]],
    ["type 6 inside blockquote ends on quote blank line", ["> <table>", "> [[Old]]", ">", "> [[Old]]"], ["> <table>", "> [[Old]]", ">", "> [[New]]"]],
    ["type 6 search tag interrupts paragraph", ["para", "<search>", "[[Old]]", "</search>", "", "[[Old]]"], ["para", "<search>", "[[Old]]", "</search>", "", "[[New]]"]],
    ["blockquote opening directly with indented code (spaces and tabs)", [">     [[Old]]", ">    [[Old]]", "", ">\t  [[Old]]", ">\t [[Old]]", "[[Old]]"], [">     [[Old]]", ">    [[New]]", "", ">\t  [[Old]]", ">\t [[New]]", "[[New]]"]],
    ["CRLF HTML block and indented code", ["<div>\r", "[[Old]]\r", "\r", "    [[Old]]\r", "[[Old]]\r"], ["<div>\r", "[[Old]]\r", "\r", "    [[Old]]\r", "[[New]]\r"]],
  ];
  for (const [name, lines, want] of htmlCases) {
    expect(rewrite(lines.join("\n")).text.split("\n"), name).toEqual(want);
  }
});

test("blockquote tabs preserve unused columns and repeated bullets stay linear (S1208 TM r2)", () => {
  const before = vaultOf("Home.md", "Dir/Old.md");
  const after = vaultOf("Home.md", "Dir/New.md");
  const style = { format: "shortest", wikilinks: true } as const;
  const rewrite = (lines: string[]) => rewriteLinks(lines.join("\n"), "Home.md", "Dir/Old.md", "Dir/New.md", before, after, style);

  // Reviewer's continuation case: `>` (col 0->1), `\t` (col 1->4, 1 col padding leaves 2 cols) + 2 spaces = 4 cols indented code.
  const continuation = rewrite([
    "> Introduction",
    ">",
    ">\t  [[Old]] ![[Old#^blk]] [md](Dir/Old.md)",
    ">\t [[Old#Part|shown]]",
    "[[Old]]",
  ]);
  expect(continuation).toEqual({
    text: [
      "> Introduction",
      ">",
      ">\t  [[Old]] ![[Old#^blk]] [md](Dir/Old.md)",
      ">\t [[New#Part|shown]]",
      "[[New]]",
    ].join("\n"),
    count: 2,
  });

  const tabCases: [string, string[], string[]][] = [
    ["blockquote opening with tab + 1 space is 3 cols (not code)", [">\t [[Old]]", ">\t  [[Old]]"], [">\t [[New]]", ">\t  [[New]]"]],
    ["blockquote opening with tab + 2 spaces is 4 cols (indented code)", [">\t  [[Old]]", ">\t [[Old]]"], [">\t  [[Old]]", ">\t [[New]]"]],
    ["two spaces before > leaves tab width 1 (all padding)", ["  >\t[[Old]]", "  >", "  >\t    [[Old]]"], ["  >\t[[New]]", "  >", "  >\t    [[Old]]"]],
    ["three spaces before > leaves 3 unused tab cols", ["   >\t[[Old]]", "", "   >\t [[Old]]"], ["   >\t[[New]]", "", "   >\t [[Old]]"]],
    ["tab after > keeps unused columns for nested list fence (CommonMark 0.31.2)", ["> - item", ">\t```", ">\t[[Old]]", "> [[Old]]", "[[Old]]"], ["> - item", ">\t```", ">\t[[Old]]", "> [[New]]", "[[New]]"]],
    ["tab after > opens nested list and keeps fence inside it (CommonMark 0.31.2)", [">\t- item", ">\t  ```", ">\t  [[Old]]", "> [[Old]]"], [">\t- item", ">\t  ```", ">\t  [[Old]]", "> [[New]]"]],
    ["blockquote tab does not close a fence at 4 cols of indent", ["> ```", ">\t  ```", "> [[Old]]", ">\t```", "> [[Old]]"], ["> ```", ">\t  ```", "> [[Old]]", ">\t```", "> [[New]]"]],
    ["nested blockquote after tab preserves column alignment", [">\t>     [[Old]]", ">\t>    [[Old]]"], [">\t>     [[Old]]", ">\t>    [[New]]"]],
  ];
  for (const [name, lines, want] of tabCases) {
    expect(rewrite(lines).text.split("\n"), name).toEqual(want);
  }

  // Repeated bullet markers and deep list continuation must stay linear (no quadratic rescanning).
  const deepBullets = "- ".repeat(4000) + "[[Old]]";
  const deepIndent = "  ".repeat(4000) + "[[Old]]";
  const start = performance.now();
  const deepResult = rewrite([deepBullets, deepIndent]);
  expect(deepResult).toEqual({ text: `${"- ".repeat(4000)}[[New]]\n${"  ".repeat(4000)}[[New]]`, count: 2 });
  expect(performance.now() - start).toBeLessThan(500);
});
