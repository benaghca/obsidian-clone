import { EditorView } from "@codemirror/view";
import { afterEach, expect, test, vi } from "vitest";
import { dropInNote, dropOutside, dropReady, takeDrops } from "./outsideFiles";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test.each(["page", "page first", "window first"])("mixed URL and PDF drop, %s", (order) => {
  const target = Object.assign(new EventTarget(), { closest: () => null, parentElement: null }) as unknown as HTMLElement;
  vi.stubGlobal("document", { elementFromPoint: () => target });
  const files = vi.fn(), links = vi.fn();
  const stop = takeDrops(target, { ready: () => true, files, links });
  const url = "http://127.0.0.1/report";
  const page = () => target.dispatchEvent(Object.assign(new Event("drop", { cancelable: true }), {
    clientX: 12, clientY: 34, dataTransfer: {
      files: [{ name: "report.pdf" }],
      getData: (type: string) => type === "text/uri-list" ? "file:///tmp/report.pdf\r\n" + url : "",
    },
  }));
  const native = () => {
    dropOutside({ grant: 1, paths: ["/tmp/report.pdf", url] }, 12, 34);
    dropReady(1);
  };
  if (order === "window first") native();
  page();
  if (order === "page first") native();
  stop();
  expect(links).toHaveBeenCalledExactlyOnceWith([url], 12, 34);
  expect(files).toHaveBeenCalledTimes(1);
});

test.each(["page", "page first", "window first"])("a mixed note drop inserts and saves once, %s", (order) => {
  const saveAttachments = vi.fn(), dispatch = vi.fn();
  const view = {
    state: { facet: () => ({ saveAttachments }) },
    posAtCoords: () => 1, focus: vi.fn(), dispatch,
  } as unknown as EditorView;
  vi.spyOn(EditorView, "findFromDOM").mockReturnValue(view);
  vi.stubGlobal("document", { elementFromPoint: () => ({ closest: () => ({ parentElement: null }) }) });
  const url = "http://127.0.0.1/report";
  const data = {
    files: [{ name: "report.pdf" }],
    getData: (type: string) => type === "text/uri-list" ? "file:///tmp/report.pdf\r\n" + url : "",
  } as unknown as DataTransfer;
  const native = () => {
    dropOutside({ grant: 2, paths: ["/tmp/report.pdf", url] }, 12, 34);
    dropReady(2);
  };
  if (order === "window first") native();
  expect(dropInNote(view, data, 12, 34)).toBe(true);
  if (order === "page first") native();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ changes: { from: 1, insert: url } }));
  expect(saveAttachments).toHaveBeenCalledExactlyOnceWith(view, expect.anything(), 1 + url.length, true);
});

test.each(["page first", "window first"])("a plain URL on the page pairs with the native file, %s", (order) => {
  const saveAttachments = vi.fn(), dispatch = vi.fn();
  const view = {
    state: { facet: () => ({ saveAttachments }) },
    posAtCoords: () => 4, focus: vi.fn(), dispatch,
  } as unknown as EditorView;
  vi.spyOn(EditorView, "findFromDOM").mockReturnValue(view);
  vi.stubGlobal("document", { elementFromPoint: () => ({ closest: () => ({ parentElement: null }) }) });
  const url = "http://127.0.0.1/report";
  const data = {
    files: [],
    getData: (type: string) => type === "text/plain" ? url : "",
  } as unknown as DataTransfer;
  const native = () => {
    dropOutside({ grant: order === "page first" ? 7 : 8, paths: ["/tmp/report.pdf", url] }, 12, 34);
    dropReady(order === "page first" ? 7 : 8);
  };
  if (order === "window first") native();
  expect(dropInNote(view, data, 12, 34)).toBe(true);
  if (order === "page first") native();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ changes: { from: 4, insert: url } }));
  expect(saveAttachments).toHaveBeenCalledExactlyOnceWith(view, expect.anything(), 4 + url.length, true);
});

test("ordinary dropped text is left to the editor", () => {
  const dispatch = vi.fn();
  const view = { state: { facet: () => ({}) }, posAtCoords: () => 0, focus: vi.fn(), dispatch } as unknown as EditorView;
  const data = { files: [], getData: (type: string) => type === "text/plain" ? "a line from a page" : "" } as unknown as DataTransfer;
  expect(dropInNote(view, data, 1, 2)).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
});

test("a dragover between two drops at the same point keeps both", () => {
  const target = Object.assign(new EventTarget(), { closest: () => null, parentElement: null }) as unknown as HTMLElement;
  vi.stubGlobal("document", { elementFromPoint: () => target });
  const files = vi.fn();
  const stop = takeDrops(target, { ready: () => true, files });
  const page = () => target.dispatchEvent(Object.assign(new Event("drop"), {
    clientX: 12, clientY: 34, dataTransfer: { files: [{ name: "report.pdf" }], getData: () => "" },
  }));
  page();
  target.dispatchEvent(new Event("dragover"));
  dropOutside({ grant: 9, paths: ["/tmp/report.pdf"] }, 12, 34);
  dropReady(9);
  stop();
  expect(files).toHaveBeenNthCalledWith(1, [{ name: "report.pdf" }], 12, 34);
  expect(files).toHaveBeenNthCalledWith(2, expect.anything(), 12, 34);
});

test("distinct board drops can share a basename", () => {
  const target = Object.assign(new EventTarget(), { closest: () => null, parentElement: null }) as unknown as HTMLElement;
  vi.stubGlobal("document", { elementFromPoint: () => target });
  const files = vi.fn();
  const stop = takeDrops(target, { ready: () => true, files });
  target.dispatchEvent(Object.assign(new Event("drop"), {
    clientX: 12, clientY: 34, dataTransfer: { files: [{ name: "report.pdf" }], getData: () => "" },
  }));
  dropOutside({ grant: 3, paths: ["/elsewhere/report.pdf"] }, 100, 150);
  dropReady(3);
  stop();
  expect(files).toHaveBeenCalledTimes(2);
});
