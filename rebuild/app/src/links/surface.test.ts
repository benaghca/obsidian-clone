import { expect, test } from "vitest";
import type { LinkStyle } from "./internal";
import { rewriteCanvasLinks, rewriteDrawingLinks, surfaceChange } from "./surface";

const files = (...paths: string[]) => paths.map((path) => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/i, "") }));
const shortest: LinkStyle = { format: "shortest", wikilinks: true };

/** Rename Old.md to New.md and rewrite one canvas or drawing. */
function renamed(kind: "canvas" | "drawing", source: string, style: LinkStyle = shortest) {
  const before = files("Old.md", "Old.png", "Board.canvas", "Sketch.excalidraw");
  const after = files("New.md", "Old.png", "Board.canvas", "Sketch.excalidraw");
  const from = kind === "canvas" ? "Board.canvas" : "Sketch.excalidraw";
  const change = surfaceChange(kind, from, from, [{
    moved: new Map([["Old.md", { to: "New.md", order: 0 }]]),
    before: before.filter((n) => n.path.endsWith(".md")),
    after: after.filter((n) => n.path.endsWith(".md")),
  }], style, { before, after, at: new Map(before.map((n) => [n.path, n.path === "Old.md" ? "New.md" : n.path])) });
  return { change, next: change(source) };
}

test("a canvas text card is spliced and every other byte stays (S1208 TL)", () => {
  const card = [
    "see [[Old#Head|alias]] ![[Old]] [go](Old.md#Head)",
    "and \\u0041 say \\\"hi\\\" [[Old]]",
    "`[[Old]]`",
    "```",
    "[[Old]]",
    "```",
    "- item",
    "lazy",
    "    ```",
    "    [[Old]]",
    "    ```",
    "[[Old]]",
    "![[Old.png]]",
  ].join("\\n");
  const raw = [
    "\uFEFF{",
    "\t\"nodes\": [",
    `\t\t{"id": "t", "x": 1, "text": "${card}", "type": "text"},`,
    '\t\t{"id": "f", "type": "file", "file": "Old.md", "x": 2},',
    '\t\t{"id": "g", "type": "group", "label": "[[Old]]", "x": 3}',
    "\t],",
    '\t"edges": [{"id": "e", "fromNode": "t", "toNode": "f", "label": "[[Old]]"}]',
    "}",
  ].join("\n");
  const { change, next } = renamed("canvas", raw);
  expect(next).not.toBeNull();
  const kept = [
    "see [[New#Head|alias]] ![[New]] [go](New.md#Head)",
    "and \\u0041 say \\\"hi\\\" [[New]]",
    "`[[Old]]`",
    "```",
    "[[Old]]",
    "```",
    "- item",
    "lazy",
    "    ```",
    "    [[Old]]",
    "    ```",
    "[[New]]",
    "![[Old.png]]",
  ].join("\\n");
  const expected = raw.replace(card, kept);
  expect(next).toBe(expected);
  expect(next!.startsWith("\uFEFF")).toBe(true);
  expect(JSON.parse(next!.slice(1)).nodes[0].text).toContain("[[New#Head|alias]]");
  expect(JSON.parse(next!.slice(1)).nodes[0].text).toContain("```\n[[Old]]\n```");
  expect(JSON.parse(next!.slice(1)).nodes[1].file).toBe("Old.md");
  expect(change(next!)).toBeNull();
  expect(change.markdown!("[[Old#^block|shown]] `[[Old]]`")).toBe("[[New#^block|shown]] `[[Old]]`");
});

test("Unicode-escaped link delimiters are recognized and kept byte for byte (S1208 TL)", () => {
  const board = '{"nodes":[{"type":"text","text":"\\u005b\\u005BOld]]"}]}';
  const drawing = '{"elements":[{"type":"text","originalText":"[go\\u005d\\u0028Old.md)"}]}';
  expect(renamed("canvas", board).next).toBe(board.replace("Old", "New"));
  expect(renamed("drawing", drawing).next).toBe(drawing.replace("Old", "New"));
});

test("a folder move rewrites a canvas link from where the board is now (S1208 TL)", () => {
  const before = files("Old/Note.md", "Old/Board.canvas", "Stay.md");
  const after = files("New/Note.md", "New/Board.canvas", "Stay.md");
  const at = new Map([["Old/Note.md", "New/Note.md"], ["Old/Board.canvas", "New/Board.canvas"], ["Stay.md", "Stay.md"]]);
  const notes = (list: typeof before) => list.filter((n) => n.path.endsWith(".md"));
  const change = surfaceChange("canvas", "Old/Board.canvas", "New/Board.canvas", [{
    moved: new Map([["Old/Note.md", { to: "New/Note.md", order: 0 }]]),
    before: notes(before),
    after: notes(after),
  }], { format: "absolute", wikilinks: true }, { before, after, at });
  const raw = '{"nodes":[{"id":"t","type":"text","text":"[[Old/Note#Part|shown]] [[../Stay]]"}]}';
  expect(change(raw)).toBe('{"nodes":[{"id":"t","type":"text","text":"[[New/Note#Part|shown]] [[../Stay]]"}]}');
});

test("relative links in a card stay relative (S1208 TL)", () => {
  const before = files("Old.md", "Maps/Board.canvas");
  const after = files("Notes/New.md", "Maps/Board.canvas");
  const change = surfaceChange("canvas", "Maps/Board.canvas", "Maps/Board.canvas", [{
    moved: new Map([["Old.md", { to: "Notes/New.md", order: 0 }]]),
    before: before.filter((n) => n.path.endsWith(".md")),
    after: after.filter((n) => n.path.endsWith(".md")),
  }], { format: "relative", wikilinks: true }, {
    before, after, at: new Map([["Old.md", "Notes/New.md"], ["Maps/Board.canvas", "Maps/Board.canvas"]]),
  });
  const raw = '{"nodes":[{"id":"t","type":"text","text":"[[../Old#H|a]]"}]}';
  expect(change(raw)).toBe('{"nodes":[{"id":"t","type":"text","text":"[[../Notes/New#H|a]]"}]}');
});

test("a drawing text element rewrites text and originalText, and a shape does not (S1208 TL)", () => {
  const raw = [
    '{"type":"excalidraw","version":2,"elements":[',
    '{"id":"t","type":"text","text":"[[Old]]","originalText":"see [[Old#H|a]] \\u0041","x":1},',
    '{"id":"r","type":"rectangle","text":"[[Old]]","originalText":"[[Old]]","x":2},',
    '{"id":"p","type":"text","text":"plain"}',
    "]}",
  ].join("");
  const { next } = renamed("drawing", raw);
  expect(next).toBe(raw.replace('"text":"[[Old]]","originalText":"see [[Old#H|a]]', '"text":"[[New]]","originalText":"see [[New#H|a]]'));
  const parsed = JSON.parse(next!);
  expect(parsed.elements[0]).toMatchObject({ text: "[[New]]", originalText: "see [[New#H|a]] A" });
  expect(parsed.elements[1]).toMatchObject({ text: "[[Old]]", originalText: "[[Old]]" });
  expect(parsed.elements[2].text).toBe("plain");
  const bare = '{"elements":[{"id":"t","text":"[[Old]]","type":"text"}]}';
  expect(renamed("drawing", bare).next).toBe('{"elements":[{"id":"t","text":"[[New]]","type":"text"}]}');
});

test("a board or drawing that cannot be read, or has no link, is left alone (S1208 TL)", () => {
  const rewrite = () => ({ text: "nope", count: 1 });
  expect(rewriteCanvasLinks("{", rewrite)).toBeNull();
  expect(rewriteDrawingLinks('{"elements":[', rewrite)).toBeNull();
  expect(rewriteCanvasLinks('{"nodes":[{"type":"text","text":"hello"}]}', rewrite)).toBeNull();
  expect(rewriteDrawingLinks('{"elements":[{"type":"text","text":"hello"}]}', rewrite)).toBeNull();
  expect(renamed("canvas", '{"nodes":[{"type":"text","text":"no link here"}]}').next).toBeNull();
});

test("canvas text cards and drawing text leave indented code and HTML blocks alone (S1208 TM)", () => {
  const card = [
    "    [[Old]]",
    "- item",
    "",
    "      ![[Old]]",
    "> Introduction",
    ">",
    ">\\t  [[Old]]",
    ">\\t [[Old|q]]",
    "<div>",
    "[[Old#H|a]]",
    "</div>",
    "",
    "<!-- [[Old]] -->",
    "live [[Old#H|a]] ![[Old#^b]]",
  ].join("\\n");
  const board = `{"nodes":[{"id":"t","type":"text","text":"${card}"}]}`;
  const wantCard = card
    .replace(">\\t [[Old|q]]", ">\\t [[New|q]]")
    .replace("live [[Old#H|a]] ![[Old#^b]]", "live [[New#H|a]] ![[New#^b]]");
  expect(renamed("canvas", board).next).toBe(`{"nodes":[{"id":"t","type":"text","text":"${wantCard}"}]}`);

  const text = "    [[Old]]\\n> Introduction\\n>\\n>\\t  [[Old]]\\n>\\t [[Old|q]]\\n<pre>\\n![[Old]]\\n</pre>\\n[[Old|shown]]";
  const drawing = `{"elements":[{"id":"t","type":"text","text":"${text}","originalText":"${text}"}]}`;
  const wantText = text
    .replace(">\\t [[Old|q]]", ">\\t [[New|q]]")
    .replace("[[Old|shown]]", "[[New|shown]]");
  expect(renamed("drawing", drawing).next).toBe(`{"elements":[{"id":"t","type":"text","text":"${wantText}","originalText":"${wantText}"}]}`);
});

test("CommonMark quote, list, lazy-continuation and indented-code boundaries share parity across notes, canvas cards and drawing text (S1208 TM r3)", () => {
  const before = files("Home.md", "Old.md", "Board.canvas", "Sketch.excalidraw");
  const after = files("Home.md", "New.md", "Board.canvas", "Sketch.excalidraw");
  const mdBefore = before.filter((n) => n.path.endsWith(".md"));
  const mdAfter = after.filter((n) => n.path.endsWith(".md"));
  const at = new Map(before.map((n) => [n.path, n.path === "Old.md" ? "New.md" : n.path]));
  const moves = [{ moved: new Map([["Old.md", { to: "New.md", order: 0 }]]), before: mdBefore, after: mdAfter }];

  const cases: { name: string; lines: string[]; want: string[] }[] = [
    {
      name: "four spaces before quote marker on continuation is indented code",
      lines: ["> Introduction", ">", "    > [[Old]]", "[[Old#Part|shown]]"],
      want: ["> Introduction", ">", "    > [[Old]]", "[[New#Part|shown]]"],
    },
    {
      name: "tab and space+tab before quote marker end quote while three spaces continue it",
      lines: ["> Introduction", ">", "\t> [[Old]]", " \t> ![[Old#^blk]]", ">", "   > [[Old]]", "   >", "   >     [[Old]]", "[[Old]]"],
      want: ["> Introduction", ">", "\t> [[Old]]", " \t> ![[Old#^blk]]", ">", "   > [[New]]", "   >", "   >     [[Old]]", "[[New]]"],
    },
    {
      name: "spaces and tabs before and after quote markers on opening and continuation lines",
      lines: [
        ">\t  [[Old]]",
        ">\t [[Old]]",
        "",
        " >\t   [[Old]]",
        " >\t  [[Old]]",
        "",
        "  >\t    [[Old]]",
        "  >\t   [[Old]]",
        "",
        "   >\t [[Old]]",
        "   >\t[[Old]]",
        "",
        "> Intro",
        ">",
        "   >\t [[Old]]",
        "   >\t[[Old]]",
      ],
      want: [
        ">\t  [[Old]]",
        ">\t [[New]]",
        "",
        " >\t   [[Old]]",
        " >\t  [[New]]",
        "",
        "  >\t    [[Old]]",
        "  >\t   [[New]]",
        "",
        "   >\t [[Old]]",
        "   >\t[[New]]",
        "",
        "> Intro",
        ">",
        "   >\t [[Old]]",
        "   >\t[[New]]",
      ],
    },
    {
      name: "nested quotes enforce three-column continuation boundary with spaces and tabs",
      lines: ["> > intro", "> >", ">     > [[Old]]", ">\t  > [[Old]]", "> >", ">\t > [[Old]]", "> [[Old]]"],
      want: ["> > intro", "> >", ">     > [[Old]]", ">\t  > [[Old]]", "> >", ">\t > [[New]]", "> [[New]]"],
    },
    {
      name: "nested quotes and lists enforce three-column boundary and end enclosed fences",
      lines: [
        "- item",
        "  > intro",
        "  >",
        "      > [[Old]]",
        "\t  > [[Old]]",
        "  >",
        "\t > [[Old]]",
        "  [[Old]]",
        "",
        "> - item",
        ">   ```",
        ">   [[Old]]",
        "    > still",
        "> [[Old]]",
      ],
      want: [
        "- item",
        "  > intro",
        "  >",
        "      > [[Old]]",
        "\t  > [[Old]]",
        "  >",
        "\t > [[New]]",
        "  [[New]]",
        "",
        "> - item",
        ">   ```",
        ">   [[Old]]",
        "    > still",
        "> [[New]]",
      ],
    },
    {
      name: "lazy continuation keeps open quote on four-space > and rejects non-interrupting list markers",
      lines: [
        "> intro",
        "    > [[Old]]",
        ">",
        ">     [[Old]]",
        "",
        "> 1. item",
        "2. lazy",
        "    ```",
        "    [[Old]]",
        "    ```",
        "",
        "> - item",
        "-",
        "    ```",
        "    [[Old]]",
        "    ```",
        "",
        "- item",
        "+",
        "      [[Old]]",
        "",
        "10. item",
        "2) lazy",
        "       ```",
        "       [[Old]]",
        "       ```",
        "[[Old]]",
      ],
      want: [
        "> intro",
        "    > [[New]]",
        ">",
        ">     [[Old]]",
        "",
        "> 1. item",
        "2. lazy",
        "    ```",
        "    [[New]]",
        "    ```",
        "",
        "> - item",
        "-",
        "    ```",
        "    [[New]]",
        "    ```",
        "",
        "- item",
        "+",
        "      [[New]]",
        "",
        "10. item",
        "2) lazy",
        "       ```",
        "       [[Old]]",
        "       ```",
        "[[New]]",
      ],
    },
    {
      name: "four spaces or tab before quote marker closes quote fence so following quote link updates",
      lines: ["> ```", "> [[Old]]", "    > not quote", "> [[Old]]", "", "> ```", "> [[Old]]", "\t> not quote", "> [[Old]]"],
      want: ["> ```", "> [[Old]]", "    > not quote", "> [[New]]", "", "> ```", "> [[Old]]", "\t> not quote", "> [[New]]"],
    },
  ];

  const noteChange = surfaceChange("canvas", "Board.canvas", "Board.canvas", moves, shortest, { before, after, at });
  for (const c of cases) {
    const input = c.lines.join("\n");
    const want = c.want.join("\n");
    // 1. Markdown note (shared rewriter used by note rename)
    expect(noteChange.markdown!(input), `${c.name} (note)`).toBe(want);
    // 2. Canvas text card
    const board = JSON.stringify({ nodes: [{ id: "t", type: "text", text: input }] });
    const boardNext = renamed("canvas", board).next;
    expect(boardNext && JSON.parse(boardNext).nodes[0].text, `${c.name} (canvas)`).toBe(want);
    // 3. Drawing text element (both text and originalText)
    const drawing = JSON.stringify({ elements: [{ id: "t", type: "text", text: input, originalText: input }] });
    const drawingNext = renamed("drawing", drawing).next;
    const el = drawingNext ? JSON.parse(drawingNext).elements[0] : null;
    expect(el?.text, `${c.name} (drawing text)`).toBe(want);
    expect(el?.originalText, `${c.name} (drawing originalText)`).toBe(want);
  }
});
