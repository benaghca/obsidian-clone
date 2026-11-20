import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { queryBlockReplaced } from "./blocks";
import { fillEmbeddedQuery, queryBlockSource, QueryWidget, refreshEmbeddedQueries, watchQuery } from "./queryBlock";
import { readingMode } from "./render";
import { markdownSyntax } from "./syntax";

const io = vi.hoisted(() => ({
  searchMatch: vi.fn(),
  searchLines: vi.fn(),
}));

vi.mock("../api", () => ({
  api: {
    searchMatch: (...args: unknown[]) => io.searchMatch(...args),
    searchLines: (...args: unknown[]) => io.searchLines(...args),
  },
}));

type El = {
  tag: string;
  className: string;
  attrs: Record<string, string>;
  children: (El | string)[];
  listeners: Record<string, Array<(event: { preventDefault: () => void; target: El }) => void>>;
  append: (...nodes: unknown[]) => void;
  replaceChildren: (...nodes: unknown[]) => void;
  setAttribute: (key: string, value: string) => void;
  addEventListener: (type: string, fn: (event: { preventDefault: () => void; target: El }) => void) => void;
  click: () => void;
};

function createElement(tag: string): El {
  const el: El = {
    tag,
    className: "",
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes) {
      for (const node of nodes) if (node) el.children.push(node as El | string);
    },
    replaceChildren(...nodes) {
      el.children = nodes.filter(Boolean) as (El | string)[];
    },
    setAttribute(key, value) {
      el.attrs[key] = value;
    },
    addEventListener(type, fn) {
      (el.listeners[type] ??= []).push(fn);
    },
    click() {
      for (const fn of el.listeners.click ?? []) fn({ preventDefault() {}, target: el });
    },
  };
  return el;
}

function walk(el: El, fn: (node: El) => void) {
  fn(el);
  for (const child of el.children) if (typeof child !== "string") walk(child, fn);
}

function find(el: El, pred: (node: El) => boolean): El | undefined {
  let hit: El | undefined;
  walk(el, (node) => {
    if (!hit && pred(node)) hit = node;
  });
  return hit;
}

beforeEach(() => {
  io.searchMatch.mockReset();
  io.searchLines.mockReset();
  vi.stubGlobal("document", { createElement });
  vi.stubGlobal("window", new EventTarget());
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("query fence source", () => {
  test("reads a query fence and leaves every other fence alone", () => {
    expect(queryBlockSource("```query\nalpha\n```")).toBe("alpha");
    expect(queryBlockSource("~~~QUERY\nline:(a)\n~~~")).toBe("line:(a)");
    expect(queryBlockSource("   ```query\nalpha\n   ```")).toBe("alpha");
    expect(queryBlockSource("```query\r\nalpha\r\n```")).toBe("alpha");
    expect(queryBlockSource("```query\n```")).toBe("");
    expect(queryBlockSource("```queryx\nalpha\n```")).toBeNull();
    expect(queryBlockSource("```js\nalpha\n```")).toBeNull();
    expect(queryBlockSource("    ```query\nalpha\n```")).toBeNull();
  });
});

describe("query block drawing", () => {
  function state(doc: string, caret: number, reading = false) {
    const next = EditorState.create({
      doc,
      selection: { anchor: caret },
      extensions: [markdownSyntax, readingMode.of(reading)],
    });
    ensureSyntaxTree(next, doc.length, 1000);
    return next;
  }

  test("draws the fence unless the focused caret is inside it", () => {
    const doc = "```query\nalpha beta\n```\n\nAfter";
    const inside = doc.indexOf("alpha");
    const outside = doc.indexOf("After");
    expect(queryBlockReplaced(state(doc, outside), true)).toBe(true);
    expect(queryBlockReplaced(state(doc, inside), true)).toBe(false);
    expect(queryBlockReplaced(state(doc, inside), false)).toBe(true);
    expect(queryBlockReplaced(state(doc, inside, true), true)).toBe(true);
    expect(queryBlockReplaced(state("```js\nalpha\n```\n", 0), false)).toBe(false);
  });

  test("two widgets with the same query are equal, and the widget ignores events", () => {
    const alpha = new QueryWidget("alpha");
    expect(alpha.eq(new QueryWidget("alpha"))).toBe(true);
    expect(alpha.eq(new QueryWidget("beta"))).toBe(false);
    expect(alpha.ignoreEvent({} as Event)).toBe(true);
  });
});

describe("embedded query search", () => {
  test("waits, shares one search, and draws matches without writing", async () => {
    io.searchMatch.mockResolvedValue([["B note.md", "A note.md"]]);
    io.searchLines.mockResolvedValue({
      "A note.md": [{ line: 2, text: "alpha hit" }],
      "B note.md": [{ line: 1, text: "beta" }],
    });
    const seen: { message: string | null; rows: { path: string; lines: { line: number; text: string }[] }[] }[] = [];
    const stop = watchQuery("alpha", (view) => seen.push(view));
    const again: typeof seen = [];
    let stop2 = () => {};
    try {
      expect(io.searchMatch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(70);
      expect(io.searchMatch).toHaveBeenCalledTimes(1);
      expect(io.searchMatch).toHaveBeenCalledWith(["alpha"]);
      expect(seen.at(-1)?.rows.map((row) => row.path)).toEqual(["A note.md", "B note.md"]);

      stop2 = watchQuery("alpha", (view) => again.push(view));
      expect(io.searchMatch).toHaveBeenCalledTimes(1);
      expect(again[0]?.rows).toHaveLength(2);

      const parent = createElement("div");
      const open = vi.fn();
      fillEmbeddedQuery(parent, "alpha", seen.at(-1)!, open);
      expect(find(parent, (node) => node.className.includes("search-result"))).toBeTruthy();
      expect(parent.attrs.contenteditable).toBeUndefined();
      find(parent, (node) => node.attrs["data-line"] === "2")!.click();
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith("A note.md", 2);

      refreshEmbeddedQueries();
      await vi.advanceTimersByTimeAsync(400);
      expect(io.searchMatch).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      stop2();
    }
  });

  test("says when there is nothing to search for, no match, or the search fails", async () => {
    const empty: string[] = [];
    const stopEmpty = watchQuery("   ", (view) => empty.push(view.message ?? ""));
    expect(empty).toEqual(["Nothing to search for."]);
    expect(io.searchMatch).not.toHaveBeenCalled();
    stopEmpty();

    io.searchMatch.mockResolvedValue([[]]);
    const none: string[] = [];
    const stopNone = watchQuery("missing", (view) => none.push(view.message ?? ""));
    await vi.advanceTimersByTimeAsync(70);
    expect(none).toEqual(["No matches."]);
    stopNone();

    io.searchMatch.mockRejectedValue(new Error("down"));
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const stopBad = watchQuery("boom", (view) => errors.push(view.message ?? ""));
    await vi.advanceTimersByTimeAsync(70);
    expect(errors).toEqual(["Could not search."]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    stopBad();

    const parent = createElement("div");
    fillEmbeddedQuery(parent, "missing", { message: "No matches.", rows: [] }, () => {});
    expect(find(parent, (node) => node.className === "embedded-query-empty")?.children).toEqual(["No matches."]);
  });
});
