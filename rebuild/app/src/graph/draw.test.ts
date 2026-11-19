import { expect, test } from "vitest";
import { clipSegment, type ClipSeg } from "./draw";

const box = (x1: number, y1: number, x2: number, y2: number) => {
  const out: ClipSeg = { x1: 0, y1: 0, x2: 0, y2: 0 };
  const hit = clipSegment(x1, y1, x2, y2, 0, 0, 100, 100, out);
  return hit ? [out.x1, out.y1, out.x2, out.y2] : null;
};

test("a segment inside the box is unchanged", () => {
  expect(box(10, 20, 30, 40)).toEqual([10, 20, 30, 40]);
});

test("a segment that misses the box is dropped", () => {
  expect(box(-20, -10, -5, 40)).toBeNull();
  expect(box(-10, 120, 110, 130)).toBeNull();
});

test("a segment that crosses the box keeps only the visible part", () => {
  expect(box(-50, 40, 150, 40)).toEqual([0, 40, 100, 40]);
  expect(box(25, -50, 25, 150)).toEqual([25, 0, 25, 100]);
  const diag = box(-50, -50, 150, 150)!;
  expect(diag[0]).toBeCloseTo(0);
  expect(diag[1]).toBeCloseTo(0);
  expect(diag[2]).toBeCloseTo(100);
  expect(diag[3]).toBeCloseTo(100);
});
