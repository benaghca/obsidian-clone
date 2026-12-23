// How modifier keys are written in hints, per platform (Obsidian writes
// "ctrl ↵" on Linux and Windows, "⌘ ↵" on macOS).

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const modKey = isMac ? "⌘" : "ctrl";
export const altKey = isMac ? "⌥" : "alt";

/**
 * WebKitGTK (the Linux app) names Shift+Tab "Unidentified": the US layout sends it as the
 * ISO_Left_Tab keysym, which it has no name for. Grove's own handlers (hotkeys such as
 * Ctrl+Shift+Tab, the focus traps of dialogs and prompts, menus, table cells) compare `key` with
 * "Tab", so the press is named by its physical key once, before any of them reads it (S1208 SZ).
 * CodeMirror's keymaps already fall back to the key code.
 */
export function nameShiftTab(proto: object | undefined = globalThis.KeyboardEvent?.prototype) {
  const own = proto && Object.getOwnPropertyDescriptor(proto, "key");
  if (!proto || !own?.get) return;
  const read = own.get;
  Object.defineProperty(proto, "key", {
    ...own,
    get(this: KeyboardEvent) {
      const key = read.call(this) as string;
      return key === "Unidentified" && this.code === "Tab" ? "Tab" : key;
    },
  });
}
nameShiftTab();
