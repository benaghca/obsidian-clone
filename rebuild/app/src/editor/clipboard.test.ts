import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { notice } from "../shell/notice";
import { copyOrCut } from "./clipboard";

vi.mock("../shell/notice", () => ({ notice: vi.fn() }));

let settle: { ok(): void; fail(): void }[] = [];
beforeEach(() => {
  settle = [];
  vi.mocked(notice).mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("navigator", { clipboard: { writeText: () => new Promise<void>((ok, fail) => settle.push({ ok, fail: () => fail(new Error("refused")) })) } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("a cut takes nothing away before the clipboard has it (S1208 TB review r1)", async () => {
  const remove = vi.fn();
  const done = copyOrCut("text", { same: () => true, remove });
  await Promise.resolve();
  expect(remove).not.toHaveBeenCalled();
  settle[0].ok();
  expect(await done).toBe(true);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(notice).not.toHaveBeenCalled();
});

test("a refused clipboard cuts and copies nothing, and says so", async () => {
  const remove = vi.fn();
  const cut = copyOrCut("text", { same: () => true, remove });
  settle[0].fail();
  expect(await cut).toBe(false);
  const copy = copyOrCut("text");
  settle[1].fail();
  expect(await copy).toBe(false);
  expect(remove).not.toHaveBeenCalled();
  expect(vi.mocked(notice).mock.calls.map(([lines]) => lines[0])).toEqual([expect.stringMatching(/^Nothing was cut/), expect.stringMatching(/^Nothing was copied/)]);
  // No clipboard at all in this page.
  vi.stubGlobal("navigator", {});
  expect(await copyOrCut("text", { same: () => true, remove })).toBe(false);
  expect(remove).not.toHaveBeenCalled();
});

test("a cut whose selection or document changed while it waited is a copy, and says so", async () => {
  const remove = vi.fn();
  let same = true;
  const done = copyOrCut("text", { same: () => same, remove });
  same = false;
  settle[0].ok();
  expect(await done).toBe(true);
  expect(remove).not.toHaveBeenCalled();
  expect(notice).toHaveBeenCalledTimes(1);
});

test("of two cuts waiting (the key held down) only the later one removes", async () => {
  const first = vi.fn(), second = vi.fn();
  const a = copyOrCut("one", { same: () => true, remove: first }), b = copyOrCut("one", { same: () => true, remove: second });
  settle[0].ok(); settle[1].ok();
  await Promise.all([a, b]);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
  expect(notice).not.toHaveBeenCalled();
});
