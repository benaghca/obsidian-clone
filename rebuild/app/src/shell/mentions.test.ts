import { expect, test } from "vitest";
import { hitColumns } from "./sideView";
import { linkSpans, mentionSpans, nameSpans, snippetParts } from "./mentions";

const isWelcome = (t: string) => t.toLowerCase() === "welcome";
const cut = (text: string, spans: { from: number; to: number }[]) => spans.map((s) => text.slice(s.from, s.to));

test("linked mentions: only links to this note, with heading or alias", () => {
  const line = "See [[Welcome]], [[welcome#Lists|the lists]] and [[Ideas]] or ![[Welcome]]";
  expect(cut(line, linkSpans(line, isWelcome))).toEqual(["[[Welcome]]", "[[welcome#Lists|the lists]]", "![[Welcome]]"]);
});

test("unlinked mentions: whole words, any case, outside links", () => {
  const line = "Welcome back. The welcome note, [[Welcome]], [Welcome](x.md) and Welcomed or unwelcome.";
  expect(cut(line, mentionSpans(line, "Welcome"))).toEqual(["Welcome", "welcome"]);
});

test("a Markdown link whose destination has parentheses is a link to its end (S1208 TD)", () => {
  for (const dest of ["Plan_(draft)-Quokka.md", "Plan_\\(draft\\)-Quokka.md", "<Plan (draft) Quokka.md>", 'Plan_(draft).md "A (small) Quokka"']) {
    const line = `Quokka: [plan](${dest}) and quokka`;
    const found = mentionSpans(line, "Quokka");
    expect([cut(line, found), found[1].from]).toEqual([["Quokka", "quokka"], line.length - 6]);
  }
  for (const label of ["plan [v2]", "a [b [c]] d", "one \\] two [v2]", "code `]` [v2]", "Quokka [v2]"]) {
    const line = `[${label}](Plan_(draft)-Quokka.md) and Quokka`;
    expect(mentionSpans(line, "Quokka")).toEqual([{ from: line.length - 6, to: line.length }]);
  }
  for (const title of [String.raw`"A \"draft\""`, String.raw`'A \'Quokka\' draft'`, String.raw`(A \) Quokka)`]) {
    const line = `[plan [v2]](Plan_(draft)-Quokka.md ${title}) and Quokka`;
    expect(mentionSpans(line, "Quokka")).toEqual([{ from: line.length - 6, to: line.length }]);
  }
  expect(mentionSpans("[what is not one](my Quokka notes)", "Quokka")).toEqual([]);
});

test("a table's link to this note, its pipe escaped, is a linked mention (S1208 TD)", () => {
  const line = "| [[Welcome\\|hi]] | [[Other\\|Welcome]] |";
  expect(cut(line, linkSpans(line, isWelcome))).toEqual(["[[Welcome\\|hi]]"]);
});

test("tags are not mentions", () => {
  const line = "Loose ideas, most of them for #ideas/later and #ideas.";
  expect(cut(line, mentionSpans(line, "Ideas"))).toEqual(["ideas"]);
});

test("multi-word titles match across any run of spaces", () => {
  const line = "the project  roadmap and Project Roadmap2";
  expect(cut(line, mentionSpans(line, "Project roadmap"))).toEqual(["project  roadmap"]);
  expect(mentionSpans("anything", "  ")).toEqual([]);
});

test("titles with regex characters are matched literally", () => {
  expect(cut("C++ (notes) here", mentionSpans("C++ (notes) here", "C++ (notes)"))).toEqual(["C++ (notes)"]);
});

test("snippets drop list markers and highlight the hits", () => {
  const line = "- [x] Read [[Welcome]] today";
  expect(snippetParts(line, linkSpans(line, isWelcome))).toEqual([
    { text: "Read ", hit: false },
    { text: "[[Welcome]]", hit: true, range: { from: 11, to: 22 } },
    { text: " today", hit: false },
  ]);
});

test("snippets cap the tail after the final hit and retain original columns", () => {
  const line = `${"padding ".repeat(30)}FirstHit and SecondHit ${"padding ".repeat(30)}`;
  const spans = [...line.matchAll(/Hit/g)].map((m) => ({ from: m.index, to: m.index + 3 }));
  const parts = snippetParts(line, spans);
  expect(parts[0].text).toBe("…");
  expect(parts.at(-1)?.text).toBe("…");
  expect(parts.map((p) => p.text).join("").length).toBeLessThan(150);
  expect(parts.filter((p) => p.hit).map((p) => p.range)).toEqual(spans);
  expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(["Hit", "Hit"]);
  expect(snippetParts("No hit or trailing trim", [])).toEqual([{ text: "No hit or trailing trim", hit: false }]);
});

test("a long paragraph that repeats the word shows the words around the first hit, not the whole paragraph", () => {
  const line = `${"lorem ipsum dolor needle sit amet ".repeat(20)}end`;
  const spans = [...line.matchAll(/needle/g)].map((m) => ({ from: m.index, to: m.index + 6 }));
  const parts = snippetParts(line, spans);
  const text = parts.map((p) => p.text).join("");
  expect(text.length).toBeLessThan(140);
  expect(parts.at(-1)?.text).toBe("…");
  expect(parts.find((p) => p.hit)?.range).toEqual(spans[0]);
  expect(parts.filter((p) => p.hit).every((p) => p.range!.from < spans[0].to + 60)).toBe(true);
  const body = text.slice(0, -1);
  expect(line.startsWith(body) && line[body.length]).toBe(" "); // the cut falls on a space in the line itself
  // "Show more context" keeps the whole line, every repeat highlighted at its column.
  const all = snippetParts(line, spans, Infinity);
  expect(all.map((p) => p.text).join("")).toBe(line);
  expect(all.filter((p) => p.hit).map((p) => p.range)).toEqual(spans);
});

test("a hit inside the dropped list marker doesn't take the snippet's place: the next hit still shows", () => {
  const line = `- ${"filler ".repeat(12)}needle`;
  const spans = [{ from: 0, to: 1 }, { from: line.indexOf("needle"), to: line.length }];
  const parts = snippetParts(line, spans);
  expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(["needle"]);
  expect(parts.find((p) => p.hit)?.range).toEqual(spans[1]);
});

test("a different word far along the line gets its own excerpt; a repeat of the first word does not", () => {
  const line = `alpha ${"filler ".repeat(30)}alpha ${"filler ".repeat(30)}omega ${"filler ".repeat(30)}end`;
  const spans = [...line.matchAll(/alpha|omega/g)].map((m) => ({ from: m.index, to: m.index + 5 }));
  const parts = snippetParts(line, spans);
  expect(parts.filter((p) => p.hit).map((p) => [p.text, p.range!.from])).toEqual([["alpha", 0], ["omega", spans[2].from]]);
  const text = parts.map((p) => p.text).join("");
  expect(text.length).toBeLessThan(280);
  expect(text.split("…").length).toBe(3); // one gap between the excerpts, one at the end
});

test("a cut with no space nearby never splits an emoji", () => {
  const line = `needle${"漢".repeat(59)}😀${"字".repeat(80)}`;
  const parts = snippetParts(line, [{ from: 0, to: 6 }]);
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  expect(parts.some((p) => lone.test(p.text))).toBe(false);
  expect(parts.at(-1)?.text).toBe("…");
  const late = `${"字".repeat(80)}😀${"漢".repeat(59)}needle`;
  expect(snippetParts(late, [{ from: late.length - 6, to: late.length }]).some((p) => lone.test(p.text))).toBe(false);
});

test("a hit far into a long line keeps some context before it", () => {
  const line = `${"word ".repeat(40)}[[Welcome]] end`;
  const parts = snippetParts(line, linkSpans(line, isWelcome), 20);
  expect(parts[0]).toEqual({ text: "…", hit: false });
  expect(parts[1].text).toBe("word word word "); // whole words, within 20 characters of the hit
  expect(parts.find((p) => p.hit)?.text).toBe("[[Welcome]]");
});

test("a hit just past the cut-off is not cut mid-word", () => {
  const line = "- Headings lists editor lines links this separate without. See [[Welcome]]";
  const parts = snippetParts(line, linkSpans(line, isWelcome));
  expect(parts[0].text).toBe("…");
  const rest = parts.slice(1).map((p) => p.text).join("");
  expect(line.endsWith(rest) && line[line.length - rest.length - 1]).toBe(" ");
});


test("pressed highlights use their source columns, with a first-match fallback", () => {
  const spans = [{ from: 5, to: 8 }, { from: 33, to: 36 }];
  const event = (hit: unknown) => ({ target: { closest: () => hit } }) as unknown as MouseEvent;
  expect(hitColumns(event({ dataset: { from: "33", to: "36" } }), spans)).toEqual([33, 36]);
  expect(hitColumns(event(null), spans)).toEqual([5, 8]);
  expect(hitColumns(event(null), [])).toBeUndefined();
});

test("a compact row has a total budget: many different hits just over a window apart don't join into the whole paragraph", () => {
  const line = Array.from({ length: 30 }, (_, i) => `item${i + 1} ${"filler words of prose ".repeat(3)}`).join("");
  const spans = [...line.matchAll(/item[0-9]+/g)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  const parts = snippetParts(line, spans);
  const text = parts.map((p) => p.text).join("");
  expect(text.length).toBeLessThanOrEqual(240); // rendered units, "…" included
  expect(parts.at(-1)?.text).toBe("…");
  expect(parts.filter((p) => p.hit).length).toBeLessThan(spans.length);
  // The rest is one "Show more context" away: the whole line, every hit.
  expect(snippetParts(line, spans, Infinity).filter((p) => p.hit).map((p) => p.range)).toEqual(spans);
});

test("expanded, the whole line shows, marker and any hit in it included", () => {
  const line = `- ${"filler ".repeat(12)}needle`;
  const spans = [{ from: 0, to: 2 }, { from: line.indexOf("needle"), to: line.length }];
  const parts = snippetParts(line, spans, Infinity);
  expect(parts.map((p) => p.text).join("")).toBe(line);
  expect(parts.filter((p) => p.hit).map((p) => p.range)).toEqual(spans);
});

test("hits that differ in case are different hits, each with its excerpt", () => {
  const line = `Foo ${"filler ".repeat(20)}foo ${"filler ".repeat(20)}end`;
  const spans = [{ from: 0, to: 3 }, { from: line.indexOf("foo"), to: line.indexOf("foo") + 3 }];
  expect(snippetParts(line, spans).filter((p) => p.hit).map((p) => p.text)).toEqual(["Foo", "foo"]);
});

test("a line whose only hit is in its marker still gets a short row", () => {
  const line = `- ${"a long list item body ".repeat(30)}`;
  const parts = snippetParts(line, [{ from: 0, to: 1 }]);
  const text = parts.map((p) => p.text).join("");
  expect(text.length).toBeLessThan(140);
  expect(parts[0].text.startsWith("a long")).toBe(true);
  expect(parts.at(-1)?.text).toBe("…");
});

test("one long match (a regex like /BEGIN.*END/) is cut to the row's budget, keeping its source range", () => {
  const line = `Notes: BEGIN ${"x".repeat(3000)} END and more`;
  const span = { from: line.indexOf("BEGIN"), to: line.indexOf("END") + 3 };
  const parts = snippetParts(line, [span]);
  const text = parts.map((p) => p.text).join("");
  expect(text.length).toBeLessThanOrEqual(240);
  expect(parts.at(-1)?.text).toBe("…");
  const hit = parts.find((p) => p.hit)!;
  expect(hit.text.startsWith("BEGIN")).toBe(true);
  expect(hit.range).toEqual(span); // a click still selects the whole match
  expect(snippetParts(line, [span], Infinity).find((p) => p.hit)?.text).toBe(line.slice(span.from, span.to));
});

test("a long span starting inside the first excerpt is cut too, and never inside an emoji", () => {
  const line = `a needle ${"😀".repeat(1500)} tail`;
  const spans = [{ from: 2, to: 8 }, { from: 9, to: 9 + 3000 }];
  const parts = snippetParts(line, spans);
  const text = parts.map((p) => p.text).join("");
  expect(text.length).toBeLessThanOrEqual(240);
  expect(parts.filter((p) => p.hit).map((p) => p.range)).toEqual(spans);
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text)).toBe(false);
  expect(parts.at(-1)?.text).toBe("…");
});

test("a note's aliases are its names too: in order, and of two that overlap the longer (S1208 TD)", () => {
  const line = "AI is machine learning, and machine too; not [[AI]].";
  expect(cut(line, nameSpans(line, ["machine", "AI", "machine learning"]))).toEqual(["AI", "machine learning", "machine"]);
});
