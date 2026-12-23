// Every Tauri window call the app makes is allowed by its capability file. A call
// without its permission fails quietly at run time: the window title never
// followed the note because core:window:allow-set-title was missing (S1208 SK).
import { describe, expect, it } from "vitest";
import capability from "../src-tauri/capabilities/default.json";

const allowed = new Set((capability.permissions as (string | { identifier: string })[]).map((p) => (typeof p === "string" ? p : p.identifier)));
const sources = import.meta.glob<string>(["./**/*.ts", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true });

/** Window calls with names nothing else in the app uses, and the permission each needs. */
const CALLS: [RegExp, string][] = [
  [/\.setTitle\(/, "core:window:allow-set-title"],
  [/\.minimize\(/, "core:window:allow-minimize"],
  [/\.toggleMaximize\(/, "core:window:allow-toggle-maximize"],
  [/\.setFullscreen\(/, "core:window:allow-set-fullscreen"],
  [/data-tauri-drag-region/, "core:window:allow-start-dragging"],
];

describe("window permissions", () => {
  const text = Object.values(sources).join("\n");

  it("the app sets its window title, and may", () => {
    expect(text).toMatch(/win\.setTitle\(/);
    expect(allowed.has("core:window:allow-set-title")).toBe(true);
  });

  it.each(CALLS)("a call matching %s has %s", (call, permission) => {
    if (call.test(text)) expect(allowed.has(permission), permission).toBe(true);
  });
});
