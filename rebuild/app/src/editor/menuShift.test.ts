import { expect, test } from "vitest";
import { menuRoom, menuShift } from "./wikilinkComplete";

// The menu's left edge as the page would show it: CodeMirror's base position plus the shift, in the menu's own
// CSS pixels, drawn `scale` times larger (a Canvas card zoomed in).
const settle = (base: number, scale: number, anchor: number, windowWidth = 1280, width = 438, rounds = 6) => {
  let applied = 0;
  const seen: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const rectLeft = base + applied * scale;
    const next = Math.round(menuShift(rectLeft, width * scale, applied, scale, anchor, windowWidth) * 4) / 4;
    seen.push(next);
    applied = next;
  }
  return { applied, seen, left: base + applied * scale };
};

test("the shift settles on one value at any zoom, and puts the menu at the anchor", () => {
  for (const scale of [0.5, 1, 1.5, 2, 4]) {
    const { seen, left } = settle(300, scale, 520, 5000, 100);
    expect(new Set(seen).size, `scale ${scale} keeps changing: ${seen}`).toBe(1);
    expect(left).toBeCloseTo(520, 0);
  }
});

test("at 2x a nonzero correction does not alternate (the page would be redrawn for ever)", () => {
  const { seen } = settle(300, 2, 520, 5000, 100);
  expect(seen.every((x) => x === seen[0]) && seen[0] !== 0).toBe(true);
  // What the unscaled formula gave at 2x: the base read as rect.left - applied, so each round overshot.
  const old = (rectLeft: number, applied: number, anchor: number) => anchor - (rectLeft - applied);
  let applied = 0;
  const wrong: number[] = [];
  for (let i = 0; i < 4; i++) { applied = old(300 + applied * 2, applied, 520); wrong.push(applied); }
  expect(new Set(wrong).size).toBeGreaterThan(1);
});

test("a scaled menu wider than the window starts at its left edge and settles there", () => {
  const { seen, left } = settle(400, 2, 300, 1280, 800);
  expect(new Set(seen).size).toBe(1);
  expect(left).toBe(0);
});

test("a menu that would run off the window ends at its right edge", () => {
  const { left } = settle(900, 1, 1200, 1280, 438);
  expect(left).toBeCloseTo(1280 - 438 - 2, 0);
  expect(settle(10, 2, -50, 1280, 100).left).toBe(0);
});

test("the menu's room is the pane's own width, with no floor above it (a 150px pane, a zoomed card)", () => {
  expect(menuRoom(600, 1)).toBe(592);
  expect(menuRoom(150, 1)).toBe(142);
  expect(menuRoom(300, 2)).toBe(142);
  expect(menuRoom(300, 4)).toBe(67);
  expect(menuRoom(5, 1)).toBe(1);
});
