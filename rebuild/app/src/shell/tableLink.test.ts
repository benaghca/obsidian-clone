import { expect, test } from "vitest";
import { linkAt } from "./tableLink";

test("a link in a table has its pipe escaped, anywhere else not (S1208 TD)", () => {
  const link = "[[Alias note|Quokka]]", escaped = "[[Alias note\\|Quokka]]";
  const at = (text: string) => linkAt(text, text.indexOf("Quokka"), link);
  const row = "| a | b |\n|---|---|\n| Quokka | keep |\n";
  expect(at(row)).toBe(escaped);
  expect(at(row.replaceAll("\n", "\r\n"))).toBe(escaped);
  expect(at("Some text  \r\nand more.\r\n\r\n" + row.replaceAll("\n", "  \r\n"))).toBe(escaped);
  expect(at("a | b\n--|--\nQuokka | keep")).toBe(escaped);
  expect(at("| Quokka | b |\n|---|---|\n| c | d |")).toBe(escaped);
  expect(at("> | a | b |\n> |---|---|\n> | Quokka | keep |")).toBe(escaped);
  expect(at("---\nx: 1\n---\n\n" + row)).toBe(escaped);
  // A fence in the properties is no fence of the note's (TD review r8).
  for (const fence of ["  ```", "  ~~~js", "```"]) {
    const props = `---\nexample: |\n${fence}\n  sample  \n---\n`;
    expect(at(props + "\n" + row)).toBe(escaped);
    expect(at((props + row).replaceAll("\n", "\r\n"))).toBe(escaped);
    expect(at(`${props}\nQuokka | text\n\n| a | b |\n|---|---|\n`)).toBe(link);
    // One in the note itself still makes the row code.
    expect(at(`${props}\n\`\`\`\n${row}`)).toBe(link);
  }
  expect(at("| a | b |\n|---|---|\n| c | d |\n\nQuokka | text")).toBe(link);
  expect(at("Quokka | not a table |")).toBe(link);
  expect(linkAt(row, row.indexOf("Quokka"), "[Quokka](Alias%20note.md)")).toBe("[Quokka](Alias%20note.md)");
});
