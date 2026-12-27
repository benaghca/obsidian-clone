import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { copyText } from "./searchView";

afterEach(() => vi.restoreAllMocks());

const notes = Array.from({ length: 450 }, (_, i) => ({ path: `Log/Day ${i}.md`, count: 2 }));

test("copied results are read a page of files at a time, all of them", async () => {
  const read = vi.spyOn(api, "searchLines").mockImplementation(async (_query, _case, paths) =>
    Object.fromEntries(paths.map((path) => [path, [{ line: 1, text: `a ${path}` }, { line: 2, text: "b" }]])));
  const text = await copyText({ query: "x", matchCase: false, notes }, () => true);
  expect(read.mock.calls.map(([, , paths]) => paths.length)).toEqual([200, 200, 50]);
  expect(text!.split("\n\n")).toHaveLength(450);
  expect(text!.endsWith("Day 449\n\ta Log/Day 449.md\n\tb")).toBe(true);
});

test("a file with more lines than one read gives says so", async () => {
  vi.spyOn(api, "searchLines").mockResolvedValue({ "A.md": [1, 2, 3].map((line) => ({ line, text: `line ${line}` })) });
  const text = await copyText({ query: "x", matchCase: false, notes: [{ path: "A.md", count: 9 }] }, () => true, 2);
  expect(text).toBe("A\n\tline 1\n\tline 2\n\t… and more: only the first 2 matching lines of this file are copied");
});

test("nothing more is read once the menu is closed", async () => {
  const read = vi.spyOn(api, "searchLines").mockResolvedValue({});
  expect(await copyText({ query: "x", matchCase: false, notes }, () => read.mock.calls.length < 2)).toBe(null);
  expect(read).toHaveBeenCalledTimes(2);
});
