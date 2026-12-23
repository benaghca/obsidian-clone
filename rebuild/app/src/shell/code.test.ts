import { expect, test } from "vitest";
import { codeIn } from "./code";

/** Which of a text's words "x1", "x2"… are code. */
const code = (text: string) => {
  const inCode = codeIn(text);
  return [...text.matchAll(/x\d/g)].filter((m) => inCode(m.index, m.index + 2)).map((m) => m[0]).join(" ");
};

test("code is found as the notes' parser reads the whole note", () => {
  expect(code("x1\n```js\nx2\n```\nx3 `x4` x5 ``x6 ` x7`` x8\n")).toBe("x2 x4 x6 x7");
  expect(code("~~~\nx1\n```\nx2\n~~~\nx3\n")).toBe("x1 x2");
  expect(code("- item\n\n  ```\n  x1\n  ```\n  x2\n\n> ```\n> x3\n> ```\n> x4\n")).toBe("x1 x3");
  expect(code("x1\n\n    x2\n\n\tx3\n\nx4 `one\nx5` x6\n")).toBe("x2 x3 x5");
  expect(code("x1 ` x2\n\nx3 ` x4\n")).toBe("");
  expect(code("```\nx1")).toBe("x1");
});

test("Windows line ends and properties do not move or make code", () => {
  expect(code("x1\r\n```\r\nx2\r\n```\r\nx3 `x4`\r\n")).toBe("x2 x4");
  expect(code("---\na: |\n  ```\n  x1\n---\nx2\n```\nx3\n```\nx4\n")).toBe("x3");
});
