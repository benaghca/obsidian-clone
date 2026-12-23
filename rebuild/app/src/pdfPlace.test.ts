import { expect, test } from "vitest";
import { showPdf } from "./pdfFrame";
import { pdfAt, pdfPlace } from "./pdfPlace";

test("a PDF link's page and an embed's height, as Obsidian writes them (S1208 TG)", () => {
  expect(pdfPlace("Manual.pdf#page=5")).toEqual({ page: 5, height: undefined });
  expect(pdfPlace("Files/A b.pdf#page=2&height=300")).toEqual({ page: 2, height: 300 });
  expect(pdfPlace("A.pdf#height=300&page=12")).toEqual({ page: 12, height: 300 });
  expect(pdfPlace("A.pdf#page=4&selection=1,2,3,4")).toMatchObject({ page: 4 });
  for (const none of ["A.pdf", "page=3.pdf", "A.pdf#page=0", "A.pdf#page=", "A.pdf#mypage=3", "A.pdf#page=3x"]) expect(pdfPlace(none), none).toEqual({ page: undefined, height: undefined });
});

test("the frame goes to a page of the blob, and to a blob only", () => {
  const frame = { src: "" } as HTMLIFrameElement;
  showPdf(frame, pdfAt("blob:http://localhost/1", 7));
  expect(frame.src).toBe("blob:http://localhost/1#page=7");
  showPdf(frame, pdfAt("blob:http://localhost/1"));
  expect(frame.src).toBe("blob:http://localhost/1");
  expect(() => showPdf(frame, pdfAt("https://example.com/a.pdf", 2))).toThrow();
});
