import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { queryBlockReplaced } from "./blocks";
import { fillEmbeddedQuery, queryBlockSource, QueryWidget, refreshEmbeddedQueries, resetEmbeddedQuerySession, watchQuery } from "./queryBlock";
import { readingMode } from "./render";
import { markdownSyntax } from "./syntax";

const io = vi.hoisted(() => ({
  searchEmbedded: vi.fn(),
}));

vi.mock("../api", () => ({
  api: {
    searchEmbedded: (...args: unknown[]) => io.searchEmbedded(...args),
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
  cloneNode: () => El;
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
      for (const fn of el.listeners.click ?? []) fn({ preventDefault() {}, stopPropagation() {}, target: el } as never);
    },
    cloneNode() {
      const copy = createElement(tag);
      copy.attrs = { ...el.attrs };
      copy.children = el.children.map((child) => (typeof child === "string" ? child : child.cloneNode()));
      return copy;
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
  io.searchEmbedded.mockReset();
  vi.stubGlobal("document", { createElement, createElementNS: (_ns: string, tag: string) => createElement(tag) });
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
    expect(alpha.ignoreEvent()).toBe(true);
  });
});

describe("embedded query search", () => {
  test("waits, shares one search, and draws matches without writing", async () => {
    io.searchEmbedded.mockResolvedValue([
      { path: "A note.md", lines: [{ line: 2, text: "alpha hit", spans: [{ from: 0, to: 5 }] }] },
      { path: "B note.md", lines: [{ line: 1, text: "beta", spans: [{ from: 0, to: 4 }] }] },
    ]);
    const seen: { message: string | null; rows: { path: string; lines: { line: number; text: string }[] }[] }[] = [];
    const stop = watchQuery("alpha", (view) => seen.push(view));
    const again: typeof seen = [];
    let stop2 = () => {};
    try {
      expect(io.searchEmbedded).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(70);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(1);
      expect(io.searchEmbedded.mock.calls[0][0]).toBe("alpha");
      expect(seen.at(-1)?.rows.map((row) => row.path)).toEqual(["A note.md", "B note.md"]);

      stop2 = watchQuery("alpha", (view) => again.push(view));
      expect(io.searchEmbedded).toHaveBeenCalledTimes(1);
      expect(again[0]?.rows).toHaveLength(2);

      const parent = createElement("div");
      const open = vi.fn();
      fillEmbeddedQuery(parent as unknown as HTMLElement, "alpha", seen.at(-1)!, open);
      expect(find(parent, (node) => node.className.includes("search-result"))).toBeTruthy();
      expect(parent.attrs.contenteditable).toBeUndefined();
      find(parent, (node) => node.attrs["data-line"] === "2")!.click();
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith("A note.md", 2);
      expect(find(parent, (node) => node.attrs["data-from"] === "0")?.children).toContain("alpha");
      // The row's chevron shows its whole line ("Show more context") without opening the note.
      const row = find(parent, (node) => node.attrs["data-line"] === "2")!;
      const chevron = find(row, (node) => node.className.includes("backlink-context-toggle"))!;
      expect(chevron.attrs["aria-label"]).toBe("Show more context");
      chevron.click();
      expect(open).toHaveBeenCalledTimes(1);
      expect(row.className).toContain("is-expanded");
      expect(chevron.attrs["aria-label"]).toBe("Hide context");

      refreshEmbeddedQueries();
      await vi.advanceTimersByTimeAsync(400);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(2);
      expect(io.searchEmbedded.mock.calls[1][1]).toBeGreaterThan(io.searchEmbedded.mock.calls[0][1] as number);
    } finally {
      stop();
      stop2();
    }
  });

  test("says when there is nothing to search for, no match, or the search fails", async () => {
    const empty: string[] = [];
    const stopEmpty = watchQuery("   ", (view) => empty.push(view.message ?? ""));
    expect(empty).toEqual(["Nothing to search for."]);
    expect(io.searchEmbedded).not.toHaveBeenCalled();
    stopEmpty();

    io.searchEmbedded.mockResolvedValue([]);
    const none: string[] = [];
    const stopNone = watchQuery("missing", (view) => none.push(view.message ?? ""));
    await vi.advanceTimersByTimeAsync(70);
    expect(none).toEqual(["No matches."]);
    stopNone();

    io.searchEmbedded.mockRejectedValue(new Error("down"));
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const stopBad = watchQuery("boom", (view) => errors.push(view.message ?? ""));
    await vi.advanceTimersByTimeAsync(70);
    expect(errors).toEqual(["Could not search."]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    stopBad();

    const parent = createElement("div");
    fillEmbeddedQuery(parent as unknown as HTMLElement, "missing", { message: "No matches.", rows: [] }, () => {});
    expect(find(parent, (node) => node.className === "embedded-query-empty")?.children).toEqual(["No matches."]);
  });

  test("drops a reply that started before a vault refresh", async () => {
    let resolveFirst: (rows: unknown) => void = () => {};
    let resolveSecond: (rows: unknown) => void = () => {};
    io.searchEmbedded.mockImplementation(() => new Promise((resolve) => {
      if (!io.searchEmbedded.mock.calls[1]) resolveFirst = resolve;
      else resolveSecond = resolve;
    }));
    const seen: string[] = [];
    const stop = watchQuery("alpha", (view) => seen.push(view.rows[0]?.path ?? view.message ?? ""));
    try {
      await vi.advanceTimersByTimeAsync(70);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(1);
      refreshEmbeddedQueries();
      await vi.advanceTimersByTimeAsync(400);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(1);
      resolveFirst([{ path: "Stale.md", lines: [] }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(seen).toEqual([]);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(2);
      expect(io.searchEmbedded.mock.calls[1][1]).toBeGreaterThan(io.searchEmbedded.mock.calls[0][1] as number);
      resolveSecond([{ path: "Fresh.md", lines: [] }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(seen).toEqual(["Fresh.md"]);
    } finally {
      stop();
    }
  });

  test("a cancelled search is not a failure", async () => {
    io.searchEmbedded.mockRejectedValue(new Error("cancelled"));
    const seen: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const stop = watchQuery("alpha", (view) => seen.push(view.message ?? ""));
    try {
      await vi.advanceTimersByTimeAsync(70);
      expect(seen).toEqual([]);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      stop();
    }
  });

  test("an expanded row says when the index cut the line, and is a button with its state", () => {
    const parent = createElement("div");
    const cut = "word ".repeat(48); // 240 characters: the native cap
    fillEmbeddedQuery(parent as unknown as HTMLElement, "word", {
      message: null,
      rows: [{ path: "N.md", lines: [{ line: 1, text: cut, spans: [{ from: 0, to: 4 }] }, { line: 2, text: "word here", spans: [{ from: 0, to: 4 }] }] }],
    }, () => {});
    const more = (line: string) => find(find(parent, (node) => node.attrs["data-line"] === line)!, (node) => node.className === "embedded-query-more");
    const toggle = (line: string) => find(find(parent, (node) => node.attrs["data-line"] === line)!, (node) => node.className.includes("backlink-context-toggle"))!;
    expect(toggle("1").tag).toBe("button");
    expect(toggle("1").attrs["aria-expanded"]).toBe("false");
    expect(more("1")).toBeUndefined();
    toggle("1").click();
    toggle("2").click();
    expect(toggle("1").attrs["aria-expanded"]).toBe("true");
    expect(more("1")?.children.join("")).toContain("continues in the note");
    expect(more("2")).toBeUndefined(); // a short line was sent whole
  });

  test("draws server spans and does not compile the pattern", () => {
    const text = "a".repeat(32) + "c";
    const parent = createElement("div");
    fillEmbeddedQuery(parent as unknown as HTMLElement, "/(a+)+b|c/", {
      message: null,
      rows: [{ path: "N.md", lines: [{ line: 1, text, spans: [{ from: 32, to: 33 }] }] }],
    }, () => {});
    const hit = find(parent, (node) => node.attrs["data-from"] === "32");
    expect(hit?.children).toEqual(["c"]);
  });

  test("a refresh that finishes before the timer schedules one replacement", async () => {
    let resolveFirst: (rows: unknown) => void = () => {};
    let resolveSecond: (rows: unknown) => void = () => {};
    io.searchEmbedded.mockImplementation(() => new Promise((resolve) => {
      if (!io.searchEmbedded.mock.calls[1]) resolveFirst = resolve;
      else resolveSecond = resolve;
    }));
    const seen: string[] = [];
    const stop = watchQuery("alpha", (view) => seen.push(view.rows[0]?.path ?? view.message ?? ""));
    try {
      await vi.advanceTimersByTimeAsync(70);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(1);
      refreshEmbeddedQueries();
      resolveFirst([{ path: "Stale.md", lines: [] }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([]);
      await vi.advanceTimersByTimeAsync(400);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(2);
      resolveSecond([{ path: "Fresh.md", lines: [] }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(seen).toEqual(["Fresh.md"]);
      await vi.advanceTimersByTimeAsync(400);
      expect(io.searchEmbedded).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });

  test("a reloaded page starts a new embedded session at request 1", async () => {
    io.searchEmbedded.mockResolvedValue([]);
    const stop = watchQuery("alpha", () => {});
    try {
      await vi.advanceTimersByTimeAsync(70);
      const firstSession = io.searchEmbedded.mock.calls.at(-1)?.[2];
      expect(io.searchEmbedded.mock.calls.at(-1)?.[1]).toBeGreaterThan(0);
      stop();
      resetEmbeddedQuerySession();
      const again = watchQuery("reload", () => {});
      await vi.advanceTimersByTimeAsync(70);
      expect(io.searchEmbedded.mock.calls.at(-1)?.[0]).toBe("reload");
      expect(io.searchEmbedded.mock.calls.at(-1)?.[1]).toBe(1);
      expect(io.searchEmbedded.mock.calls.at(-1)?.[2]).not.toBe(firstSession);
      again();
    } finally {
      stop();
    }
  });

  test("says when a regular expression cannot run", async () => {
    io.searchEmbedded.mockResolvedValue([]);
    const none: string[] = [];
    const stop = watchQuery("/(?=a)/", (view) => none.push(view.message ?? ""));
    try {
      await vi.advanceTimersByTimeAsync(70);
      expect(none).toEqual(["This regular expression uses syntax Grove cannot run."]);
    } finally {
      stop();
    }
    const parent = createElement("div");
    fillEmbeddedQuery(parent as unknown as HTMLElement, "/(?=a)/ OR kept", {
      message: "This regular expression uses syntax Grove cannot run.",
      rows: [{ path: "A.md", lines: [{ line: 1, text: "kept", spans: [{ from: 0, to: 4 }] }] }],
    }, () => {});
    expect(find(parent, (node) => node.className === "embedded-query-empty")?.children).toEqual([
      "This regular expression uses syntax Grove cannot run.",
    ]);
    expect(find(parent, (node) => node.attrs["data-path"] === "A.md")).toBeTruthy();
  });
});
