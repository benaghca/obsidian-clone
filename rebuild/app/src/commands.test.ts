import { expect, test } from "vitest";
import { CommandRegistry, fromStored, hotkeyFromEvent, hotkeyLabel, toStored } from "./commands";

const key = (init: Partial<KeyboardEvent>) =>
  ({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, code: "", preventDefault() {}, stopPropagation() {}, ...init }) as KeyboardEvent;

test("hotkeys print the way Obsidian prints them", () => {
  expect(hotkeyLabel({ mod: true, key: "p" })).toBe("Ctrl + P");
  expect(hotkeyLabel({ mod: true, alt: true, key: "arrowleft" })).toBe("Ctrl + Alt + ←");
  expect(hotkeyLabel({ key: "f2" })).toBe("F2");
});

test("a chord runs its command once, only while available; plain keys are ignored", () => {
  const reg = new CommandRegistry();
  let ran = 0;
  let available = true;
  reg.register({ id: "x", name: "X", hotkeys: [{ mod: true, key: "b" }], when: () => available, run: () => ran++ });
  expect(reg.handleKeydown(key({ key: "b" }))).toBe(false);
  expect(reg.handleKeydown(key({ key: "b", code: "KeyB", ctrlKey: true }))).toBe(true);
  available = false;
  expect(reg.handleKeydown(key({ key: "b", code: "KeyB", ctrlKey: true }))).toBe(false);
  expect(ran).toBe(1);
  expect(reg.menuItem("x").disabled).toBe(true);
  expect(reg.menuItem("x").hotkey).toBe("Ctrl + B");
});

test("bracket hotkeys match the physical key when Alt changes the character", () => {
  const reg = new CommandRegistry();
  let ran = 0;
  reg.register({ id: "l", name: "L", hotkeys: [{ mod: true, alt: true, key: "[" }], run: () => ran++ });
  expect(reg.handleKeydown(key({ key: "“", code: "BracketLeft", ctrlKey: true, altKey: true }))).toBe(true);
  expect(ran).toBe(1);
});

test("a layout's own letter wins over the physical key (AZERTY Ctrl+Z is not Ctrl+W)", () => {
  const reg = new CommandRegistry();
  let closed = 0, palette = 0;
  reg.register({ id: "close", name: "Close", hotkeys: [{ mod: true, key: "w" }], run: () => closed++ });
  reg.register({ id: "pal", name: "Palette", hotkeys: [{ mod: true, key: "p" }], run: () => palette++ });
  // AZERTY: the Z key sits where a US keyboard has W. Ctrl+Z is left for the editor's undo.
  expect(reg.handleKeydown(key({ key: "z", code: "KeyW", ctrlKey: true }))).toBe(false);
  expect(closed).toBe(0);
  // A non-Latin layout still reaches the command through the physical key (Russian: "з" on KeyP).
  expect(reg.handleKeydown(key({ key: "з", code: "KeyP", ctrlKey: true }))).toBe(true);
  expect(palette).toBe(1);
});

test("a hotkey recorded from a press runs when the same press comes again, on any layout", () => {
  // S1208 RA review: on AZERTY, Ctrl+Shift+Z (key "Z" on the US W key) was recorded as
  // Ctrl+Shift+W, but the dispatcher looked up Ctrl+Shift+Z.
  const presses: { label: string; e: Partial<KeyboardEvent> }[] = [
    { label: "AZERTY Ctrl+Shift+Z", e: { key: "Z", code: "KeyW", ctrlKey: true, shiftKey: true } },
    { label: "AZERTY Ctrl+Z", e: { key: "z", code: "KeyW", ctrlKey: true } },
    { label: "AZERTY Ctrl+Q", e: { key: "q", code: "KeyA", ctrlKey: true } },
    { label: "US Ctrl+Shift+/", e: { key: "?", code: "Slash", ctrlKey: true, shiftKey: true } },
    { label: "Russian Ctrl+з", e: { key: "з", code: "KeyP", ctrlKey: true } },
    { label: "Russian Ctrl+Shift+З", e: { key: "З", code: "KeyP", ctrlKey: true, shiftKey: true } },
    { label: "German Ctrl+ü", e: { key: "ü", code: "BracketLeft", ctrlKey: true } },
    { label: "macOS Alt+P (π)", e: { key: "π", code: "KeyP", altKey: true } },
    { label: "Ctrl+Shift+1 (!)", e: { key: "!", code: "Digit1", ctrlKey: true, shiftKey: true } },
  ];
  for (const { label, e } of presses) {
    const hk = hotkeyFromEvent({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...e } as KeyboardEvent)!;
    const reg = new CommandRegistry();
    let ran = 0;
    reg.register({ id: "recorded", name: "Recorded", hotkeys: [hk], run: () => ran++ });
    expect(reg.handleKeydown(key(e)), `${label} (recorded as ${JSON.stringify(hk)})`).toBe(true);
    expect(ran, label).toBe(1);
  }
  // Recording on AZERTY never names the US key at that place.
  expect(hotkeyFromEvent({ key: "Z", code: "KeyW", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false } as KeyboardEvent))
    .toEqual({ key: "z", mod: true, shift: true });
  const reg = new CommandRegistry();
  let closedAll = 0;
  reg.register({ id: "close-all", name: "Close all", hotkeys: [{ mod: true, shift: true, key: "w" }], run: () => closedAll++ });
  expect(reg.handleKeydown(key({ key: "Z", code: "KeyW", ctrlKey: true, shiftKey: true }))).toBe(false);
  expect(closedAll).toBe(0);
});

test("with both Ctrl+Shift+? and Ctrl+Shift+/ bound, the press that types ? runs the ? binding, as on main", () => {
  // S1208 RA review r2: the shared naming put the physical "/" ahead of the typed "?".
  const reg = new CommandRegistry();
  const ran: string[] = [];
  reg.register(
    { id: "slash", name: "Slash", hotkeys: [{ mod: true, shift: true, key: "/" }], run: () => ran.push("slash") },
    { id: "question", name: "Question", hotkeys: [{ mod: true, shift: true, key: "?" }], run: () => ran.push("question") },
  );
  expect(reg.handleKeydown(key({ key: "?", code: "Slash", ctrlKey: true, shiftKey: true }))).toBe(true);
  expect(ran).toEqual(["question"]);
  // With only the physical binding, the same press still runs it.
  const only = new CommandRegistry();
  let slash = 0;
  only.register({ id: "slash", name: "Slash", hotkeys: [{ mod: true, shift: true, key: "/" }], run: () => slash++ });
  expect(only.handleKeydown(key({ key: "?", code: "Slash", ctrlKey: true, shiftKey: true }))).toBe(true);
  expect(slash).toBe(1);
});

test("hotkeys wait while a modal or menu has the keyboard, and ids are unique", () => {
  const reg = new CommandRegistry();
  reg.register({ id: "p", name: "P", hotkeys: [{ mod: true, key: "p" }], run: () => {} });
  reg.suspended = () => true;
  expect(reg.handleKeydown(key({ key: "p", ctrlKey: true }))).toBe(false);
  expect(() => reg.register({ id: "p", name: "again", run: () => {} })).toThrow();
});

test("custom hotkeys replace the defaults everywhere, and can be removed or reset", () => {
  const reg = new CommandRegistry();
  let a = 0;
  let b = 0;
  reg.register(
    { id: "a", name: "A", hotkeys: [{ mod: true, key: "p" }], run: () => a++ },
    { id: "b", name: "B", run: () => b++ },
  );
  let changed = 0;
  reg.onChange(() => changed++);
  reg.setCustomHotkeys({ b: [{ mod: true, key: "p" }], a: [] });
  expect(changed).toBe(1);
  expect(reg.hotkeysOf("a")).toEqual([]);
  expect(reg.hotkey("b")).toBe("Ctrl + P");
  expect(reg.handleKeydown(key({ key: "p", code: "KeyP", ctrlKey: true }))).toBe(true);
  expect([a, b]).toEqual([0, 1]);
  expect(reg.isCustomized("a")).toBe(true);
  // Both on the same keys: each sees the other as a conflict.
  reg.setCustomHotkeys({ b: [{ mod: true, key: "p" }] });
  expect(reg.conflicts({ mod: true, key: "p" }, "a").map((c) => c.id)).toEqual(["b"]);
  expect(reg.conflicts({ mod: true, key: "p" }, "b").map((c) => c.id)).toEqual(["a"]);
  reg.setCustomHotkeys({});
  expect(reg.hotkey("a")).toBe("Ctrl + P");
  expect(reg.hotkey("b")).toBeUndefined();
});

test("a core plugin that is off takes its commands away: not listed, not run, hotkeys free", () => {
  const reg = new CommandRegistry();
  let on = true;
  let ran = 0;
  reg.pluginEnabled = () => on;
  reg.register({ id: "daily", name: "Daily", plugin: "daily-notes", hotkeys: [{ mod: true, key: "d" }], run: () => ran++ }, { id: "core", name: "Core", run: () => {} });
  on = false;
  expect(reg.all().map((c) => c.id)).toEqual(["core"]);
  expect(reg.handleKeydown(key({ key: "d", code: "KeyD", ctrlKey: true }))).toBe(false);
  expect(reg.run("daily")).toBe(false);
  expect(reg.conflicts({ mod: true, key: "d" })).toEqual([]);
  on = true;
  expect(reg.handleKeydown(key({ key: "d", code: "KeyD", ctrlKey: true }))).toBe(true);
  expect(ran).toBe(1);
});

test("a key press becomes a hotkey (modifiers alone don't), and hotkeys.json's format round-trips", () => {
  const ev = (init: Partial<KeyboardEvent>) => ({ key: "", code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });
  expect(hotkeyFromEvent(ev({ key: "Control", ctrlKey: true }))).toBeNull();
  expect(hotkeyFromEvent(ev({ key: "P", code: "KeyP", ctrlKey: true, shiftKey: true }))).toEqual({ key: "p", mod: true, shift: true });
  expect(hotkeyFromEvent(ev({ key: "“", code: "BracketLeft", altKey: true, metaKey: true }))).toEqual({ key: "[", mod: true, alt: true });
  expect(toStored({ mod: true, shift: true, key: "p" })).toEqual({ modifiers: ["Mod", "Shift"], key: "P" });
  expect(toStored({ mod: true, alt: true, key: "arrowleft" })).toEqual({ modifiers: ["Mod", "Alt"], key: "ArrowLeft" });
  expect(toStored({ key: "f2" })).toEqual({ modifiers: [], key: "F2" });
  for (const hk of [{ mod: true, key: "," }, { alt: true, key: "enter" }, { mod: true, shift: true, key: "pagedown" }, { key: "f12" }]) {
    expect(fromStored(toStored(hk))).toEqual(hk);
  }
  expect(fromStored({ modifiers: ["Ctrl"], key: ";" })).toEqual({ mod: true, key: ";" });
});

test("lazy availability checks can retain the palette's original focus", () => {
  const reg = new CommandRegistry();
  const editor = {} as Element;
  reg.register({ id: "edit", name: "Edit", when: focus => focus === editor, run() {} });
  expect(reg.isAvailable(reg.get("edit"), editor)).toBe(true);
  expect(reg.isAvailable(reg.get("edit"), null)).toBe(false);
});

test("while the app starts, the last command asked for waits, and runs once when it is up (S1208 TE)", () => {
  const reg = new CommandRegistry();
  const ran: string[] = [];
  let up = false, prevented = 0;
  reg.register(
    { id: "new", name: "New", hotkeys: [{ mod: true, key: "n" }], run: () => ran.push("new") },
    { id: "close", name: "Close", hotkeys: [{ mod: true, key: "w" }], when: () => up, run: () => ran.push("close") },
  );
  reg.hold();
  const press = (k: string) => reg.handleKeydown(key({ key: k, code: `Key${k.toUpperCase()}`, ctrlKey: true, preventDefault: () => void prevented++ }));
  expect(press("n")).toBe(true);
  expect(press("n")).toBe(true);
  expect(press("x")).toBe(false); // not a command: the field it was pressed in has it
  expect([ran, prevented]).toEqual([[], 2]);
  reg.start();
  expect(ran).toEqual(["new"]);
  reg.hold();
  expect(reg.run("new")).toBe(true); // a button
  expect(press("w")).toBe(true); // nothing to close yet, but there will be
  up = true;
  reg.start();
  expect(ran).toEqual(["new", "close"]);
  expect(press("n")).toBe(true);
  expect(ran).toEqual(["new", "close", "new"]);
  // A menu item that is no command waits the same way, and only the last thing asked for runs.
  reg.whenUp(() => ran.push("now"));
  reg.hold();
  press("n");
  reg.whenUp(() => ran.push("menu"));
  expect(ran.slice(3)).toEqual(["now"]);
  reg.start();
  expect(ran.slice(3)).toEqual(["now", "menu"]);
});
