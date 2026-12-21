import { beforeEach, expect, test, vi } from "vitest";
import { api } from "./api";
import { fileSettings, moveFile, renameError, renameFile } from "./fileOps";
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
  expect(renamed).toHaveBeenCalledWith("A/Unique.md", "B/Unique.md", moving.vault.notes, []);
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
  expect(renamed).toHaveBeenCalledWith("A", "B/A 2", before, sources);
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
  // Asked twice: first to check the links it will write still open it (S1208 SV r3), then by the rename itself.
  vi.mocked(api.linkSources).mockResolvedValueOnce(["B/Note.md"]).mockResolvedValueOnce(["B/Note.md"]);
  const renamed = vi.spyOn(fileSettings, "renamed");
  await renameFile(drawing, "B/Sketch.excalidraw", "Plan");
  expect(api.linkSources).toHaveBeenCalledWith(["B/Sketch.excalidraw"]);
  expect(api.renamePath).toHaveBeenCalledWith("B/Sketch.excalidraw", "B/Plan.excalidraw");
  expect(renamed).toHaveBeenCalledWith("B/Sketch.excalidraw", "B/Plan.excalidraw", refs, ["B/Note.md"]);
  renamed.mockRestore();
});

// r3: a rename or move writes links to the file from each note that links there. If that link would open
// another file (or none) once the files have moved, nothing moves.
const linking = (paths: string[], folders: string[] = [], format = "shortest") => ({
  ...ws,
  linkStyle: () => ({ format, wikilinks: true }),
  vault: {
    ...ws.vault,
    files: [...paths, ...folders].map((path) => ({ path })),
    isFolder: (path: string) => folders.includes(path),
    fileRefs: () => paths.map((path) => ({ name: path.replace(/^.*\//, "").replace(/\.md$/i, ""), path })),
  },
}) as unknown as Workspace;

test("an attachment rename whose rewritten links would open another file is refused (S1208 SV r3)", async () => {
  // Two folders, "Site%20A" and "Site A": the full path ![[Site%20A/plan.png]] is read as "Site A/plan.png".
  const twoFolders = linking(["Site%20A/pic.png", "Site A/plan.png", "Gallery.md"], ["Site%20A", "Site A"]);
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  await expect(renameFile(twoFolders, "Site%20A/pic.png", "plan.png")).rejects.toThrow("Links to “pic.png” would open “Site A/plan.png” at “Site%20A/plan.png”");
  // "plan.png" finds the note "plan.png.md" before the picture.
  const noteFirst = linking(["pic.png", "plan.png.md", "Gallery.md"]);
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  await expect(renameFile(noteFirst, "pic.png", "plan.png")).rejects.toThrow("would open “plan.png.md”");
  expect(flush).not.toHaveBeenCalled();
  expect(api.renamePath).not.toHaveBeenCalled();
  // A unique shortest link leaves the folder out, so the same folder is fine.
  const safe = linking(["Site%20A/pic.png", "Gallery.md"], ["Site%20A"]);
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  await renameFile(safe, "Site%20A/pic.png", "plan.png");
  expect(api.renamePath).toHaveBeenLastCalledWith("Site%20A/pic.png", "Site%20A/plan.png");
});

test("an attachment move whose rewritten links would open another file is refused (S1208 SV r3)", async () => {
  // Absolute links name the folder: ![[Site%20A/pic.png]] would open "Site A/pic.png".
  const files = ["Inbox/pic.png", "Site A/pic.png", "Gallery.md"], folders = ["Inbox", "Site A", "Site%20A"];
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  await expect(moveFile(linking(files, folders, "absolute"), "Inbox/pic.png", "Site%20A")).rejects.toThrow("would open “Site A/pic.png”");
  expect(api.renamePath).not.toHaveBeenCalled();
  // With shortest links the moved picture's name clashes, so the path is written: refused too.
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  await expect(moveFile(linking(files, folders), "Inbox/pic.png", "Site%20A")).rejects.toThrow("would open “Site A/pic.png”");
  // A unique name keeps the folder out of the link: the move goes ahead.
  vi.mocked(api.linkSources).mockResolvedValueOnce(["Gallery.md"]);
  await moveFile(linking(["Inbox/pic.png", "Gallery.md"], ["Inbox", "Site%20A"]), "Inbox/pic.png", "Site%20A");
  expect(api.renamePath).toHaveBeenLastCalledWith("Inbox/pic.png", "Site%20A/pic.png");
});
