import { beforeEach, expect, test, vi } from "vitest";
import { api } from "./api";
import { fileSettings, moveFile, renameError, renameFile } from "./fileOps";
import { sealWrites, unsealWrites } from "./saveSeal";
import type { Workspace } from "./workspace";

vi.mock("./shell/notice", () => ({ notice: vi.fn() }));
vi.mock("./api", () => ({ api: { renamePath: vi.fn().mockResolvedValue(undefined), linkSources: vi.fn().mockResolvedValue([]) } }));
const flush = vi.fn().mockResolvedValue(undefined);
const moved = vi.fn();
const ws = {
  vault: {
    isFolder: (path: string) => path === "Folder", files: [{ path: "Note.md" }, { path: "Taken.md" }], notes: [],
    // The real one lists every file; these tests set the notes and read them back.
    fileRefs(this: { notes: unknown[] }) { return this.notes; },
  },
  editors: { flush, move: moved, hold() {}, release() {} }, followMove: vi.fn().mockResolvedValue(undefined),
} as unknown as Workspace;
beforeEach(() => vi.clearAllMocks());

test("invalid names reject without stripping characters or touching files", async () => {
  for (const name of ["", "   ", ".", "..", "a/b", "a\\b", "a:b", "a\nb", "a\0b"]) {
    await expect(renameFile(ws, "Note.md", name)).rejects.toThrow();
  }
  expect(flush).not.toHaveBeenCalled();
  expect(api.renamePath).not.toHaveBeenCalled();
});

test("case-insensitive clashes report the existing destination before saving", async () => {
  await expect(renameFile(ws, "Note.md", "taken")).rejects.toThrow("There's already a file with the same name");
  expect(flush).not.toHaveBeenCalled();
  expect(api.renamePath).not.toHaveBeenCalled();
});

test("valid unicode names and case-only renames keep their existing relocation behavior", async () => {
  await renameFile(ws, "Note.md", " Café ");
  expect(api.renamePath).toHaveBeenLastCalledWith("Note.md", "Café.md");
  await renameFile(ws, "Note.md", "note");
  expect(api.renamePath).toHaveBeenLastCalledWith("Note.md", "note.md");
  await renameFile(ws, "Boards/Map.CANVAS", "Plan");
  expect(api.renamePath).toHaveBeenLastCalledWith("Boards/Map.CANVAS", "Boards/Plan.CANVAS");
  await renameFile(ws, "Folder", "Renamed");
  expect(api.renamePath).toHaveBeenLastCalledWith("Folder", "Renamed");
});

test("another file keeps its own extension, typed or not (S1208 SV: a picture became x.png.md)", async () => {
  await renameFile(ws, "Attachments/diagram.png", "network.png");
  expect(api.renamePath).toHaveBeenLastCalledWith("Attachments/diagram.png", "Attachments/network.png");
  await renameFile(ws, "Attachments/diagram.png", "network");
  expect(api.renamePath).toHaveBeenLastCalledWith("Attachments/diagram.png", "Attachments/network.png");
  await renameFile(ws, "Notes/Projects.base", "Plans");
  expect(api.renamePath).toHaveBeenLastCalledWith("Notes/Projects.base", "Notes/Plans.base");
  await renameFile(ws, "LICENSE", "COPYING");
  expect(api.renamePath).toHaveBeenLastCalledWith("LICENSE", "COPYING");
  vi.mocked(api.renamePath).mockClear();
  await renameFile(ws, "Attachments/diagram.png", "diagram.png");
  expect(api.renamePath).not.toHaveBeenCalled();
});

test("a note, board, base or drawing takes the typed name whole; a dotted name stays (S1208 SV r1)", async () => {
  await renameFile(ws, "Notes/Projects.base", "Plans.base");
  expect(api.renamePath).toHaveBeenLastCalledWith("Notes/Projects.base", "Notes/Plans.base.base");
  await renameFile(ws, "Boards/Map.canvas", "Plan.canvas");
  expect(api.renamePath).toHaveBeenLastCalledWith("Boards/Map.canvas", "Boards/Plan.canvas.canvas");
  await renameFile(ws, "Sketches/Flow.excalidraw", "Plan.excalidraw");
  expect(api.renamePath).toHaveBeenLastCalledWith("Sketches/Flow.excalidraw", "Sketches/Plan.excalidraw.excalidraw");
  await renameFile(ws, "Sketches/Flow.excalidraw", "Plan");
  expect(api.renamePath).toHaveBeenLastCalledWith("Sketches/Flow.excalidraw", "Sketches/Plan.excalidraw");
  await renameFile(ws, "Note.md", "v1.2");
  expect(api.renamePath).toHaveBeenLastCalledWith("Note.md", "v1.2.md");
  await renameFile(ws, "Note.md", "Draft.md");
  expect(api.renamePath).toHaveBeenLastCalledWith("Note.md", "Draft.md.md");
  vi.mocked(api.renamePath).mockClear();
  await renameFile(ws, "Notes/v1.2.md", "v1.2");
  expect(api.renamePath).not.toHaveBeenCalled();
});

test("an attachment, base or board refuses a name its links would break on (S1208 SV r1: ![[pic [1].png|200]])", async () => {
  for (const name of ["pic [1].png", "pic [1]", "a]b", "a|b", "a#b", "a^b"]) {
    expect(renameError(ws, "Attachments/pic.png", name)).toBe("Links will not work with file names containing any of these characters: # ^ [ ] |");
    await expect(renameFile(ws, "Attachments/pic.png", name)).rejects.toThrow("Links will not work");
  }
  await expect(renameFile(ws, "Notes/Projects.base", "Plans [old]")).rejects.toThrow("Links will not work");
  await expect(renameFile(ws, "Boards/Map.canvas", "Map #2")).rejects.toThrow("Links will not work");
  expect(flush).not.toHaveBeenCalled();
  expect(api.renamePath).not.toHaveBeenCalled();
  // Notes and folders are as before.
  await renameFile(ws, "Note.md", "C# notes");
  expect(api.renamePath).toHaveBeenLastCalledWith("Note.md", "C# notes.md");
  await renameFile(ws, "Folder", "Old [2025]");
  expect(api.renamePath).toHaveBeenLastCalledWith("Folder", "Old [2025]");
  await renameFile(ws, "Attachments/pic.png", "pic (1) - final.png");
  expect(api.renamePath).toHaveBeenLastCalledWith("Attachments/pic.png", "Attachments/pic (1) - final.png");
});

test("an attachment refuses a name with a %XX escape its links would decode (S1208 SV r2: Site%20plan.png showed Site plan.png)", async () => {
  for (const [name, escape] of [["Site%20plan.png", "%20"], ["Site%20plan", "%20"], ["a%2Fb", "%2F"], ["caf%C3%A9.png", "%C3"]]) {
    expect(renameError(ws, "Attachments/pic.png", name)).toBe(`Links will not work with file names containing “${escape}”: links read it as an escaped character.`);
    await expect(renameFile(ws, "Attachments/pic.png", name)).rejects.toThrow("Links will not work");
  }
  await expect(renameFile(ws, "Sketches/Flow.excalidraw", "Flow%20v2")).rejects.toThrow("Links will not work");
  expect(flush).not.toHaveBeenCalled();
  expect(api.renamePath).not.toHaveBeenCalled();
  // A plain percent sign stays usable.
  // r3: and "%e9" alone, which is not UTF-8, so the lookup reads it as written.
  for (const name of ["50% off.png", "100%.png", "a%zz.png", "a%2.png", "x%e9y.png"]) {
    expect(renameError(ws, "Attachments/pic.png", name)).toBe("");
  }
  await renameFile(ws, "Attachments/pic.png", "50% off.png");
  expect(api.renamePath).toHaveBeenLastCalledWith("Attachments/pic.png", "Attachments/50% off.png");
});


const movingWorkspace = () => ({
  ...ws,
  vault: {
    ...ws.vault,
    files: ["A", "A/Child", "B", "B/A", "B/A 1", "B/Note.md", "B/Note 1.md", "B/Picture.png"].map((path) => ({ path })),
    isFolder: (path: string) => ["A", "A/Child", "B"].includes(path),
  },
}) as unknown as Workspace;

test("moves into a folder itself or a descendant and moves to the current parent are silent no-ops", async () => {
  const moving = movingWorkspace();
  for (const folder of ["A", "A/Child", "a/child", ""]) await moveFile(moving, "A", folder);
  await moveFile(moving, "A/Note.md", "A");
  expect(flush).not.toHaveBeenCalled();
  expect(api.renamePath).not.toHaveBeenCalled();
});

test("colliding moves number notes, folders and attachments before their extension", async () => {
  const moving = movingWorkspace();
  await moveFile(moving, "A/Note.md", "B");
  expect(api.renamePath).toHaveBeenLastCalledWith("A/Note.md", "B/Note 2.md");
  await moveFile(moving, "A", "B");
  expect(api.renamePath).toHaveBeenLastCalledWith("A", "B/A 2");
  await moveFile(moving, "A/Picture.png", "B");
  expect(api.renamePath).toHaveBeenLastCalledWith("A/Picture.png", "B/Picture 1.png");
});

test("a move uses the existing editor, tab and link-following path", async () => {
  const moving = movingWorkspace();
  const renamed = vi.spyOn(fileSettings, "renamed");
  await moveFile(moving, "A/Unique.md", "B");
  expect(api.renamePath).toHaveBeenCalledWith("A/Unique.md", "B/Unique.md");
  expect(moved).toHaveBeenCalledOnce();
  expect(moving.followMove).toHaveBeenCalledOnce();
  expect(renamed).toHaveBeenCalledWith("A/Unique.md", "B/Unique.md", moving.vault.notes, [], []);
  renamed.mockRestore();
});


test("case-only folder renames remain valid with the relocation guard", async () => {
  await renameFile(movingWorkspace(), "A", "a");
  expect(api.renamePath).toHaveBeenLastCalledWith("A", "a");
});


test("asks for every moved note's link sources before rename and passes that list after followMove", async () => {
  const moving = movingWorkspace();
  moving.vault.notes = Array.from({ length: 25 }, (_, i) => ({ path: `A/Note${i}.md`, name: `Note${i}` }));
  moving.vault.notes.push({ path: "Outside.md", name: "Outside" });
  // No moved note links to one that stays, so none is read for its own links (links/update.ts `moveReach`).
  moving.vault.links = { outgoing: { "Outside.md": ["A/Note1.md"], "A/Note1.md": ["A/Note2.md"] }, markdown: {} } as unknown as typeof moving.vault.links;
  Object.assign(moving, { editors: { ...moving.editors, doc: () => undefined } });
  const before = moving.vault.notes;
  let release!: (value: string[]) => void;
  const sources = ["Outside.md", "A/Note1.md"];
  vi.mocked(api.linkSources).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const renamed = vi.spyOn(fileSettings, "renamed");
  const movingNote = moveFile(moving, "A", "B");
  await vi.waitFor(() => expect(api.linkSources).toHaveBeenCalled());
  expect(api.linkSources).toHaveBeenCalledWith(before.slice(0, 25).map(n => n.path));
  expect(api.renamePath).not.toHaveBeenCalled();
  release(sources);
  await movingNote;
  expect(renamed).toHaveBeenCalledWith("A", "B/A 2", before, sources, []);
  expect(vi.mocked(api.linkSources).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.renamePath).mock.invocationCallOrder[0]);
  expect(vi.mocked(moving.followMove).mock.invocationCallOrder[0]).toBeLessThan(renamed.mock.invocationCallOrder[0]);
  renamed.mockRestore();
});

test("a failed link-source read aborts before any path is renamed", async () => {
  const moving = movingWorkspace();
  moving.vault.notes = [{ path: "A/Note.md", name: "Note" }];
  vi.mocked(api.linkSources).mockRejectedValueOnce(new Error("snapshot unavailable"));
  await expect(moveFile(moving, "A/Note.md", "B")).rejects.toThrow("snapshot unavailable");
  expect(api.renamePath).not.toHaveBeenCalled();
  expect(moved).not.toHaveBeenCalled();
});

test("a drawing keeps its extension on rename, and its embeds are looked up before the rename", async () => {
  const drawing = movingWorkspace();
  const refs = [{ path: "B/Sketch.excalidraw", name: "Sketch.excalidraw" }, { path: "B/Note.md", name: "Note" }];
  drawing.vault.fileRefs = () => refs;
  drawing.linkStyle = () => ({ format: "shortest", wikilinks: true });
  // The rename checks the link it will write in B/Note.md before it moves anything (S1208 SV r4).
  (drawing as { editors: unknown }).editors = { ...drawing.editors, doc: () => undefined, text: async () => "![[Sketch.excalidraw]]\n" } as unknown as Workspace["editors"];
  vi.mocked(api.linkSources).mockResolvedValueOnce(["B/Note.md"]);
  const renamed = vi.spyOn(fileSettings, "renamed");
  await renameFile(drawing, "B/Sketch.excalidraw", "Plan");
  expect(api.linkSources).toHaveBeenCalledWith(["B/Sketch.excalidraw"]);
  expect(api.renamePath).toHaveBeenCalledWith("B/Sketch.excalidraw", "B/Plan.excalidraw");
  expect(renamed).toHaveBeenCalledWith("B/Sketch.excalidraw", "B/Plan.excalidraw", refs, ["B/Note.md"], []);
  renamed.mockRestore();
});

// r3, r4: a rename or move rewrites the links to each moved file in the notes that link there. If a link it
// would write (in that link's own syntax, for every file in a moved folder) would open another file or
// none, or would not be read as a link, nothing moves. Gallery.md links there; `gallery` is its text.
const linking = (paths: string[], folders: string[], gallery: string, format = "shortest", wikilinks = true) => ({
  ...ws,
  linkStyle: () => ({ format, wikilinks }),
  editors: { ...ws.editors, doc: () => undefined, text: async (path: string) => (path === "Gallery.md" ? gallery : "") },
  vault: {
    ...ws.vault,
    files: [...paths, ...folders].map((path) => ({ path })),
    isFolder: (path: string) => folders.includes(path),
    fileRefs: () => paths.map((path) => ({ name: path.replace(/^.*\//, "").replace(/\.md$/i, ""), path })),
  },
}) as unknown as Workspace;
const refused = async (run: () => Promise<unknown>, message: string) => {
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  await expect(run()).rejects.toThrow(message);
  expect(api.renamePath).not.toHaveBeenCalled();
};
const renames = async (run: () => Promise<unknown>, from: string, to: string) => {
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  await run();
  expect(api.renamePath).toHaveBeenLastCalledWith(from, to);
  vi.mocked(api.renamePath).mockClear();
};

test("an attachment rename whose rewritten links would open another file is refused (S1208 SV r3)", async () => {
  // Two folders, "Site%20A" and "Site A": the full path ![[Site%20A/plan.png]] is read as "Site A/plan.png".
  const two = (gallery: string, wikilinks = true) => linking(["Site%20A/pic.png", "Site A/plan.png", "Gallery.md"], ["Site%20A", "Site A"], gallery, "shortest", wikilinks);
  await refused(() => renameFile(two("![[pic.png|200]]"), "Site%20A/pic.png", "plan.png"), "would open “Site A/plan.png”");
  // "plan.png" finds the note "plan.png.md" before the picture.
  await refused(() => renameFile(linking(["pic.png", "plan.png.md", "Gallery.md"], [], "![[pic.png|200]]"), "pic.png", "plan.png"), "would open “plan.png.md”");
  // A unique shortest link leaves the folder out, so the same folder is fine.
  await renames(() => renameFile(linking(["Site%20A/pic.png", "Gallery.md"], ["Site%20A"], "![[pic.png|200]]"), "Site%20A/pic.png", "plan.png"), "Site%20A/pic.png", "Site%20A/plan.png");
  // r4: each link keeps its own syntax. With Markdown links set, a wikilink already there is still written
  // as one (refused); with wikilinks set, a Markdown link alone is written encoded, "Site%2520A/plan.png" (fine);
  // a note with both is refused for its wikilink.
  await refused(() => renameFile(two("![[pic.png|200]]", false), "Site%20A/pic.png", "plan.png"), "would open “Site A/plan.png”");
  await renames(() => renameFile(two("![shot](pic.png)"), "Site%20A/pic.png", "plan.png"), "Site%20A/pic.png", "Site%20A/plan.png");
  await refused(() => renameFile(two("![shot](pic.png) and ![[pic.png|200]]"), "Site%20A/pic.png", "plan.png"), "would open “Site A/plan.png”");
  await renames(() => renameFile(two("![shot](pic.png)", false), "Site%20A/pic.png", "plan.png"), "Site%20A/pic.png", "Site%20A/plan.png");
});

test("an attachment move whose rewritten links would open another file is refused (S1208 SV r3)", async () => {
  // Absolute links name the folder: ![[Site%20A/pic.png]] would open "Site A/pic.png".
  const files = ["Inbox/pic.png", "Site A/pic.png", "Gallery.md"], folders = ["Inbox", "Site A", "Site%20A"];
  await refused(() => moveFile(linking(files, folders, "![[Inbox/pic.png]]", "absolute"), "Inbox/pic.png", "Site%20A"), "would open “Site A/pic.png”");
  // With shortest links the moved picture's name clashes, so the path is written: refused too.
  await refused(() => moveFile(linking(files, folders, "![[Inbox/pic.png]]"), "Inbox/pic.png", "Site%20A"), "would open “Site A/pic.png”");
  // A unique name keeps the folder out of the link: the move goes ahead.
  await renames(() => moveFile(linking(["Inbox/pic.png", "Gallery.md"], ["Inbox", "Site%20A"], "![[pic.png]]"), "Inbox/pic.png", "Site%20A"), "Inbox/pic.png", "Site%20A/pic.png");
});

test("a folder rename or move checks the links to every file in it (S1208 SV r4)", async () => {
  // "Old" renamed to "Site%20A": ![[Old/pic.png|200]] would become ![[Site%20A/pic.png|200]], read as "Site A/pic.png".
  const old = (gallery = "![[Old/pic.png|200]]") => linking(["Old/pic.png", "Site A/pic.png", "Gallery.md"], ["Old", "Site A"], gallery);
  await refused(() => renameFile(old(), "Old", "Site%20A"), "would open “Site A/pic.png”");
  // Moved into an existing "Site%20A" beside "Site A/Old/pic.png".
  const into = linking(["Old/pic.png", "Site A/Old/pic.png", "Gallery.md"], ["Old", "Site A", "Site A/Old", "Site%20A"], "![[Old/pic.png|200]]");
  await refused(() => moveFile(into, "Old", "Site%20A"), "would open “Site A/Old/pic.png”");
  // A clean folder name is fine, and so is a note inside the folder linking to its own picture by a relative path.
  await renames(() => renameFile(old(), "Old", "Pictures"), "Old", "Pictures");
  const inside = linking(["Old/pic.png", "Old/Gallery.md", "Site A/pic.png"], ["Old", "Site A"], "", "relative");
  inside.editors.text = async () => "![[pic.png|200]]";
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Old/Gallery.md"]);
  await renameFile(inside, "Old", "Site%20A");
  expect(api.renamePath).toHaveBeenLastCalledWith("Old", "Site%20A");
});

test("a written wikilink whose folder holds [ ] | or # is refused; a unique name that leaves the folder out is not (S1208 SV r4)", async () => {
  for (const folder of ["Site [A]", "Site|A", "C#"]) {
    const files = [`${folder}/pic.png`, "Other/plan.png", "Gallery.md"];
    await refused(() => renameFile(linking(files, [folder, "Other"], "![[pic.png|200]]"), `${folder}/pic.png`, "plan.png"), "which would not open it");
    await renames(() => renameFile(linking(files, [folder, "Other"], "![[pic.png|200]]"), `${folder}/pic.png`, "unique.png"), `${folder}/pic.png`, `${folder}/unique.png`);
  }
  // A Markdown link encodes the path, so it is fine there.
  await renames(() => renameFile(linking(["Site [A]/pic.png", "Other/plan.png", "Gallery.md"], ["Site [A]", "Other"], "![shot](pic.png)"), "Site [A]/pic.png", "plan.png"), "Site [A]/pic.png", "Site [A]/plan.png");
});

test("a vault switch that seals writes while the link check reads stops the rename before it moves (S1208 SV r5)", async () => {
  // The check's reads wait, so the vault is checked again after them, in the same turn as renamePath.
  const vaultWs = linking(["Pics/pic.png", "Gallery.md"], ["Pics"], "![[pic.png|200]]");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vaultWs.editors.text = async () => {
    sealWrites();
    return "![[pic.png|200]]";
  };
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  try {
    await renameFile(vaultWs, "Pics/pic.png", "photo.png");
    expect(api.renamePath).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("Could not rename while a vault switch is saving");
  } finally {
    unsealWrites();
    warn.mockRestore();
  }
  // Released: the same rename goes ahead once the switch is over.
  vaultWs.editors.text = async () => "![[pic.png|200]]";
  await renames(() => renameFile(vaultWs, "Pics/pic.png", "photo.png"), "Pics/pic.png", "Pics/photo.png");
});
