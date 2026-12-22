import { expect, test } from "vitest";
import { type ScrollGeometry, scrollbarAt } from "./scrollbar";

// A 400x300 scroller at (100, 50) with 32px side padding and a tall document.
// With no horizontal overflow, the scroll width is the client width, as in the DOM.
const base = (over: Partial<ScrollGeometry> = {}): ScrollGeometry => ({
  scrollWidth: over.clientWidth ?? 400,
  box: { left: 100, top: 50, right: 500, bottom: 350 },
  border: { left: 0, top: 0, right: 0, bottom: 0 },
  clientLeft: 0,
  clientWidth: 400,
  clientHeight: 300,
  offsetWidth: 400,
  offsetHeight: 300,
  scrollHeight: 3000,
  overflowX: "hidden",
  overflowY: "auto",
  ...over,
});
const mid = 200;

test("a reserved right scrollbar (the note pane's: a 12px gutter, no border)", () => {
  const g = base({ clientWidth: 388 });
  expect(scrollbarAt(g, 495, mid)).toBe(true);
  expect(scrollbarAt(g, 488, mid)).toBe(true);
  expect(scrollbarAt(g, 487, mid)).toBe(false); // right padding
  expect(scrollbarAt(g, 108, mid)).toBe(false); // left padding
  expect(scrollbarAt(base({ clientWidth: 388, overflowY: "scroll" }), 495, mid)).toBe(true);
});

test("borders are not scrollbar", () => {
  // 3px borders all round, a 12px right gutter inside them.
  const g = base({ border: { left: 3, top: 3, right: 3, bottom: 3 }, clientLeft: 3, clientWidth: 382, clientHeight: 294 });
  expect(scrollbarAt(g, 498, mid)).toBe(false); // right border
  expect(scrollbarAt(g, 496, mid)).toBe(true); // gutter: 485..497
  expect(scrollbarAt(g, 485, mid)).toBe(true);
  expect(scrollbarAt(g, 484, mid)).toBe(false);
  expect(scrollbarAt(g, 101, mid)).toBe(false); // left border
  expect(scrollbarAt(g, 300, 348)).toBe(false); // bottom border
});

test("a reserved left scrollbar (right-to-left), with a border", () => {
  const g = base({ border: { left: 2, top: 0, right: 2, bottom: 0 }, clientLeft: 14, clientWidth: 384 });
  expect(scrollbarAt(g, 101, mid)).toBe(false); // left border
  expect(scrollbarAt(g, 102, mid)).toBe(true);
  expect(scrollbarAt(g, 113, mid)).toBe(true);
  expect(scrollbarAt(g, 114, mid)).toBe(false); // left padding
  expect(scrollbarAt(g, 495, mid)).toBe(false); // right padding, not a scrollbar
});

test("nothing reserved (an overlay scrollbar, or none): the edge is padding", () => {
  const g = base();
  expect(scrollbarAt(g, 499, mid)).toBe(false);
  expect(scrollbarAt(g, 492, mid)).toBe(false);
  expect(scrollbarAt(g, 100, mid)).toBe(false);
  expect(scrollbarAt(base({ scrollWidth: 900, overflowX: "auto" }), 300, 345)).toBe(false);
});

test("no scrollbar where the axis cannot scroll, or the user may not scroll it", () => {
  expect(scrollbarAt(base({ clientWidth: 388, scrollHeight: 300 }), 495, mid)).toBe(false); // empty stable gutter
  for (const overflowY of ["hidden", "clip", "visible"]) {
    // A stable gutter on a scroller the user cannot scroll, with a range a script could use.
    expect(scrollbarAt(base({ clientWidth: 388, overflowY }), 495, mid)).toBe(false);
  }
});

test("a reserved horizontal scrollbar at the bottom", () => {
  const g = base({ clientWidth: 388, clientHeight: 288, scrollWidth: 900, overflowX: "auto" });
  expect(scrollbarAt(g, 300, 345)).toBe(true);
  expect(scrollbarAt(g, 300, 338)).toBe(true);
  expect(scrollbarAt(g, 300, 337)).toBe(false);
  expect(scrollbarAt({ ...g, overflowX: "hidden" }, 300, 345)).toBe(false);
});

test("outside the element is never its scrollbar", () => {
  const g = base({ clientWidth: 388 });
  expect(scrollbarAt(g, 500, mid)).toBe(false);
  expect(scrollbarAt(g, 99, mid)).toBe(false);
});
