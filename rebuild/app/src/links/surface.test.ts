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
