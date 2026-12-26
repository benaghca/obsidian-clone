// S1208 SJ: Export to PDF offers "<note name>.pdf". In the desktop app the print goes through the
// `print_pdf` command (WebKitGTK's dialog on "Print to File", src-tauri/src/pdf_export.rs);
// `window.print()` named the file output.pdf in the process's current folder.
import { afterEach, expect, test, vi } from "vitest";

const { invoke, print, classes } = vi.hoisted(() => {
  const classes = new Set<string>();
  const body = { classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } };
  const print = vi.fn();
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: {}, print }, document: { body, title: "Meeting notes - Vault - Grove" } });
  return { invoke: vi.fn(), print, classes };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const { api } = await import("./api");

afterEach(() => {
  invoke.mockReset();
  print.mockReset();
});

test("the desktop app prints through print_pdf with the note's name, not window.print()", async () => {
  invoke.mockImplementation(async () => {
    expect(classes.has("print-webkitgtk")).toBe(true);
    return true;
  });
  await api.printPdf("Meeting notes");
  expect(invoke).toHaveBeenCalledWith("print_pdf", { name: "Meeting notes" });
  expect(print).not.toHaveBeenCalled();
  expect(classes.has("print-webkitgtk")).toBe(false);
});

test("where print_pdf is not available (Windows), window.print() runs with the note's name as the title", async () => {
  invoke.mockResolvedValue(false);
  let title = "";
  print.mockImplementation(() => {
    expect(classes.has("print-webkitgtk")).toBe(false);
    title = document.title;
  });
  await api.printPdf("Meeting notes");
  expect(print).toHaveBeenCalledOnce();
  expect(title).toBe("Meeting notes");
  expect(document.title).toBe("Meeting notes - Vault - Grove");
});

test("a failed print_pdf rejects and does not print again", async () => {
  invoke.mockRejectedValue("Error printing");
  await expect(api.printPdf("Meeting notes")).rejects.toBe("Error printing");
  expect(print).not.toHaveBeenCalled();
  expect(classes.has("print-webkitgtk")).toBe(false);
});
