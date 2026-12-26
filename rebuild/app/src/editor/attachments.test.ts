import { expect, test } from "vitest";
import { linkTargets, resolveLink } from "../links/internal";
import { attachmentDir, attachmentName, attachmentPaths, embedFor, pastedImageName, splitClipboardImage, uniquePath } from "./attachments";

const at = new Date(2026, 9, 23, 20, 15, 0);

test("attachments go where Obsidian's attachment folder setting says", () => {
  expect(attachmentDir("Notes/A.md", "/")).toBe("");
  expect(attachmentDir("Notes/A.md", "")).toBe("");
  expect(attachmentDir("Notes/A.md", "./")).toBe("Notes");
  expect(attachmentDir("A.md", "./")).toBe("");
  expect(attachmentDir("Notes/A.md", "./shots")).toBe("Notes/shots");
  expect(attachmentDir("A.md", "./shots")).toBe("shots");
  expect(attachmentDir("Notes/A.md", "Attachments")).toBe("Attachments");
  expect(attachmentDir("Notes/A.md", "/Attachments/")).toBe("Attachments");
  expect(attachmentDir("Notes/A.md", "../secret")).toBe("");
  expect(attachmentDir("Notes/A.md", "a/../../b")).toBe("");
});

test("clipboard images are stamped, named files keep their names, and clashes gain a number", () => {
  expect(pastedImageName(at, "png")).toBe("Pasted image 20261023201500.png");
  expect(attachmentName({ name: "image.png", type: "image/png" }, at)).toBe("Pasted image 20261023201500.png");
  expect(attachmentName({ name: "", type: "image/jpeg" }, at)).toBe("Pasted image 20261023201500.jpg");
  expect(attachmentName({ name: "diagram.png", type: "image/png" }, at)).toBe("diagram.png");
  expect(attachmentName({ name: "image.png", type: "image/png" }, at, false)).toBe("image.png");
  expect(attachmentPaths("Notes/A.md", "/", [{ name: "image.png", type: "image/png" }], [], at, false)).toEqual(["image.png"]);
  expect(attachmentName({ name: "C:\\Users\\a\\report.pdf", type: "application/pdf" }, at)).toBe("report.pdf");
  expect(uniquePath("", "Pasted image 20261023201500.png", ["Pasted image 20261023201500.png"])).toBe("Pasted image 20261023201500 1.png");
  expect(uniquePath("Attachments", "photo.png", ["attachments/photo.png"])).toBe("Attachments/photo 1.png");
  expect(attachmentPaths("Notes/A.md", "/", [
    { name: "image.png", type: "image/png" },
    { name: "image.png", type: "image/png" },
    { name: "diagram.png", type: "image/png" },
  ], ["diagram.png"], at)).toEqual([
    "Pasted image 20261023201500.png",
    "Pasted image 20261023201500 1.png",
    "diagram 1.png",
  ]);
});

test("an attachment is saved under a name its own embed finds (S1208 TE review r1)", () => {
  const save = (name: string) => attachmentName({ name, type: "" }, at, false);
  expect(["Plan #2.png", "a|b.png", "[draft] x.pdf", "x^2.png", "100%25.png", "###.png", "a.b#c"].map(save))
    .toEqual(["Plan 2.png", "a b.png", "draft x.pdf", "x 2.png", "100 25.png", "Attachment.png", "a.b c"]);
  expect(["50% off.png", "a  b.png", "C++ (1).png", "été.png"].map(save)).toEqual(["50% off.png", "a  b.png", "C++ (1).png", "été.png"]);
  const names = ["Plan #2.png", "Plan 2.png", "Plan |2.png", "Plan ]2.png", "a%20b.png", "a b.png"];
  const paths = attachmentPaths("Notes/A.md", "Files", names.map((name) => ({ name, type: "" })), [], at, false);
  expect(new Set(paths).size).toBe(names.length);
  const files = paths.map((path) => ({ name: path.split("/").pop()!, path, is_dir: false }));
  for (const wikilinks of [true, false]) for (const path of paths) {
    const embed = embedFor(path, "Notes/A.md", files, { format: "shortest", wikilinks });
    const target = (wikilinks ? /^!\[\[([^\]|#\n]*)\]\]$/ : /^!\[[^\]\n]*\]\(([^)\s]+)\)$/).exec(embed)?.[1];
    expect(target && resolveLink(target, "Notes/A.md", files), embed).toBe(path);
    expect(linkTargets(files, files)(target!, "Notes/A.md")).toBe(true);
  }
});

test("a clipboard image splits on the first line and keeps newlines in the bytes", () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
  const packed = new Uint8Array(new TextEncoder().encode("image/png\n").length + png.length);
  packed.set(new TextEncoder().encode("image/png\n"));
  packed.set(png, packed.length - png.length);
  const image = splitClipboardImage(packed);
  expect(image?.mime).toBe("image/png");
  expect([...(image?.bytes ?? [])]).toEqual([...png]);
  const jpeg = new Uint8Array(new TextEncoder().encode("image/jpeg\n").length + 1);
  jpeg.set(new TextEncoder().encode("image/jpeg\n"));
  jpeg[jpeg.length - 1] = 1;
  expect(splitClipboardImage(jpeg)?.mime).toBe("image/jpeg");
  expect(attachmentName({ name: "image.png", type: "image/jpeg" }, at)).toBe("Pasted image 20261023201500.jpg");
  expect(splitClipboardImage(new Uint8Array())).toBeNull();
  expect(splitClipboardImage(new TextEncoder().encode("image/png"))).toBeNull();
  expect(splitClipboardImage(new TextEncoder().encode("image/png\n"))).toBeNull();
  expect(splitClipboardImage(new TextEncoder().encode("text/plain\nnope"))).toBeNull();
});

test("the embed follows the link settings", () => {
  const files = [
    { name: "photo.png", path: "A/photo.png" },
    { name: "photo.png", path: "B/photo.png" },
    { name: "Note", path: "Note.md" },
  ];
  expect(embedFor("Pasted image 20261023201500.png", "Notes/A.md", files, { format: "shortest", wikilinks: true }))
    .toBe("![[Pasted image 20261023201500.png]]");
  expect(embedFor("B/photo.png", "Notes/A.md", files, { format: "shortest", wikilinks: true })).toBe("![[B/photo.png]]");
  expect(embedFor("A/photo.png", "Notes/A.md", files, { format: "shortest", wikilinks: false })).toBe("![photo.png](A/photo.png)");
});
