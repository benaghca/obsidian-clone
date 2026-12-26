import { afterEach, expect, test, vi } from "vitest";
import { dropOutside, dropReady, takeDrops } from "./outsideFiles";

afterEach(() => vi.unstubAllGlobals());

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
