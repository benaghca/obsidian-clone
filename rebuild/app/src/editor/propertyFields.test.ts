import { describe, expect, it } from "vitest";
import { textLinks } from "./propertyFields";

describe("textLinks: the [[links]] a text property shows as links", () => {
  it("finds each link with its place, target and label", () => {
    const text = "See [[Target]] and [[Target#Part|the part]] today";
    expect(textLinks(text)).toEqual([
      { from: 4, to: 14, target: "Target", label: "Target" },
      { from: 19, to: 43, target: "Target#Part", label: "the part" },
    ]);
    for (const l of textLinks(text)) expect(text.slice(l.from, l.to).startsWith("[[")).toBe(true);
  });

  it('labels a heading or block link "Note > Heading", and keeps relative paths', () => {
    expect(textLinks("[[Note#Heading]]")[0].label).toBe("Note > Heading");
    expect(textLinks("[[Note#^block]]")[0].label).toBe("Note > ^block");
    expect(textLinks("[[#Heading]]")[0]).toMatchObject({ target: "#Heading", label: "Heading" });
    expect(textLinks("[[../Top]]")[0]).toMatchObject({ target: "../Top", label: "../Top" });
    expect(textLinks("[[ Spaced | Alias ]]")[0]).toMatchObject({ target: "Spaced", label: "Alias" });
  });

  it("leaves plain text, embeds, empty and unclosed links as text", () => {
    expect(textLinks("no links here")).toEqual([]);
    expect(textLinks("![[image.png]]")).toEqual([]);
    expect(textLinks("[[]] and [[|x]]")).toEqual([]);
    expect(textLinks("[[open")).toEqual([]);
    expect(textLinks("[[a]][[b]]").map((l) => l.target)).toEqual(["a", "b"]);
  });

  it("takes no \"[\" inside a link, as the editor does, and recovers at the next [[", () => {
    const text = "See [[unfinished and [[Target]]";
    expect(textLinks(text)).toEqual([{ from: 21, to: 31, target: "Target", label: "Target" }]);
    expect(text.slice(21, 31)).toBe("[[Target]]");
    expect(textLinks("[[a]b]]")).toEqual([]);
    expect(textLinks("[[a|b[c]]")).toEqual([]);
    expect(textLinks("[[a\nb]] [[c]]").map((l) => l.target)).toEqual(["c"]);
  });
});
