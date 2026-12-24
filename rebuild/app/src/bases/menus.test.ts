import { expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as unknown as { window: unknown }).window = globalThis; });

import { baseMenus, type BaseFile } from "./menus";
import { baseModel } from "./model";

// S1208 TD review r10: every change to a base goes through this one save.
it("a change whose text could not be read again is refused before it is written", async () => {
  let text = "views:\n- type: table\n  name: Keep\n";
  const write = vi.fn(async (next: string) => { text = next; }), error = vi.fn(), done = vi.fn(), changed = vi.fn(async () => {});
  const file: BaseFile = { read: async () => text, write };
  const { save } = baseMenus({} as never, file, () => baseModel(text), () => new Map(), error, changed, () => ({}) as never, () => {}, () => "text", { groups: () => [], hiddenRows: () => 0 }, () => {}).groupHost;
  const twice = "views:\n- type: table\n  type: cards\n";
  for (const [bad, reason] of [["views:\n- {}\n  type: cards\n", "Unexpected indentation at line 3"], [twice, "Invalid or duplicate key at line 3"],
    ["filters: a\n---\nviews: []\n", "A second YAML document starts at line 2"], ["---\nformulas: {}\n...\nviews: []\n", "Text after the end of the YAML document at line 4"]]) {
    await save(() => bad, done);
    expect(String(error.mock.lastCall![0])).toBe(`Error: This change can't be saved in this base: ${reason}`);
  }
  expect(write).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  // The next change is saved.
  await save((source) => source.replace("Keep", "New"), done);
  expect(text).toBe("views:\n- type: table\n  name: New\n");
  expect(done).toHaveBeenCalledOnce();
  expect(error).toHaveBeenCalledTimes(4);
});
